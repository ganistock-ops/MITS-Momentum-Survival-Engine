/**
 * MITS 360° - Stock Comparison Intelligence (Phase 1 Additive Module)
 *
 * Strictly Additive & Read-Only:
 * - Consumes existing published rankings + stock_details/<SYMBOL>.json via NS.DataAdapter.
 * - Zero recalculation of Momentum Scores, ranks, eligibility, or lifecycle stages.
 * - Compares 2 to 5 NIFTY 500 EQ stocks side by side across Swing (2–8W) or Positional (3–12M).
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var MIN_STOCKS = 2;
  var MAX_STOCKS = 5;

  var cmpState = {
    selectedSymbols: [],
    replaceTarget: null,
    profile: 'swing',
    notice: '',
    isLoading: false,
    comparedProfile: 'swing',
    comparedRecords: []
  };

  function getUniverseIndex(dataBundle) {
    var map = {};
    if (!dataBundle) return [];
    var sw = (dataBundle.swingRankings && dataBundle.swingRankings.records) || [];
    var po = (dataBundle.positionalRankings && dataBundle.positionalRankings.records) || [];
    sw.forEach(function (r) { map[r.symbol] = { swing: r, positional: null }; });
    po.forEach(function (r) {
      if (!map[r.symbol]) map[r.symbol] = { swing: null, positional: r };
      else map[r.symbol].positional = r;
    });
    return Object.keys(map).sort().map(function (sym) {
      var ref = map[sym].swing || map[sym].positional;
      return {
        symbol: sym,
        companyName: ref.companyName || sym,
        sector: ref.sector || 'Unavailable',
        swing: map[sym].swing,
        positional: map[sym].positional
      };
    });
  }

  function findUniverseEntry(universe, sym) {
    for (var i = 0; i < universe.length; i++) {
      if (universe[i].symbol === sym) return universe[i];
    }
    return null;
  }

  function buildNormalizedStockRecord(sym, detailRes, univEntry, profile) {
    var d = detailRes && detailRes.ok ? detailRes.data : null;
    var profRec = null;
    if (d && d.profiles && d.profiles[profile]) {
      profRec = d.profiles[profile];
    } else if (univEntry) {
      profRec = univEntry[profile] || univEntry.swing || univEntry.positional;
    }

    var sb = (d && d.scoreBreakdown) || {};
    var ma = (d && d.movingAverages) || {};
    var surv = (d && d.survivalMetrics) || {};
    var vol = (d && d.volumeAnalysis) || {};
    var risk = (d && d.riskMetrics) || {};
    var meta = (d && d.meta) || {};

    function getModuleScore(key) {
      return sb[key] && sb[key].score !== undefined && sb[key].score !== null ? Number(sb[key].score) : null;
    }

    return {
      symbol: sym,
      companyName: (d && d.companyName) || (profRec && profRec.companyName) || sym,
      sector: (d && d.sector) || (profRec && profRec.sector) || 'Unavailable',
      cmp: (d && d.cmp !== undefined && d.cmp !== null) ? Number(d.cmp) : (profRec && profRec.cmp !== undefined && profRec.cmp !== null ? Number(profRec.cmp) : null),
      eodDate: meta.eodDate || null,
      rank: profRec && profRec.rank !== undefined && profRec.rank !== null ? Number(profRec.rank) : null,
      classification: (profRec && profRec.classification) || null,
      eligibilityStatus: (profRec && profRec.eligibilityStatus) || null,
      momentumScore: profRec && profRec.momentumScore !== undefined && profRec.momentumScore !== null ? Number(profRec.momentumScore) : null,
      relativeStrength: profRec && profRec.relativeStrength !== undefined && profRec.relativeStrength !== null ? Number(profRec.relativeStrength) : null,
      returns: (profRec && profRec.returns) || null,
      scores: {
        multiTimeframe: getModuleScore('multiTimeframeMomentum'),
        relativeStrengthModule: getModuleScore('relativeStrength'),
        trendPersistence: getModuleScore('trendPersistence'),
        survivalResilience: getModuleScore('survivalResilience'),
        volumeConfirmation: getModuleScore('volumeConfirmation'),
        riskStability: getModuleScore('riskStability')
      },
      subMetrics: {
        daysAbove50DmaPct: ma.daysAbove50DmaPct != null ? Number(ma.daysAbove50DmaPct) : null,
        maxDrawdownPct: surv.maxDrawdownPct != null ? Number(surv.maxDrawdownPct) : null,
        relativeVolume: vol.relativeVolume != null ? Number(vol.relativeVolume) : null,
        atrPct: risk.atrPct != null ? Number(risk.atrPct) : null,
        histVolPct: risk.historicalVolPct != null ? Number(risk.historicalVolPct) : null
      },
      detailLoaded: Boolean(d)
    };
  }

  function findWinnerOrTie(records, extractor, mode) {
    var scored = [];
    records.forEach(function (rec) {
      var val = extractor(rec);
      if (val !== null && val !== undefined && !isNaN(Number(val))) {
        scored.push({ symbol: rec.symbol, value: Number(val) });
      }
    });
    if (!scored.length) {
      return { status: 'UNAVAILABLE', symbols: [], value: null };
    }
    var bestVal = scored[0].value;
    for (var i = 1; i < scored.length; i++) {
      if (mode === 'min' ? scored[i].value < bestVal : scored[i].value > bestVal) {
        bestVal = scored[i].value;
      }
    }
    var eps = 1e-6;
    var winners = scored.filter(function (x) { return Math.abs(x.value - bestVal) <= eps; }).map(function (x) { return x.symbol; });
    return {
      status: winners.length > 1 ? 'TIE' : 'WINNER',
      symbols: winners,
      value: bestVal
    };
  }

  function renderWinnerText(res, suffix, decimals) {
    var UI = NS.UI;
    if (!res || res.status === 'UNAVAILABLE') {
      return { title: '<span class="mits-ms-muted">Unavailable</span>', detail: 'Published metric missing across selected stocks.' };
    }
    var d = decimals === undefined ? 1 : decimals;
    var formattedVal = res.value.toFixed(d) + (suffix || '');
    if (res.status === 'TIE') {
      return {
        title: '<span class="mits-ms-badge mits-ms-badge-emerging" style="margin-right:6px;">TIE</span>' + UI.escapeHtml(res.symbols.join(', ')),
        detail: 'Equal published value at ' + formattedVal + '.'
      };
    }
    return {
      title: UI.escapeHtml(res.symbols[0]),
      detail: 'Highest / strongest at ' + formattedVal + '.'
    };
  }

  function addOrReplaceSymbol(sym, universe) {
    sym = String(sym || '').trim().toUpperCase();
    if (!sym) return;
    if (!findUniverseEntry(universe, sym)) {
      cmpState.notice = 'Symbol "' + sym + '" is not in the active NIFTY 500 EQ universe.';
      return;
    }

    if (cmpState.replaceTarget) {
      var target = cmpState.replaceTarget;
      cmpState.replaceTarget = null;
      if (sym === target) {
        cmpState.notice = sym + ' is already in that slot.';
        return;
      }
      if (cmpState.selectedSymbols.indexOf(sym) !== -1) {
        cmpState.notice = sym + ' is already selected. Duplicate stocks are not permitted.';
        return;
      }
      cmpState.selectedSymbols = cmpState.selectedSymbols.map(function (s) { return s === target ? sym : s; });
      cmpState.notice = 'Replaced ' + target + ' with ' + sym + '. Click Compare to refresh.';
      return;
    }

    if (cmpState.selectedSymbols.indexOf(sym) !== -1) {
      cmpState.notice = sym + ' is already added. Select distinct NIFTY 500 stocks.';
      return;
    }
    if (cmpState.selectedSymbols.length >= MAX_STOCKS) {
      cmpState.notice = 'Maximum of ' + MAX_STOCKS + ' stocks allowed. Remove or replace one stock first.';
      return;
    }
    cmpState.selectedSymbols.push(sym);
    cmpState.notice = '';
  }

  function runComparison(ctx, dataBundle) {
    if (cmpState.selectedSymbols.length < MIN_STOCKS) {
      cmpState.notice = 'Select at least ' + MIN_STOCKS + ' NIFTY 500 stocks (up to ' + MAX_STOCKS + ') before comparing.';
      renderPage(ctx.viewport, dataBundle, ctx.callbacks);
      return;
    }
    if (cmpState.selectedSymbols.length > MAX_STOCKS) {
      cmpState.notice = 'A maximum of ' + MAX_STOCKS + ' stocks can be compared at once.';
      renderPage(ctx.viewport, dataBundle, ctx.callbacks);
      return;
    }

    cmpState.isLoading = true;
    cmpState.notice = '';
    var symsToLoad = cmpState.selectedSymbols.slice();
    var targetProfile = cmpState.profile;
    var universe = getUniverseIndex(dataBundle);
    var eodFallbackDate = dataBundle.overview && dataBundle.overview.meta ? dataBundle.overview.meta.eodDate : null;

    renderPage(ctx.viewport, dataBundle, ctx.callbacks);

    Promise.all(symsToLoad.map(function (sym) {
      return NS.DataAdapter.loadStockDetail(sym).then(function (res) {
        var norm = buildNormalizedStockRecord(sym, res, findUniverseEntry(universe, sym), targetProfile);
        if (!norm.eodDate) norm.eodDate = eodFallbackDate;
        return norm;
      });
    })).then(function (records) {
      cmpState.isLoading = false;
      cmpState.comparedProfile = targetProfile;
      cmpState.comparedRecords = records;
      renderPage(ctx.viewport, dataBundle, ctx.callbacks);
    });
  }

  function renderComparisonTableHtml(records) {
    var UI = NS.UI;

    function fmtScoreCell(val) {
      return UI.scoreCellHtml(val);
    }

    var headersHtml = records.map(function (r) {
      return (
        '<th>' +
          '<div class="mits-ms-cmp-stock-head">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
              '<button type="button" class="mits-ms-cmp-open-dd" data-symbol="' + UI.escapeHtml(r.symbol) + '" title="Open Stock Deep Dive">' + UI.escapeHtml(r.symbol) + '</button>' +
              (r.rank != null ? '<span class="mits-ms-num mits-ms-muted" style="font-size:11.5px;">#' + r.rank + '</span>' : '') +
            '</div>' +
            '<div class="mits-ms-muted" style="font-size:11px;line-height:1.3;">' + UI.escapeHtml(r.companyName) + '</div>' +
            '<div style="font-size:10.5px;color:var(--mits-text-faint);">' + UI.escapeHtml(r.sector) + '</div>' +
          '</div>' +
        '</th>'
      );
    }).join('');

    var rows = [
      {
        label: 'Momentum Score',
        sub: cmpState.comparedProfile === 'positional' ? 'Positional (3–12M) Composite' : 'Swing (2–8W) Composite',
        render: function (r) {
          return fmtScoreCell(r.momentumScore) +
            (r.classification ? '<div style="margin-top:5px;">' + UI.classificationBadge(r.classification) + '</div>' : '');
        }
      },
      {
        label: 'Relative Strength',
        sub: 'RS Factor Score & Profile RS vs NIFTY 500',
        render: function (r) {
          var mod = fmtScoreCell(r.scores.relativeStrengthModule);
          var rsTxt = r.relativeStrength != null ? ('RS Index: <span class="mits-ms-num">' + r.relativeStrength.toFixed(1) + '</span>') : 'RS Index: Unavailable';
          return mod + '<div class="mits-ms-muted" style="font-size:11px;margin-top:4px;">' + rsTxt + '</div>';
        }
      },
      {
        label: 'Multi-Timeframe Momentum',
        sub: '1M / 3M / 6M / 9M / 12M Factor Score',
        render: function (r) {
          var mod = fmtScoreCell(r.scores.multiTimeframe);
          var retTxt = (r.returns && r.returns['1M'] != null && r.returns['3M'] != null)
            ? ('1M ' + UI.fmtSignedPct(r.returns['1M'], 1) + ' &middot; 3M ' + UI.fmtSignedPct(r.returns['3M'], 1))
            : '<span class="mits-ms-muted">Horizons unavailable</span>';
          return mod + '<div style="font-size:11px;margin-top:4px;">' + retTxt + '</div>';
        }
      },
      {
        label: 'Trend Persistence',
        sub: 'MA Alignment & % Days > 50 DMA',
        render: function (r) {
          var mod = fmtScoreCell(r.scores.trendPersistence);
          var d50 = r.subMetrics.daysAbove50DmaPct != null ? ('<span class="mits-ms-num">' + r.subMetrics.daysAbove50DmaPct.toFixed(1) + '%</span> days &gt; 50 DMA') : '50 DMA days unavailable';
          return mod + '<div class="mits-ms-muted" style="font-size:11px;margin-top:4px;">' + d50 + '</div>';
        }
      },
      {
        label: 'Survival & Resilience',
        sub: 'Drawdown Resilience & Recovery Score',
        render: function (r) {
          var mod = fmtScoreCell(r.scores.survivalResilience);
          var dd = r.subMetrics.maxDrawdownPct != null ? ('Max DD: <span class="mits-ms-num mits-ms-neg">' + r.subMetrics.maxDrawdownPct.toFixed(1) + '%</span>') : 'Max DD: Unavailable';
          return mod + '<div class="mits-ms-muted" style="font-size:11px;margin-top:4px;">' + dd + '</div>';
        }
      },
      {
        label: 'Volume Confirmation',
        sub: 'Relative Volume & Accumulation Score',
        render: function (r) {
          var mod = fmtScoreCell(r.scores.volumeConfirmation);
          var rv = r.subMetrics.relativeVolume != null ? ('Rel Vol: <span class="mits-ms-num">' + r.subMetrics.relativeVolume.toFixed(2) + 'x</span>') : 'Rel Vol: Unavailable';
          return mod + '<div class="mits-ms-muted" style="font-size:11px;margin-top:4px;">' + rv + '</div>';
        }
      },
      {
        label: 'Risk & Stability',
        sub: 'Volatility Stability Score & ATR %',
        render: function (r) {
          var mod = fmtScoreCell(r.scores.riskStability);
          var atr = r.subMetrics.atrPct != null ? ('ATR%: <span class="mits-ms-num">' + r.subMetrics.atrPct.toFixed(2) + '%</span>') : 'ATR%: Unavailable';
          return mod + '<div class="mits-ms-muted" style="font-size:11px;margin-top:4px;">' + atr + '</div>';
        }
      },
      {
        label: 'Current Price / EOD Date',
        sub: 'Published NSE EOD Closing Price',
        render: function (r) {
          var px = r.cmp != null ? '<strong class="mits-ms-num" style="font-size:14px;">' + UI.fmtCurrency(r.cmp) + '</strong>' : '<span class="mits-ms-muted">Unavailable</span>';
          var dt = r.eodDate ? UI.escapeHtml(r.eodDate) : 'Unavailable';
          return px + '<div class="mits-ms-muted mits-ms-num" style="font-size:11px;margin-top:4px;">EOD: ' + dt + '</div>';
        }
      }
    ];

    var bodyHtml = rows.map(function (row) {
      return (
        '<tr>' +
          '<td class="mits-ms-cmp-td-metric">' +
            '<div style="font-weight:700;color:var(--mits-text-primary);">' + UI.escapeHtml(row.label) + '</div>' +
            '<div class="mits-ms-muted" style="font-size:11px;margin-top:2px;">' + UI.escapeHtml(row.sub) + '</div>' +
          '</td>' +
          records.map(function (r) {
            return '<td>' + row.render(r) + '</td>';
          }).join('') +
        '</tr>'
      );
    }).join('');

    return (
      '<div class="mits-ms-cmp-table-wrap">' +
        '<table class="mits-ms-cmp-table">' +
          '<thead><tr><th class="mits-ms-cmp-th-metric">Comparison Metric</th>' + headersHtml + '</tr></thead>' +
          '<tbody>' + bodyHtml + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderComparisonSummaryHtml(records) {
    var UI = NS.UI;

    var wMtm = findWinnerOrTie(records, function (r) { return r.momentumScore; }, 'max');
    var wRs = findWinnerOrTie(records, function (r) { return r.relativeStrength; }, 'max');
    var wTrend = findWinnerOrTie(records, function (r) { return r.scores.trendPersistence; }, 'max');
    var wSurv = findWinnerOrTie(records, function (r) { return r.scores.survivalResilience; }, 'max');
    // Lower measured risk: prefer lowest ATR% where available, otherwise highest Risk & Stability score
    var wRiskAtr = findWinnerOrTie(records, function (r) { return r.subMetrics.atrPct; }, 'min');
    var riskCard;
    if (wRiskAtr.status !== 'UNAVAILABLE') {
      riskCard = wRiskAtr.status === 'TIE'
        ? {
            title: '<span class="mits-ms-badge mits-ms-badge-emerging" style="margin-right:6px;">TIE</span>' + UI.escapeHtml(wRiskAtr.symbols.join(', ')),
            detail: 'Equal lowest measured volatility (ATR% = ' + wRiskAtr.value.toFixed(2) + '%).'
          }
        : {
            title: UI.escapeHtml(wRiskAtr.symbols[0]),
            detail: 'Lowest measured daily volatility (ATR% = ' + wRiskAtr.value.toFixed(2) + '%).'
          };
    } else {
      var wRiskMod = findWinnerOrTie(records, function (r) { return r.scores.riskStability; }, 'max');
      riskCard = renderWinnerText(wRiskMod, ' / 100', 1);
    }

    var cards = [
      { label: 'Highest Existing Momentum Score', res: renderWinnerText(wMtm, ' / 100', 1) },
      { label: 'Stronger Relative Strength (' + (cmpState.comparedProfile === 'positional' ? 'Positional' : 'Swing') + ')', res: renderWinnerText(wRs, ' RS', 1) },
      { label: 'Better Trend Persistence', res: renderWinnerText(wTrend, ' / 100', 1) },
      { label: 'Stronger Survival & Resilience', res: renderWinnerText(wSurv, ' / 100', 1) },
      { label: 'Lower Measured Risk (ATR%)', res: riskCard }
    ];

    return (
      '<div class="mits-ms-cmp-summary-grid">' +
        cards.map(function (c) {
          return (
            '<div class="mits-ms-cmp-summary-item">' +
              '<div class="mits-ms-cmp-summary-label">' + UI.escapeHtml(c.label) + '</div>' +
              '<div class="mits-ms-cmp-summary-winner">' + c.res.title + '</div>' +
              '<div class="mits-ms-cmp-summary-detail">' + UI.escapeHtml(c.res.detail) + '</div>' +
            '</div>'
          );
        }).join('') +
      '</div>'
    );
  }

  function renderPage(viewport, dataBundle, callbacks) {
    if (!viewport || !dataBundle) return;
    var UI = NS.UI;
    var universe = getUniverseIndex(dataBundle);
    var eodDate = (dataBundle.overview && dataBundle.overview.meta && dataBundle.overview.meta.eodDate) || 'EOD';

    var chipsHtml = cmpState.selectedSymbols.length
      ? cmpState.selectedSymbols.map(function (sym) {
          var isReplacing = cmpState.replaceTarget === sym;
          return (
            '<span class="mits-ms-cmp-chip ' + (isReplacing ? 'is-replacing' : '') + '">' +
              '<strong>' + UI.escapeHtml(sym) + '</strong>' +
              '<button type="button" class="mits-ms-cmp-chip-btn mits-ms-cmp-replace" data-symbol="' + UI.escapeHtml(sym) + '" title="Replace this stock">' + (isReplacing ? 'Selecting...' : 'Replace') + '</button>' +
              '<button type="button" class="mits-ms-cmp-chip-btn is-remove mits-ms-cmp-remove" data-symbol="' + UI.escapeHtml(sym) + '" aria-label="Remove ' + UI.escapeHtml(sym) + '" title="Remove stock">&times;</button>' +
            '</span>'
          );
        }).join('')
      : '<span class="mits-ms-muted" style="font-size:12.5px;">No stocks selected yet. Search above to add 2 to 5 NIFTY 500 EQ stocks.</span>';

    var noticeHtml = cmpState.notice
      ? '<div class="mits-ms-cmp-alert">' + UI.escapeHtml(cmpState.notice) + '</div>'
      : '';

    var resultsHtml = '';
    if (cmpState.isLoading) {
      resultsHtml =
        '<div class="mits-ms-card"><div class="mits-ms-card-body" style="padding:28px;text-align:center;color:var(--mits-text-secondary);">Loading published NSE EOD comparison metrics...</div></div>';
    } else if (cmpState.comparedRecords && cmpState.comparedRecords.length >= MIN_STOCKS) {
      resultsHtml =
        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">Side-by-Side EOD Metric Comparison</div>' +
              '<div class="mits-ms-card-subtitle">Profile: <strong>' + (cmpState.comparedProfile === 'positional' ? 'Positional (3–12 Months)' : 'Swing (2–8 Weeks)') + '</strong> &middot; Published NSE EOD ' + UI.escapeHtml(eodDate) + '</div>' +
            '</div>' +
            '<span class="mits-ms-badge mits-ms-badge-elite">' + cmpState.comparedRecords.length + ' Stocks Compared</span>' +
          '</div>' +
          '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:14px;">' +
            renderComparisonTableHtml(cmpState.comparedRecords) +
            '<div class="mits-ms-muted" style="font-size:11.5px;">Note: Composite Momentum Score, Rank, and Profile RS reflect the chosen comparison profile (' + (cmpState.comparedProfile === 'positional' ? 'Positional' : 'Swing') + '); the six factor module scores (0–100) display published V1.0 factor telemetry. Click any symbol header to open its Stock Deep Dive.</div>' +
          '</div>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">Factual Comparison Summary</div>' +
              '<div class="mits-ms-card-subtitle">Computed directly from existing published EOD scores — ties explicitly shown</div>' +
            '</div>' +
          '</div>' +
          '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:12px;">' +
            renderComparisonSummaryHtml(cmpState.comparedRecords) +
            '<div class="mits-ms-muted" style="font-size:11.5px;border-top:1px solid var(--mits-border-subtle);padding-top:10px;">Informational NSE EOD comparison only — not a Buy/Sell recommendation or guarantee of future returns.</div>' +
          '</div>' +
        '</div>';
    } else {
      resultsHtml =
        '<div class="mits-ms-card"><div class="mits-ms-card-body">' +
          UI.emptyStateHtml('Select 2 to 5 NIFTY 500 Stocks to Compare', 'Use the search bar above to select between 2 and 5 unique NIFTY 500 EQ stocks, pick Swing or Positional mode, and click Compare.') +
        '</div></div>';
    }

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-cmp-topbar">' +
          '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-cmp-back-btn">&larr; Return to Overview Dashboard</button>' +
          '<span class="mits-ms-badge mits-ms-badge-elite">NSE EOD ' + UI.escapeHtml(eodDate) + ' &middot; READ-ONLY COMPARISON</span>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">Stock Comparison Intelligence</div>' +
              '<div class="mits-ms-card-subtitle">Compare 2 to 5 NIFTY 500 EQ stocks side by side using published V1.0 Momentum data</div>' +
            '</div>' +
            '<div class="mits-ms-segmented" role="group" aria-label="Comparison Profile Mode">' +
              '<button type="button" class="mits-ms-seg-btn mits-ms-cmp-prof-btn ' + (cmpState.profile === 'swing' ? 'is-active' : '') + '" data-profile="swing">Swing (2–8W)</button>' +
              '<button type="button" class="mits-ms-seg-btn mits-ms-cmp-prof-btn ' + (cmpState.profile === 'positional' ? 'is-active' : '') + '" data-profile="positional">Positional (3–12M)</button>' +
            '</div>' +
          '</div>' +
          '<div class="mits-ms-card-body mits-ms-cmp-controls">' +
            '<div class="mits-ms-cmp-picker-row">' +
              '<div class="mits-ms-cmp-search-box" id="mits-ms-cmp-search-wrap">' +
                '<svg class="mits-ms-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
                '<input id="mits-ms-cmp-search-input" type="search" class="mits-ms-input" placeholder="' + (cmpState.replaceTarget ? 'Search replacement for ' + UI.escapeHtml(cmpState.replaceTarget) + '...' : 'Search NIFTY 500 symbol...') + '" autocomplete="off" />' +
                '<div id="mits-ms-cmp-search-drop" class="mits-ms-search-dropdown" style="display:none;"></div>' +
              '</div>' +
              '<button type="button" class="mits-ms-btn mits-ms-btn-primary" id="mits-ms-cmp-run-btn"' + (cmpState.isLoading ? ' disabled' : '') + '>Compare (' + cmpState.selectedSymbols.length + '/' + MAX_STOCKS + ')</button>' +
              (cmpState.selectedSymbols.length ? '<button type="button" class="mits-ms-btn" id="mits-ms-cmp-clear-btn">Clear</button>' : '') +
            '</div>' +
            '<div class="mits-ms-cmp-chips">' + chipsHtml + '</div>' +
            noticeHtml +
          '</div>' +
        '</div>' +

        resultsHtml +
      '</div>';

    var ctx = { viewport: viewport, callbacks: callbacks };

    viewport.querySelector('#mits-ms-cmp-back-btn').addEventListener('click', function () {
      if (callbacks && callbacks.onNavigate) callbacks.onNavigate('overview');
    });

    viewport.querySelectorAll('.mits-ms-cmp-prof-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var nextProf = btn.getAttribute('data-profile');
        cmpState.profile = nextProf;
        if (cmpState.comparedRecords && cmpState.comparedRecords.length >= MIN_STOCKS && cmpState.selectedSymbols.length >= MIN_STOCKS) {
          runComparison(ctx, dataBundle);
        } else {
          renderPage(viewport, dataBundle, callbacks);
        }
      });
    });

    viewport.querySelector('#mits-ms-cmp-run-btn').addEventListener('click', function () {
      runComparison(ctx, dataBundle);
    });

    var clearBtn = viewport.querySelector('#mits-ms-cmp-clear-btn');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        cmpState.selectedSymbols = [];
        cmpState.replaceTarget = null;
        cmpState.comparedRecords = [];
        cmpState.notice = '';
        renderPage(viewport, dataBundle, callbacks);
      });
    }

    viewport.querySelectorAll('.mits-ms-cmp-remove').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var sym = btn.getAttribute('data-symbol');
        cmpState.selectedSymbols = cmpState.selectedSymbols.filter(function (s) { return s !== sym; });
        if (cmpState.replaceTarget === sym) cmpState.replaceTarget = null;
        if (cmpState.comparedRecords.length) {
          cmpState.comparedRecords = cmpState.comparedRecords.filter(function (r) { return r.symbol !== sym; });
        }
        cmpState.notice = '';
        renderPage(viewport, dataBundle, callbacks);
      });
    });

    viewport.querySelectorAll('.mits-ms-cmp-replace').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var sym = btn.getAttribute('data-symbol');
        cmpState.replaceTarget = (cmpState.replaceTarget === sym) ? null : sym;
        cmpState.notice = cmpState.replaceTarget ? ('Select a replacement stock from search for ' + sym + '.') : '';
        renderPage(viewport, dataBundle, callbacks);
        var inp = viewport.querySelector('#mits-ms-cmp-search-input');
        if (inp && cmpState.replaceTarget) inp.focus();
      });
    });

    viewport.querySelectorAll('.mits-ms-cmp-open-dd').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (callbacks && callbacks.onNavigate) {
          callbacks.onNavigate('deep-dive', { symbol: btn.getAttribute('data-symbol') });
        }
      });
    });

    var sInput = viewport.querySelector('#mits-ms-cmp-search-input');
    var sDrop = viewport.querySelector('#mits-ms-cmp-search-drop');
    if (sInput && sDrop) {
      sInput.addEventListener('input', function () {
        var q = sInput.value.trim().toLowerCase();
        if (!q) {
          sDrop.style.display = 'none';
          return;
        }
        var matches = universe.filter(function (u) {
          return u.symbol.toLowerCase().indexOf(q) !== -1 || u.companyName.toLowerCase().indexOf(q) !== -1;
        }).slice(0, 8);

        if (!matches.length) {
          sDrop.innerHTML = '<div style="padding:10px 12px;font-size:12px;color:var(--mits-text-muted);">No matching NIFTY 500 stock found.</div>';
        } else {
          sDrop.innerHTML = matches.map(function (m) {
            var already = cmpState.selectedSymbols.indexOf(m.symbol) !== -1;
            var pObj = m[cmpState.profile] || m.swing || m.positional;
            var sc = pObj && pObj.momentumScore != null ? Number(pObj.momentumScore).toFixed(1) : '—';
            return (
              '<button type="button" class="mits-ms-search-option mits-ms-cmp-opt" data-symbol="' + UI.escapeHtml(m.symbol) + '"' + (already ? ' style="opacity:0.55;"' : '') + '>' +
                '<span><strong>' + UI.escapeHtml(m.symbol) + '</strong> <span class="mits-ms-muted" style="font-size:11.5px;">' + UI.escapeHtml(m.companyName) + '</span></span>' +
                '<span class="mits-ms-num" style="font-size:11.5px;color:' + (already ? 'var(--mits-text-muted)' : 'var(--mits-emerald)') + ';">' + (already ? 'Selected' : sc) + '</span>' +
              '</button>'
            );
          }).join('');

          sDrop.querySelectorAll('.mits-ms-cmp-opt').forEach(function (opt) {
            opt.addEventListener('click', function () {
              sDrop.style.display = 'none';
              addOrReplaceSymbol(opt.getAttribute('data-symbol'), universe);
              renderPage(viewport, dataBundle, callbacks);
            });
          });
        }
        sDrop.style.display = 'block';
      });
    }
  }

  NS.StockComparison = {
    renderPage: renderPage,
    _getState: function () { return cmpState; },
    _findWinnerOrTie: findWinnerOrTie
  };
})(window);
