/**
 * MITS 360° - Momentum Survival Engine
 * Interactive Sortable, Filterable & Paginated Table Controllers
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  function getSortValue(row, key) {
    if (key === '1M' || key === '3M' || key === '6M' || key === '12M') {
      return row.returns && row.returns[key] != null ? Number(row.returns[key]) : -9999;
    }
    var v = row[key];
    if (v === null || v === undefined) return -999999;
    if (typeof v === 'number') return v;
    return String(v).toLowerCase();
  }

  function sortRecords(records, key, dir) {
    var factor = dir === 'desc' ? -1 : 1;
    return records.slice().sort(function (a, b) {
      var av = getSortValue(a, key);
      var bv = getSortValue(b, key);
      if (av < bv) return -1 * factor;
      if (av > bv) return 1 * factor;
      return 0;
    });
  }

  function validateRsiCustomRange(rsiMinRaw, rsiMaxRaw) {
    var minStr = String(rsiMinRaw === undefined || rsiMinRaw === null ? '' : rsiMinRaw).trim();
    var maxStr = String(rsiMaxRaw === undefined || rsiMaxRaw === null ? '' : rsiMaxRaw).trim();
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

  function renderLeadersTable(container, records, state, callbacks) {
    if (!container) return;
    var UI = NS.UI;

    var rsiLevel = state.rsiLevel || 'ANY';
    var rsiCheck = { valid: true, min: null, max: null, error: '' };
    if (rsiLevel === 'CUSTOM') {
      rsiCheck = validateRsiCustomRange(state.rsiMin, state.rsiMax);
      if (!rsiCheck.valid) {
        container.innerHTML = UI.emptyStateHtml(
          'Invalid Custom RSI Range',
          rsiCheck.error,
          '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-reset-leaders-btn">Reset All Filters</button>'
        );
        var rstErr = container.querySelector('#mits-ms-reset-leaders-btn');
        if (rstErr && callbacks.onResetFilters) rstErr.addEventListener('click', callbacks.onResetFilters);
        return;
      }
    }

    var filtered = records.filter(function (r) {
      if (state.search) {
        var q = state.search.toLowerCase();
        if (r.symbol.toLowerCase().indexOf(q) === -1 && r.companyName.toLowerCase().indexOf(q) === -1) {
          return false;
        }
      }
      if (state.sector && state.sector !== 'ALL' && r.sector !== state.sector) return false;
      if (state.category && state.category !== 'ALL' && r.classification !== state.category) return false;
      if (state.minScore !== '' && r.momentumScore < Number(state.minScore)) return false;
      if (state.maxScore !== '' && r.momentumScore > Number(state.maxScore)) return false;
      if (rsiLevel !== 'ANY') {
        var rsi = r.rsi14;
        if (rsi === null || rsi === undefined || typeof rsi !== 'number' || !isFinite(rsi) || rsi < 0 || rsi > 100) {
          return false;
        }
        if (rsiLevel === 'BELOW_70' && !(rsi < 70)) return false;
        if (rsiLevel === 'BELOW_65' && !(rsi < 65)) return false;
        if (rsiLevel === '50_70' && !(rsi >= 50 && rsi <= 70)) return false;
        if (rsiLevel === 'CUSTOM') {
          if (rsiCheck.min !== null && rsi < rsiCheck.min) return false;
          if (rsiCheck.max !== null && rsi > rsiCheck.max) return false;
        }
      }
      return true;
    });

    var sorted = sortRecords(filtered, state.sortKey, state.sortDir);
    var total = sorted.length;
    var pageSize = state.pageSize || 10;
    var totalPages = Math.max(1, Math.ceil(total / pageSize));
    var currentPage = Math.min(Math.max(1, state.page || 1), totalPages);
    var startIdx = (currentPage - 1) * pageSize;
    var pageRows = sorted.slice(startIdx, startIdx + pageSize);

    var cols = [
      { key: 'rank', label: 'Rank', align: 'left' },
      { key: 'symbol', label: 'Stock / Company', align: 'left' },
      { key: 'sector', label: 'Sector', align: 'left' },
      { key: 'cmp', label: 'CMP', align: 'right' },
      { key: 'momentumScore', label: 'Momentum Score', align: 'left' },
      { key: 'eligibilityStatus', label: 'Eligibility', align: 'left' },
      { key: 'previousRank', label: 'Prev Rank', align: 'right' },
      { key: 'rankChange', label: 'Rank Chg', align: 'right' },
      { key: '1M', label: '1M', align: 'right' },
      { key: '3M', label: '3M', align: 'right' },
      { key: '6M', label: '6M', align: 'right' },
      { key: '12M', label: '12M', align: 'right' },
      { key: 'relativeStrength', label: 'Rel Strength', align: 'right' },
      { key: 'rsi14', label: 'RSI (14)', align: 'right' },
      { key: 'trendStatus', label: 'Trend Status', align: 'left' },
      { key: 'lifecycleStage', label: 'Lifecycle', align: 'left' }
    ];

    if (total === 0) {
      container.innerHTML = UI.emptyStateHtml(
        'No stocks match the active filters',
        'Try broadening the score range, clearing the search query, or resetting sector/category filters.',
        '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-reset-leaders-btn">Reset All Filters</button>'
      );
      var rst = container.querySelector('#mits-ms-reset-leaders-btn');
      if (rst && callbacks.onResetFilters) rst.addEventListener('click', callbacks.onResetFilters);
      return;
    }

    var theadHtml = '<th style="width:40px;text-align:center;" title="Watchlist">&#9733;</th>' + cols.map(function (c) {
      var isSorted = state.sortKey === c.key;
      var arrow = isSorted ? (state.sortDir === 'asc' ? ' &#9650;' : ' &#9660;') : '';
      return '<th class="is-sortable ' + (isSorted ? 'is-sorted ' : '') + (c.align === 'right' ? 'mits-ms-th-right' : '') + '" data-sort="' + c.key + '">' +
        UI.escapeHtml(c.label) + arrow +
      '</th>';
    }).join('');

    var tbodyHtml = pageRows.map(function (r) {
      var starHtml = NS.WatchlistAlerts
        ? NS.WatchlistAlerts.starButtonHtml(r.symbol, { companyName: r.companyName })
        : '';
      return (
        '<tr class="is-clickable" data-symbol="' + UI.escapeHtml(r.symbol) + '">' +
          '<td style="text-align:center;">' + starHtml + '</td>' +
          '<td class="mits-ms-num" style="font-weight:700;">#' + r.rank + '</td>' +
          '<td>' +
            '<button type="button" class="mits-ms-stock-link" data-symbol="' + UI.escapeHtml(r.symbol) + '">' +
              '<span class="mits-ms-stock-sym">' + UI.escapeHtml(r.symbol) + '</span>' +
              '<span class="mits-ms-stock-name">' + UI.escapeHtml(r.companyName) + '</span>' +
            '</button>' +
          '</td>' +
          '<td class="mits-ms-sec">' + UI.escapeHtml(r.sector) + '</td>' +
          '<td class="mits-ms-td-right mits-ms-num">' + UI.fmtCurrency(r.cmp) + '</td>' +
          '<td>' +
            '<div style="display:flex;flex-direction:column;gap:4px;">' +
              UI.scoreCellHtml(r.momentumScore) +
              '<div>' + UI.classificationBadge(r.classification) + '</div>' +
            '</div>' +
          '</td>' +
          '<td>' + UI.eligibilityBadge(r.eligibilityStatus) + '</td>' +
          '<td class="mits-ms-td-right mits-ms-num mits-ms-muted">' + (r.previousRank != null ? '#' + r.previousRank : '—') + '</td>' +
          '<td class="mits-ms-td-right">' + UI.fmtRankDelta(r.rankChange) + '</td>' +
          '<td class="mits-ms-td-right">' + UI.fmtSignedPct(r.returns['1M']) + '</td>' +
          '<td class="mits-ms-td-right">' + UI.fmtSignedPct(r.returns['3M']) + '</td>' +
          '<td class="mits-ms-td-right">' + UI.fmtSignedPct(r.returns['6M']) + '</td>' +
          '<td class="mits-ms-td-right">' + UI.fmtSignedPct(r.returns['12M']) + '</td>' +
          '<td class="mits-ms-td-right mits-ms-num">' + r.relativeStrength.toFixed(1) + '</td>' +
          '<td class="mits-ms-td-right mits-ms-num">' + (r.rsi14 !== null && r.rsi14 !== undefined && typeof r.rsi14 === 'number' && isFinite(r.rsi14) ? r.rsi14.toFixed(2) : '<span class="mits-ms-muted">—</span>') + '</td>' +
          '<td style="font-size:12px;">' + UI.escapeHtml(r.trendStatus) + '</td>' +
          '<td>' + UI.lifecycleBadge(r.lifecycleStage) + '</td>' +
        '</tr>'
      );
    }).join('');

    container.innerHTML =
      '<div class="mits-ms-table-wrap">' +
        '<table class="mits-ms-table">' +
          '<thead><tr>' + theadHtml + '</tr></thead>' +
          '<tbody>' + tbodyHtml + '</tbody>' +
        '</table>' +
      '</div>' +
      '<div class="mits-ms-pagination">' +
        '<div>Showing <strong class="mits-ms-num">' + (startIdx + 1) + '–' + Math.min(startIdx + pageSize, total) + '</strong> of <strong class="mits-ms-num">' + total + '</strong> NIFTY 500 stocks</div>' +
        '<div style="display:flex;align-items:center;gap:8px;">' +
          '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-pg-prev" ' + (currentPage <= 1 ? 'disabled style="opacity:0.45;cursor:not-allowed;"' : '') + '>Prev</button>' +
          '<span class="mits-ms-num">Page ' + currentPage + ' / ' + totalPages + '</span>' +
          '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-pg-next" ' + (currentPage >= totalPages ? 'disabled style="opacity:0.45;cursor:not-allowed;"' : '') + '>Next</button>' +
        '</div>' +
      '</div>';

    container.querySelectorAll('th[data-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        if (callbacks.onSort) callbacks.onSort(th.getAttribute('data-sort'));
      });
    });

    container.querySelectorAll('tr[data-symbol]').forEach(function (tr) {
      tr.addEventListener('click', function () {
        if (callbacks.onSelectStock) callbacks.onSelectStock(tr.getAttribute('data-symbol'));
      });
    });

    var prevBtn = container.querySelector('#mits-ms-pg-prev');
    var nextBtn = container.querySelector('#mits-ms-pg-next');
    if (prevBtn && currentPage > 1 && callbacks.onPageChange) {
      prevBtn.addEventListener('click', function () { callbacks.onPageChange(currentPage - 1); });
    }
    if (nextBtn && currentPage < totalPages && callbacks.onPageChange) {
      nextBtn.addEventListener('click', function () { callbacks.onPageChange(currentPage + 1); });
    }
    if (NS.WatchlistAlerts && typeof NS.WatchlistAlerts.wireStarButtons === 'function') {
      NS.WatchlistAlerts.wireStarButtons(container);
    }
  }

  NS.Tables = {
    renderLeadersTable: renderLeadersTable,
    sortRecords: sortRecords,
    validateRsiCustomRange: validateRsiCustomRange
  };
})(window);
