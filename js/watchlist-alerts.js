/**
 * MITS 360° - Momentum Survival Engine
 * Browser-Local Watchlist & EOD Score Alert System (Option C)
 *
 * Storage Key: mits_ms_watchlist_v1 (origin-scoped browser localStorage)
 * Strict scope:
 * - No backend, DB, auth, external notifications, or intraday evaluation.
 * - Uses published NSE EOD Momentum Scores and published EOD dates only.
 * - Preserves existing data on storage or import failures.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var STORAGE_KEY = 'mits_ms_watchlist_v1';
  var SCHEMA_VERSION = 1;
  var BACKUP_APP_ID = 'MITS_MS_WATCHLIST_BACKUP';

  var uiRuntime = {
    feedback: null, // { tone: 'success'|'warn'|'error', message: string }
    pendingImport: null, // { summary, normalizedState }
    pendingClearHistoryConfirm: false,
    pendingResetCorruptConfirm: false,
    selectedRuleSymbol: '',
    lastStorageWarning: ''
  };

  function emptyState() {
    return {
      schemaVersion: SCHEMA_VERSION,
      stocks: [],
      rules: [],
      history: []
    };
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function normalizeSymbol(raw) {
    var sym = String(raw == null ? '' : raw).trim().toUpperCase();
    if (!sym || !/^[A-Z0-9][A-Z0-9&._-]{0,24}$/.test(sym)) return '';
    return sym;
  }

  function normalizeProfile(raw) {
    var p = String(raw == null ? '' : raw).trim().toLowerCase();
    return p === 'swing' || p === 'positional' ? p : '';
  }

  function normalizeDirection(raw) {
    var d = String(raw == null ? '' : raw).trim().toLowerCase();
    return d === 'below' || d === 'above' ? d : '';
  }

  function normalizeThreshold(raw) {
    if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean') return null;
    var n = Number(raw);
    if (!isFinite(n) || n < 0 || n > 100) return null;
    return Math.round(n * 100) / 100;
  }

  function isValidScore(val) {
    return typeof val === 'number' && isFinite(val) && val >= 0 && val <= 100;
  }

  function isValidIsoDate(val) {
    if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
    var parts = val.split('-');
    var y = Number(parts[0]);
    var m = Number(parts[1]);
    var d = Number(parts[2]);
    var dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  function makeRuleId(symbol, profile, direction, threshold) {
    return symbol + '::' + profile + '::' + direction + '::' + Number(threshold).toFixed(2);
  }

  function resolveStorage(storageOpt) {
    if (storageOpt !== undefined) return storageOpt;
    try {
      return global.localStorage || null;
    } catch (e) {
      return null;
    }
  }

  function normalizeStockEntry(item) {
    if (!item) return null;
    var sym = typeof item === 'string' ? normalizeSymbol(item) : normalizeSymbol(item.symbol);
    if (!sym) return null;
    var name = item && typeof item === 'object' && item.companyName ? String(item.companyName).trim() : '';
    var addedDate = item && typeof item === 'object' && isValidIsoDate(item.addedEodDate) ? item.addedEodDate : null;
    return {
      symbol: sym,
      companyName: name,
      addedEodDate: addedDate
    };
  }

  function normalizeRuleEntry(item, validStocksSet) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    var sym = normalizeSymbol(item.symbol);
    var prof = normalizeProfile(item.profile);
    var dir = normalizeDirection(item.direction);
    var thresh = normalizeThreshold(item.threshold);
    if (!sym || !prof || !dir || thresh === null) return null;
    if (validStocksSet && !validStocksSet[sym]) return null;

    var lastScore = isValidScore(item.lastEvaluatedScore) ? Math.round(item.lastEvaluatedScore * 100) / 100 : null;
    var lastDate = isValidIsoDate(item.lastEvaluatedEodDate) ? item.lastEvaluatedEodDate : null;
    if (lastScore === null || lastDate === null) {
      lastScore = null;
      lastDate = null;
    }
    var lastTrig = isValidIsoDate(item.lastTriggeredEodDate) ? item.lastTriggeredEodDate : null;

    return {
      id: makeRuleId(sym, prof, dir, thresh),
      symbol: sym,
      profile: prof,
      direction: dir,
      threshold: thresh,
      armed: typeof item.armed === 'boolean' ? item.armed : true,
      lastEvaluatedScore: lastScore,
      lastEvaluatedEodDate: lastDate,
      lastTriggeredEodDate: lastTrig
    };
  }

  function normalizeHistoryEntry(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    var sym = normalizeSymbol(item.symbol);
    var prof = normalizeProfile(item.profile);
    var dir = normalizeDirection(item.direction);
    var thresh = normalizeThreshold(item.threshold);
    var prev = isValidScore(item.previousScore) ? Math.round(item.previousScore * 100) / 100 : null;
    var latest = isValidScore(item.latestScore) ? Math.round(item.latestScore * 100) / 100 : null;
    var eodDate = isValidIsoDate(item.eodDate) ? item.eodDate : null;
    if (!sym || !prof || !dir || thresh === null || prev === null || latest === null || !eodDate) return null;

    var ruleId = makeRuleId(sym, prof, dir, thresh);
    return {
      id: ruleId + '::' + eodDate,
      ruleId: ruleId,
      symbol: sym,
      profile: prof,
      direction: dir,
      threshold: thresh,
      previousScore: prev,
      latestScore: latest,
      eodDate: eodDate
    };
  }

  function sortHistoryNewestFirst(historyArr) {
    return historyArr
      .map(function (item, idx) { return { item: item, idx: idx }; })
      .sort(function (a, b) {
        if (a.item.eodDate > b.item.eodDate) return -1;
        if (a.item.eodDate < b.item.eodDate) return 1;
        return a.idx - b.idx;
      })
      .map(function (wrap) { return wrap.item; });
  }

  function sanitizeStateObject(rawObj, strictMode) {
    if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
      return { ok: false, error: 'Watchlist data must be a JSON object.' };
    }
    if (typeof rawObj.schemaVersion !== 'number' || !isFinite(rawObj.schemaVersion)) {
      return { ok: false, error: 'Missing or invalid schemaVersion.' };
    }
    if (rawObj.schemaVersion > SCHEMA_VERSION) {
      return {
        ok: false,
        incompatibleVersion: true,
        error: 'Incompatible schemaVersion ' + rawObj.schemaVersion + ' (supported: ' + SCHEMA_VERSION + ').'
      };
    }
    if (rawObj.schemaVersion < 1) {
      return { ok: false, error: 'Unsupported schemaVersion: ' + rawObj.schemaVersion + '.' };
    }
    if (!Array.isArray(rawObj.stocks) || !Array.isArray(rawObj.rules) || !Array.isArray(rawObj.history)) {
      return { ok: false, error: 'Watchlist data must contain stocks, rules, and history arrays.' };
    }

    var stocks = [];
    var stockSet = Object.create(null);
    for (var i = 0; i < rawObj.stocks.length; i++) {
      var st = normalizeStockEntry(rawObj.stocks[i]);
      if (!st) {
        if (strictMode) return { ok: false, error: 'Invalid stock entry at index ' + i + '.' };
        continue;
      }
      if (!stockSet[st.symbol]) {
        stockSet[st.symbol] = true;
        stocks.push(st);
      }
    }

    var rules = [];
    var ruleSet = Object.create(null);
    for (var j = 0; j < rawObj.rules.length; j++) {
      var rl = normalizeRuleEntry(rawObj.rules[j], strictMode ? null : stockSet);
      if (!rl) {
        if (strictMode) return { ok: false, error: 'Invalid alert rule entry at index ' + j + '.' };
        continue;
      }
      if (strictMode && !stockSet[rl.symbol]) {
        return { ok: false, error: 'Alert rule for ' + rl.symbol + ' references a stock not present in Watchlist stocks.' };
      }
      if (!ruleSet[rl.id]) {
        ruleSet[rl.id] = true;
        rules.push(rl);
      }
    }

    var history = [];
    var histSet = Object.create(null);
    for (var k = 0; k < rawObj.history.length; k++) {
      var hx = normalizeHistoryEntry(rawObj.history[k]);
      if (!hx) {
        if (strictMode) return { ok: false, error: 'Invalid alert history entry at index ' + k + '.' };
        continue;
      }
      if (!histSet[hx.id]) {
        histSet[hx.id] = true;
        history.push(hx);
      }
    }

    return {
      ok: true,
      state: {
        schemaVersion: SCHEMA_VERSION,
        stocks: stocks,
        rules: rules,
        history: sortHistoryNewestFirst(history)
      }
    };
  }

  function loadState(storageOpt) {
    var storage = resolveStorage(storageOpt);
    if (!storage) {
      return {
        ok: true,
        state: emptyState(),
        corrupted: false,
        incompatibleVersion: false,
        warning: ''
      };
    }

    var raw = null;
    try {
      raw = storage.getItem(STORAGE_KEY);
    } catch (readErr) {
      return {
        ok: false,
        state: emptyState(),
        corrupted: false,
        incompatibleVersion: false,
        warning: 'Browser localStorage could not be read (' + (readErr && readErr.message ? readErr.message : 'access denied') + ').'
      };
    }

    if (raw === null || raw === '') {
      return {
        ok: true,
        state: emptyState(),
        corrupted: false,
        incompatibleVersion: false,
        warning: ''
      };
    }

    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (parseErr) {
      return {
        ok: false,
        state: emptyState(),
        corrupted: true,
        incompatibleVersion: false,
        warning: 'Stored Watchlist data is corrupted and could not be parsed. Existing storage was left untouched.'
      };
    }

    var checked = sanitizeStateObject(parsed, false);
    if (!checked.ok) {
      return {
        ok: false,
        state: emptyState(),
        corrupted: !checked.incompatibleVersion,
        incompatibleVersion: Boolean(checked.incompatibleVersion),
        warning: checked.incompatibleVersion
          ? checked.error + ' Existing storage was preserved.'
          : 'Stored Watchlist data had an unexpected format and was preserved untouched.'
      };
    }

    return {
      ok: true,
      state: checked.state,
      corrupted: false,
      incompatibleVersion: false,
      warning: ''
    };
  }

  function saveState(nextState, storageOpt) {
    var checked = sanitizeStateObject(nextState, false);
    if (!checked.ok) {
      return { ok: false, error: checked.error || 'Invalid Watchlist state.' };
    }
    var storage = resolveStorage(storageOpt);
    if (!storage) {
      return { ok: false, error: 'Browser localStorage is unavailable in this environment.' };
    }
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(checked.state));
      return { ok: true, state: checked.state };
    } catch (err) {
      return {
        ok: false,
        error: 'Unable to save Watchlist data (' + (err && err.message ? err.message : 'storage quota exceeded or disabled') + '). Previous saved data was preserved.'
      };
    }
  }

  function applyMutation(mutator, storageOpt) {
    var loaded = loadState(storageOpt);
    if (!loaded.ok && (loaded.corrupted || loaded.incompatibleVersion)) {
      return {
        ok: false,
        error: loaded.warning || 'Existing Watchlist storage needs attention before modifying.',
        state: loaded.state
      };
    }
    var candidate = deepClone(loaded.state);
    var result = mutator(candidate);
    if (result && result.abort) {
      return {
        ok: Boolean(result.ok),
        alreadyExists: Boolean(result.alreadyExists),
        error: result.error || '',
        state: loaded.state
      };
    }
    if (result && result.noWrite) {
      return {
        ok: true,
        state: loaded.state,
        meta: result.meta || {}
      };
    }
    var saved = saveState(candidate, storageOpt);
    if (!saved.ok) {
      return {
        ok: false,
        error: saved.error,
        state: loaded.state
      };
    }
    return {
      ok: true,
      state: saved.state,
      meta: (result && result.meta) || {}
    };
  }

  function hasStock(symbol, storageOpt) {
    var sym = normalizeSymbol(symbol);
    if (!sym) return false;
    var loaded = loadState(storageOpt);
    return loaded.state.stocks.some(function (s) { return s.symbol === sym; });
  }

  function addStock(symbol, info, storageOpt) {
    var sym = normalizeSymbol(symbol);
    if (!sym) {
      return { ok: false, error: 'Please enter a valid stock symbol.' };
    }
    var meta = info && typeof info === 'object' ? info : {};
    return applyMutation(function (candidate) {
      if (candidate.stocks.some(function (s) { return s.symbol === sym; })) {
        return { abort: true, ok: true, alreadyExists: true };
      }
      candidate.stocks.push({
        symbol: sym,
        companyName: meta.companyName ? String(meta.companyName).trim() : '',
        addedEodDate: isValidIsoDate(meta.eodDate) ? meta.eodDate : null
      });
      return { meta: { added: sym } };
    }, storageOpt);
  }

  function removeStock(symbol, storageOpt) {
    var sym = normalizeSymbol(symbol);
    if (!sym) return { ok: false, error: 'Invalid stock symbol.' };
    return applyMutation(function (candidate) {
      var prevLen = candidate.stocks.length;
      candidate.stocks = candidate.stocks.filter(function (s) { return s.symbol !== sym; });
      candidate.rules = candidate.rules.filter(function (r) { return r.symbol !== sym; });
      if (candidate.stocks.length === prevLen) {
        return { noWrite: true, meta: { removed: false } };
      }
      return { meta: { removed: true, symbol: sym } };
    }, storageOpt);
  }

  function toggleStock(symbol, info, storageOpt) {
    if (hasStock(symbol, storageOpt)) {
      var rm = removeStock(symbol, storageOpt);
      rm.saved = !rm.ok;
      return rm;
    }
    var ad = addStock(symbol, info, storageOpt);
    ad.saved = Boolean(ad.ok);
    return ad;
  }

  function findProfileRecord(bundle, profile, symbol) {
    if (!bundle) return null;
    var dataset = profile === 'positional' ? bundle.positionalRankings : bundle.swingRankings;
    if (!dataset || !Array.isArray(dataset.records)) return null;
    var cleanSym = normalizeSymbol(symbol);
    for (var i = 0; i < dataset.records.length; i++) {
      if (normalizeSymbol(dataset.records[i].symbol) === cleanSym) {
        return dataset.records[i];
      }
    }
    return null;
  }

  function isDatasetEodValid(dataset, loadResult) {
    if (loadResult && loadResult.isStale === true) return false;
    if (!dataset || !dataset.meta || !Array.isArray(dataset.records)) return false;
    if (dataset.meta.dataStatus === 'STALE_EOD') return false;
    if (dataset.meta.isDemoData === true) return false;
    return isValidIsoDate(dataset.meta.eodDate);
  }

  function addRule(ruleInput, bundle, storageOpt) {
    var inp = ruleInput || {};
    var sym = normalizeSymbol(inp.symbol);
    var prof = normalizeProfile(inp.profile);
    var dir = normalizeDirection(inp.direction);
    var thresh = normalizeThreshold(inp.threshold);

    if (!sym) return { ok: false, error: 'Please select a valid Watchlist stock symbol.' };
    if (!prof) return { ok: false, error: 'Profile must be Swing or Positional.' };
    if (!dir) return { ok: false, error: 'Alert condition must be Below Threshold or Above Threshold.' };
    if (thresh === null) return { ok: false, error: 'Threshold must be a valid number between 0 and 100.' };

    return applyMutation(function (candidate) {
      if (!candidate.stocks.some(function (s) { return s.symbol === sym; })) {
        return { abort: true, ok: false, error: sym + ' must be in your Watchlist before creating an alert rule.' };
      }
      var ruleId = makeRuleId(sym, prof, dir, thresh);
      if (candidate.rules.some(function (r) { return r.id === ruleId; })) {
        return { abort: true, ok: false, error: 'A matching alert rule already exists for ' + sym + ' (' + prof.toUpperCase() + ').' };
      }

      var lastScore = null;
      var lastDate = null;
      var armed = true;

      if (bundle) {
        var dataset = prof === 'positional' ? bundle.positionalRankings : bundle.swingRankings;
        if (isDatasetEodValid(dataset, null)) {
          var rec = findProfileRecord(bundle, prof, sym);
          if (rec && isValidScore(rec.momentumScore)) {
            lastScore = Math.round(rec.momentumScore * 100) / 100;
            lastDate = dataset.meta.eodDate;
            armed = dir === 'below' ? (lastScore >= thresh) : (lastScore <= thresh);
          }
        }
      }

      var rule = {
        id: ruleId,
        symbol: sym,
        profile: prof,
        direction: dir,
        threshold: thresh,
        armed: armed,
        lastEvaluatedScore: lastScore,
        lastEvaluatedEodDate: lastDate,
        lastTriggeredEodDate: null
      };
      candidate.rules.push(rule);
      return { meta: { rule: rule } };
    }, storageOpt);
  }

  function deleteRule(ruleId, storageOpt) {
    var cleanId = String(ruleId || '');
    return applyMutation(function (candidate) {
      var prevLen = candidate.rules.length;
      candidate.rules = candidate.rules.filter(function (r) { return r.id !== cleanId; });
      if (candidate.rules.length === prevLen) {
        return { noWrite: true, meta: { deleted: false } };
      }
      return { meta: { deleted: true, ruleId: cleanId } };
    }, storageOpt);
  }

  function hasDuplicateHistory(history, rule, eodDate) {
    var targetId = makeRuleId(rule.symbol, rule.profile, rule.direction, rule.threshold) + '::' + eodDate;
    for (var i = 0; i < history.length; i++) {
      var h = history[i];
      if (
        h.id === targetId ||
        (h.symbol === rule.symbol &&
          h.profile === rule.profile &&
          h.direction === rule.direction &&
          h.threshold === rule.threshold &&
          h.eodDate === eodDate)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Evaluate Watchlist alert rules strictly against a published EOD bundle.
   * No intraday clock dates, no comparison_lag_days / scoreChange shortcuts.
   */
  function evaluateEod(bundle, loadResult, storageOpt) {
    if (!bundle) {
      return { ok: true, skipped: true, reason: 'NO_BUNDLE', triggered: [] };
    }
    if (loadResult && loadResult.isStale === true) {
      return { ok: true, skipped: true, reason: 'STALE_EOD', triggered: [] };
    }
    if (bundle.overview && bundle.overview.meta) {
      if (bundle.overview.meta.dataStatus === 'STALE_EOD' || bundle.overview.meta.isDemoData === true) {
        return { ok: true, skipped: true, reason: 'STALE_OR_DEMO_OVERVIEW', triggered: [] };
      }
    }

    var loaded = loadState(storageOpt);
    if (!loaded.ok && (loaded.corrupted || loaded.incompatibleVersion)) {
      return { ok: false, error: loaded.warning, triggered: [] };
    }
    if (!loaded.state.rules.length) {
      return { ok: true, evaluated: 0, triggered: [] };
    }

    var candidate = deepClone(loaded.state);
    var changed = false;
    var evaluatedCount = 0;
    var triggered = [];

    for (var i = 0; i < candidate.rules.length; i++) {
      var r = candidate.rules[i];
      var dataset = r.profile === 'positional' ? bundle.positionalRankings : bundle.swingRankings;
      if (!isDatasetEodValid(dataset, loadResult)) continue;

      var latestEodDate = dataset.meta.eodDate;
      var rec = findProfileRecord(bundle, r.profile, r.symbol);
      var latestScoreRaw = rec ? rec.momentumScore : null;
      if (!isValidScore(latestScoreRaw)) {
        // Missing, null, or invalid score must never trigger or corrupt previous valid score.
        continue;
      }
      var latestScore = Math.round(latestScoreRaw * 100) / 100;

      // First evaluation: initialize checkpoint only, never fire an alert immediately.
      if (r.lastEvaluatedEodDate === null || r.lastEvaluatedScore === null) {
        r.lastEvaluatedScore = latestScore;
        r.lastEvaluatedEodDate = latestEodDate;
        r.armed = r.direction === 'below' ? (latestScore >= r.threshold) : (latestScore <= r.threshold);
        changed = true;
        evaluatedCount += 1;
        continue;
      }

      // Only evaluate on a genuinely newer published EOD date.
      if (latestEodDate <= r.lastEvaluatedEodDate) {
        continue;
      }

      var prevScore = r.lastEvaluatedScore;
      if (!isValidScore(prevScore)) {
        r.lastEvaluatedScore = latestScore;
        r.lastEvaluatedEodDate = latestEodDate;
        r.armed = r.direction === 'below' ? (latestScore >= r.threshold) : (latestScore <= r.threshold);
        changed = true;
        evaluatedCount += 1;
        continue;
      }

      evaluatedCount += 1;
      changed = true;

      var crossed = false;
      var oppositeSide = false;
      if (r.direction === 'below') {
        crossed = prevScore >= r.threshold && latestScore < r.threshold;
        oppositeSide = latestScore >= r.threshold;
      } else {
        crossed = prevScore <= r.threshold && latestScore > r.threshold;
        oppositeSide = latestScore <= r.threshold;
      }

      if (r.armed !== false && crossed && !hasDuplicateHistory(candidate.history, r, latestEodDate)) {
        var alertEntry = {
          id: makeRuleId(r.symbol, r.profile, r.direction, r.threshold) + '::' + latestEodDate,
          ruleId: makeRuleId(r.symbol, r.profile, r.direction, r.threshold),
          symbol: r.symbol,
          profile: r.profile,
          direction: r.direction,
          threshold: r.threshold,
          previousScore: prevScore,
          latestScore: latestScore,
          eodDate: latestEodDate
        };
        candidate.history.unshift(alertEntry);
        r.armed = false;
        r.lastTriggeredEodDate = latestEodDate;
        triggered.push(alertEntry);
      } else if (!oppositeSide) {
        // Remains past threshold without crossing -> stay disarmed.
        r.armed = false;
      } else {
        // Returned to or crossed opposite side -> re-arm for future crossing.
        r.armed = true;
      }

      r.lastEvaluatedScore = latestScore;
      r.lastEvaluatedEodDate = latestEodDate;
    }

    if (!changed) {
      return { ok: true, evaluated: evaluatedCount, triggered: [] };
    }

    candidate.history = sortHistoryNewestFirst(candidate.history);
    var saved = saveState(candidate, storageOpt);
    if (!saved.ok) {
      return { ok: false, error: saved.error, triggered: [] };
    }
    return {
      ok: true,
      evaluated: evaluatedCount,
      triggered: triggered,
      state: saved.state
    };
  }

  function clearHistory(storageOpt) {
    return applyMutation(function (candidate) {
      if (!candidate.history.length) return { noWrite: true };
      candidate.history = [];
      return { meta: { cleared: true } };
    }, storageOpt);
  }

  function buildBackupPayload(state) {
    var st = state || emptyState();
    return {
      app: BACKUP_APP_ID,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      stocks: st.stocks,
      rules: st.rules,
      history: st.history
    };
  }

  function exportBackup(storageOpt) {
    var loaded = loadState(storageOpt);
    if (!loaded.ok && (loaded.corrupted || loaded.incompatibleVersion)) {
      return { ok: false, error: loaded.warning || 'Cannot export corrupted storage state.' };
    }
    var payload = buildBackupPayload(loaded.state);
    var datePart = new Date().toISOString().slice(0, 10);
    return {
      ok: true,
      filename: 'mits-watchlist-backup-' + datePart + '.json',
      jsonString: JSON.stringify(payload, null, 2),
      payload: payload
    };
  }

  function parseAndValidateBackup(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim()) {
      return { ok: false, error: 'Backup file is empty.' };
    }
    var parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      return { ok: false, error: 'Invalid JSON syntax in backup file.' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Backup JSON root must be an object.' };
    }
    if (parsed.app !== BACKUP_APP_ID) {
      return { ok: false, error: 'Unrecognized backup file format. Expected MITS Watchlist backup.' };
    }
    if (parsed.schemaVersion !== SCHEMA_VERSION) {
      return { ok: false, error: 'Incompatible backup schemaVersion: ' + String(parsed.schemaVersion) + '.' };
    }

    var checked = sanitizeStateObject(parsed, true);
    if (!checked.ok) {
      return { ok: false, error: checked.error || 'Malformed Watchlist backup payload.' };
    }

    return {
      ok: true,
      normalizedState: checked.state,
      summary: {
        schemaVersion: parsed.schemaVersion,
        exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : 'Unknown',
        stockCount: checked.state.stocks.length,
        ruleCount: checked.state.rules.length,
        historyCount: checked.state.history.length
      }
    };
  }

  function importBackupState(normalizedState, storageOpt) {
    var checked = sanitizeStateObject(normalizedState, true);
    if (!checked.ok) {
      return { ok: false, error: checked.error || 'Invalid backup payload.' };
    }
    return saveState(checked.state, storageOpt);
  }

  function resetCorruptedStorage(storageOpt) {
    return saveState(emptyState(), storageOpt);
  }

  function starSvg(filled) {
    if (filled) {
      return '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  }

  function starButtonHtml(symbol, opts) {
    var UI = NS.UI;
    var sym = normalizeSymbol(symbol);
    if (!sym || !UI) return '';
    opts = opts || {};
    var saved = hasStock(sym);
    var labelMode = opts.showLabel ? ('<span>' + (saved ? 'In Watchlist' : 'Watchlist') + '</span>') : '';
    var cls = 'mits-ms-star-btn' + (opts.hero ? ' is-hero' : '') + (saved ? ' is-saved' : '');
    var title = saved ? 'Remove ' + sym + ' from Watchlist' : 'Add ' + sym + ' to Watchlist';
    return (
      '<button type="button" class="' + cls + '" data-wl-star="' + UI.escapeHtml(sym) + '"' +
        (opts.companyName ? ' data-wl-company="' + UI.escapeHtml(opts.companyName) + '"' : '') +
        ' aria-pressed="' + (saved ? 'true' : 'false') + '" aria-label="' + UI.escapeHtml(title) + '" title="' + UI.escapeHtml(title) + '">' +
        starSvg(saved) + labelMode +
      '</button>'
    );
  }

  function syncSidebarBadge(rootEl) {
    var doc = global.document;
    var root = rootEl || (doc ? doc.querySelector('#mits-ms-app') : null);
    if (!root) return;
    var countEl = root.querySelector('#mits-ms-sb-watchlist-count');
    if (!countEl) return;
    var loaded = loadState();
    var count = loaded.state.stocks.length;
    var hasAlerts = loaded.state.history.length > 0;
    countEl.innerHTML = (hasAlerts ? '<span class="mits-ms-nav-alert-dot" title="Watchlist Alert History Available"></span>' : '') + String(count);
  }

  function syncStarButtonsInDom(rootEl) {
    var doc = global.document;
    var root = rootEl || (doc ? doc.querySelector('#mits-ms-app') : null);
    if (!root) return;
    var loaded = loadState();
    var savedMap = Object.create(null);
    loaded.state.stocks.forEach(function (s) { savedMap[s.symbol] = true; });

    root.querySelectorAll('[data-wl-star]').forEach(function (btn) {
      var sym = normalizeSymbol(btn.getAttribute('data-wl-star'));
      var isSaved = Boolean(savedMap[sym]);
      var isHero = btn.classList.contains('is-hero');
      btn.classList.toggle('is-saved', isSaved);
      btn.setAttribute('aria-pressed', isSaved ? 'true' : 'false');
      var title = isSaved ? 'Remove ' + sym + ' from Watchlist' : 'Add ' + sym + ' to Watchlist';
      btn.setAttribute('title', title);
      btn.setAttribute('aria-label', title);
      btn.innerHTML = starSvg(isSaved) + (isHero ? '<span>' + (isSaved ? 'In Watchlist' : 'Watchlist') + '</span>' : '');
    });
    syncSidebarBadge(root);
  }

  function wireStarButtons(container, opts) {
    if (!container) return;
    opts = opts || {};
    container.querySelectorAll('[data-wl-star]').forEach(function (btn) {
      if (btn.__mitsWlWired) return;
      btn.__mitsWlWired = true;
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var sym = btn.getAttribute('data-wl-star');
        var company = btn.getAttribute('data-wl-company') || '';
        var res = toggleStock(sym, { companyName: company });
        if (!res.ok && res.error) {
          uiRuntime.feedback = { tone: 'error', message: res.error };
        }
        syncStarButtonsInDom();
        if (typeof opts.onWatchlistChanged === 'function') {
          opts.onWatchlistChanged(res);
        }
      });
    });
  }

  function getAllAvailableSymbols(bundle, activeProfile) {
    var map = Object.create(null);
    var lists = [];
    if (bundle) {
      if (activeProfile === 'positional') {
        if (bundle.positionalRankings && bundle.positionalRankings.records) lists.push(bundle.positionalRankings.records);
        if (bundle.swingRankings && bundle.swingRankings.records) lists.push(bundle.swingRankings.records);
      } else {
        if (bundle.swingRankings && bundle.swingRankings.records) lists.push(bundle.swingRankings.records);
        if (bundle.positionalRankings && bundle.positionalRankings.records) lists.push(bundle.positionalRankings.records);
      }
    }
    lists.forEach(function (arr) {
      arr.forEach(function (r) {
        var sym = normalizeSymbol(r.symbol);
        if (sym && !map[sym]) {
          map[sym] = r;
        }
      });
    });
    return Object.keys(map).sort().map(function (sym) {
      return { symbol: sym, companyName: map[sym].companyName || '' };
    });
  }

  function renderPage(viewport, context) {
    if (!viewport) return;
    var UI = NS.UI;
    var bundle = context && context.dataBundle;
    var activeProfile = normalizeProfile(context && context.activeProfile) || 'swing';
    var onNavigate = (context && context.onNavigate) || function () {};
    var loaded = loadState();
    var state = loaded.state;

    if (!uiRuntime.selectedRuleSymbol || !state.stocks.some(function (s) { return s.symbol === uiRuntime.selectedRuleSymbol; })) {
      uiRuntime.selectedRuleSymbol = state.stocks.length ? state.stocks[0].symbol : '';
    }

    var availableSymbols = getAllAvailableSymbols(bundle, activeProfile);
    var eodDate = bundle && bundle.overview && bundle.overview.meta ? bundle.overview.meta.eodDate : null;

    var bannerHtml = '';
    if (!loaded.ok && (loaded.corrupted || loaded.incompatibleVersion)) {
      bannerHtml +=
        '<div class="mits-ms-wl-banner is-error">' +
          '<div><strong>Storage Protection Active:</strong> ' + UI.escapeHtml(loaded.warning) + '</div>' +
          (uiRuntime.pendingResetCorruptConfirm
            ? '<div class="mits-ms-wl-actions">' +
                '<span style="font-size:12px;">Reset corrupted Watchlist storage?</span>' +
                '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-confirm-reset">Confirm Reset</button>' +
                '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-cancel-reset">Cancel</button>' +
              '</div>'
            : '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-ask-reset">Reset Storage</button>') +
        '</div>';
    }
    if (uiRuntime.feedback) {
      var toneCls = uiRuntime.feedback.tone === 'error' ? 'is-error' : uiRuntime.feedback.tone === 'warn' ? 'is-warn' : 'is-success';
      bannerHtml +=
        '<div class="mits-ms-wl-banner ' + toneCls + '">' +
          '<div>' + UI.escapeHtml(uiRuntime.feedback.message) + '</div>' +
          '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-dismiss-fb">Dismiss</button>' +
        '</div>';
    }

    var importConfirmHtml = '';
    if (uiRuntime.pendingImport) {
      var sm = uiRuntime.pendingImport.summary;
      importConfirmHtml =
        '<div class="mits-ms-wl-confirm-box">' +
          '<div><strong>Confirm Watchlist Backup Import</strong> (Schema v' + UI.escapeHtml(sm.schemaVersion) + ' &middot; Exported: <span class="mits-ms-num">' + UI.escapeHtml(sm.exportedAt) + '</span>)</div>' +
          '<div style="color:var(--mits-text-secondary);">' +
            'Import contains <strong class="mits-ms-num">' + sm.stockCount + '</strong> stock(s), ' +
            '<strong class="mits-ms-num">' + sm.ruleCount + '</strong> alert rule(s), and ' +
            '<strong class="mits-ms-num">' + sm.historyCount + '</strong> alert history record(s). ' +
            'This will replace your current Watchlist (<strong class="mits-ms-num">' + state.stocks.length + '</strong> stocks, <strong class="mits-ms-num">' + state.rules.length + '</strong> rules) in this browser.' +
          '</div>' +
          '<div class="mits-ms-wl-actions">' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-primary mits-ms-btn-sm" id="mits-ms-wl-confirm-import">Confirm &amp; Replace Watchlist</button>' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-cancel-import">Cancel</button>' +
          '</div>' +
        '</div>';
    }

    var watchlistRowsHtml = '';
    if (state.stocks.length === 0) {
      watchlistRowsHtml = UI.emptyStateHtml(
        'Your Watchlist is empty',
        'Click the star icon on any stock row across Momentum Leaders or other tables, or add a symbol above.',
        '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-go-leaders">Browse Momentum Leaders</button>'
      );
    } else {
      watchlistRowsHtml =
        '<div class="mits-ms-table-wrap"><table class="mits-ms-table">' +
          '<thead><tr>' +
            '<th style="width:42px;text-align:center;">Star</th>' +
            '<th>Symbol &amp; Stock Name</th>' +
            '<th>Profile</th>' +
            '<th>Momentum Score</th>' +
            '<th class="mits-ms-th-right">RSI (14)</th>' +
            '<th>Alert Settings</th>' +
          '</tr></thead><tbody>' +
          state.stocks.map(function (st) {
            var rec = findProfileRecord(bundle, activeProfile, st.symbol);
            var company = (rec && rec.companyName) || st.companyName || 'Not in active profile snapshot';
            var scoreHtml = rec && isValidScore(rec.momentumScore)
              ? UI.scoreCellHtml(rec.momentumScore) + ' <span style="margin-left:4px;">' + UI.classificationBadge(rec.classification) + '</span>'
              : '<span class="mits-ms-muted">Unavailable</span>';
            var rsiHtml = rec && rec.rsi14 !== null && rec.rsi14 !== undefined && typeof rec.rsi14 === 'number' && isFinite(rec.rsi14)
              ? rec.rsi14.toFixed(2)
              : '<span class="mits-ms-muted">—</span>';
            var ruleCountForProfile = state.rules.filter(function (r) {
              return r.symbol === st.symbol && r.profile === activeProfile;
            }).length;
            return '<tr class="is-clickable" data-wl-row-sym="' + UI.escapeHtml(st.symbol) + '">' +
              '<td style="text-align:center;">' + starButtonHtml(st.symbol, { companyName: company }) + '</td>' +
              '<td>' +
                '<button type="button" class="mits-ms-stock-link" data-wl-deepdive="' + UI.escapeHtml(st.symbol) + '">' +
                  '<span class="mits-ms-stock-sym">' + UI.escapeHtml(st.symbol) + '</span>' +
                  '<span class="mits-ms-stock-name">' + UI.escapeHtml(company) + '</span>' +
                '</button>' +
              '</td>' +
              '<td><span class="mits-ms-badge ' + (activeProfile === 'swing' ? 'mits-ms-badge-elite' : 'mits-ms-badge-emerging') + '">' + UI.escapeHtml(activeProfile.toUpperCase()) + '</span></td>' +
              '<td><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' + scoreHtml + '</div></td>' +
              '<td class="mits-ms-td-right mits-ms-num">' + rsiHtml + '</td>' +
              '<td>' +
                '<button type="button" class="mits-ms-btn mits-ms-btn-sm" data-wl-config="' + UI.escapeHtml(st.symbol) + '">' +
                  'Alert Settings (' + ruleCountForProfile + ')' +
                '</button>' +
              '</td>' +
            '</tr>';
          }).join('') +
        '</tbody></table></div>';
    }

    var rulesRowsHtml = '';
    if (state.rules.length === 0) {
      rulesRowsHtml = '<div style="padding:18px;text-align:center;color:var(--mits-text-muted);font-size:12.5px;">No EOD Score Alert rules configured yet. Use the form above to add a rule for any Watchlist stock.</div>';
    } else {
      rulesRowsHtml =
        '<div class="mits-ms-table-wrap"><table class="mits-ms-table">' +
          '<thead><tr>' +
            '<th>Stock</th>' +
            '<th>Profile</th>' +
            '<th>Condition</th>' +
            '<th class="mits-ms-th-right">Last Valid Score</th>' +
            '<th class="mits-ms-th-right">Last EOD Date</th>' +
            '<th>Crossing State</th>' +
            '<th style="text-align:right;">Action</th>' +
          '</tr></thead><tbody>' +
          state.rules.map(function (r) {
            var condLabel = r.direction === 'below' ? ('Below ' + r.threshold) : ('Above ' + r.threshold);
            var statePill = r.lastEvaluatedEodDate === null
              ? '<span class="mits-ms-badge mits-ms-wl-pill-initial">Awaiting 1st EOD</span>'
              : r.armed
                ? '<span class="mits-ms-badge mits-ms-wl-pill-armed">Armed</span>'
                : '<span class="mits-ms-badge mits-ms-wl-pill-disarmed">Disarmed (Beyond Threshold)</span>';
            return '<tr>' +
              '<td><strong>' + UI.escapeHtml(r.symbol) + '</strong></td>' +
              '<td><span class="mits-ms-badge ' + (r.profile === 'swing' ? 'mits-ms-badge-elite' : 'mits-ms-badge-emerging') + '">' + UI.escapeHtml(r.profile.toUpperCase()) + '</span></td>' +
              '<td class="mits-ms-num">' + UI.escapeHtml(condLabel) + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num">' + (r.lastEvaluatedScore !== null ? r.lastEvaluatedScore.toFixed(1) : '<span class="mits-ms-muted">—</span>') + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num">' + (r.lastEvaluatedEodDate ? UI.escapeHtml(r.lastEvaluatedEodDate) : '<span class="mits-ms-muted">—</span>') + '</td>' +
              '<td>' + statePill + '</td>' +
              '<td style="text-align:right;"><button type="button" class="mits-ms-btn mits-ms-btn-sm" data-wl-del-rule="' + UI.escapeHtml(r.id) + '">Delete</button></td>' +
            '</tr>';
          }).join('') +
        '</tbody></table></div>';
    }

    var clearConfirmHtml = '';
    if (uiRuntime.pendingClearHistoryConfirm) {
      clearConfirmHtml =
        '<div class="mits-ms-wl-confirm-box is-danger" style="margin-bottom:12px;">' +
          '<div><strong>Clear Alert History?</strong> This will remove all <strong class="mits-ms-num">' + state.history.length + '</strong> triggered alert record(s). Your Watchlist stocks and alert rules will NOT be affected.</div>' +
          '<div class="mits-ms-wl-actions">' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-confirm-clear-hx">Confirm Clear History</button>' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-cancel-clear-hx">Cancel</button>' +
          '</div>' +
        '</div>';
    }

    var historyRowsHtml = '';
    if (state.history.length === 0) {
      historyRowsHtml = '<div style="padding:18px;text-align:center;color:var(--mits-text-muted);font-size:12.5px;">No EOD score crossing alerts have been triggered yet.</div>';
    } else {
      historyRowsHtml =
        '<div class="mits-ms-table-wrap"><table class="mits-ms-table">' +
          '<thead><tr>' +
            '<th>Stock</th>' +
            '<th>Profile</th>' +
            '<th>Direction</th>' +
            '<th class="mits-ms-th-right">Threshold</th>' +
            '<th class="mits-ms-th-right">Previous Score</th>' +
            '<th class="mits-ms-th-right">Latest Score</th>' +
            '<th class="mits-ms-th-right">Actual EOD Date</th>' +
          '</tr></thead><tbody>' +
          state.history.map(function (h) {
            var dirBadge = h.direction === 'below'
              ? '<span class="mits-ms-badge mits-ms-badge-watch">Below Threshold</span>'
              : '<span class="mits-ms-badge mits-ms-badge-elite">Above Threshold</span>';
            return '<tr>' +
              '<td><strong>' + UI.escapeHtml(h.symbol) + '</strong></td>' +
              '<td><span class="mits-ms-badge ' + (h.profile === 'swing' ? 'mits-ms-badge-elite' : 'mits-ms-badge-emerging') + '">' + UI.escapeHtml(h.profile.toUpperCase()) + '</span></td>' +
              '<td>' + dirBadge + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num">' + h.threshold.toFixed(1) + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num">' + h.previousScore.toFixed(1) + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num"><strong>' + h.latestScore.toFixed(1) + '</strong></td>' +
              '<td class="mits-ms-td-right mits-ms-num">' + UI.escapeHtml(h.eodDate) + '</td>' +
            '</tr>';
          }).join('') +
        '</tbody></table></div>';
    }

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        bannerHtml +

        '<div class="mits-ms-wl-banner">' +
          '<div>' +
            '<strong>Browser-Local Watchlist (Option C):</strong> Saved in this browser only under <code>' + STORAGE_KEY + '</code>. ' +
            'GitHub Pages and WordPress store separate data; use <strong>Export Backup</strong> / <strong>Import Backup</strong> to transfer anytime.' +
          '</div>' +
          '<div class="mits-ms-wl-actions">' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-export-btn">Export Backup</button>' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-import-btn">Import Backup</button>' +
            '<input type="file" id="mits-ms-wl-import-file" accept=".json,application/json" style="display:none;" />' +
          '</div>' +
        '</div>' +

        importConfirmHtml +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">Saved Watchlist (' + state.stocks.length + ')</div>' +
              '<div class="mits-ms-card-subtitle">Active Profile: ' + UI.escapeHtml(activeProfile.toUpperCase()) + (eodDate ? ' &middot; EOD ' + UI.escapeHtml(eodDate) : '') + ' &middot; Reuse published Momentum Score &amp; RSI (14)</div>' +
            '</div>' +
            '<div class="mits-ms-wl-actions">' +
              '<input id="mits-ms-wl-add-input" type="text" class="mits-ms-input mits-ms-input-plain" list="mits-ms-wl-datalist" placeholder="Add symbol (e.g. BEL)" style="width:195px;" />' +
              '<datalist id="mits-ms-wl-datalist">' +
                availableSymbols.map(function (item) {
                  return '<option value="' + UI.escapeHtml(item.symbol) + '">' + UI.escapeHtml(item.companyName) + '</option>';
                }).join('') +
              '</datalist>' +
              '<button type="button" class="mits-ms-btn mits-ms-btn-primary mits-ms-btn-sm" id="mits-ms-wl-add-btn">Add Stock</button>' +
            '</div>' +
          '</div>' +
          watchlistRowsHtml +
        '</div>' +

        '<div class="mits-ms-card" id="mits-ms-wl-rules-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">EOD Score Alert Rules (' + state.rules.length + ')</div>' +
              '<div class="mits-ms-card-subtitle">Crossing-based triggers on genuinely newer published NSE EOD snapshots &middot; Swing and Positional rules stored independently</div>' +
            '</div>' +
          '</div>' +
          '<div class="mits-ms-card-body" style="border-bottom:1px solid var(--mits-border-subtle);">' +
            '<div class="mits-ms-wl-form">' +
              '<div class="mits-ms-wl-field">' +
                '<label for="mits-ms-wl-rule-sym">Watchlist Stock</label>' +
                '<select id="mits-ms-wl-rule-sym" class="mits-ms-select">' +
                  (state.stocks.length === 0
                    ? '<option value="">Add a Watchlist stock first</option>'
                    : state.stocks.map(function (st) {
                        var sel = st.symbol === uiRuntime.selectedRuleSymbol ? ' selected' : '';
                        return '<option value="' + UI.escapeHtml(st.symbol) + '"' + sel + '>' + UI.escapeHtml(st.symbol) + '</option>';
                      }).join('')) +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-wl-field">' +
                '<label for="mits-ms-wl-rule-profile">Profile</label>' +
                '<select id="mits-ms-wl-rule-profile" class="mits-ms-select">' +
                  '<option value="swing"' + (activeProfile === 'swing' ? ' selected' : '') + '>Swing Profile</option>' +
                  '<option value="positional"' + (activeProfile === 'positional' ? ' selected' : '') + '>Positional Profile</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-wl-field">' +
                '<label for="mits-ms-wl-rule-dir">Condition</label>' +
                '<select id="mits-ms-wl-rule-dir" class="mits-ms-select">' +
                  '<option value="below">Score Below Threshold</option>' +
                  '<option value="above">Score Above Threshold</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-wl-field">' +
                '<label for="mits-ms-wl-rule-thresh">Threshold (0-100)</label>' +
                '<input id="mits-ms-wl-rule-thresh" type="number" class="mits-ms-input mits-ms-input-plain" min="0" max="100" step="0.1" value="75" />' +
              '</div>' +
              '<div class="mits-ms-wl-field">' +
                '<button type="button" class="mits-ms-btn mits-ms-btn-primary mits-ms-btn-sm" id="mits-ms-wl-rule-add"' + (state.stocks.length === 0 ? ' disabled style="opacity:0.45;cursor:not-allowed;"' : '') + '>Add Alert Rule</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
          rulesRowsHtml +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">In-Dashboard Alert History (' + state.history.length + ')</div>' +
              '<div class="mits-ms-card-subtitle">Newest EOD crossings first &middot; Triggered inside dashboard only</div>' +
            '</div>' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-wl-clear-hx-btn"' + (state.history.length === 0 ? ' disabled style="opacity:0.45;cursor:not-allowed;"' : '') + '>Clear Alert History</button>' +
          '</div>' +
          '<div class="mits-ms-card-body" style="padding:0;">' +
            (clearConfirmHtml ? '<div style="padding:12px 14px 0;">' + clearConfirmHtml + '</div>' : '') +
            historyRowsHtml +
          '</div>' +
        '</div>' +
      '</div>';

    var dismissBtn = viewport.querySelector('#mits-ms-wl-dismiss-fb');
    if (dismissBtn) {
      dismissBtn.addEventListener('click', function () {
        uiRuntime.feedback = null;
        renderPage(viewport, context);
      });
    }

    var askReset = viewport.querySelector('#mits-ms-wl-ask-reset');
    if (askReset) {
      askReset.addEventListener('click', function () {
        uiRuntime.pendingResetCorruptConfirm = true;
        renderPage(viewport, context);
      });
    }
    var cancelReset = viewport.querySelector('#mits-ms-wl-cancel-reset');
    if (cancelReset) {
      cancelReset.addEventListener('click', function () {
        uiRuntime.pendingResetCorruptConfirm = false;
        renderPage(viewport, context);
      });
    }
    var confirmReset = viewport.querySelector('#mits-ms-wl-confirm-reset');
    if (confirmReset) {
      confirmReset.addEventListener('click', function () {
        uiRuntime.pendingResetCorruptConfirm = false;
        var res = resetCorruptedStorage();
        uiRuntime.feedback = res.ok
          ? { tone: 'success', message: 'Watchlist storage has been cleanly reset.' }
          : { tone: 'error', message: res.error };
        syncSidebarBadge();
        renderPage(viewport, context);
      });
    }

    var goLeaders = viewport.querySelector('#mits-ms-wl-go-leaders');
    if (goLeaders) {
      goLeaders.addEventListener('click', function () { onNavigate('leaders'); });
    }

    var addBtn = viewport.querySelector('#mits-ms-wl-add-btn');
    var addInput = viewport.querySelector('#mits-ms-wl-add-input');
    function handleManualAdd() {
      var sym = normalizeSymbol(addInput ? addInput.value : '');
      if (!sym) {
        uiRuntime.feedback = { tone: 'error', message: 'Enter a valid stock symbol to add to Watchlist.' };
        renderPage(viewport, context);
        return;
      }
      var rec = findProfileRecord(bundle, activeProfile, sym) || findProfileRecord(bundle, activeProfile === 'swing' ? 'positional' : 'swing', sym);
      var res = addStock(sym, {
        companyName: rec ? rec.companyName : '',
        eodDate: eodDate
      });
      if (!res.ok) {
        uiRuntime.feedback = { tone: 'error', message: res.error };
      } else if (res.alreadyExists) {
        uiRuntime.feedback = { tone: 'warn', message: sym + ' is already in your Watchlist (duplicate prevented).' };
      } else {
        uiRuntime.selectedRuleSymbol = sym;
        uiRuntime.feedback = { tone: 'success', message: sym + ' added to Watchlist.' };
      }
      syncSidebarBadge();
      renderPage(viewport, context);
    }
    if (addBtn) addBtn.addEventListener('click', handleManualAdd);
    if (addInput) {
      addInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); handleManualAdd(); }
      });
    }

    wireStarButtons(viewport, {
      onWatchlistChanged: function () {
        renderPage(viewport, context);
      }
    });

    viewport.querySelectorAll('[data-wl-deepdive]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        onNavigate('deep-dive', { symbol: btn.getAttribute('data-wl-deepdive') });
      });
    });

    viewport.querySelectorAll('[data-wl-config]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        uiRuntime.selectedRuleSymbol = btn.getAttribute('data-wl-config');
        var symSel = viewport.querySelector('#mits-ms-wl-rule-sym');
        if (symSel) symSel.value = uiRuntime.selectedRuleSymbol;
        var card = viewport.querySelector('#mits-ms-wl-rules-card');
        if (card && typeof card.scrollIntoView === 'function') {
          card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    });

    var addRuleBtn = viewport.querySelector('#mits-ms-wl-rule-add');
    if (addRuleBtn) {
      addRuleBtn.addEventListener('click', function () {
        var symSel = viewport.querySelector('#mits-ms-wl-rule-sym');
        var profSel = viewport.querySelector('#mits-ms-wl-rule-profile');
        var dirSel = viewport.querySelector('#mits-ms-wl-rule-dir');
        var threshInp = viewport.querySelector('#mits-ms-wl-rule-thresh');
        var sym = symSel ? symSel.value : '';
        uiRuntime.selectedRuleSymbol = sym;
        var res = addRule({
          symbol: sym,
          profile: profSel ? profSel.value : activeProfile,
          direction: dirSel ? dirSel.value : 'below',
          threshold: threshInp ? threshInp.value : ''
        }, bundle);
        uiRuntime.feedback = res.ok
          ? { tone: 'success', message: 'Alert rule saved for ' + sym + '. First EOD comparison initializes cleanly without premature alerts.' }
          : { tone: 'error', message: res.error };
        renderPage(viewport, context);
      });
    }

    viewport.querySelectorAll('[data-wl-del-rule]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var res = deleteRule(btn.getAttribute('data-wl-del-rule'));
        uiRuntime.feedback = res.ok
          ? { tone: 'success', message: 'Alert rule deleted.' }
          : { tone: 'error', message: res.error };
        renderPage(viewport, context);
      });
    });

    var clearHxBtn = viewport.querySelector('#mits-ms-wl-clear-hx-btn');
    if (clearHxBtn && state.history.length > 0) {
      clearHxBtn.addEventListener('click', function () {
        uiRuntime.pendingClearHistoryConfirm = true;
        renderPage(viewport, context);
      });
    }
    var confirmClearHx = viewport.querySelector('#mits-ms-wl-confirm-clear-hx');
    if (confirmClearHx) {
      confirmClearHx.addEventListener('click', function () {
        uiRuntime.pendingClearHistoryConfirm = false;
        var res = clearHistory();
        uiRuntime.feedback = res.ok
          ? { tone: 'success', message: 'Alert history cleared. Watchlist stocks and rules were preserved.' }
          : { tone: 'error', message: res.error };
        syncSidebarBadge();
        renderPage(viewport, context);
      });
    }
    var cancelClearHx = viewport.querySelector('#mits-ms-wl-cancel-clear-hx');
    if (cancelClearHx) {
      cancelClearHx.addEventListener('click', function () {
        uiRuntime.pendingClearHistoryConfirm = false;
        renderPage(viewport, context);
      });
    }

    var exportBtn = viewport.querySelector('#mits-ms-wl-export-btn');
    if (exportBtn) {
      exportBtn.addEventListener('click', function () {
        var exp = exportBackup();
        if (!exp.ok) {
          uiRuntime.feedback = { tone: 'error', message: exp.error };
          renderPage(viewport, context);
          return;
        }
        try {
          var blob = new global.Blob([exp.jsonString], { type: 'application/json;charset=utf-8' });
          var url = global.URL.createObjectURL(blob);
          var a = global.document.createElement('a');
          a.href = url;
          a.download = exp.filename;
          global.document.body.appendChild(a);
          a.click();
          global.document.body.removeChild(a);
          global.URL.revokeObjectURL(url);
          uiRuntime.feedback = { tone: 'success', message: 'Exported Watchlist backup (' + exp.filename + ').' };
        } catch (dlErr) {
          uiRuntime.feedback = { tone: 'error', message: 'Browser download failed: ' + (dlErr && dlErr.message ? dlErr.message : 'unsupported') };
        }
        renderPage(viewport, context);
      });
    }

    var importBtn = viewport.querySelector('#mits-ms-wl-import-btn');
    var importFile = viewport.querySelector('#mits-ms-wl-import-file');
    if (importBtn && importFile) {
      importBtn.addEventListener('click', function () {
        importFile.value = '';
        importFile.click();
      });
      importFile.addEventListener('change', function () {
        var file = importFile.files && importFile.files[0];
        if (!file) return;
        var reader = new global.FileReader();
        reader.onload = function () {
          var validated = parseAndValidateBackup(String(reader.result || ''));
          if (!validated.ok) {
            uiRuntime.pendingImport = null;
            uiRuntime.feedback = { tone: 'error', message: 'Import rejected: ' + validated.error + ' Existing Watchlist data preserved.' };
          } else {
            uiRuntime.pendingImport = validated;
            uiRuntime.feedback = null;
          }
          renderPage(viewport, context);
        };
        reader.onerror = function () {
          uiRuntime.pendingImport = null;
          uiRuntime.feedback = { tone: 'error', message: 'Could not read selected backup file. Existing Watchlist data preserved.' };
          renderPage(viewport, context);
        };
        reader.readAsText(file);
      });
    }

    var confirmImport = viewport.querySelector('#mits-ms-wl-confirm-import');
    if (confirmImport && uiRuntime.pendingImport) {
      confirmImport.addEventListener('click', function () {
        var pending = uiRuntime.pendingImport;
        uiRuntime.pendingImport = null;
        var res = importBackupState(pending.normalizedState);
        uiRuntime.feedback = res.ok
          ? { tone: 'success', message: 'Imported ' + pending.summary.stockCount + ' stock(s) and ' + pending.summary.ruleCount + ' rule(s).' }
          : { tone: 'error', message: res.error };
        syncSidebarBadge();
        renderPage(viewport, context);
      });
    }

    var cancelImport = viewport.querySelector('#mits-ms-wl-cancel-import');
    if (cancelImport) {
      cancelImport.addEventListener('click', function () {
        uiRuntime.pendingImport = null;
        uiRuntime.feedback = { tone: 'warn', message: 'Import cancelled. Existing Watchlist data was preserved.' };
        renderPage(viewport, context);
      });
    }
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    SCHEMA_VERSION: SCHEMA_VERSION,
    BACKUP_APP_ID: BACKUP_APP_ID,
    loadState: loadState,
    saveState: saveState,
    hasStock: hasStock,
    addStock: addStock,
    removeStock: removeStock,
    toggleStock: toggleStock,
    addRule: addRule,
    deleteRule: deleteRule,
    evaluateEod: evaluateEod,
    clearHistory: clearHistory,
    exportBackup: exportBackup,
    parseAndValidateBackup: parseAndValidateBackup,
    importBackupState: importBackupState,
    resetCorruptedStorage: resetCorruptedStorage,
    starButtonHtml: starButtonHtml,
    syncSidebarBadge: syncSidebarBadge,
    syncStarButtonsInDom: syncStarButtonsInDom,
    wireStarButtons: wireStarButtons,
    renderPage: renderPage,
    _resetUiRuntimeForTest: function () {
      uiRuntime.feedback = null;
      uiRuntime.pendingImport = null;
      uiRuntime.pendingClearHistoryConfirm = false;
      uiRuntime.pendingResetCorruptConfirm = false;
      uiRuntime.selectedRuleSymbol = '';
    }
  };

  NS.WatchlistAlerts = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
