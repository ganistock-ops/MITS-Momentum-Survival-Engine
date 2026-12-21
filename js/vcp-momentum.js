/**
 * MITS 360 - VCP Momentum Scanner Module (Mark Minervini Volatility Contraction Pattern)
 * Independent Strictly Causal Daily NSE EOD Scanner.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var STATUS_TREND = 'Trend Qualified';
  var STATUS_DEVELOPING = 'Contractions Developing';
  var STATUS_CONFIRMED = 'VCP Setup Confirmed';
  var STATUS_NEAR_PIVOT = 'Near Pivot';
  var STATUS_BREAKOUT = 'Breakout Confirmed';
  var STATUS_INVALIDATED = 'Setup Invalidated';

  var vcpState = {
    vcpStatus: STATUS_BREAKOUT, // Primary views + Trend Qualified / Setup Invalidated / ALL
    sector: 'ALL',
    contractionsFilter: 'ANY', // 'ANY' | '2' | '3_PLUS' | '1'
    distFilter: 'ANY',         // 'ANY' | 'TIGHT_2' | 'NEAR_4' | 'ABOVE' | 'DEEP'
    volFilter: 'ANY',          // 'ANY' | 'DRY_70' | 'DRY_90' | 'BO_CONFIRMED' | 'BO_NORMAL'
    search: '',
    sortKey: 'distanceToPivotPct',
    sortDir: 'desc',
    page: 1,
    pageSize: 15,
    cachedToken: '',
    cachedPayload: null,
    loadError: null,
    isLoading: false
  };

  function getAvailableSectors(payload, records) {
    var set = {};
    if (payload && Array.isArray(payload.availableSectors)) {
      payload.availableSectors.forEach(function (s) { if (s) set[s] = true; });
    }
    (records || []).forEach(function (r) { if (r && r.sector) set[r.sector] = true; });
    return Object.keys(set).sort();
  }

  function filterRecords(records, state) {
    var st = state || vcpState;
    var statusMode = st.vcpStatus || STATUS_BREAKOUT;
    var sec = st.sector || 'ALL';
    var cMode = st.contractionsFilter || 'ANY';
    var dMode = st.distFilter || 'ANY';
    var vMode = st.volFilter || 'ANY';
    var q = String(st.search || '').trim().toLowerCase();

    return (records || []).filter(function (r) {
      if (statusMode === 'TREND_ALL') {
        if (r.status === STATUS_INVALIDATED) return false;
      } else if (statusMode !== 'ALL' && r.status !== statusMode) {
        return false;
      }
      if (sec !== 'ALL' && r.sector !== sec) return false;
      if (q) {
        var sym = String(r.symbol || '').toLowerCase();
        var comp = String(r.companyName || '').toLowerCase();
        if (sym.indexOf(q) === -1 && comp.indexOf(q) === -1) return false;
      }
      if (cMode !== 'ANY') {
        var cnt = Number(r.numContractions || 0);
        if (cMode === '1' && cnt !== 1) return false;
        if (cMode === '2' && cnt !== 2) return false;
        if (cMode === '3_PLUS' && !(cnt >= 3)) return false;
      }
      if (dMode !== 'ANY') {
        var dist = r.distanceToPivotPct;
        if (dist === null || dist === undefined || !isFinite(Number(dist))) return false;
        var dVal = Number(dist);
        if (dMode === 'TIGHT_2' && !(dVal >= -2.0 && dVal <= 0.0)) return false;
        if (dMode === 'NEAR_4' && !(dVal >= -4.0 && dVal <= 0.0)) return false;
        if (dMode === 'ABOVE' && !(dVal > 0.0)) return false;
        if (dMode === 'DEEP' && !(dVal < -4.0)) return false;
      }
      if (vMode !== 'ANY') {
        if (vMode === 'DRY_70') {
          if (r.volumeDryupRatio === null || r.volumeDryupRatio === undefined || Number(r.volumeDryupRatio) > 0.70) return false;
        } else if (vMode === 'DRY_90') {
          if (r.volumeDryupRatio === null || r.volumeDryupRatio === undefined || Number(r.volumeDryupRatio) > 0.90) return false;
        } else if (vMode === 'BO_CONFIRMED') {
          if (!r.volumeConfirmed) return false;
        } else if (vMode === 'BO_NORMAL') {
          if (r.status !== STATUS_BREAKOUT || r.volumeConfirmed) return false;
        }
      }
      return true;
    });
  }

  function sortRecords(records, sortKey, sortDir) {
    var dir = sortDir === 'asc' ? 1 : -1;
    return records.slice().sort(function (a, b) {
      var av = a[sortKey];
      var bv = b[sortKey];
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') {
        if (av !== bv) return (av - bv) * dir;
      } else {
        var sa = String(av).toLowerCase();
        var sb = String(bv).toLowerCase();
        if (sa !== sb) return sa < sb ? -dir : dir;
      }
      return String(a.symbol || '') < String(b.symbol || '') ? -1 : 1;
    });
  }

  function getColumnsForStatus(statusView) {
    var isBreakout = statusView === STATUS_BREAKOUT || statusView === 'ALL';
    var isTrendOnly = statusView === STATUS_TREND;
    var isInvalid = statusView === STATUS_INVALIDATED;
    var cols = [
      { key: 'symbol', label: 'Symbol', align: 'left' },
      { key: 'companyName', label: 'Company Name', align: 'left' },
      { key: 'sector', label: 'Sector', align: 'left' },
      { key: 'close', label: 'Latest EOD Close', align: 'right' }
    ];
    if (!isTrendOnly) {
      cols.push({ key: 'pivotPrice', label: 'Pivot Price', align: 'right' });
      cols.push({ key: 'distanceToPivotPct', label: 'Distance to Pivot (%)', align: 'right' });
      cols.push({ key: 'numContractions', label: 'Contractions', align: 'right' });
      cols.push({ key: 'contractionDepthSequence', label: 'Contraction Depth Sequence', align: 'left' });
      cols.push({ key: 'finalContractionDepth', label: 'Final Depth (%)', align: 'right' });
      cols.push({ key: 'volumeDryupRatio', label: 'Volume Dry-Up', align: 'right' });
    }
    if (isBreakout) {
      cols.push({ key: 'breakoutVolRatio', label: 'Breakout Volume', align: 'right' });
    }
    cols.push({ key: 'relativeStrength', label: 'RS / RSI14', align: 'right' });
    cols.push({ key: 'status', label: 'VCP State', align: 'left' });
    if (isBreakout) {
      cols.push({ key: 'breakoutDate', label: 'Breakout Date', align: 'left' });
    } else if (isInvalid) {
      cols.push({ key: 'invalidReason', label: 'Invalidation Reason / Date', align: 'left' });
    }
    return cols;
  }

  function statusBadgeHtml(status) {
    var UI = NS.UI;
    var cls = 'is-developing';
    if (status === STATUS_BREAKOUT) cls = 'is-breakout';
    else if (status === STATUS_NEAR_PIVOT) cls = 'is-near';
    else if (status === STATUS_CONFIRMED) cls = 'is-confirmed';
    else if (status === STATUS_TREND) cls = 'is-trend';
    else if (status === STATUS_INVALIDATED) cls = 'is-invalidated';
    return '<span class="mits-ms-vcp-pill ' + cls + '">' + UI.escapeHtml(status) + '</span>';
  }

  function defaultSortForStatus(statusView) {
    if (statusView === STATUS_BREAKOUT || statusView === STATUS_NEAR_PIVOT || statusView === STATUS_CONFIRMED) {
      return { key: 'distanceToPivotPct', dir: 'desc' };
    }
    if (statusView === STATUS_TREND) {
      return { key: 'relativeStrength', dir: 'desc' };
    }
    if (statusView === STATUS_INVALIDATED) {
      return { key: 'invalidDate', dir: 'desc' };
    }
    return { key: 'numContractions', dir: 'desc' };
  }

  function renderView(viewport, context) {
    var UI = NS.UI;
    if (vcpState.isLoading) {
      viewport.innerHTML =
        '<div class="mits-ms-loading-box">' +
          '<div class="mits-ms-spinner"></div>' +
          '<div>Loading MITS VCP Momentum Scanner (Daily NSE EOD)...</div>' +
        '</div>';
      return;
    }

    if (vcpState.loadError) {
      viewport.innerHTML =
        '<div class="mits-ms-error-box">' +
          '<div style="font-size:17px;font-weight:700;color:#fca5a5;">Latest VCP Momentum EOD data unavailable.</div>' +
          '<div style="font-size:13px;color:var(--mits-text-secondary);">' + UI.escapeHtml(vcpState.loadError) + '</div>' +
          '<button type="button" class="mits-ms-btn mits-ms-btn-primary" id="mits-ms-vcp-retry">Retry Load</button>' +
        '</div>';
      var retryBtn = viewport.querySelector('#mits-ms-vcp-retry');
      if (retryBtn) {
        retryBtn.addEventListener('click', function () {
          vcpState.cachedPayload = null;
          vcpState.cachedToken = '';
          renderPage(viewport, context);
        });
      }
      return;
    }

    var payload = vcpState.cachedPayload || {};
    var eodDate = (payload.meta && payload.meta.eodDate) || '&mdash;';
    var allRecords = Array.isArray(payload.records) ? payload.records : [];
    var summary = payload.summary || {
      universeEvaluated: 0,
      trendQualifiedTotal: 0,
      trendQualifiedOnlyCount: 0,
      vcpDevelopingCount: 0,
      vcpConfirmedCount: 0,
      nearPivotCount: 0,
      breakoutConfirmedCount: 0,
      freshBreakoutsToday: 0,
      volConfirmedBreakoutsCount: 0,
      normalVolBreakoutsCount: 0,
      setupInvalidatedCount: 0
    };
    var sectorsList = getAvailableSectors(payload, allRecords);

    var cols = getColumnsForStatus(vcpState.vcpStatus);
    var colKeys = {};
    cols.forEach(function (c) { colKeys[c.key] = true; });
    if (!colKeys[vcpState.sortKey]) {
      var def = defaultSortForStatus(vcpState.vcpStatus);
      vcpState.sortKey = def.key;
      vcpState.sortDir = def.dir;
    }

    var filtered = filterRecords(allRecords, vcpState);
    var sorted = sortRecords(filtered, vcpState.sortKey, vcpState.sortDir);
    var totalFiltered = sorted.length;
    var totalPages = Math.max(1, Math.ceil(totalFiltered / vcpState.pageSize));
    if (vcpState.page > totalPages) vcpState.page = totalPages;
    if (vcpState.page < 1) vcpState.page = 1;
    var startIdx = (vcpState.page - 1) * vcpState.pageSize;
    var pageRows = sorted.slice(startIdx, startIdx + vcpState.pageSize);

    function setVcpStatus(newStatus) {
      vcpState.vcpStatus = newStatus;
      var d = defaultSortForStatus(newStatus);
      vcpState.sortKey = d.key;
      vcpState.sortDir = d.dir;
      vcpState.page = 1;
      renderView(viewport, context);
    }

    var isBreakoutView = vcpState.vcpStatus === STATUS_BREAKOUT || vcpState.vcpStatus === 'ALL';
    var isTrendOnly = vcpState.vcpStatus === STATUS_TREND;
    var isInvalidView = vcpState.vcpStatus === STATUS_INVALIDATED;

    var tableContentHtml;
    if (allRecords.length === 0) {
      tableContentHtml = UI.emptyStateHtml(
        'No Qualifying VCP Setups Today',
        'No NIFTY 500 EQ stocks satisfied Stage-2 Trend Template and VCP setup criteria on ' + UI.escapeHtml(eodDate) + '.',
        ''
      );
    } else if (totalFiltered === 0) {
      tableContentHtml = UI.emptyStateHtml(
        'No Stocks Match Active VCP Filters',
        'Try broadening Sector, Contractions, Distance to Pivot, or Volume Dry-Up filters, or switch VCP State tabs.',
        '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-vcp-empty-reset">Reset Filters</button>'
      );
    } else {
      var theadHtml = '<th style="width:40px;text-align:center;" title="Watchlist">&#9733;</th>' + cols.map(function (c) {
        var isSorted = vcpState.sortKey === c.key;
        var arrow = isSorted ? (vcpState.sortDir === 'asc' ? ' &#9650;' : ' &#9660;') : '';
        return '<th class="is-sortable ' + (isSorted ? 'is-sorted ' : '') + (c.align === 'right' ? 'mits-ms-th-right' : '') + '" data-vcp-sort="' + c.key + '">' +
          UI.escapeHtml(c.label) + arrow +
        '</th>';
      }).join('');

      var tbodyHtml = pageRows.map(function (r) {
        var starHtml = NS.WatchlistAlerts
          ? NS.WatchlistAlerts.starButtonHtml(r.symbol, { companyName: r.companyName })
          : '';

        var rsStr = (r.relativeStrength !== null && r.relativeStrength !== undefined && isFinite(Number(r.relativeStrength)))
          ? Number(r.relativeStrength).toFixed(1)
          : '&mdash;';
        var rsiStr = (r.rsi14 !== null && r.rsi14 !== undefined && isFinite(Number(r.rsi14)))
          ? Number(r.rsi14).toFixed(1)
          : '&mdash;';

        var nonTrendCells = '';
        if (!isTrendOnly) {
          var distHtml = '&mdash;';
          if (r.distanceToPivotPct !== null && r.distanceToPivotPct !== undefined && isFinite(Number(r.distanceToPivotPct))) {
            var dNum = Number(r.distanceToPivotPct);
            var dCls = dNum > 0 ? 'is-pos' : (dNum >= -4.0 ? 'is-near' : 'is-neg');
            distHtml = '<span class="mits-ms-vcp-dist-badge ' + dCls + '">' + (dNum > 0 ? '+' : '') + dNum.toFixed(2) + '%</span>';
          }
          var dryStr = (r.volumeDryupRatio !== null && r.volumeDryupRatio !== undefined && isFinite(Number(r.volumeDryupRatio)))
            ? Number(r.volumeDryupRatio).toFixed(2) + 'x'
            : '&mdash;';
          var seqSafe = r.contractionDepthSequence
            ? UI.escapeHtml(String(r.contractionDepthSequence)).replace(/-&gt;/g, '&rarr;')
            : '&mdash;';

          nonTrendCells =
            '<td class="mits-ms-td-right mits-ms-num">' + (r.pivotPrice !== null ? UI.fmtCurrency(r.pivotPrice) : '&mdash;') + '</td>' +
            '<td class="mits-ms-td-right">' + distHtml + '</td>' +
            '<td class="mits-ms-td-right mits-ms-num">' + (r.numContractions || 0) + '</td>' +
            '<td><span class="mits-ms-vcp-seq">' + seqSafe + '</span></td>' +
            '<td class="mits-ms-td-right mits-ms-num">' + (r.finalContractionDepth !== null ? Number(r.finalContractionDepth).toFixed(1) + '%' : '&mdash;') + '</td>' +
            '<td class="mits-ms-td-right mits-ms-num">' + dryStr + '</td>';
        }

        var boVolCell = '';
        if (isBreakoutView) {
          var bvVal = (r.breakoutVolRatio !== null && r.breakoutVolRatio !== undefined && isFinite(Number(r.breakoutVolRatio)))
            ? Number(r.breakoutVolRatio).toFixed(2) + 'x'
            : '&mdash;';
          var bvBadge = r.status === STATUS_BREAKOUT
            ? (r.volumeConfirmed
                ? '<span class="mits-ms-vcp-vol-badge is-confirmed">Vol &ge;1.5x</span>'
                : '<span class="mits-ms-vcp-vol-badge is-normal">Normal</span>')
            : '';
          boVolCell = '<td class="mits-ms-td-right"><div class="mits-ms-vcp-vol-wrap"><span class="mits-ms-num" style="font-weight:600;">' + bvVal + '</span>' + bvBadge + '</div></td>';
        }

        var tailCell = '';
        if (isBreakoutView) {
          tailCell = '<td class="mits-ms-num" style="white-space:nowrap;">' +
            (r.breakoutDate
              ? UI.escapeHtml(r.breakoutDate) + (r.isFreshBreakoutToday ? '<span class="mits-ms-vcp-fresh-pill">TODAY</span>' : '')
              : '<span class="mits-ms-muted">&mdash;</span>') +
          '</td>';
        } else if (isInvalidView) {
          tailCell = '<td style="font-size:11.5px;color:#fca5a5;">' +
            UI.escapeHtml(r.invalidReason || 'Invalidated') +
            (r.invalidDate ? ' <span class="mits-ms-muted mits-ms-num">(' + UI.escapeHtml(r.invalidDate) + ')</span>' : '') +
          '</td>';
        }

        return '<tr class="is-clickable" data-vcp-symbol="' + UI.escapeHtml(r.symbol) + '">' +
          '<td style="text-align:center;">' + starHtml + '</td>' +
          '<td><button type="button" class="mits-ms-stock-link" data-vcp-symbol="' + UI.escapeHtml(r.symbol) + '"><span class="mits-ms-stock-sym">' + UI.escapeHtml(r.symbol) + '</span></button></td>' +
          '<td style="color:var(--mits-text-secondary);">' + UI.escapeHtml(r.companyName) + '</td>' +
          '<td><span class="mits-ms-muted" style="font-size:12px;">' + UI.escapeHtml(r.sector) + '</span></td>' +
          '<td class="mits-ms-td-right mits-ms-num" style="font-weight:700;">' + UI.fmtCurrency(r.close) + '</td>' +
          nonTrendCells +
          boVolCell +
          '<td class="mits-ms-td-right mits-ms-num">' + rsStr + ' <span class="mits-ms-muted">/</span> ' + rsiStr + '</td>' +
          '<td>' + statusBadgeHtml(r.status) + '</td>' +
          tailCell +
        '</tr>';
      }).join('');

      tableContentHtml =
        '<div class="mits-ms-table-wrap">' +
          '<table class="mits-ms-table mits-ms-vcp-table">' +
            '<thead><tr>' + theadHtml + '</tr></thead>' +
            '<tbody>' + tbodyHtml + '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="mits-ms-pagination">' +
          '<div>Showing <strong class="mits-ms-num">' + (startIdx + 1) + '&ndash;' + Math.min(totalFiltered, startIdx + pageRows.length) + '</strong> of <strong class="mits-ms-num">' + totalFiltered + '</strong> stocks</div>' +
          '<div class="mits-ms-page-btns">' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-vcp-prev"' + (vcpState.page <= 1 ? ' disabled' : '') + '>Prev</button>' +
            '<span class="mits-ms-num" style="padding:0 6px;color:var(--mits-text-secondary);">Page ' + vcpState.page + ' / ' + totalPages + '</span>' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-vcp-next"' + (vcpState.page >= totalPages ? ' disabled' : '') + '>Next</button>' +
          '</div>' +
        '</div>';
    }

    var titleLabel = vcpState.vcpStatus === 'ALL'
      ? 'All Tracked VCP &amp; Stage-2 Stocks'
      : (vcpState.vcpStatus === 'TREND_ALL' ? 'All Stage-2 Trend Qualified Stocks' : UI.escapeHtml(vcpState.vcpStatus));

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-vcp-method">' +
          '<strong>MITS VCP Methodology (Mark Minervini SEPA &amp; Causal EOD Adaptation):</strong> ' +
          'Stage-2 Trend Template (&ge;220 clean post-split sessions, 50 &gt; 150 &gt; rising 200-DMA, &ge;25% above 52W low, within 25% of 52W high) ' +
          'combined with 2+ progressive causal contractions, tight final range (&le;12%), and volume dry-up vs prior 50D avg (&ge;50k median vol). ' +
          '<strong>Breakout:</strong> Completed EOD Close &gt; Confirmed Pivot &amp; 50-DMA (<strong>1.5x Breakout Volume</strong> is an informational indicator, not required). ' +
          '<strong>Additional MITS Risk-Management Rule (not an original Minervini rule):</strong> post-breakout closes below final contraction low <strong>OR</strong> &gt;4% below confirmed pivot (Close &lt; 0.96 &times; Pivot) classify as <em>Setup Invalidated</em>.' +
        '</div>' +

        '<div class="mits-ms-vcp-kpis">' +
          '<button type="button" class="mits-ms-vcp-kpi ' + (vcpState.vcpStatus === 'TREND_ALL' || vcpState.vcpStatus === STATUS_TREND ? 'is-active' : '') + '" data-vcp-kpi-status="TREND_ALL">' +
            '<span class="mits-ms-vcp-kpi-label">Trend Qualified</span>' +
            '<span class="mits-ms-vcp-kpi-val" style="color:#cbd5e1;">' + summary.trendQualifiedTotal + '</span>' +
            '<span class="mits-ms-vcp-kpi-sub">' + summary.trendQualifiedOnlyCount + ' awaiting contraction</span>' +
          '</button>' +
          '<button type="button" class="mits-ms-vcp-kpi ' + (vcpState.vcpStatus === STATUS_DEVELOPING ? 'is-active' : '') + '" data-vcp-kpi-status="' + STATUS_DEVELOPING + '">' +
            '<span class="mits-ms-vcp-kpi-label">VCP Developing</span>' +
            '<span class="mits-ms-vcp-kpi-val" style="color:#fcd34d;">' + summary.vcpDevelopingCount + '</span>' +
            '<span class="mits-ms-vcp-kpi-sub">Contractions forming</span>' +
          '</button>' +
          '<button type="button" class="mits-ms-vcp-kpi ' + (vcpState.vcpStatus === STATUS_CONFIRMED ? 'is-active' : '') + '" data-vcp-kpi-status="' + STATUS_CONFIRMED + '">' +
            '<span class="mits-ms-vcp-kpi-label">VCP Setup Confirmed</span>' +
            '<span class="mits-ms-vcp-kpi-val" style="color:#93c5fd;">' + summary.vcpConfirmedCount + '</span>' +
            '<span class="mits-ms-vcp-kpi-sub">2+ tightening contractions</span>' +
          '</button>' +
          '<button type="button" class="mits-ms-vcp-kpi ' + (vcpState.vcpStatus === STATUS_NEAR_PIVOT ? 'is-active' : '') + '" data-vcp-kpi-status="' + STATUS_NEAR_PIVOT + '">' +
            '<span class="mits-ms-vcp-kpi-label">Near Pivot</span>' +
            '<span class="mits-ms-vcp-kpi-val" style="color:#67e8f9;">' + summary.nearPivotCount + '</span>' +
            '<span class="mits-ms-vcp-kpi-sub">Within 4% below pivot</span>' +
          '</button>' +
          '<button type="button" class="mits-ms-vcp-kpi ' + (vcpState.vcpStatus === STATUS_BREAKOUT ? 'is-active' : '') + '" data-vcp-kpi-status="' + STATUS_BREAKOUT + '">' +
            '<span class="mits-ms-vcp-kpi-label">Breakout Confirmed</span>' +
            '<span class="mits-ms-vcp-kpi-val" style="color:var(--mits-emerald);">' + summary.breakoutConfirmedCount + '</span>' +
            '<span class="mits-ms-vcp-kpi-sub">' + summary.freshBreakoutsToday + ' today &middot; ' + summary.volConfirmedBreakoutsCount + ' vol &ge;1.5x / ' + summary.normalVolBreakoutsCount + ' normal</span>' +
          '</button>' +
        '</div>' +

        '<div class="mits-ms-vcp-tabs" role="tablist" aria-label="VCP Lifecycle Views">' +
          '<button type="button" role="tab" class="mits-ms-vcp-tab ' + (vcpState.vcpStatus === STATUS_DEVELOPING ? 'is-active' : '') + '" data-vcp-tab="' + STATUS_DEVELOPING + '">' +
            '<span>VCP Developing</span><span class="mits-ms-vcp-tab-count">' + summary.vcpDevelopingCount + '</span>' +
          '</button>' +
          '<button type="button" role="tab" class="mits-ms-vcp-tab ' + (vcpState.vcpStatus === STATUS_CONFIRMED ? 'is-active' : '') + '" data-vcp-tab="' + STATUS_CONFIRMED + '">' +
            '<span>VCP Confirmed</span><span class="mits-ms-vcp-tab-count">' + summary.vcpConfirmedCount + '</span>' +
          '</button>' +
          '<button type="button" role="tab" class="mits-ms-vcp-tab ' + (vcpState.vcpStatus === STATUS_NEAR_PIVOT ? 'is-active' : '') + '" data-vcp-tab="' + STATUS_NEAR_PIVOT + '">' +
            '<span>Near Pivot</span><span class="mits-ms-vcp-tab-count">' + summary.nearPivotCount + '</span>' +
          '</button>' +
          '<button type="button" role="tab" class="mits-ms-vcp-tab ' + (vcpState.vcpStatus === STATUS_BREAKOUT ? 'is-active' : '') + '" data-vcp-tab="' + STATUS_BREAKOUT + '">' +
            '<span>Breakout Confirmed</span><span class="mits-ms-vcp-tab-count">' + summary.breakoutConfirmedCount + '</span>' +
          '</button>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">VCP Scanner &mdash; ' + titleLabel + '</div>' +
              '<div class="mits-ms-card-subtitle">Evaluated ' + summary.universeEvaluated + ' NIFTY 500 EQ stocks &middot; ' + summary.setupInvalidatedCount + ' recently invalidated</div>' +
            '</div>' +
            '<span class="mits-ms-badge mits-ms-badge-elite">NSE EOD ' + UI.escapeHtml(eodDate) + '</span>' +
          '</div>' +
          '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:12px;">' +
            '<div class="mits-ms-vcp-toolbar">' +
              '<div class="mits-ms-vcp-field" style="flex:1 1 180px;">' +
                '<label class="mits-ms-vcp-field-label" for="mits-ms-vcp-search">Search Symbol / Company</label>' +
                '<input id="mits-ms-vcp-search" type="search" class="mits-ms-input" placeholder="e.g. KOTAKBANK, KALYANKJIL..." value="' + UI.escapeHtml(vcpState.search) + '" />' +
              '</div>' +
              '<div class="mits-ms-vcp-field">' +
                '<label class="mits-ms-vcp-field-label" for="mits-ms-vcp-sector">Sector</label>' +
                '<select id="mits-ms-vcp-sector" class="mits-ms-select">' +
                  '<option value="ALL"' + (vcpState.sector === 'ALL' ? ' selected' : '') + '>All Sectors</option>' +
                  sectorsList.map(function (sec) {
                    return '<option value="' + UI.escapeHtml(sec) + '"' + (vcpState.sector === sec ? ' selected' : '') + '>' + UI.escapeHtml(sec) + '</option>';
                  }).join('') +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-vcp-field">' +
                '<label class="mits-ms-vcp-field-label" for="mits-ms-vcp-status">VCP State</label>' +
                '<select id="mits-ms-vcp-status" class="mits-ms-select">' +
                  '<option value="' + STATUS_BREAKOUT + '"' + (vcpState.vcpStatus === STATUS_BREAKOUT ? ' selected' : '') + '>Breakout Confirmed</option>' +
                  '<option value="' + STATUS_NEAR_PIVOT + '"' + (vcpState.vcpStatus === STATUS_NEAR_PIVOT ? ' selected' : '') + '>Near Pivot</option>' +
                  '<option value="' + STATUS_CONFIRMED + '"' + (vcpState.vcpStatus === STATUS_CONFIRMED ? ' selected' : '') + '>VCP Setup Confirmed</option>' +
                  '<option value="' + STATUS_DEVELOPING + '"' + (vcpState.vcpStatus === STATUS_DEVELOPING ? ' selected' : '') + '>Contractions Developing</option>' +
                  '<option value="TREND_ALL"' + (vcpState.vcpStatus === 'TREND_ALL' ? ' selected' : '') + '>All Stage-2 Trend Qualified</option>' +
                  '<option value="' + STATUS_TREND + '"' + (vcpState.vcpStatus === STATUS_TREND ? ' selected' : '') + '>Trend Qualified (No Base Yet)</option>' +
                  '<option value="' + STATUS_INVALIDATED + '"' + (vcpState.vcpStatus === STATUS_INVALIDATED ? ' selected' : '') + '>Setup Invalidated</option>' +
                  '<option value="ALL"' + (vcpState.vcpStatus === 'ALL' ? ' selected' : '') + '>All Tracked Records</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-vcp-field">' +
                '<label class="mits-ms-vcp-field-label" for="mits-ms-vcp-contractions">Contractions</label>' +
                '<select id="mits-ms-vcp-contractions" class="mits-ms-select">' +
                  '<option value="ANY"' + (vcpState.contractionsFilter === 'ANY' ? ' selected' : '') + '>Any Count</option>' +
                  '<option value="2"' + (vcpState.contractionsFilter === '2' ? ' selected' : '') + '>2 Contractions</option>' +
                  '<option value="3_PLUS"' + (vcpState.contractionsFilter === '3_PLUS' ? ' selected' : '') + '>3+ Contractions</option>' +
                  '<option value="1"' + (vcpState.contractionsFilter === '1' ? ' selected' : '') + '>1 Contraction</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-vcp-field">' +
                '<label class="mits-ms-vcp-field-label" for="mits-ms-vcp-dist">Distance to Pivot</label>' +
                '<select id="mits-ms-vcp-dist" class="mits-ms-select">' +
                  '<option value="ANY"' + (vcpState.distFilter === 'ANY' ? ' selected' : '') + '>Any Distance</option>' +
                  '<option value="TIGHT_2"' + (vcpState.distFilter === 'TIGHT_2' ? ' selected' : '') + '>Tight (-2% to 0%)</option>' +
                  '<option value="NEAR_4"' + (vcpState.distFilter === 'NEAR_4' ? ' selected' : '') + '>Near Pivot (-4% to 0%)</option>' +
                  '<option value="ABOVE"' + (vcpState.distFilter === 'ABOVE' ? ' selected' : '') + '>Above Pivot (&gt; 0%)</option>' +
                  '<option value="DEEP"' + (vcpState.distFilter === 'DEEP' ? ' selected' : '') + '>Inside Base (&lt; -4%)</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-vcp-field">' +
                '<label class="mits-ms-vcp-field-label" for="mits-ms-vcp-vol">Volume Dry-Up / BO</label>' +
                '<select id="mits-ms-vcp-vol" class="mits-ms-select">' +
                  '<option value="ANY"' + (vcpState.volFilter === 'ANY' ? ' selected' : '') + '>Any Volume</option>' +
                  '<option value="DRY_70"' + (vcpState.volFilter === 'DRY_70' ? ' selected' : '') + '>Strong Dry-Up (&le; 0.70x)</option>' +
                  '<option value="DRY_90"' + (vcpState.volFilter === 'DRY_90' ? ' selected' : '') + '>Dry-Up (&le; 0.90x)</option>' +
                  '<option value="BO_CONFIRMED"' + (vcpState.volFilter === 'BO_CONFIRMED' ? ' selected' : '') + '>Breakout Vol &ge; 1.5x</option>' +
                  '<option value="BO_NORMAL"' + (vcpState.volFilter === 'BO_NORMAL' ? ' selected' : '') + '>Breakout Normal Vol (&lt; 1.5x)</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-vcp-field">' +
                '<span class="mits-ms-vcp-field-label" style="visibility:hidden;">Reset</span>' +
                '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-vcp-reset">Reset</button>' +
              '</div>' +
            '</div>' +
            tableContentHtml +
          '</div>' +
        '</div>' +
      '</div>';

    function resetFilters() {
      vcpState.sector = 'ALL';
      vcpState.contractionsFilter = 'ANY';
      vcpState.distFilter = 'ANY';
      vcpState.volFilter = 'ANY';
      vcpState.search = '';
      vcpState.page = 1;
      renderView(viewport, context);
    }

    viewport.querySelectorAll('[data-vcp-kpi-status]').forEach(function (el) {
      el.addEventListener('click', function () {
        var st = el.getAttribute('data-vcp-kpi-status');
        if (st) setVcpStatus(st);
      });
    });

    viewport.querySelectorAll('[data-vcp-tab]').forEach(function (el) {
      el.addEventListener('click', function () {
        var st = el.getAttribute('data-vcp-tab');
        if (st) setVcpStatus(st);
      });
    });

    var searchEl = viewport.querySelector('#mits-ms-vcp-search');
    if (searchEl) {
      searchEl.addEventListener('input', function (e) {
        var pos = e.target.selectionStart;
        vcpState.search = e.target.value;
        vcpState.page = 1;
        renderView(viewport, context);
        var nextSearch = viewport.querySelector('#mits-ms-vcp-search');
        if (nextSearch) {
          nextSearch.focus();
          if (typeof pos === 'number') {
            try { nextSearch.setSelectionRange(pos, pos); } catch (err) { /* ignore */ }
          }
        }
      });
    }

    var wireSelect = function (id, prop, isStatus) {
      var el = viewport.querySelector(id);
      if (!el) return;
      el.addEventListener('change', function (e) {
        if (isStatus) {
          setVcpStatus(e.target.value || STATUS_BREAKOUT);
        } else {
          vcpState[prop] = e.target.value || 'ANY';
          vcpState.page = 1;
          renderView(viewport, context);
        }
      });
    };
    wireSelect('#mits-ms-vcp-sector', 'sector', false);
    wireSelect('#mits-ms-vcp-status', 'vcpStatus', true);
    wireSelect('#mits-ms-vcp-contractions', 'contractionsFilter', false);
    wireSelect('#mits-ms-vcp-dist', 'distFilter', false);
    wireSelect('#mits-ms-vcp-vol', 'volFilter', false);

    var resetBtn = viewport.querySelector('#mits-ms-vcp-reset');
    if (resetBtn) resetBtn.addEventListener('click', resetFilters);
    var emptyResetBtn = viewport.querySelector('#mits-ms-vcp-empty-reset');
    if (emptyResetBtn) emptyResetBtn.addEventListener('click', resetFilters);

    viewport.querySelectorAll('[data-vcp-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-vcp-sort');
        if (vcpState.sortKey === key) {
          vcpState.sortDir = vcpState.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          vcpState.sortKey = key;
          vcpState.sortDir = (key === 'symbol' || key === 'companyName' || key === 'sector' || key === 'status') ? 'asc' : 'desc';
        }
        vcpState.page = 1;
        renderView(viewport, context);
      });
    });

    var prevBtn = viewport.querySelector('#mits-ms-vcp-prev');
    if (prevBtn) prevBtn.addEventListener('click', function () { vcpState.page -= 1; renderView(viewport, context); });
    var nextBtn = viewport.querySelector('#mits-ms-vcp-next');
    if (nextBtn) nextBtn.addEventListener('click', function () { vcpState.page += 1; renderView(viewport, context); });

    viewport.querySelectorAll('tr[data-vcp-symbol], button.mits-ms-stock-link[data-vcp-symbol]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('.mits-ms-wl-star-btn')) return;
        e.stopPropagation();
        var sym = el.getAttribute('data-vcp-symbol');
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

    if (vcpState.cachedPayload && vcpState.cachedToken === token) {
      vcpState.isLoading = false;
      vcpState.loadError = null;
      renderView(viewport, context);
      return;
    }

    vcpState.isLoading = true;
    vcpState.loadError = null;
    renderView(viewport, context);

    if (!NS.DataAdapter || typeof NS.DataAdapter.loadVcpMomentumData !== 'function') {
      vcpState.isLoading = false;
      vcpState.loadError = 'DataAdapter.loadVcpMomentumData is unavailable.';
      renderView(viewport, context);
      return;
    }

    var expectedDate = manifest && manifest.eodDate ? manifest.eodDate : '';
    NS.DataAdapter.loadVcpMomentumData(expectedDate).then(function (res) {
      vcpState.isLoading = false;
      if (!res || !res.ok || !res.data) {
        vcpState.cachedPayload = null;
        vcpState.cachedToken = '';
        vcpState.loadError = (res && res.message) || 'Failed to load VCP Momentum EOD JSON.';
      } else {
        vcpState.cachedPayload = res.data;
        vcpState.cachedToken = token;
        vcpState.loadError = null;
      }
      renderView(viewport, context);
    });
  }

  NS.VcpMomentum = {
    filterRecords: filterRecords,
    sortRecords: sortRecords,
    getColumnsForStatus: getColumnsForStatus,
    renderPage: renderPage
  };
})(window);
