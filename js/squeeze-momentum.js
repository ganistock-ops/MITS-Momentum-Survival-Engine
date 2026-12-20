/**
 * MITS 360° - Squeeze Momentum Scanner Module
 * Independent Bollinger Bands (20, 1.0) Daily EOD Upper-Band Breakout Scanner.
 *
 * Strictly Read-Only Layer:
 * - Lazy-loads published `squeeze_momentum.json` via DataAdapter without changing startup payloads.
 * - Uses validated Wilder EOD RSI14 and NIFTY 500 sector classifications without recalculation.
 * - Clicking any stock opens the existing Stock Deep Dive view.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var sqState = {
    search: '',
    sector: 'ALL',
    breakoutType: 'ALL', // 'ALL' | 'FIRST_BULLISH'
    rsiLevel: 'ANY', // 'ANY' | 'BELOW_70' | 'CUSTOM'
    rsiMin: '',
    rsiMax: '',
    sortKey: 'distAboveUpperPct',
    sortDir: 'desc',
    page: 1,
    pageSize: 15,
    cachedToken: '',
    cachedPayload: null,
    loadError: null,
    isLoading: false
  };

  function validateRsiRange(minRaw, maxRaw) {
    var minStr = String(minRaw === undefined || minRaw === null ? '' : minRaw).trim();
    var maxStr = String(maxRaw === undefined || maxRaw === null ? '' : maxRaw).trim();
    var minVal = null;
    var maxVal = null;

    if (minStr !== '') {
      minVal = Number(minStr);
      if (!isFinite(minVal) || minVal < 0 || minVal > 100) {
        return { valid: false, min: null, max: null, error: 'Minimum RSI must be between 0 and 100.' };
      }
    }
    if (maxStr !== '') {
      maxVal = Number(maxStr);
      if (!isFinite(maxVal) || maxVal < 0 || maxVal > 100) {
        return { valid: false, min: null, max: null, error: 'Maximum RSI must be between 0 and 100.' };
      }
    }
    if (minVal !== null && maxVal !== null && minVal > maxVal) {
      return { valid: false, min: minVal, max: maxVal, error: 'Minimum RSI cannot exceed Maximum RSI.' };
    }
    return { valid: true, min: minVal, max: maxVal, error: '' };
  }

  function isValidRsi(val) {
    return typeof val === 'number' && isFinite(val) && val >= 0 && val <= 100;
  }

  function filterRecords(records, state) {
    var st = state || sqState;
    var q = String(st.search || '').trim().toLowerCase();
    var sec = st.sector || 'ALL';
    var rsiMode = st.rsiLevel || 'ANY';
    var rsiCheck = { valid: true, min: null, max: null, error: '' };

    if (rsiMode === 'CUSTOM') {
      rsiCheck = validateRsiRange(st.rsiMin, st.rsiMax);
      if (!rsiCheck.valid) {
        return { valid: false, error: rsiCheck.error, rows: [] };
      }
    }

    var out = (records || []).filter(function (r) {
      if (q) {
        var sym = String(r.symbol || '').toLowerCase();
        var comp = String(r.companyName || '').toLowerCase();
        if (sym.indexOf(q) === -1 && comp.indexOf(q) === -1) return false;
      }
      if (sec !== 'ALL' && r.sector !== sec) return false;
      if ((st.breakoutType || 'ALL') === 'FIRST_BULLISH' && r.isFirstBullishBreakout !== true) return false;
      if (rsiMode !== 'ANY') {
        if (!isValidRsi(r.rsi14)) return false;
        if (rsiMode === 'BELOW_70' && !(r.rsi14 < 70)) return false;
        if (rsiMode === 'CUSTOM') {
          if (rsiCheck.min !== null && r.rsi14 < rsiCheck.min) return false;
          if (rsiCheck.max !== null && r.rsi14 > rsiCheck.max) return false;
        }
      }
      return true;
    });

    return { valid: true, error: '', rows: out };
  }

  function sortRecords(records, key, dir) {
    var factor = dir === 'asc' ? 1 : -1;
    var k = key || 'distAboveUpperPct';
    return (records || []).slice().sort(function (a, b) {
      var av = a[k];
      var bv = b[k];
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') {
        if (av !== bv) return (av < bv ? -1 : 1) * factor;
      } else {
        var sa = String(av).toLowerCase();
        var sb = String(bv).toLowerCase();
        if (sa !== sb) return (sa < sb ? -1 : 1) * factor;
      }
      return String(a.symbol || '').localeCompare(String(b.symbol || ''));
    });
  }

  function getAvailableSectors(payload, records) {
    var map = {};
    if (payload && Array.isArray(payload.availableSectors)) {
      payload.availableSectors.forEach(function (s) { if (s) map[s] = true; });
    }
    (records || []).forEach(function (r) { if (r.sector) map[r.sector] = true; });
    return Object.keys(map).sort();
  }

  function renderView(viewport, context) {
    var UI = NS.UI;
    var payload = sqState.cachedPayload;
    var meta = (payload && payload.meta) || (context.dataBundle && context.dataBundle.overview && context.dataBundle.overview.meta) || {};
    var eodDate = meta.eodDate || '-';

    if (sqState.isLoading && !payload) {
      viewport.innerHTML =
        '<div class="mits-ms-card"><div class="mits-ms-card-body" style="padding:36px;text-align:center;color:var(--mits-text-secondary);">' +
          'Loading Squeeze Momentum Scanner (Bollinger Bands 20, 1.0) EOD feed...' +
        '</div></div>';
      return;
    }

    if (sqState.loadError) {
      viewport.innerHTML =
        '<div class="mits-ms-unavailable-panel">' +
          '<div style="font-size:17px;font-weight:700;color:#fca5a5;">Latest Squeeze Momentum EOD data unavailable.</div>' +
          '<div style="font-size:13px;color:var(--mits-text-secondary);">' + UI.escapeHtml(sqState.loadError) + '</div>' +
          '<div><button type="button" class="mits-ms-btn mits-ms-btn-primary" id="mits-ms-sqm-retry">Retry</button></div>' +
        '</div>';
      var retryBtn = viewport.querySelector('#mits-ms-sqm-retry');
      if (retryBtn) {
        retryBtn.addEventListener('click', function () {
          sqState.cachedPayload = null;
          sqState.cachedToken = '';
          sqState.loadError = null;
          renderPage(viewport, context);
        });
      }
      return;
    }

    var allRecords = (payload && Array.isArray(payload.records)) ? payload.records : [];
    var summary = (payload && payload.summary) || {
      universeEvaluated: 0,
      qualifyingCount: allRecords.length,
      insufficientHistoryCount: 0,
      sectorsRepresented: 0
    };
    var sectorBreakdown = (payload && Array.isArray(payload.sectorBreakdown)) ? payload.sectorBreakdown : [];
    var sectorsList = getAvailableSectors(payload, allRecords);

    var filteredRes = filterRecords(allRecords, sqState);
    var sorted = filteredRes.valid ? sortRecords(filteredRes.rows, sqState.sortKey, sqState.sortDir) : [];
    var totalFiltered = sorted.length;
    var totalPages = Math.max(1, Math.ceil(totalFiltered / sqState.pageSize));
    if (sqState.page > totalPages) sqState.page = totalPages;
    if (sqState.page < 1) sqState.page = 1;
    var startIdx = (sqState.page - 1) * sqState.pageSize;
    var pageRows = sorted.slice(startIdx, startIdx + sqState.pageSize);

    var univEval = summary.universeEvaluated || 0;
    var qualCnt = summary.qualifyingCount !== undefined ? summary.qualifyingCount : allRecords.length;
    var qualPct = univEval > 0 ? ((qualCnt / univEval) * 100).toFixed(1) : '0.0';
    var topLeader = allRecords.length ? allRecords[0] : null;

    var cols = [
      { key: 'symbol', label: 'Symbol', align: 'left' },
      { key: 'companyName', label: 'Company Name', align: 'left' },
      { key: 'sector', label: 'Sector', align: 'left' },
      { key: 'close', label: 'Latest EOD Close', align: 'right' },
      { key: 'upperBand', label: 'Upper Bollinger Band (20, 1.0)', align: 'right' },
      { key: 'rsi14', label: 'RSI14', align: 'right' },
      { key: 'distAboveUpperPct', label: 'Distance Above Upper Band (%)', align: 'right' }
    ];

    var sectorChipsHtml = sectorBreakdown.length
      ? '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">Sector Distribution</div>' +
              '<div class="mits-ms-card-subtitle">Qualifying breakout stocks grouped by NIFTY sector (click to filter)</div>' +
            '</div>' +
            '<span class="mits-ms-muted" style="font-size:11.5px;">' + sectorBreakdown.length + ' active sectors</span>' +
          '</div>' +
          '<div class="mits-ms-card-body">' +
            '<div class="mits-ms-sqm-sectors">' +
              '<button type="button" class="mits-ms-sqm-sector-chip ' + (sqState.sector === 'ALL' ? 'is-active' : '') + '" data-sqm-sector-chip="ALL">' +
                '<span>All Sectors</span><span class="mits-ms-sqm-chip-count">' + allRecords.length + '</span>' +
              '</button>' +
              sectorBreakdown.map(function (sb) {
                var act = sqState.sector === sb.sector;
                return '<button type="button" class="mits-ms-sqm-sector-chip ' + (act ? 'is-active' : '') + '" data-sqm-sector-chip="' + UI.escapeHtml(sb.sector) + '">' +
                  '<span>' + UI.escapeHtml(sb.sector) + '</span>' +
                  '<span class="mits-ms-sqm-chip-count">' + sb.count + '</span>' +
                '</button>';
              }).join('') +
            '</div>' +
          '</div>' +
        '</div>'
      : '';

    var tableContentHtml;
    if (allRecords.length === 0) {
      tableContentHtml = UI.emptyStateHtml(
        'No Qualifying Squeeze Breakouts Today',
        'No stocks in the NIFTY 500 EQ universe closed strictly above Upper Bollinger Band (20, 1.0) on ' + UI.escapeHtml(eodDate) + '.',
        ''
      );
    } else if (!filteredRes.valid) {
      tableContentHtml = UI.emptyStateHtml(
        'Invalid Custom RSI Range',
        filteredRes.error,
        '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-sqm-empty-reset">Reset Filters</button>'
      );
    } else if (totalFiltered === 0) {
      tableContentHtml = UI.emptyStateHtml(
        'No Stocks Match Active Filters',
        'Try broadening the Sector or RSI filter, or clearing your symbol search.',
        '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-sqm-empty-reset">Reset Filters</button>'
      );
    } else {
      var theadHtml = '<th style="width:40px;text-align:center;" title="Watchlist">&#9733;</th>' + cols.map(function (c) {
        var isSorted = sqState.sortKey === c.key;
        var arrow = isSorted ? (sqState.sortDir === 'asc' ? ' &#9650;' : ' &#9660;') : '';
        return '<th class="is-sortable ' + (isSorted ? 'is-sorted ' : '') + (c.align === 'right' ? 'mits-ms-th-right' : '') + '" data-sqm-sort="' + c.key + '">' +
          UI.escapeHtml(c.label) + arrow +
        '</th>';
      }).join('');

      var tbodyHtml = pageRows.map(function (r) {
        var starHtml = NS.WatchlistAlerts
          ? NS.WatchlistAlerts.starButtonHtml(r.symbol, { companyName: r.companyName })
          : '';
        var rsiStr = isValidRsi(r.rsi14)
          ? '<span class="mits-ms-num" style="font-weight:600;color:' + (r.rsi14 >= 70 ? '#fbbf24' : 'var(--mits-text-primary)') + ';">' + r.rsi14.toFixed(2) + '</span>'
          : '<span class="mits-ms-muted">&mdash;</span>';
        return '<tr class="is-clickable" data-sqm-symbol="' + UI.escapeHtml(r.symbol) + '">' +
          '<td style="text-align:center;">' + starHtml + '</td>' +
          '<td><button type="button" class="mits-ms-stock-link" data-sqm-symbol="' + UI.escapeHtml(r.symbol) + '"><span class="mits-ms-stock-sym">' + UI.escapeHtml(r.symbol) + '</span></button></td>' +
          '<td style="color:var(--mits-text-secondary);">' + UI.escapeHtml(r.companyName) + '</td>' +
          '<td><span class="mits-ms-muted" style="font-size:12px;">' + UI.escapeHtml(r.sector) + '</span></td>' +
          '<td class="mits-ms-td-right mits-ms-num" style="font-weight:700;">' + UI.fmtCurrency(r.close) + '</td>' +
          '<td class="mits-ms-td-right mits-ms-num">' + UI.fmtCurrency(r.upperBand) + '</td>' +
          '<td class="mits-ms-td-right">' + rsiStr + '</td>' +
          '<td class="mits-ms-td-right"><span class="mits-ms-sqm-dist-badge">+' + Number(r.distAboveUpperPct).toFixed(2) + '%</span></td>' +
        '</tr>';
      }).join('');

      tableContentHtml =
        '<div class="mits-ms-table-wrap">' +
          '<table class="mits-ms-table mits-ms-sqm-table">' +
            '<thead><tr>' + theadHtml + '</tr></thead>' +
            '<tbody>' + tbodyHtml + '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="mits-ms-pagination">' +
          '<div>Showing <strong class="mits-ms-num">' + (startIdx + 1) + '&ndash;' + Math.min(totalFiltered, startIdx + pageRows.length) + '</strong> of <strong class="mits-ms-num">' + totalFiltered + '</strong> qualifying stocks</div>' +
          '<div class="mits-ms-page-btns">' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-sqm-prev"' + (sqState.page <= 1 ? ' disabled' : '') + '>Prev</button>' +
            '<span class="mits-ms-num" style="padding:0 6px;color:var(--mits-text-secondary);">Page ' + sqState.page + ' / ' + totalPages + '</span>' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-sqm-next"' + (sqState.page >= totalPages ? ' disabled' : '') + '>Next</button>' +
          '</div>' +
        '</div>';
    }

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-sqm-method">' +
          '<strong>Bollinger Bands (20, 1.0) Methodology (EOD Only):</strong> Basis = SMA(20) on completed NSE EOD closes; Upper Band = SMA(20) + 1.0 &times; StdDev(20, population). ' +
          'Includes strictly stocks where <strong>Completed Daily Close &gt; Upper Band</strong> (touching equal values excluded). Click any stock to open Stock Deep Dive.' +
        '</div>' +

        '<div class="mits-ms-sqm-kpis">' +
          '<div class="mits-ms-sqm-kpi">' +
            '<div class="mits-ms-sqm-kpi-label">Qualifying Breakouts</div>' +
            '<div class="mits-ms-sqm-kpi-val" style="color:var(--mits-emerald);">' + qualCnt + '</div>' +
            '<div class="mits-ms-sqm-kpi-sub">' + qualPct + '% of ' + univEval + ' evaluated stocks</div>' +
          '</div>' +
          '<div class="mits-ms-sqm-kpi">' +
            '<div class="mits-ms-sqm-kpi-label">Completed EOD Date</div>' +
            '<div class="mits-ms-sqm-kpi-val" style="font-size:18px;">' + UI.escapeHtml(eodDate) + '</div>' +
            '<div class="mits-ms-sqm-kpi-sub">NSE Daily UDiFF Close Series</div>' +
          '</div>' +
          '<div class="mits-ms-sqm-kpi">' +
            '<div class="mits-ms-sqm-kpi-label">Sectors Represented</div>' +
            '<div class="mits-ms-sqm-kpi-val">' + (summary.sectorsRepresented || sectorBreakdown.length) + '</div>' +
            '<div class="mits-ms-sqm-kpi-sub">Across ' + sectorsList.length + ' NIFTY sectors</div>' +
          '</div>' +
          '<div class="mits-ms-sqm-kpi">' +
            '<div class="mits-ms-sqm-kpi-label">Widest Breakout Spread</div>' +
            '<div class="mits-ms-sqm-kpi-val" style="font-size:18px;">' + (topLeader ? UI.escapeHtml(topLeader.symbol) + ' <span style="color:var(--mits-emerald);">(+' + Number(topLeader.distAboveUpperPct).toFixed(2) + '%)</span>' : '&mdash;') + '</div>' +
            '<div class="mits-ms-sqm-kpi-sub">' + (topLeader ? UI.escapeHtml(topLeader.sector) : 'No qualifying stocks') + '</div>' +
          '</div>' +
        '</div>' +

        sectorChipsHtml +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">Squeeze Momentum &mdash; Qualifying Breakouts</div>' +
              '<div class="mits-ms-card-subtitle">Completed Daily Close &gt; Upper Bollinger Band (20, 1.0) &middot; Filter by Sector or RSI14</div>' +
            '</div>' +
            '<span class="mits-ms-badge mits-ms-badge-elite">NSE EOD ' + UI.escapeHtml(eodDate) + '</span>' +
          '</div>' +
          '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:12px;">' +
            '<div class="mits-ms-sqm-toolbar">' +
              '<div class="mits-ms-sqm-field" style="flex:1 1 200px;">' +
                '<label class="mits-ms-sqm-field-label" for="mits-ms-sqm-search">Search Symbol / Company</label>' +
                '<input id="mits-ms-sqm-search" type="search" class="mits-ms-input" placeholder="e.g. BLS, SUNPHARMA..." value="' + UI.escapeHtml(sqState.search) + '" />' +
              '</div>' +
              '<div class="mits-ms-sqm-field">' +
                '<label class="mits-ms-sqm-field-label" for="mits-ms-sqm-sector">Sector</label>' +
                '<select id="mits-ms-sqm-sector" class="mits-ms-select">' +
                  '<option value="ALL"' + (sqState.sector === 'ALL' ? ' selected' : '') + '>All Sectors</option>' +
                  sectorsList.map(function (sec) {
                    return '<option value="' + UI.escapeHtml(sec) + '"' + (sqState.sector === sec ? ' selected' : '') + '>' + UI.escapeHtml(sec) + '</option>';
                  }).join('') +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-sqm-field">' +
                '<label class="mits-ms-sqm-field-label" for="mits-ms-sqm-breakout">Breakout Type</label>' +
                '<select id="mits-ms-sqm-breakout" class="mits-ms-select">' +
                  '<option value="ALL"' + ((sqState.breakoutType || 'ALL') === 'ALL' ? ' selected' : '') + '>All Breakouts</option>' +
                  '<option value="FIRST_BULLISH"' + (sqState.breakoutType === 'FIRST_BULLISH' ? ' selected' : '') + '>First Bullish Breakout</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-sqm-field">' +
                '<label class="mits-ms-sqm-field-label" for="mits-ms-sqm-rsi">RSI Level (14)</label>' +
                '<select id="mits-ms-sqm-rsi" class="mits-ms-select">' +
                  '<option value="ANY"' + (sqState.rsiLevel === 'ANY' ? ' selected' : '') + '>Any RSI</option>' +
                  '<option value="BELOW_70"' + (sqState.rsiLevel === 'BELOW_70' ? ' selected' : '') + '>Below 70</option>' +
                  '<option value="CUSTOM"' + (sqState.rsiLevel === 'CUSTOM' ? ' selected' : '') + '>Custom Range</option>' +
                '</select>' +
              '</div>' +
              (sqState.rsiLevel === 'CUSTOM'
                ? '<div class="mits-ms-sqm-field">' +
                    '<span class="mits-ms-sqm-field-label">Custom RSI (0&ndash;100)</span>' +
                    '<div class="mits-ms-sqm-custom-rsi">' +
                      '<input id="mits-ms-sqm-rsi-min" type="number" min="0" max="100" step="0.1" class="mits-ms-input" style="width:86px;" placeholder="Min" value="' + UI.escapeHtml(sqState.rsiMin) + '" />' +
                      '<span class="mits-ms-muted">&ndash;</span>' +
                      '<input id="mits-ms-sqm-rsi-max" type="number" min="0" max="100" step="0.1" class="mits-ms-input" style="width:86px;" placeholder="Max" value="' + UI.escapeHtml(sqState.rsiMax) + '" />' +
                    '</div>' +
                  '</div>'
                : '') +
              '<div class="mits-ms-sqm-field">' +
                '<span class="mits-ms-sqm-field-label" style="visibility:hidden;">Reset</span>' +
                '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-sqm-reset">Reset</button>' +
              '</div>' +
            '</div>' +
            (!filteredRes.valid ? '<div class="mits-ms-sqm-error-msg" role="alert">' + UI.escapeHtml(filteredRes.error) + '</div>' : '') +
            tableContentHtml +
          '</div>' +
        '</div>' +
      '</div>';

    function resetFilters() {
      sqState.search = '';
      sqState.sector = 'ALL';
      sqState.breakoutType = 'ALL';
      sqState.rsiLevel = 'ANY';
      sqState.rsiMin = '';
      sqState.rsiMax = '';
      sqState.page = 1;
      renderView(viewport, context);
    }

    var searchEl = viewport.querySelector('#mits-ms-sqm-search');
    if (searchEl) {
      searchEl.addEventListener('input', function (e) {
        var pos = e.target.selectionStart;
        sqState.search = e.target.value;
        sqState.page = 1;
        renderView(viewport, context);
        var nextSearch = viewport.querySelector('#mits-ms-sqm-search');
        if (nextSearch) {
          nextSearch.focus();
          if (typeof pos === 'number') {
            try { nextSearch.setSelectionRange(pos, pos); } catch (err) { /* ignore */ }
          }
        }
      });
    }

    var sectorEl = viewport.querySelector('#mits-ms-sqm-sector');
    if (sectorEl) {
      sectorEl.addEventListener('change', function (e) {
        sqState.sector = e.target.value || 'ALL';
        sqState.page = 1;
        renderView(viewport, context);
      });
    }

    var breakoutEl = viewport.querySelector('#mits-ms-sqm-breakout');
    if (breakoutEl) {
      breakoutEl.addEventListener('change', function (e) {
        sqState.breakoutType = e.target.value || 'ALL';
        sqState.page = 1;
        renderView(viewport, context);
      });
    }

    viewport.querySelectorAll('[data-sqm-sector-chip]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        sqState.sector = chip.getAttribute('data-sqm-sector-chip') || 'ALL';
        sqState.page = 1;
        renderView(viewport, context);
      });
    });

    var rsiEl = viewport.querySelector('#mits-ms-sqm-rsi');
    if (rsiEl) {
      rsiEl.addEventListener('change', function (e) {
        sqState.rsiLevel = e.target.value || 'ANY';
        sqState.page = 1;
        renderView(viewport, context);
      });
    }

    function wireCustomRsi(id, prop) {
      var inp = viewport.querySelector(id);
      if (!inp) return;
      inp.addEventListener('input', function (e) {
        sqState[prop] = e.target.value;
        sqState.page = 1;
        renderView(viewport, context);
        var nxt = viewport.querySelector(id);
        if (nxt) nxt.focus();
      });
    }
    wireCustomRsi('#mits-ms-sqm-rsi-min', 'rsiMin');
    wireCustomRsi('#mits-ms-sqm-rsi-max', 'rsiMax');

    var resetBtn = viewport.querySelector('#mits-ms-sqm-reset');
    if (resetBtn) resetBtn.addEventListener('click', resetFilters);
    var emptyResetBtn = viewport.querySelector('#mits-ms-sqm-empty-reset');
    if (emptyResetBtn) emptyResetBtn.addEventListener('click', resetFilters);

    viewport.querySelectorAll('[data-sqm-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-sqm-sort');
        if (sqState.sortKey === key) {
          sqState.sortDir = sqState.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          sqState.sortKey = key;
          sqState.sortDir = (key === 'symbol' || key === 'companyName' || key === 'sector') ? 'asc' : 'desc';
        }
        sqState.page = 1;
        renderView(viewport, context);
      });
    });

    var prevBtn = viewport.querySelector('#mits-ms-sqm-prev');
    if (prevBtn) prevBtn.addEventListener('click', function () { sqState.page -= 1; renderView(viewport, context); });
    var nextBtn = viewport.querySelector('#mits-ms-sqm-next');
    if (nextBtn) nextBtn.addEventListener('click', function () { sqState.page += 1; renderView(viewport, context); });

    viewport.querySelectorAll('tr[data-sqm-symbol], button.mits-ms-stock-link[data-sqm-symbol]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('.mits-ms-wl-star-btn')) return;
        e.stopPropagation();
        var sym = el.getAttribute('data-sqm-symbol');
        if (sym && typeof context.onNavigate === 'function') {
          context.onNavigate('deep-dive', { symbol: sym });
        }
      });
    });

    if (NS.WatchlistAlerts && typeof NS.WatchlistAlerts.wireStarButtons === 'function') {
      NS.WatchlistAlerts.wireStarButtons(viewport);
    }
  }

  function renderPage(viewport, context) {
    if (!viewport) return;
    context = context || {};
    var manifest = context.dataBundle && context.dataBundle.manifest;
    var token = (manifest && manifest.cacheBustToken) || (manifest && manifest.eodDate) || 'default';

    if (sqState.cachedPayload && sqState.cachedToken === token) {
      sqState.isLoading = false;
      sqState.loadError = null;
      renderView(viewport, context);
      return;
    }

    sqState.isLoading = true;
    sqState.loadError = null;
    renderView(viewport, context);

    if (!NS.DataAdapter || typeof NS.DataAdapter.loadSqueezeMomentumData !== 'function') {
      sqState.isLoading = false;
      sqState.loadError = 'DataAdapter.loadSqueezeMomentumData is unavailable.';
      renderView(viewport, context);
      return;
    }

    var expectedDate = manifest && manifest.eodDate ? manifest.eodDate : '';
    NS.DataAdapter.loadSqueezeMomentumData(expectedDate).then(function (res) {
      sqState.isLoading = false;
      if (!res || !res.ok || !res.data) {
        sqState.cachedPayload = null;
        sqState.cachedToken = '';
        sqState.loadError = (res && res.message) || 'Failed to load Squeeze Momentum EOD JSON.';
      } else {
        sqState.cachedPayload = res.data;
        sqState.cachedToken = token;
        sqState.loadError = null;
      }
      renderView(viewport, context);
    });
  }

  NS.SqueezeMomentum = {
    validateRsiRange: validateRsiRange,
    filterRecords: filterRecords,
    sortRecords: sortRecords,
    renderPage: renderPage
  };
})(window);
