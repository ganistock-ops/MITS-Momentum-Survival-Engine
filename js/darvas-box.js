/**
 * MITS 360 - Darvas Box Scanner Module
 * Independent Daily EOD Darvas Box State Machine Scanner.
 *
 * Strictly Read-Only Layer:
 * - Lazy-loads published `darvas_box.json` via DataAdapter without affecting startup payloads.
 * - Breakout recognition is strictly price-based (EOD Close > Confirmed Box Top).
 * - Volume ratio (>= 1.5x 20D avg) is displayed & filterable as a Volume Confirmation indicator only.
 * - Clicking any stock row opens the existing Stock Deep Dive view.
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var STATUS_FORMING = 'Box Forming';
  var STATUS_CONFIRMED = 'Box Confirmed';
  var STATUS_BREAKOUT = 'Breakout Confirmed';
  var STATUS_INVALIDATED = 'Box Invalidated';

  var dbState = {
    boxStatus: STATUS_BREAKOUT, // 'Box Forming' | 'Box Confirmed' | 'Breakout Confirmed' | 'Box Invalidated' | 'ALL'
    sector: 'ALL',
    search: '',
    durationBand: 'ANY',        // 'ANY' | 'SHORT' | 'MEDIUM' | 'EXTENDED'
    breakoutDistBand: 'ANY',    // 'ANY' | 'TIGHT' | 'MODERATE' | 'EXTENDED'
    volumeFilter: 'ANY',        // 'ANY' | 'CONFIRMED' | 'NORMAL' | 'HIGH'
    sortKey: 'breakoutDistancePct',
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
      payload.availableSectors.forEach(function (s) {
        if (s) set[s] = true;
      });
    }
    (records || []).forEach(function (r) {
      if (r && r.sector) set[r.sector] = true;
    });
    return Object.keys(set).sort();
  }

  function filterRecords(records, state) {
    var st = state || dbState;
    var statusFilter = st.boxStatus || STATUS_BREAKOUT;
    var sec = st.sector || 'ALL';
    var q = String(st.search || '').trim().toLowerCase();
    var durBand = st.durationBand || 'ANY';
    var distBand = st.breakoutDistBand || 'ANY';
    var volMode = st.volumeFilter || 'ANY';

    return (records || []).filter(function (r) {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (sec !== 'ALL' && r.sector !== sec) return false;
      if (q) {
        var sym = String(r.symbol || '').toLowerCase();
        var comp = String(r.companyName || '').toLowerCase();
        if (sym.indexOf(q) === -1 && comp.indexOf(q) === -1) return false;
      }
      if (durBand !== 'ANY') {
        var dur = Number(r.duration);
        if (!isFinite(dur)) return false;
        if (durBand === 'SHORT' && !(dur <= 10)) return false;
        if (durBand === 'MEDIUM' && !(dur >= 11 && dur <= 20)) return false;
        if (durBand === 'EXTENDED' && !(dur > 20)) return false;
      }
      if (distBand !== 'ANY') {
        var bd = r.breakoutDistancePct;
        if (bd === null || bd === undefined || !isFinite(Number(bd))) return false;
        var bdNum = Number(bd);
        if (distBand === 'TIGHT' && !(bdNum <= 2.0)) return false;
        if (distBand === 'MODERATE' && !(bdNum > 2.0 && bdNum <= 5.0)) return false;
        if (distBand === 'EXTENDED' && !(bdNum > 5.0)) return false;
      }
      if (volMode !== 'ANY') {
        var vr = r.volumeRatio;
        if (vr === null || vr === undefined || !isFinite(Number(vr))) return false;
        var vrNum = Number(vr);
        if (volMode === 'CONFIRMED' && !r.volumeConfirmed) return false;
        if (volMode === 'NORMAL' && !(vrNum < 1.5)) return false;
        if (volMode === 'HIGH' && !(vrNum >= 2.0)) return false;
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
    var showBreakoutCols = statusView === STATUS_BREAKOUT || statusView === 'ALL';
    var showInvalidCol = statusView === STATUS_INVALIDATED;
    var cols = [
      { key: 'symbol', label: 'Symbol', align: 'left' },
      { key: 'companyName', label: 'Company Name', align: 'left' },
      { key: 'sector', label: 'Sector', align: 'left' },
      { key: 'close', label: 'Latest EOD Close', align: 'right' },
      { key: 'boxTop', label: 'Box Top', align: 'right' },
      { key: 'boxBottom', label: 'Box Bottom', align: 'right' },
      { key: 'boxHeightPct', label: 'Box Height (%)', align: 'right' },
      { key: 'duration', label: 'Box Duration (Sessions)', align: 'right' }
    ];
    if (showBreakoutCols) {
      cols.push({ key: 'breakoutDistancePct', label: 'Breakout Distance (%)', align: 'right' });
    }
    cols.push({ key: 'volumeRatio', label: 'Volume Confirmation', align: 'right' });
    cols.push({ key: 'formationDate', label: 'Box Formation Date', align: 'left' });
    if (showBreakoutCols) {
      cols.push({ key: 'breakoutDate', label: 'Breakout Date', align: 'left' });
    } else if (showInvalidCol) {
      cols.push({ key: 'invalidDate', label: 'Invalidated Date', align: 'left' });
    }
    cols.push({ key: 'status', label: 'Current Box Status', align: 'left' });
    return cols;
  }

  function statusBadgeHtml(status) {
    var UI = NS.UI;
    var cls = 'is-forming';
    if (status === STATUS_BREAKOUT) cls = 'is-breakout';
    else if (status === STATUS_CONFIRMED) cls = 'is-confirmed';
    else if (status === STATUS_INVALIDATED) cls = 'is-invalidated';
    return '<span class="mits-ms-db-status-pill ' + cls + '">' + UI.escapeHtml(status) + '</span>';
  }

  function defaultSortForStatus(statusView) {
    if (statusView === STATUS_BREAKOUT) return { key: 'breakoutDistancePct', dir: 'desc' };
    if (statusView === STATUS_CONFIRMED) return { key: 'boxHeightPct', dir: 'asc' };
    if (statusView === STATUS_INVALIDATED) return { key: 'invalidDate', dir: 'desc' };
    return { key: 'duration', dir: 'asc' };
  }

  function renderView(viewport, context) {
    var UI = NS.UI;
    if (dbState.isLoading) {
      viewport.innerHTML =
        '<div class="mits-ms-loading-box">' +
          '<div class="mits-ms-spinner"></div>' +
          '<div>Loading MITS Darvas Box Scanner (Daily NSE EOD)...</div>' +
        '</div>';
      return;
    }

    if (dbState.loadError) {
      viewport.innerHTML =
        '<div class="mits-ms-error-box">' +
          '<div style="font-size:17px;font-weight:700;color:#fca5a5;">Latest Darvas Box EOD data unavailable.</div>' +
          '<div style="font-size:13px;color:var(--mits-text-secondary);">' + UI.escapeHtml(dbState.loadError) + '</div>' +
          '<button type="button" class="mits-ms-btn mits-ms-btn-primary" id="mits-ms-db-retry">Retry Load</button>' +
        '</div>';
      var retryBtn = viewport.querySelector('#mits-ms-db-retry');
      if (retryBtn) {
        retryBtn.addEventListener('click', function () {
          dbState.cachedPayload = null;
          dbState.cachedToken = '';
          renderPage(viewport, context);
        });
      }
      return;
    }

    var payload = dbState.cachedPayload || {};
    var eodDate = (payload.meta && payload.meta.eodDate) || '—';
    var allRecords = Array.isArray(payload.records) ? payload.records : [];
    var summary = payload.summary || {
      universeEvaluated: 0,
      boxFormingCount: 0,
      boxConfirmedCount: 0,
      breakoutConfirmedCount: 0,
      freshBreakoutsToday: 0,
      volumeConfirmedBreakoutsCount: 0,
      normalVolumeBreakoutsCount: 0,
      boxInvalidatedCount: 0
    };
    var sectorsList = getAvailableSectors(payload, allRecords);

    var cols = getColumnsForStatus(dbState.boxStatus);
    var colKeys = {};
    cols.forEach(function (c) { colKeys[c.key] = true; });
    if (!colKeys[dbState.sortKey]) {
      var def = defaultSortForStatus(dbState.boxStatus);
      dbState.sortKey = def.key;
      dbState.sortDir = def.dir;
    }

    var filtered = filterRecords(allRecords, dbState);
    var sorted = sortRecords(filtered, dbState.sortKey, dbState.sortDir);
    var totalFiltered = sorted.length;
    var totalPages = Math.max(1, Math.ceil(totalFiltered / dbState.pageSize));
    if (dbState.page > totalPages) dbState.page = totalPages;
    if (dbState.page < 1) dbState.page = 1;
    var startIdx = (dbState.page - 1) * dbState.pageSize;
    var pageRows = sorted.slice(startIdx, startIdx + dbState.pageSize);

    function setBoxStatus(newStatus) {
      dbState.boxStatus = newStatus;
      var d = defaultSortForStatus(newStatus);
      dbState.sortKey = d.key;
      dbState.sortDir = d.dir;
      if (newStatus !== STATUS_BREAKOUT && newStatus !== 'ALL') {
        dbState.breakoutDistBand = 'ANY';
      }
      dbState.page = 1;
      renderView(viewport, context);
    }

    var tableContentHtml;
    if (allRecords.length === 0) {
      tableContentHtml = UI.emptyStateHtml(
        'No Active Darvas Boxes Today',
        'No NIFTY 500 EQ stocks matched Darvas Box criteria on ' + UI.escapeHtml(eodDate) + '.',
        ''
      );
    } else if (totalFiltered === 0) {
      tableContentHtml = UI.emptyStateHtml(
        'No Stocks Match Active Filters',
        'Try broadening Sector, Box Duration, Breakout Distance, or Volume Confirmation filters.',
        '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-db-empty-reset">Reset Filters</button>'
      );
    } else {
      var theadHtml = '<th style="width:40px;text-align:center;" title="Watchlist">&#9733;</th>' + cols.map(function (c) {
        var isSorted = dbState.sortKey === c.key;
        var arrow = isSorted ? (dbState.sortDir === 'asc' ? ' &#9650;' : ' &#9660;') : '';
        return '<th class="is-sortable ' + (isSorted ? 'is-sorted ' : '') + (c.align === 'right' ? 'mits-ms-th-right' : '') + '" data-db-sort="' + c.key + '">' +
          UI.escapeHtml(c.label) + arrow +
        '</th>';
      }).join('');

      var tbodyHtml = pageRows.map(function (r) {
        var starHtml = NS.WatchlistAlerts
          ? NS.WatchlistAlerts.starButtonHtml(r.symbol, { companyName: r.companyName })
          : '';
        var volVal = (r.volumeRatio !== null && r.volumeRatio !== undefined && isFinite(Number(r.volumeRatio)))
          ? Number(r.volumeRatio).toFixed(2) + 'x'
          : '&mdash;';
        var volBadge = r.volumeConfirmed
          ? '<span class="mits-ms-db-vol-badge is-confirmed">Vol &ge;1.5x</span>'
          : '<span class="mits-ms-db-vol-badge is-normal">Normal</span>';
        var showBreakoutCols = dbState.boxStatus === STATUS_BREAKOUT || dbState.boxStatus === 'ALL';
        var showInvalidCol = dbState.boxStatus === STATUS_INVALIDATED;

        var boDistCell = showBreakoutCols
          ? '<td class="mits-ms-td-right">' +
              (r.breakoutDistancePct !== null && r.breakoutDistancePct !== undefined
                ? '<span class="mits-ms-db-dist-badge">+' + Number(r.breakoutDistancePct).toFixed(2) + '%</span>'
                : '<span class="mits-ms-muted">&mdash;</span>') +
            '</td>'
          : '';

        var boDateCell = showBreakoutCols
          ? '<td class="mits-ms-num" style="white-space:nowrap;">' +
              (r.breakoutDate
                ? UI.escapeHtml(r.breakoutDate) + (r.isFreshBreakoutToday ? '<span class="mits-ms-db-fresh-pill">TODAY</span>' : '')
                : '<span class="mits-ms-muted">&mdash;</span>') +
            '</td>'
          : (showInvalidCol
              ? '<td class="mits-ms-num" style="white-space:nowrap;color:#fca5a5;">' + UI.escapeHtml(r.invalidDate || '—') + '</td>'
              : '');

        return '<tr class="is-clickable" data-db-symbol="' + UI.escapeHtml(r.symbol) + '">' +
          '<td style="text-align:center;">' + starHtml + '</td>' +
          '<td><button type="button" class="mits-ms-stock-link" data-db-symbol="' + UI.escapeHtml(r.symbol) + '"><span class="mits-ms-stock-sym">' + UI.escapeHtml(r.symbol) + '</span></button></td>' +
          '<td style="color:var(--mits-text-secondary);">' + UI.escapeHtml(r.companyName) + '</td>' +
          '<td><span class="mits-ms-muted" style="font-size:12px;">' + UI.escapeHtml(r.sector) + '</span></td>' +
          '<td class="mits-ms-td-right mits-ms-num" style="font-weight:700;">' + UI.fmtCurrency(r.close) + '</td>' +
          '<td class="mits-ms-td-right mits-ms-num">' + UI.fmtCurrency(r.boxTop) + '</td>' +
          '<td class="mits-ms-td-right mits-ms-num">' + UI.fmtCurrency(r.boxBottom) + '</td>' +
          '<td class="mits-ms-td-right mits-ms-num">' + Number(r.boxHeightPct).toFixed(2) + '%</td>' +
          '<td class="mits-ms-td-right mits-ms-num">' + Number(r.duration) + 'd</td>' +
          boDistCell +
          '<td class="mits-ms-td-right"><div class="mits-ms-db-vol-wrap"><span class="mits-ms-num" style="font-weight:600;">' + volVal + '</span>' + volBadge + '</div></td>' +
          '<td class="mits-ms-num" style="white-space:nowrap;">' + UI.escapeHtml(r.formationDate || '—') + '</td>' +
          boDateCell +
          '<td>' + statusBadgeHtml(r.status) + '</td>' +
        '</tr>';
      }).join('');

      tableContentHtml =
        '<div class="mits-ms-table-wrap">' +
          '<table class="mits-ms-table mits-ms-db-table">' +
            '<thead><tr>' + theadHtml + '</tr></thead>' +
            '<tbody>' + tbodyHtml + '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="mits-ms-pagination">' +
          '<div>Showing <strong class="mits-ms-num">' + (startIdx + 1) + '&ndash;' + Math.min(totalFiltered, startIdx + pageRows.length) + '</strong> of <strong class="mits-ms-num">' + totalFiltered + '</strong> stocks</div>' +
          '<div class="mits-ms-page-btns">' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-db-prev"' + (dbState.page <= 1 ? ' disabled' : '') + '>Prev</button>' +
            '<span class="mits-ms-num" style="padding:0 6px;color:var(--mits-text-secondary);">Page ' + dbState.page + ' / ' + totalPages + '</span>' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-db-next"' + (dbState.page >= totalPages ? ' disabled' : '') + '>Next</button>' +
          '</div>' +
        '</div>';
    }

    var boDistDisabled = dbState.boxStatus !== STATUS_BREAKOUT && dbState.boxStatus !== 'ALL';

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-db-method">' +
          '<strong>MITS Darvas Box Theory &amp; EOD Adaptation:</strong> Seeds candidate ceilings on new 50-session highs above 50-DMA, ' +
          'requires <strong>3 completed EOD sessions</strong> holding Box Top and <strong>3 sessions</strong> holding Box Bottom (practical EOD rule), ' +
          'with 2%&ndash;20% box containment and corporate-action discontinuity reset. ' +
          '<strong>Breakout rule:</strong> Completed EOD Close &gt; Confirmed Box Top (price-based only; <strong>1.5x 20D Avg Volume</strong> is a Volume Confirmation indicator, not a breakout gate).' +
        '</div>' +

        '<div class="mits-ms-db-kpis">' +
          '<button type="button" class="mits-ms-db-kpi ' + (dbState.boxStatus === STATUS_FORMING ? 'is-active' : '') + '" data-db-kpi-status="' + STATUS_FORMING + '">' +
            '<span class="mits-ms-db-kpi-label">Box Forming Stocks</span>' +
            '<span class="mits-ms-db-kpi-val" style="color:#fcd34d;">' + summary.boxFormingCount + '</span>' +
            '<span class="mits-ms-db-kpi-sub">Candidate ceiling/floor developing</span>' +
          '</button>' +
          '<button type="button" class="mits-ms-db-kpi ' + (dbState.boxStatus === STATUS_CONFIRMED ? 'is-active' : '') + '" data-db-kpi-status="' + STATUS_CONFIRMED + '">' +
            '<span class="mits-ms-db-kpi-label">Confirmed Boxes</span>' +
            '<span class="mits-ms-db-kpi-val" style="color:#93c5fd;">' + summary.boxConfirmedCount + '</span>' +
            '<span class="mits-ms-db-kpi-sub">Locked Box Top &amp; Bottom awaiting breakout</span>' +
          '</button>' +
          '<button type="button" class="mits-ms-db-kpi ' + (dbState.boxStatus === STATUS_BREAKOUT ? 'is-active' : '') + '" data-db-kpi-status="' + STATUS_BREAKOUT + '">' +
            '<span class="mits-ms-db-kpi-label">Confirmed Breakouts</span>' +
            '<span class="mits-ms-db-kpi-val" style="color:var(--mits-emerald);">' + summary.breakoutConfirmedCount + '</span>' +
            '<span class="mits-ms-db-kpi-sub">' + summary.freshBreakoutsToday + ' today &middot; ' + summary.volumeConfirmedBreakoutsCount + ' vol-confirmed / ' + summary.normalVolumeBreakoutsCount + ' normal</span>' +
          '</button>' +
          '<button type="button" class="mits-ms-db-kpi ' + (dbState.boxStatus === STATUS_INVALIDATED ? 'is-active' : '') + '" data-db-kpi-status="' + STATUS_INVALIDATED + '">' +
            '<span class="mits-ms-db-kpi-label">Invalidated Boxes</span>' +
            '<span class="mits-ms-db-kpi-val" style="color:#fca5a5;">' + summary.boxInvalidatedCount + '</span>' +
            '<span class="mits-ms-db-kpi-sub">Closed below confirmed Box Bottom (5d window)</span>' +
          '</button>' +
        '</div>' +

        '<div class="mits-ms-db-tabs" role="tablist" aria-label="Darvas Box Lifecycle Views">' +
          '<button type="button" role="tab" class="mits-ms-db-tab ' + (dbState.boxStatus === STATUS_FORMING ? 'is-active' : '') + '" data-db-tab="' + STATUS_FORMING + '">' +
            '<span>Box Forming</span><span class="mits-ms-db-tab-count">' + summary.boxFormingCount + '</span>' +
          '</button>' +
          '<button type="button" role="tab" class="mits-ms-db-tab ' + (dbState.boxStatus === STATUS_CONFIRMED ? 'is-active' : '') + '" data-db-tab="' + STATUS_CONFIRMED + '">' +
            '<span>Box Confirmed</span><span class="mits-ms-db-tab-count">' + summary.boxConfirmedCount + '</span>' +
          '</button>' +
          '<button type="button" role="tab" class="mits-ms-db-tab ' + (dbState.boxStatus === STATUS_BREAKOUT ? 'is-active' : '') + '" data-db-tab="' + STATUS_BREAKOUT + '">' +
            '<span>Breakout Confirmed</span><span class="mits-ms-db-tab-count">' + summary.breakoutConfirmedCount + '</span>' +
          '</button>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group">' +
              '<div class="mits-ms-card-title">Darvas Box &mdash; ' + UI.escapeHtml(dbState.boxStatus === 'ALL' ? 'All Tracked States' : dbState.boxStatus) + '</div>' +
              '<div class="mits-ms-card-subtitle">Completed NSE EOD OHLCV &middot; Evaluated ' + summary.universeEvaluated + ' NIFTY 500 EQ stocks</div>' +
            '</div>' +
            '<span class="mits-ms-badge mits-ms-badge-elite">NSE EOD ' + UI.escapeHtml(eodDate) + '</span>' +
          '</div>' +
          '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:12px;">' +
            '<div class="mits-ms-db-toolbar">' +
              '<div class="mits-ms-db-field" style="flex:1 1 190px;">' +
                '<label class="mits-ms-db-field-label" for="mits-ms-db-search">Search Symbol / Company</label>' +
                '<input id="mits-ms-db-search" type="search" class="mits-ms-input" placeholder="e.g. MEDANTA, ACE..." value="' + UI.escapeHtml(dbState.search) + '" />' +
              '</div>' +
              '<div class="mits-ms-db-field">' +
                '<label class="mits-ms-db-field-label" for="mits-ms-db-sector">Sector</label>' +
                '<select id="mits-ms-db-sector" class="mits-ms-select">' +
                  '<option value="ALL"' + (dbState.sector === 'ALL' ? ' selected' : '') + '>All Sectors</option>' +
                  sectorsList.map(function (sec) {
                    return '<option value="' + UI.escapeHtml(sec) + '"' + (dbState.sector === sec ? ' selected' : '') + '>' + UI.escapeHtml(sec) + '</option>';
                  }).join('') +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-db-field">' +
                '<label class="mits-ms-db-field-label" for="mits-ms-db-status">Box Status</label>' +
                '<select id="mits-ms-db-status" class="mits-ms-select">' +
                  '<option value="' + STATUS_BREAKOUT + '"' + (dbState.boxStatus === STATUS_BREAKOUT ? ' selected' : '') + '>Breakout Confirmed</option>' +
                  '<option value="' + STATUS_CONFIRMED + '"' + (dbState.boxStatus === STATUS_CONFIRMED ? ' selected' : '') + '>Box Confirmed</option>' +
                  '<option value="' + STATUS_FORMING + '"' + (dbState.boxStatus === STATUS_FORMING ? ' selected' : '') + '>Box Forming</option>' +
                  '<option value="' + STATUS_INVALIDATED + '"' + (dbState.boxStatus === STATUS_INVALIDATED ? ' selected' : '') + '>Box Invalidated</option>' +
                  '<option value="ALL"' + (dbState.boxStatus === 'ALL' ? ' selected' : '') + '>All Tracked States</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-db-field">' +
                '<label class="mits-ms-db-field-label" for="mits-ms-db-duration">Box Duration</label>' +
                '<select id="mits-ms-db-duration" class="mits-ms-select">' +
                  '<option value="ANY"' + (dbState.durationBand === 'ANY' ? ' selected' : '') + '>Any Duration</option>' +
                  '<option value="SHORT"' + (dbState.durationBand === 'SHORT' ? ' selected' : '') + '>&le; 10 Sessions</option>' +
                  '<option value="MEDIUM"' + (dbState.durationBand === 'MEDIUM' ? ' selected' : '') + '>11&ndash;20 Sessions</option>' +
                  '<option value="EXTENDED"' + (dbState.durationBand === 'EXTENDED' ? ' selected' : '') + '>&gt; 20 Sessions</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-db-field">' +
                '<label class="mits-ms-db-field-label" for="mits-ms-db-dist">Breakout Distance</label>' +
                '<select id="mits-ms-db-dist" class="mits-ms-select"' + (boDistDisabled ? ' disabled title="Applies to Breakout Confirmed view"' : '') + '>' +
                  '<option value="ANY"' + (dbState.breakoutDistBand === 'ANY' ? ' selected' : '') + '>Any Distance</option>' +
                  '<option value="TIGHT"' + (dbState.breakoutDistBand === 'TIGHT' ? ' selected' : '') + '>&le; 2% Above Top</option>' +
                  '<option value="MODERATE"' + (dbState.breakoutDistBand === 'MODERATE' ? ' selected' : '') + '>2%&ndash;5% Above Top</option>' +
                  '<option value="EXTENDED"' + (dbState.breakoutDistBand === 'EXTENDED' ? ' selected' : '') + '>&gt; 5% Above Top</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-db-field">' +
                '<label class="mits-ms-db-field-label" for="mits-ms-db-vol">Volume Confirmation</label>' +
                '<select id="mits-ms-db-vol" class="mits-ms-select">' +
                  '<option value="ANY"' + (dbState.volumeFilter === 'ANY' ? ' selected' : '') + '>Any Volume</option>' +
                  '<option value="CONFIRMED"' + (dbState.volumeFilter === 'CONFIRMED' ? ' selected' : '') + '>Confirmed (&ge; 1.5x 20D Avg)</option>' +
                  '<option value="NORMAL"' + (dbState.volumeFilter === 'NORMAL' ? ' selected' : '') + '>Normal Volume (&lt; 1.5x)</option>' +
                  '<option value="HIGH"' + (dbState.volumeFilter === 'HIGH' ? ' selected' : '') + '>High Volume (&ge; 2.0x)</option>' +
                '</select>' +
              '</div>' +
              '<div class="mits-ms-db-field">' +
                '<span class="mits-ms-db-field-label" style="visibility:hidden;">Reset</span>' +
                '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-db-reset">Reset</button>' +
              '</div>' +
            '</div>' +
            tableContentHtml +
          '</div>' +
        '</div>' +
      '</div>';

    function resetFilters() {
      dbState.sector = 'ALL';
      dbState.search = '';
      dbState.durationBand = 'ANY';
      dbState.breakoutDistBand = 'ANY';
      dbState.volumeFilter = 'ANY';
      dbState.page = 1;
      renderView(viewport, context);
    }

    viewport.querySelectorAll('[data-db-kpi-status]').forEach(function (el) {
      el.addEventListener('click', function () {
        var st = el.getAttribute('data-db-kpi-status');
        if (st) setBoxStatus(st);
      });
    });

    viewport.querySelectorAll('[data-db-tab]').forEach(function (el) {
      el.addEventListener('click', function () {
        var st = el.getAttribute('data-db-tab');
        if (st) setBoxStatus(st);
      });
    });

    var searchEl = viewport.querySelector('#mits-ms-db-search');
    if (searchEl) {
      searchEl.addEventListener('input', function (e) {
        var pos = e.target.selectionStart;
        dbState.search = e.target.value;
        dbState.page = 1;
        renderView(viewport, context);
        var nextSearch = viewport.querySelector('#mits-ms-db-search');
        if (nextSearch) {
          nextSearch.focus();
          if (typeof pos === 'number') {
            try { nextSearch.setSelectionRange(pos, pos); } catch (err) { /* ignore */ }
          }
        }
      });
    }

    var sectorEl = viewport.querySelector('#mits-ms-db-sector');
    if (sectorEl) {
      sectorEl.addEventListener('change', function (e) {
        dbState.sector = e.target.value || 'ALL';
        dbState.page = 1;
        renderView(viewport, context);
      });
    }

    var statusEl = viewport.querySelector('#mits-ms-db-status');
    if (statusEl) {
      statusEl.addEventListener('change', function (e) {
        setBoxStatus(e.target.value || STATUS_BREAKOUT);
      });
    }

    var durEl = viewport.querySelector('#mits-ms-db-duration');
    if (durEl) {
      durEl.addEventListener('change', function (e) {
        dbState.durationBand = e.target.value || 'ANY';
        dbState.page = 1;
        renderView(viewport, context);
      });
    }

    var distEl = viewport.querySelector('#mits-ms-db-dist');
    if (distEl) {
      distEl.addEventListener('change', function (e) {
        dbState.breakoutDistBand = e.target.value || 'ANY';
        dbState.page = 1;
        renderView(viewport, context);
      });
    }

    var volEl = viewport.querySelector('#mits-ms-db-vol');
    if (volEl) {
      volEl.addEventListener('change', function (e) {
        dbState.volumeFilter = e.target.value || 'ANY';
        dbState.page = 1;
        renderView(viewport, context);
      });
    }

    var resetBtn = viewport.querySelector('#mits-ms-db-reset');
    if (resetBtn) resetBtn.addEventListener('click', resetFilters);
    var emptyResetBtn = viewport.querySelector('#mits-ms-db-empty-reset');
    if (emptyResetBtn) emptyResetBtn.addEventListener('click', resetFilters);

    viewport.querySelectorAll('[data-db-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-db-sort');
        if (dbState.sortKey === key) {
          dbState.sortDir = dbState.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          dbState.sortKey = key;
          dbState.sortDir = (key === 'symbol' || key === 'companyName' || key === 'sector' || key === 'status') ? 'asc' : 'desc';
        }
        dbState.page = 1;
        renderView(viewport, context);
      });
    });

    var prevBtn = viewport.querySelector('#mits-ms-db-prev');
    if (prevBtn) prevBtn.addEventListener('click', function () { dbState.page -= 1; renderView(viewport, context); });
    var nextBtn = viewport.querySelector('#mits-ms-db-next');
    if (nextBtn) nextBtn.addEventListener('click', function () { dbState.page += 1; renderView(viewport, context); });

    viewport.querySelectorAll('tr[data-db-symbol], button.mits-ms-stock-link[data-db-symbol]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('.mits-ms-wl-star-btn')) return;
        e.stopPropagation();
        var sym = el.getAttribute('data-db-symbol');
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

    if (dbState.cachedPayload && dbState.cachedToken === token) {
      dbState.isLoading = false;
      dbState.loadError = null;
      renderView(viewport, context);
      return;
    }

    dbState.isLoading = true;
    dbState.loadError = null;
    renderView(viewport, context);

    if (!NS.DataAdapter || typeof NS.DataAdapter.loadDarvasBoxData !== 'function') {
      dbState.isLoading = false;
      dbState.loadError = 'DataAdapter.loadDarvasBoxData is unavailable.';
      renderView(viewport, context);
      return;
    }

    var expectedDate = manifest && manifest.eodDate ? manifest.eodDate : '';
    NS.DataAdapter.loadDarvasBoxData(expectedDate).then(function (res) {
      dbState.isLoading = false;
      if (!res || !res.ok || !res.data) {
        dbState.cachedPayload = null;
        dbState.cachedToken = '';
        dbState.loadError = (res && res.message) || 'Failed to load Darvas Box EOD JSON.';
      } else {
        dbState.cachedPayload = res.data;
        dbState.cachedToken = token;
        dbState.loadError = null;
      }
      renderView(viewport, context);
    });
  }

  NS.DarvasBox = {
    filterRecords: filterRecords,
    sortRecords: sortRecords,
    getColumnsForStatus: getColumnsForStatus,
    renderPage: renderPage
  };
})(window);
