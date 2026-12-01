/**
 * MITS 360° - Momentum Survival Engine
 * Main Application Controller (Shared Architecture for Antigravity & WordPress)
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var appState = {
    activePage: 'overview',
    activeProfile: 'swing', // 'swing' | 'positional'
    selectedSymbol: 'BEL',
    dataBundle: null,
    loadError: null,
    isLoading: true,
    leadersFilter: {
      search: '',
      sector: 'ALL',
      category: 'ALL',
      minScore: '',
      maxScore: '',
      sortKey: 'rank',
      sortDir: 'asc',
      page: 1,
      pageSize: 10
    },
    risingProfileFilter: 'ALL',
    weakeningProfileFilter: 'ALL',
    survivalFilter: 'ALL',
    backtestConfig: {
      strategy: 'MITS V1.0 Composite Momentum',
      profile: 'swing',
      portfolioSize: '20 Equal-Weighted Stocks',
      rebalance: 'Weekly (Friday EOD)',
      benchmark: 'NIFTY 500 TRI',
      costBps: '15'
    }
  };

  function getRoot() {
    return document.getElementById('mits-ms-app');
  }

  function getActiveRankings() {
    if (!appState.dataBundle) return [];
    return appState.activeProfile === 'positional'
      ? appState.dataBundle.positionalRankings.records
      : appState.dataBundle.swingRankings.records;
  }

  function getAllUniqueStocksForSearch() {
    if (!appState.dataBundle) return [];
    var map = {};
    appState.dataBundle.swingRankings.records.forEach(function (r) { map[r.symbol] = r; });
    appState.dataBundle.positionalRankings.records.forEach(function (r) { if (!map[r.symbol]) map[r.symbol] = r; });
    return Object.keys(map).sort().map(function (k) { return map[k]; });
  }

  function navigateTo(pageId, opts) {
    opts = opts || {};
    if (opts.symbol) appState.selectedSymbol = String(opts.symbol).toUpperCase();
    if (opts.sectorFilter) {
      appState.leadersFilter.sector = opts.sectorFilter;
      appState.leadersFilter.page = 1;
    }
    appState.activePage = NS.Navigation.PAGES[pageId] ? pageId : 'overview';
    var root = getRoot();
    NS.Navigation.openMobileSidebar(root, false);
    renderApp();
    var ws = root ? root.querySelector('.mits-ms-workspace') : null;
    if (ws && typeof ws.scrollIntoView === 'function' && global.scrollY > 120) {
      ws.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function renderNoticeAndHeader() {
    var root = getRoot();
    if (!root) return;
    var UI = NS.UI;
    var meta = appState.dataBundle ? appState.dataBundle.overview.meta : null;
    var pageMeta = NS.Navigation.getPageMeta(appState.activePage);

    root.querySelector('#mits-ms-page-kicker').textContent = pageMeta.kicker;
    root.querySelector('#mits-ms-page-title').textContent = pageMeta.title;
    NS.Navigation.syncSidebarHighlight(root, appState.activePage);

    // Update Profile Switcher UI
    root.querySelectorAll('.mits-ms-profile-btn').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-profile') === appState.activeProfile);
    });

    // EOD Header Status Pill
    var eodDateEl = root.querySelector('#mits-ms-header-eod-date');
    var statusDot = root.querySelector('#mits-ms-header-status-dot');
    var statusText = root.querySelector('#mits-ms-header-status-text');
    var sbEod = root.querySelector('#mits-ms-sb-eod-date');
    var sbUpd = root.querySelector('#mits-ms-sb-updated');
    var sbSrc = root.querySelector('#mits-ms-sb-source');

    if (appState.loadError) {
      eodDateEl.textContent = 'Unavailable';
      statusDot.className = 'mits-ms-dot is-red';
      statusText.textContent = 'Data Unavailable';
      if (sbEod) sbEod.textContent = 'Unavailable';
      if (sbUpd) sbUpd.textContent = 'Failed';
      if (sbSrc) sbSrc.textContent = 'Disconnected';
    } else if (meta) {
      eodDateEl.textContent = meta.eodDate;
      var isStale = meta.dataStatus === 'STALE_EOD';
      statusDot.className = 'mits-ms-dot ' + (isStale ? 'is-amber' : 'is-green');
      statusText.textContent = isStale ? 'STALE EOD' : 'VALID EOD';
      if (sbEod) sbEod.textContent = meta.eodDate;
      if (sbUpd) sbUpd.textContent = meta.lastUpdatedUtc;
      if (sbSrc) sbSrc.textContent = meta.dataSource || 'NSE EOD JSON';
    }

    // Notice Banner
    var noticeEl = root.querySelector('#mits-ms-notice-bar');
    if (appState.loadError) {
      noticeEl.className = 'mits-ms-notice-bar is-error';
      noticeEl.innerHTML =
        '<div><strong>DATA RELIABILITY ALERT:</strong> ' + UI.escapeHtml(appState.loadError.message) + '</div>' +
        '<div style="display:flex;gap:8px;">' +
          '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-retry-load">Retry Endpoint</button>' +
          '<button type="button" class="mits-ms-btn mits-ms-btn-sm mits-ms-btn-primary" id="mits-ms-notice-cfg">Configure Endpoint</button>' +
        '</div>';
      noticeEl.querySelector('#mits-ms-retry-load').addEventListener('click', loadDashboard);
      noticeEl.querySelector('#mits-ms-notice-cfg').addEventListener('click', openSettingsModal);
    } else if (meta) {
      var staleWarn = meta.dataStatus === 'STALE_EOD';
      noticeEl.className = 'mits-ms-notice-bar ' + (staleWarn ? 'is-demo' : 'is-live');
      noticeEl.innerHTML =
        '<div><strong>NSE EOD PRODUCTION FEED (' + UI.escapeHtml(meta.calculationVersion || 'V1.0') + '):</strong> ' +
        (staleWarn ? 'Stale EOD snapshot detected for ' : 'Completed EOD snapshot for ') +
        UI.escapeHtml(meta.eodDate) + ' &middot; ' + UI.escapeHtml(meta.universe) + '.</div>' +
        '<div class="mits-ms-num" style="font-size:11.5px;">Profile: <strong>' + UI.escapeHtml(appState.activeProfile.toUpperCase()) + '</strong> &middot; Updated: ' + UI.escapeHtml(meta.lastUpdatedUtc) + '</div>';
    }
  }

  function eodBadge(meta) {
    var dt = meta && meta.eodDate ? meta.eodDate : 'EOD';
    return '<span class="mits-ms-badge mits-ms-badge-elite">NSE EOD ' + NS.UI.escapeHtml(dt) + '</span>';
  }

  function renderOverviewPage(viewport) {
    var UI = NS.UI;
    var bundle = appState.dataBundle;
    var meta = bundle.overview.meta;
    var prof = bundle.overview.profiles[appState.activeProfile];
    var k = prof.kpis;
    var rankings = getActiveRankings();
    var leadersTop = rankings.slice(0, 6);
    var risingTop = bundle.rising.records.filter(function (r) { return r.profile === appState.activeProfile; }).slice(0, 5);
    var weakeningTop = bundle.weakening.records.filter(function (r) { return r.profile === appState.activeProfile; }).slice(0, 5);

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-kpi-grid">' +
          kpiCard('Total Stocks Tracked', k.totalStocksTracked, 'NIFTY 500 (EQ Series)', 'neutral') +
          kpiCard('Elite Momentum (85–100)', k.eliteMomentumStocks, ((k.eliteMomentumStocks / k.totalStocksTracked) * 100).toFixed(1) + '% of universe', 'pos') +
          kpiCard('Strong Momentum (75–84)', k.strongMomentumStocks, ((k.strongMomentumStocks / k.totalStocksTracked) * 100).toFixed(1) + '% of universe', 'pos') +
          kpiCard('Emerging (65–74)', k.emergingMomentumStocks, 'Early trend candidates', 'blue') +
          kpiCard('Weakening / Watch', k.weakeningStocks, 'Score 50–64 caution zone', 'warn') +
          kpiCard('Market Momentum Health', k.marketMomentumHealth.toFixed(1), k.healthLabel, 'pos') +
        '</div>' +

        '<div class="mits-ms-grid-asym">' +
          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header">' +
              '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Market Momentum Health Gauge</div><div class="mits-ms-card-subtitle">' + UI.escapeHtml(prof.profileName) + ' (' + UI.escapeHtml(prof.horizon) + ') &middot; Completed EOD</div></div>' +
              eodBadge(meta) +
            '</div>' +
            '<div class="mits-ms-card-body">' +
              '<div id="mits-ms-ov-gauge"></div>' +
              '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px;padding-top:12px;border-top:1px solid var(--mits-border-subtle);text-align:center;">' +
                '<div><div class="mits-ms-muted" style="font-size:11px;">&gt; 50 DMA</div><div class="mits-ms-num" style="font-weight:700;">' + prof.eodSummary.pctAbove50Dma + '%</div></div>' +
                '<div><div class="mits-ms-muted" style="font-size:11px;">&gt; 200 DMA</div><div class="mits-ms-num" style="font-weight:700;">' + prof.eodSummary.pctAbove200Dma + '%</div></div>' +
                '<div><div class="mits-ms-muted" style="font-size:11px;">Median Score</div><div class="mits-ms-num" style="font-weight:700;">' + prof.eodSummary.medianUniverseScore + '</div></div>' +
              '</div>' +
            '</div>' +
          '</div>' +

          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header">' +
              '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Momentum Score Distribution</div><div class="mits-ms-card-subtitle">Approved V1.0 Classification Tiers (Eligibility scored separately)</div></div>' +
              '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-ov-to-leaders">Open Full Rankings</button>' +
            '</div>' +
            '<div class="mits-ms-card-body" id="mits-ms-ov-dist"></div>' +
          '</div>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Momentum Lifecycle Distribution</div><div class="mits-ms-card-subtitle">5-Stage Structural Trend Progression (Separate from Composite Momentum Score)</div></div>' +
          '</div>' +
          '<div class="mits-ms-card-body" id="mits-ms-ov-lifecycle"></div>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Sector Momentum Heatmap</div><div class="mits-ms-card-subtitle">Click any sector tile to filter Momentum Leaders</div></div>' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-ov-to-sectors">Sector Analytics</button>' +
          '</div>' +
          '<div class="mits-ms-card-body" id="mits-ms-ov-heatmap"></div>' +
        '</div>' +

        '<div class="mits-ms-grid-2">' +
          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header">' +
              '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Daily Momentum Leaders (' + UI.escapeHtml(appState.activeProfile.toUpperCase()) + ')</div><div class="mits-ms-card-subtitle">Top ranked NIFTY 500 equities &middot; Click stock for Deep Dive</div></div>' +
            '</div>' +
            '<div class="mits-ms-table-wrap"><table class="mits-ms-table"><thead><tr><th>Rank</th><th>Symbol</th><th>Score</th><th class="mits-ms-th-right">1M</th><th class="mits-ms-th-right">RS</th><th>Stage</th></tr></thead><tbody>' +
            leadersTop.map(function (r) {
              return '<tr class="is-clickable" data-symbol="' + UI.escapeHtml(r.symbol) + '">' +
                '<td class="mits-ms-num"><strong>#' + r.rank + '</strong></td>' +
                '<td><strong>' + UI.escapeHtml(r.symbol) + '</strong><div class="mits-ms-stock-name">' + UI.escapeHtml(r.sector) + '</div></td>' +
                '<td>' + UI.scoreCellHtml(r.momentumScore) + '</td>' +
                '<td class="mits-ms-td-right">' + UI.fmtSignedPct(r.returns['1M']) + '</td>' +
                '<td class="mits-ms-td-right mits-ms-num">' + r.relativeStrength.toFixed(1) + '</td>' +
                '<td>' + UI.lifecycleBadge(r.lifecycleStage) + '</td>' +
              '</tr>';
            }).join('') +
            '</tbody></table></div>' +
          '</div>' +

          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header">' +
              '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Biggest Rank Improvements</div><div class="mits-ms-card-subtitle">Fastest upward movers across EOD snapshots</div></div>' +
              '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-ov-to-rising">View All Rising</button>' +
            '</div>' +
            '<div class="mits-ms-table-wrap"><table class="mits-ms-table"><thead><tr><th>Symbol</th><th class="mits-ms-th-right">Rank</th><th class="mits-ms-th-right">Gain</th><th class="mits-ms-th-right">Score &#916;</th><th>Stage</th></tr></thead><tbody>' +
            risingTop.map(function (r) {
              return '<tr class="is-clickable" data-symbol="' + UI.escapeHtml(r.symbol) + '">' +
                '<td><strong>' + UI.escapeHtml(r.symbol) + '</strong><div class="mits-ms-stock-name">' + UI.escapeHtml(r.companyName) + '</div></td>' +
                '<td class="mits-ms-td-right mits-ms-num">#' + r.currentRank + '</td>' +
                '<td class="mits-ms-td-right">' + UI.fmtRankDelta(r.rankImprovement) + '</td>' +
                '<td class="mits-ms-td-right mits-ms-num">' + (r.scoreChange != null ? '<span class="mits-ms-pos">+' + r.scoreChange.toFixed(1) + '</span>' : '—') + '</td>' +
                '<td>' + UI.lifecycleBadge(r.lifecycleStage) + '</td>' +
              '</tr>';
            }).join('') +
            '</tbody></table></div>' +
          '</div>' +
        '</div>' +

        '<div class="mits-ms-grid-2">' +
          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header">' +
              '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Momentum Weakening Alerts</div><div class="mits-ms-card-subtitle">Rank deterioration, exhaustion &amp; structural breakdowns</div></div>' +
              '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-ov-to-weakening">View Weakening</button>' +
            '</div>' +
            '<div class="mits-ms-table-wrap"><table class="mits-ms-table"><thead><tr><th>Symbol</th><th class="mits-ms-th-right">Rank &#916;</th><th class="mits-ms-th-right">RS &#916;</th><th>Alert</th><th>Stage</th></tr></thead><tbody>' +
            weakeningTop.map(function (r) {
              return '<tr class="is-clickable" data-symbol="' + UI.escapeHtml(r.symbol) + '">' +
                '<td><strong>' + UI.escapeHtml(r.symbol) + '</strong><div class="mits-ms-stock-name">' + UI.escapeHtml(r.sector) + '</div></td>' +
                '<td class="mits-ms-td-right">' + UI.fmtRankDelta(r.rankDeterioration) + '</td>' +
                '<td class="mits-ms-td-right">' + UI.fmtSignedPct(r.rsDecline) + '</td>' +
                '<td style="font-size:11.5px;color:#fbbf24;">' + UI.escapeHtml(r.breakdownAlert) + '</td>' +
                '<td>' + UI.lifecycleBadge(r.lifecycleStage) + '</td>' +
              '</tr>';
            }).join('') +
            '</tbody></table></div>' +
          '</div>' +

          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header">' +
              '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Swing vs Positional Profile Summary &amp; EOD Info</div><div class="mits-ms-card-subtitle">Dual-profile architecture sharing unified NSE EOD data</div></div>' +
            '</div>' +
            '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:12px;">' +
              '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">' +
                '<div style="padding:12px;border-radius:8px;background:var(--mits-bg-surface-2);border:1px solid ' + (appState.activeProfile === 'swing' ? 'var(--mits-green-border)' : 'var(--mits-border-subtle)') + ';">' +
                  '<div style="font-size:12px;font-weight:700;color:var(--mits-emerald);">SWING MOMENTUM</div>' +
                  '<div style="font-size:11.5px;color:var(--mits-text-secondary);margin-top:4px;">2–8 Weeks &middot; Weekly Rebalance</div>' +
                  '<div style="font-size:11.5px;color:var(--mits-text-muted);margin-top:4px;">Elite: <strong class="mits-ms-num">' + bundle.overview.profiles.swing.kpis.eliteMomentumStocks + '</strong> &middot; Health: <strong class="mits-ms-num">' + bundle.overview.profiles.swing.kpis.marketMomentumHealth + '</strong></div>' +
                '</div>' +
                '<div style="padding:12px;border-radius:8px;background:var(--mits-bg-surface-2);border:1px solid ' + (appState.activeProfile === 'positional' ? 'var(--mits-green-border)' : 'var(--mits-border-subtle)') + ';">' +
                  '<div style="font-size:12px;font-weight:700;color:var(--mits-teal);">POSITIONAL MOMENTUM</div>' +
                  '<div style="font-size:11.5px;color:var(--mits-text-secondary);margin-top:4px;">3–12 Months &middot; Monthly Rebalance</div>' +
                  '<div style="font-size:11.5px;color:var(--mits-text-muted);margin-top:4px;">Elite: <strong class="mits-ms-num">' + bundle.overview.profiles.positional.kpis.eliteMomentumStocks + '</strong> &middot; Health: <strong class="mits-ms-num">' + bundle.overview.profiles.positional.kpis.marketMomentumHealth + '</strong></div>' +
                '</div>' +
              '</div>' +
              '<div style="padding:12px;border-radius:8px;background:rgba(8,13,23,0.55);border:1px solid var(--mits-border-subtle);font-size:12px;display:grid;grid-template-columns:1fr 1fr;gap:8px;">' +
                '<div><span class="mits-ms-muted">Latest EOD Date:</span> <strong class="mits-ms-num">' + UI.escapeHtml(bundle.overview.meta.eodDate) + '</strong></div>' +
                '<div><span class="mits-ms-muted">Data Status:</span> <strong>' + UI.escapeHtml(bundle.overview.meta.dataStatus) + '</strong></div>' +
                '<div><span class="mits-ms-muted">Last Update UTC:</span> <span class="mits-ms-num">' + UI.escapeHtml(bundle.overview.meta.lastUpdatedUtc) + '</span></div>' +
                '<div><span class="mits-ms-muted">Data Policy:</span> <strong>NSE EOD Only</strong></div>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    NS.Charts.renderMomentumGauge(viewport.querySelector('#mits-ms-ov-gauge'), k.marketMomentumHealth, k.healthLabel);
    NS.Charts.renderDistributionChart(viewport.querySelector('#mits-ms-ov-dist'), prof.scoreDistribution);
    NS.Charts.renderLifecycleChart(viewport.querySelector('#mits-ms-ov-lifecycle'), prof.lifecycleDistribution);
    NS.Charts.renderSectorHeatmap(viewport.querySelector('#mits-ms-ov-heatmap'), bundle.sectors.sectors, function (sec) {
      navigateTo('leaders', { sectorFilter: sec });
    });

    viewport.querySelector('#mits-ms-ov-to-leaders').addEventListener('click', function () { navigateTo('leaders'); });
    viewport.querySelector('#mits-ms-ov-to-sectors').addEventListener('click', function () { navigateTo('sectors'); });
    viewport.querySelector('#mits-ms-ov-to-rising').addEventListener('click', function () { navigateTo('rising'); });
    viewport.querySelector('#mits-ms-ov-to-weakening').addEventListener('click', function () { navigateTo('weakening'); });
    viewport.querySelectorAll('tr[data-symbol]').forEach(function (tr) {
      tr.addEventListener('click', function () { navigateTo('deep-dive', { symbol: tr.getAttribute('data-symbol') }); });
    });
  }

  function kpiCard(label, val, meta, tone) {
    var color = tone === 'pos' ? 'var(--mits-emerald)' : tone === 'warn' ? '#fbbf24' : tone === 'blue' ? '#60a5fa' : 'var(--mits-text-primary)';
    return (
      '<div class="mits-ms-kpi-card">' +
        '<div class="mits-ms-kpi-top"><span class="mits-ms-kpi-label">' + NS.UI.escapeHtml(label) + '</span></div>' +
        '<div class="mits-ms-kpi-val" style="color:' + color + ';">' + NS.UI.escapeHtml(val) + '</div>' +
        '<div class="mits-ms-kpi-meta">' + NS.UI.escapeHtml(meta) + '</div>' +
      '</div>'
    );
  }

  function renderLeadersPage(viewport) {
    var UI = NS.UI;
    var records = getActiveRankings();
    var sectors = Array.from(new Set(records.map(function (r) { return r.sector; }))).sort();
    var categories = ['Elite Momentum', 'Strong Momentum', 'Emerging Momentum', 'Weakening / Watch', 'Weak Momentum'];
    var f = appState.leadersFilter;

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-toolbar">' +
          '<div class="mits-ms-filter-group">' +
            '<input type="text" id="mits-ms-lf-search" class="mits-ms-input mits-ms-input-plain" style="width:200px;" placeholder="Filter symbol or company..." value="' + UI.escapeHtml(f.search) + '"/>' +
            '<select id="mits-ms-lf-sector" class="mits-ms-select">' +
              '<option value="ALL">All Sectors</option>' +
              sectors.map(function (s) { return '<option value="' + UI.escapeHtml(s) + '"' + (f.sector === s ? ' selected' : '') + '>' + UI.escapeHtml(s) + '</option>'; }).join('') +
            '</select>' +
            '<select id="mits-ms-lf-cat" class="mits-ms-select">' +
              '<option value="ALL">All Categories</option>' +
              categories.map(function (c) { return '<option value="' + UI.escapeHtml(c) + '"' + (f.category === c ? ' selected' : '') + '>' + UI.escapeHtml(c) + '</option>'; }).join('') +
            '</select>' +
            '<input type="number" id="mits-ms-lf-min" class="mits-ms-input mits-ms-input-plain" style="width:92px;" placeholder="Min Score" min="0" max="100" value="' + UI.escapeHtml(f.minScore) + '"/>' +
            '<input type="number" id="mits-ms-lf-max" class="mits-ms-input mits-ms-input-plain" style="width:92px;" placeholder="Max Score" min="0" max="100" value="' + UI.escapeHtml(f.maxScore) + '"/>' +
          '</div>' +
          '<div class="mits-ms-filter-group">' +
            '<select id="mits-ms-lf-pagesize" class="mits-ms-select">' +
              [8, 10, 15, 25].map(function (n) { return '<option value="' + n + '"' + (f.pageSize === n ? ' selected' : '') + '>' + n + ' / page</option>'; }).join('') +
            '</select>' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-lf-clear">Reset</button>' +
          '</div>' +
        '</div>' +
        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">' + (appState.activeProfile === 'positional' ? 'Positional' : 'Swing') + ' Momentum Rankings</div><div class="mits-ms-card-subtitle">Click any column header to sort &middot; Click any stock row for Deep Dive</div></div>' +
            eodBadge(appState.dataBundle.overview.meta) +
          '</div>' +
          '<div id="mits-ms-leaders-table-mount"></div>' +
        '</div>' +
      '</div>';

    function repaintTable() {
      NS.Tables.renderLeadersTable(viewport.querySelector('#mits-ms-leaders-table-mount'), records, appState.leadersFilter, {
        onSort: function (key) {
          if (f.sortKey === key) f.sortDir = f.sortDir === 'asc' ? 'desc' : 'asc';
          else { f.sortKey = key; f.sortDir = (key === 'rank' || key === 'previousRank' || key === 'symbol' || key === 'companyName') ? 'asc' : 'desc'; }
          repaintTable();
        },
        onPageChange: function (p) { f.page = p; repaintTable(); },
        onSelectStock: function (sym) { navigateTo('deep-dive', { symbol: sym }); },
        onResetFilters: resetFilters
      });
    }

    function resetFilters() {
      f.search = ''; f.sector = 'ALL'; f.category = 'ALL'; f.minScore = ''; f.maxScore = ''; f.page = 1;
      renderLeadersPage(viewport);
    }

    viewport.querySelector('#mits-ms-lf-search').addEventListener('input', function (e) { f.search = e.target.value; f.page = 1; repaintTable(); });
    viewport.querySelector('#mits-ms-lf-sector').addEventListener('change', function (e) { f.sector = e.target.value; f.page = 1; repaintTable(); });
    viewport.querySelector('#mits-ms-lf-cat').addEventListener('change', function (e) { f.category = e.target.value; f.page = 1; repaintTable(); });
    viewport.querySelector('#mits-ms-lf-min').addEventListener('input', function (e) { f.minScore = e.target.value; f.page = 1; repaintTable(); });
    viewport.querySelector('#mits-ms-lf-max').addEventListener('input', function (e) { f.maxScore = e.target.value; f.page = 1; repaintTable(); });
    viewport.querySelector('#mits-ms-lf-pagesize').addEventListener('change', function (e) { f.pageSize = Number(e.target.value); f.page = 1; repaintTable(); });
    viewport.querySelector('#mits-ms-lf-clear').addEventListener('click', resetFilters);

    repaintTable();
  }

  function renderRisingPage(viewport) {
    var UI = NS.UI;
    var all = appState.dataBundle.rising.records;
    var rows = all.filter(function (r) {
      return appState.risingProfileFilter === 'ALL' || r.profile === appState.risingProfileFilter;
    });
    var upgradedCount = rows.filter(function (r) { return r.enteredStrongOrElite; }).length;

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-toolbar">' +
          '<div class="mits-ms-filter-group">' +
            '<span style="font-size:12.5px;color:var(--mits-text-secondary);">Profile View:</span>' +
            '<select id="mits-ms-rising-prof" class="mits-ms-select">' +
              '<option value="ALL"' + (appState.risingProfileFilter === 'ALL' ? ' selected' : '') + '>All Profiles</option>' +
              '<option value="swing"' + (appState.risingProfileFilter === 'swing' ? ' selected' : '') + '>Swing Profile</option>' +
              '<option value="positional"' + (appState.risingProfileFilter === 'positional' ? ' selected' : '') + '>Positional Profile</option>' +
            '</select>' +
          '</div>' +
          '<div class="mits-ms-badge mits-ms-badge-elite">' + upgradedCount + ' Stocks Entering Strong / Elite Tiers</div>' +
        '</div>' +
        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Momentum Rising &amp; Rank Acceleration</div><div class="mits-ms-card-subtitle">Highlighting new entrants into Strong (75–84) and Elite (85–100) categories</div></div>' +
            eodBadge(appState.dataBundle.overview.meta) +
          '</div>' +
          '<div class="mits-ms-table-wrap"><table class="mits-ms-table"><thead><tr><th>Stock</th><th>Profile</th><th class="mits-ms-th-right">Curr Rank</th><th class="mits-ms-th-right">Prev Rank</th><th class="mits-ms-th-right">Rank Gain</th><th class="mits-ms-th-right">Score / &#916;</th><th class="mits-ms-th-right">RS &#916;</th><th>Trend Improvement</th><th>Lifecycle</th></tr></thead><tbody>' +
          rows.map(function (r) {
            var highlight = r.enteredStrongOrElite ? 'style="background:rgba(16,185,129,0.045);"' : '';
            return '<tr class="is-clickable" data-symbol="' + UI.escapeHtml(r.symbol) + '" ' + highlight + '>' +
              '<td><strong>' + UI.escapeHtml(r.symbol) + '</strong> ' + (r.enteredStrongOrElite ? '<span class="mits-ms-badge mits-ms-badge-elite">TIER UPGRADE</span>' : '') + '<div class="mits-ms-stock-name">' + UI.escapeHtml(r.companyName) + ' &middot; ' + UI.escapeHtml(r.sector) + '</div></td>' +
              '<td style="text-transform:uppercase;font-size:11px;">' + UI.escapeHtml(r.profile) + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num"><strong>#' + r.currentRank + '</strong></td>' +
              '<td class="mits-ms-td-right mits-ms-num mits-ms-muted">#' + r.previousRank + '</td>' +
              '<td class="mits-ms-td-right">' + UI.fmtRankDelta(r.rankImprovement) + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num"><strong>' + r.momentumScore.toFixed(1) + '</strong> ' + (r.scoreChange != null ? '<span class="mits-ms-pos">(+' + r.scoreChange.toFixed(1) + ')</span>' : '') + '</td>' +
              '<td class="mits-ms-td-right">' + UI.fmtSignedPct(r.rsChange) + '</td>' +
              '<td style="font-size:12px;">' + UI.escapeHtml(r.trendImprovement) + '</td>' +
              '<td>' + UI.lifecycleBadge(r.lifecycleStage) + '</td>' +
            '</tr>';
          }).join('') +
          '</tbody></table></div>' +
        '</div>' +
      '</div>';

    viewport.querySelector('#mits-ms-rising-prof').addEventListener('change', function (e) {
      appState.risingProfileFilter = e.target.value;
      renderRisingPage(viewport);
    });
    viewport.querySelectorAll('tr[data-symbol]').forEach(function (tr) {
      tr.addEventListener('click', function () { navigateTo('deep-dive', { symbol: tr.getAttribute('data-symbol') }); });
    });
  }

  function renderSurvivalPage(viewport) {
    var UI = NS.UI;
    var surv = appState.dataBundle.survival;
    var bench = surv.benchmark;
    var rows = surv.records.filter(function (r) {
      if (appState.survivalFilter === 'OBSERVED') return r.resilienceObservationStatus === 'OBSERVED';
      if (appState.survivalFilter === 'UNAVAILABLE') return r.resilienceObservationStatus !== 'OBSERVED';
      return true;
    });

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-grid-2">' +
          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header">' +
              '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Resilience vs NIFTY 500 Benchmark</div><div class="mits-ms-card-subtitle">Downside Capture Ratio vs Resilience Score (Click any point for Deep Dive)</div></div>' +
              eodBadge(appState.dataBundle.overview.meta) +
            '</div>' +
            '<div class="mits-ms-card-body" id="mits-ms-surv-scatter"></div>' +
          '</div>' +
          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header">' +
              '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">NIFTY 500 Benchmark Baseline &amp; Observation Policy</div><div class="mits-ms-card-subtitle">Strict separation of zero values vs unavailable observations</div></div>' +
            '</div>' +
            '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:12px;">' +
              '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;">' +
                '<div style="padding:10px;border-radius:8px;background:var(--mits-bg-surface-2);"><div class="mits-ms-muted" style="font-size:11px;">Benchmark Max DD</div><div class="mits-ms-num mits-ms-neg" style="font-size:17px;font-weight:700;">' + bench.maxDrawdownPct.toFixed(1) + '%</div></div>' +
                '<div style="padding:10px;border-radius:8px;background:var(--mits-bg-surface-2);"><div class="mits-ms-muted" style="font-size:11px;">Downside Capture</div><div class="mits-ms-num" style="font-size:17px;font-weight:700;">' + bench.downsideCapture.toFixed(1) + '%</div></div>' +
                '<div style="padding:10px;border-radius:8px;background:var(--mits-bg-surface-2);"><div class="mits-ms-muted" style="font-size:11px;">Avg Recovery</div><div class="mits-ms-num" style="font-size:17px;font-weight:700;">' + bench.recoveryDays + ' days</div></div>' +
              '</div>' +
              '<div style="padding:12px;border-radius:8px;background:rgba(59,130,246,0.08);border:1px solid var(--mits-blue-border);font-size:12px;color:var(--mits-text-secondary);">' +
                '<strong>Data Integrity Guarantee:</strong> Stocks with <code>INSUFFICIENT_HISTORY</code> display <strong>Unavailable</strong> rather than coercing missing drawdown/capture observations to 0.0%. Genuine 0.0% flat drawdown observations are explicitly tagged <code>OBSERVED</code>.' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="mits-ms-toolbar">' +
          '<div class="mits-ms-filter-group">' +
            '<span style="font-size:12.5px;color:var(--mits-text-secondary);">Observation Filter:</span>' +
            '<select id="mits-ms-surv-filter" class="mits-ms-select">' +
              '<option value="ALL"' + (appState.survivalFilter === 'ALL' ? ' selected' : '') + '>All Records</option>' +
              '<option value="OBSERVED"' + (appState.survivalFilter === 'OBSERVED' ? ' selected' : '') + '>Observed Resilience Only</option>' +
              '<option value="UNAVAILABLE"' + (appState.survivalFilter === 'UNAVAILABLE' ? ' selected' : '') + '>Insufficient History / Unavailable</option>' +
            '</select>' +
          '</div>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Survival &amp; Drawdown Resilience Matrix</div><div class="mits-ms-card-subtitle">Benchmark comparison vs NIFTY 500</div></div></div>' +
          '<div class="mits-ms-table-wrap"><table class="mits-ms-table"><thead><tr><th>Stock</th><th>Observation</th><th class="mits-ms-th-right">Max Drawdown</th><th class="mits-ms-th-right">Downside Capture</th><th class="mits-ms-th-right">Recovery</th><th class="mits-ms-th-right">Rel Drawdown</th><th class="mits-ms-th-right">Dist 52W High</th><th class="mits-ms-th-right">Vol-Adj Perf</th><th>Resilience Score</th></tr></thead><tbody>' +
          rows.map(function (r) {
            var isObs = r.resilienceObservationStatus === 'OBSERVED';
            var obsBadge = isObs
              ? '<span class="mits-ms-badge mits-ms-badge-strong">OBSERVED</span>'
              : '<span class="mits-ms-badge mits-ms-badge-watch">UNAVAILABLE</span>';
            var ddStr = r.maxDrawdownPct === null ? '<span class="mits-ms-muted">Unavailable</span>' : '<span class="mits-ms-num ' + (r.maxDrawdownPct === 0 ? 'mits-ms-pos' : 'mits-ms-neg') + '">' + r.maxDrawdownPct.toFixed(1) + '%</span>';
            var dcStr = r.downsideCapture === null ? '<span class="mits-ms-muted">Unavailable</span>' : '<span class="mits-ms-num">' + r.downsideCapture.toFixed(1) + '%</span>';
            var recStr = r.recoveryDays === null ? '<span class="mits-ms-muted">Unavailable</span>' : '<span class="mits-ms-num">' + r.recoveryDays + ' d</span>';
            var relStr = r.relativeDrawdownPct === null ? '<span class="mits-ms-muted">Unavailable</span>' : UI.fmtSignedPct(r.relativeDrawdownPct);
            var vapStr = r.volAdjPerf === null ? '<span class="mits-ms-muted">Unavailable</span>' : '<span class="mits-ms-num">' + r.volAdjPerf.toFixed(2) + '</span>';
            return '<tr class="is-clickable" data-symbol="' + UI.escapeHtml(r.symbol) + '">' +
              '<td><strong>' + UI.escapeHtml(r.symbol) + '</strong><div class="mits-ms-stock-name">' + UI.escapeHtml(r.companyName) + '</div></td>' +
              '<td>' + obsBadge + '</td>' +
              '<td class="mits-ms-td-right">' + ddStr + '</td>' +
              '<td class="mits-ms-td-right">' + dcStr + '</td>' +
              '<td class="mits-ms-td-right">' + recStr + '</td>' +
              '<td class="mits-ms-td-right">' + relStr + '</td>' +
              '<td class="mits-ms-td-right">' + UI.fmtSignedPct(r.dist52WHighPct) + '</td>' +
              '<td class="mits-ms-td-right">' + vapStr + '</td>' +
              '<td>' + UI.scoreCellHtml(r.resilienceScore) + '</td>' +
            '</tr>';
          }).join('') +
          '</tbody></table></div>' +
        '</div>' +
      '</div>';

    NS.Charts.renderResilienceScatter(viewport.querySelector('#mits-ms-surv-scatter'), surv.records, bench, function (sym) {
      navigateTo('deep-dive', { symbol: sym });
    });

    viewport.querySelector('#mits-ms-surv-filter').addEventListener('change', function (e) {
      appState.survivalFilter = e.target.value;
      renderSurvivalPage(viewport);
    });
    viewport.querySelectorAll('tr.is-clickable[data-symbol]').forEach(function (tr) {
      tr.addEventListener('click', function () {
        navigateTo('deep-dive', { symbol: tr.getAttribute('data-symbol') });
      });
    });
  }

  function renderSectorsPage(viewport) {
    var UI = NS.UI;
    var sectors = appState.dataBundle.sectors.sectors;

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Sector Momentum Heatmap</div><div class="mits-ms-card-subtitle">Click any sector to drill down into Momentum Leaders</div></div>' +
            eodBadge(appState.dataBundle.overview.meta) +
          '</div>' +
          '<div class="mits-ms-card-body" id="mits-ms-sec-heatmap"></div>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Sector Ranking &amp; Leaders Contribution</div><div class="mits-ms-card-subtitle">Breadth balance: Strong vs Weakening constituents per sector</div></div></div>' +
          '<div class="mits-ms-table-wrap"><table class="mits-ms-table"><thead><tr><th>Rank</th><th>Sector</th><th>Sector Score</th><th class="mits-ms-th-right">Rel Strength</th><th>Trend</th><th class="mits-ms-th-right">Strong Stocks</th><th class="mits-ms-th-right">Weakening</th><th class="mits-ms-th-right">Leaders Share</th><th class="mits-ms-th-right">Avg 3M</th></tr></thead><tbody>' +
          sectors.map(function (s) {
            return '<tr class="is-clickable" data-sector="' + UI.escapeHtml(s.sector) + '">' +
              '<td class="mits-ms-num"><strong>#' + s.sectorRank + '</strong></td>' +
              '<td><strong>' + UI.escapeHtml(s.sector) + '</strong><div class="mits-ms-stock-name">' + s.totalTracked + ' tracked equities</div></td>' +
              '<td>' + UI.scoreCellHtml(s.sectorMomentumScore) + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num">' + s.sectorRelativeStrength.toFixed(1) + '</td>' +
              '<td>' + UI.escapeHtml(s.sectorTrend) + '</td>' +
              '<td class="mits-ms-td-right mits-ms-pos mits-ms-num">' + s.strongStocksCount + '</td>' +
              '<td class="mits-ms-td-right mits-ms-neg mits-ms-num">' + s.weakeningStocksCount + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num">' + s.leadersContributionPct.toFixed(1) + '%</td>' +
              '<td class="mits-ms-td-right">' + UI.fmtSignedPct(s.avg3MReturn) + '</td>' +
            '</tr>';
          }).join('') +
          '</tbody></table></div>' +
        '</div>' +
      '</div>';

    NS.Charts.renderSectorHeatmap(viewport.querySelector('#mits-ms-sec-heatmap'), sectors, function (sec) {
      navigateTo('leaders', { sectorFilter: sec });
    });
    viewport.querySelectorAll('tr[data-sector]').forEach(function (tr) {
      tr.addEventListener('click', function () {
        navigateTo('leaders', { sectorFilter: tr.getAttribute('data-sector') });
      });
    });
  }

  function renderWeakeningPage(viewport) {
    var UI = NS.UI;
    var rows = appState.dataBundle.weakening.records.filter(function (r) {
      return appState.weakeningProfileFilter === 'ALL' || r.profile === appState.weakeningProfileFilter;
    });

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-toolbar">' +
          '<div class="mits-ms-filter-group">' +
            '<span style="font-size:12.5px;color:var(--mits-text-secondary);">Profile Filter:</span>' +
            '<select id="mits-ms-wk-prof" class="mits-ms-select">' +
              '<option value="ALL"' + (appState.weakeningProfileFilter === 'ALL' ? ' selected' : '') + '>All Profiles</option>' +
              '<option value="swing"' + (appState.weakeningProfileFilter === 'swing' ? ' selected' : '') + '>Swing Profile</option>' +
              '<option value="positional"' + (appState.weakeningProfileFilter === 'positional' ? ' selected' : '') + '>Positional Profile</option>' +
            '</select>' +
          '</div>' +
          '<span class="mits-ms-badge mits-ms-badge-watch">Risk Monitoring — Restrained Warning Indicators</span>' +
        '</div>' +

        '<div class="mits-ms-card">' +
          '<div class="mits-ms-card-header">' +
            '<div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Momentum Weakening, Exhaustion &amp; Breakdown Alerts</div><div class="mits-ms-card-subtitle">Stocks experiencing rank deterioration, RS decline, or volume distribution</div></div>' +
            eodBadge(appState.dataBundle.overview.meta) +
          '</div>' +
          '<div class="mits-ms-table-wrap"><table class="mits-ms-table"><thead><tr><th>Stock</th><th>Profile</th><th class="mits-ms-th-right">Rank &#916;</th><th class="mits-ms-th-right">Score</th><th class="mits-ms-th-right">RS Decline</th><th>Trend Weakening</th><th>Volume Deterioration</th><th>Exhaustion</th><th>Alert</th><th>Lifecycle</th></tr></thead><tbody>' +
          rows.map(function (r) {
            return '<tr class="is-clickable" data-symbol="' + UI.escapeHtml(r.symbol) + '">' +
              '<td><strong>' + UI.escapeHtml(r.symbol) + '</strong><div class="mits-ms-stock-name">' + UI.escapeHtml(r.companyName) + '</div></td>' +
              '<td style="text-transform:uppercase;font-size:11px;">' + UI.escapeHtml(r.profile) + '</td>' +
              '<td class="mits-ms-td-right">' + UI.fmtRankDelta(r.rankDeterioration) + '</td>' +
              '<td class="mits-ms-td-right mits-ms-num">' + r.momentumScore.toFixed(1) + '</td>' +
              '<td class="mits-ms-td-right">' + UI.fmtSignedPct(r.rsDecline) + '</td>' +
              '<td style="font-size:12px;">' + UI.escapeHtml(r.trendWeakening) + '</td>' +
              '<td style="font-size:12px;color:var(--mits-text-secondary);">' + UI.escapeHtml(r.volumeDeterioration) + '</td>' +
              '<td><span class="mits-ms-badge ' + (r.exhaustionSignal === 'Severe' || r.exhaustionSignal === 'High' ? 'mits-ms-badge-weak' : 'mits-ms-badge-watch') + '">' + UI.escapeHtml(r.exhaustionSignal) + '</span></td>' +
              '<td style="font-size:11.5px;color:#fbbf24;">' + UI.escapeHtml(r.breakdownAlert) + '</td>' +
              '<td>' + UI.lifecycleBadge(r.lifecycleStage) + '</td>' +
            '</tr>';
          }).join('') +
          '</tbody></table></div>' +
        '</div>' +
      '</div>';

    viewport.querySelector('#mits-ms-wk-prof').addEventListener('change', function (e) {
      appState.weakeningProfileFilter = e.target.value;
      renderWeakeningPage(viewport);
    });
    viewport.querySelectorAll('tr[data-symbol]').forEach(function (tr) {
      tr.addEventListener('click', function () { navigateTo('deep-dive', { symbol: tr.getAttribute('data-symbol') }); });
    });
  }

  function renderDeepDivePage(viewport) {
    var UI = NS.UI;
    var sym = appState.selectedSymbol || 'BEL';
    viewport.innerHTML = '<div class="mits-ms-card"><div class="mits-ms-card-body">Loading Stock Deep Dive for <strong>' + UI.escapeHtml(sym) + '</strong>...</div></div>';

    NS.DataAdapter.loadStockDetail(sym).then(function (res) {
      if (!res.ok) {
        viewport.innerHTML =
          '<div class="mits-ms-unavailable-panel">' +
            '<div style="font-size:15px;font-weight:700;color:#fca5a5;">Stock Record Unavailable</div>' +
            '<div style="font-size:13px;color:var(--mits-text-secondary);">' + UI.escapeHtml(res.message) + '</div>' +
            '<div><button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-dd-back">Back to Momentum Leaders</button></div>' +
          '</div>';
        viewport.querySelector('#mits-ms-dd-back').addEventListener('click', function () { navigateTo('leaders'); });
        return;
      }

      var d = res.data;
      var prof = d.profiles[appState.activeProfile] || d.profiles.swing;
      var sb = d.scoreBreakdown;
      var modules = [
        { name: 'Multi-Timeframe Momentum', weight: sb.multiTimeframeMomentum.weight, score: sb.multiTimeframeMomentum.score, detail: '1M 10% · 3M 20% · 6M 30% · 9M 20% · 12M 20%' },
        { name: 'Relative Strength', weight: sb.relativeStrength.weight, score: sb.relativeStrength.score, detail: 'vs NIFTY 500 40% · vs Sector 35% · vs Universe 25%' },
        { name: 'Trend Persistence', weight: sb.trendPersistence.weight, score: sb.trendPersistence.score, detail: '20 EMA · 50/100/200 DMA · Days >50 DMA · HH/HL' },
        { name: 'Survival & Resilience', weight: sb.survivalResilience.weight, score: sb.survivalResilience.score, detail: 'Max DD · Downside Capture · Recovery · Dist 52W High' },
        { name: 'Volume Confirmation', weight: sb.volumeConfirmation.weight, score: sb.volumeConfirmation.score, detail: 'Rel Vol · 20D Avg · Up/Down Vol · Delivery %' },
        { name: 'Risk & Stability', weight: sb.riskStability.weight, score: sb.riskStability.score, detail: 'ATR% · Hist Vol · Abnormal Gaps · Turnover Stability' }
      ];

      var stages = ['EMERGING', 'ACCELERATING', 'SUSTAINING', 'EXHAUSTION', 'BREAKDOWN'];
      var ma = d.movingAverages;
      var surv = d.survivalMetrics;
      var risk = d.riskMetrics;
      var vol = d.volumeAnalysis;

      viewport.innerHTML =
        '<div class="mits-ms-page">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-sm" id="mits-ms-dd-back-btn">&larr; Back to Rankings</button>' +
            '<span class="mits-ms-badge mits-ms-badge-elite">NSE EOD ' + UI.escapeHtml(d.meta.eodDate) + ' &middot; ' + UI.escapeHtml(appState.activeProfile.toUpperCase()) + ' PROFILE</span>' +
          '</div>' +

          '<div class="mits-ms-deepdive-hero">' +
            '<div>' +
              '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
                '<h2 style="font-size:22px;font-weight:700;">' + UI.escapeHtml(d.symbol) + '</h2>' +
                UI.classificationBadge(prof.classification) +
                UI.eligibilityBadge(prof.eligibilityStatus) +
                UI.lifecycleBadge(prof.lifecycleStage) +
              '</div>' +
              '<div style="font-size:13px;color:var(--mits-text-secondary);margin-top:4px;">' + UI.escapeHtml(d.companyName) + ' &middot; ' + UI.escapeHtml(d.sector) + ' &middot; ' + UI.escapeHtml(d.universeTag) + '</div>' +
            '</div>' +
            '<div style="display:flex;gap:22px;flex-wrap:wrap;align-items:center;">' +
              '<div><div class="mits-ms-muted" style="font-size:11px;">EOD CMP</div><div class="mits-ms-num" style="font-size:20px;font-weight:700;">' + UI.fmtCurrency(d.cmp) + '</div></div>' +
              '<div><div class="mits-ms-muted" style="font-size:11px;">Momentum Rank</div><div class="mits-ms-num" style="font-size:20px;font-weight:700;">#' + prof.rank + ' <span style="font-size:12px;">' + UI.fmtRankDelta(prof.rankChange) + '</span></div></div>' +
              '<div><div class="mits-ms-muted" style="font-size:11px;">Composite Score</div><div class="mits-ms-num" style="font-size:22px;font-weight:700;color:' + UI.scoreColor(prof.momentumScore) + ';">' + prof.momentumScore.toFixed(1) + '</div></div>' +
            '</div>' +
          '</div>' +

          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Momentum Lifecycle Stage</div><div class="mits-ms-card-subtitle">Separate from Composite Momentum Score &amp; Eligibility Status</div></div></div>' +
            '<div class="mits-ms-card-body">' +
              '<div class="mits-ms-lifecycle-strip">' +
                stages.map(function (st) {
                  var isCur = st === prof.lifecycleStage;
                  return '<div class="mits-ms-lifecycle-node ' + (isCur ? 'is-current' : '') + '" style="' + (isCur ? 'border-color:var(--mits-emerald);' : 'opacity:0.6;') + '">' +
                    '<div>' + UI.lifecycleBadge(st) + '</div>' +
                    '<div style="font-size:11px;color:var(--mits-text-muted);margin-top:4px;">' + (isCur ? 'Current EOD Stage' : 'Reference Stage') + '</div>' +
                  '</div>';
                }).join('') +
              '</div>' +
            '</div>' +
          '</div>' +

          '<div id="mits-ms-dd-psc-mount"></div>' +

          '<div class="mits-ms-grid-2">' +
            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">V1.0 Momentum Score Breakdown (100%)</div><div class="mits-ms-card-subtitle">Six weighted institutional factor modules</div></div></div>' +
              '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:12px;">' +
                modules.map(function (m) {
                  var col = UI.scoreColor(m.score);
                  return '<div>' +
                    '<div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px;">' +
                      '<span><strong>' + UI.escapeHtml(m.name) + '</strong> <span class="mits-ms-muted">(' + m.weight + '%)</span></span>' +
                      '<span class="mits-ms-num" style="font-weight:700;color:' + col + ';">' + (m.score !== null ? m.score.toFixed(1) : 'Unavailable') + '</span>' +
                    '</div>' +
                    '<div class="mits-ms-bar-track"><div class="mits-ms-bar-fill" style="width:' + (m.score || 0) + '%;background:' + col + ';"></div></div>' +
                    '<div class="mits-ms-muted" style="font-size:10.5px;margin-top:3px;">' + UI.escapeHtml(m.detail) + '</div>' +
                  '</div>';
                }).join('') +
              '</div>' +
            '</div>' +

            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Multi-Timeframe Returns &amp; Sector Comparison</div><div class="mits-ms-card-subtitle">Completed EOD horizon returns</div></div></div>' +
              '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:14px;">' +
                '<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:8px;">' +
                  ['1M', '3M', '6M', '9M', '12M'].map(function (tf) {
                    return '<div style="padding:10px;border-radius:8px;background:var(--mits-bg-surface-2);text-align:center;">' +
                      '<div class="mits-ms-muted" style="font-size:11px;">' + tf + '</div>' +
                      '<div style="font-size:14px;font-weight:700;margin-top:3px;">' + UI.fmtSignedPct(prof.returns[tf]) + '</div>' +
                    '</div>';
                  }).join('') +
                '</div>' +
                '<div style="padding:12px;border-radius:8px;background:var(--mits-bg-surface-2);border:1px solid var(--mits-border-subtle);display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;">' +
                  '<div><span class="mits-ms-muted">Sector:</span> <strong>' + UI.escapeHtml(d.sectorComparison.sectorName) + '</strong></div>' +
                  '<div><span class="mits-ms-muted">Sector Rank:</span> <strong class="mits-ms-num">#' + d.sectorComparison.sectorRank + '</strong> (' + UI.escapeHtml(d.sectorComparison.sectorTrend) + ')</div>' +
                  '<div><span class="mits-ms-muted">Sector Score:</span> <strong class="mits-ms-num">' + d.sectorComparison.sectorScore.toFixed(1) + '</strong></div>' +
                  '<div><span class="mits-ms-muted">Stock vs Sector &#916;:</span> ' + UI.fmtSignedPct(d.sectorComparison.stockVsSectorDelta) + '</div>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +

          '<div id="mits-ms-dd-psc-mount"></div>' +

          '<div class="mits-ms-grid-2">' +
            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Relative Strength Chart (EOD)</div><div class="mits-ms-card-subtitle">Hover points to compare Stock RS vs Sector vs NIFTY 500</div></div></div>' +
              '<div class="mits-ms-card-body" id="mits-ms-dd-rs-chart"></div>' +
            '</div>' +
            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Historical Momentum Rank Trajectory</div><div class="mits-ms-card-subtitle">Rank #1 at top &middot; Hover nodes for historical EOD rank</div></div></div>' +
              '<div class="mits-ms-card-body" id="mits-ms-dd-rk-chart"></div>' +
            '</div>' +
          '</div>' +

          '<div class="mits-ms-grid-3">' +
            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title">Moving Average Structure</div></div>' +
              '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;">' +
                metricRow('20 EMA', UI.fmtCurrency(ma.ema20) + ' (' + UI.fmtSignedPct(ma.distFrom20EmaPct) + ')') +
                metricRow('50 DMA', UI.fmtCurrency(ma.dma50) + ' (' + UI.fmtSignedPct(ma.distFrom50DmaPct) + ')') +
                metricRow('100 DMA', UI.fmtCurrency(ma.dma100) + ' (' + UI.fmtSignedPct(ma.distFrom100DmaPct) + ')') +
                metricRow('200 DMA', UI.fmtCurrency(ma.dma200) + ' (' + UI.fmtSignedPct(ma.distFrom200DmaPct) + ')') +
                metricRow('% Days > 50 DMA', '<span class="mits-ms-num">' + ma.daysAbove50DmaPct + '%</span>') +
                metricRow('HH / HL Structure', ma.higherHighHigherLow ? '<span class="mits-ms-pos">Confirmed</span>' : '<span class="mits-ms-neg">Violated</span>') +
              '</div>' +
            '</div>' +

            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title">Volume &amp; Survival Metrics</div></div>' +
              '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;">' +
                metricRow('Relative Volume (20D)', vol.relativeVolume != null ? '<span class="mits-ms-num">' + vol.relativeVolume.toFixed(2) + 'x</span>' : 'Unavailable') +
                metricRow('Up/Down Vol Ratio', vol.upDownVolumeRatio != null ? '<span class="mits-ms-num">' + vol.upDownVolumeRatio.toFixed(2) + '</span>' : 'Unavailable') +
                metricRow('Delivery Volume', vol.deliveryVolumePct != null ? '<span class="mits-ms-num">' + vol.deliveryVolumePct.toFixed(1) + '%</span>' : 'Unavailable') +
                metricRow('Max Drawdown', surv.maxDrawdownPct === null ? 'Unavailable' : '<span class="mits-ms-num mits-ms-neg">' + surv.maxDrawdownPct.toFixed(1) + '%</span>') +
                metricRow('Downside Capture', surv.downsideCapture === null ? 'Unavailable' : '<span class="mits-ms-num">' + surv.downsideCapture.toFixed(1) + '%</span>') +
                metricRow('Recovery Duration', surv.recoveryDays === null ? 'Unavailable' : '<span class="mits-ms-num">' + surv.recoveryDays + ' days</span>') +
              '</div>' +
            '</div>' +

            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title">Risk &amp; Stability Profile</div></div>' +
              '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;">' +
                metricRow('ATR Percentage', risk.atrPct != null ? '<span class="mits-ms-num">' + risk.atrPct.toFixed(2) + '%</span>' : 'Unavailable') +
                metricRow('Historical Volatility', risk.historicalVolPct != null ? '<span class="mits-ms-num">' + risk.historicalVolPct.toFixed(1) + '%</span>' : 'Unavailable') +
                metricRow('Dist from 52W High', UI.fmtSignedPct(surv.dist52WHighPct)) +
                metricRow('Abnormal Gaps', risk.abnormalGapsCount != null ? '<span class="mits-ms-num">' + risk.abnormalGapsCount + '</span>' : 'Unavailable') +
                metricRow('Avg Daily Turnover', risk.avgDailyTurnoverCr != null ? '<span class="mits-ms-num">&#8377;' + risk.avgDailyTurnoverCr.toFixed(1) + ' Cr</span>' : 'Unavailable') +
                metricRow('Turnover Consistency', UI.escapeHtml(risk.turnoverConsistency || 'Unavailable')) +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>';

      NS.Charts.renderRelativeStrengthChart(viewport.querySelector('#mits-ms-dd-rs-chart'), d.relativeStrengthSeries);
      NS.Charts.renderRankHistoryChart(viewport.querySelector('#mits-ms-dd-rk-chart'), d.rankHistory);
      if (NS.PriceStructureWidget && d.priceStructureContext) {
        NS.PriceStructureWidget.renderCard(viewport.querySelector('#mits-ms-dd-psc-mount'), d);
      }
      viewport.querySelector('#mits-ms-dd-back-btn').addEventListener('click', function () { navigateTo('leaders'); });
    });
  }

  function metricRow(label, valueHtml) {
    return '<div style="display:flex;justify-content:space-between;gap:10px;padding-bottom:6px;border-bottom:1px solid var(--mits-border-subtle);">' +
      '<span class="mits-ms-muted">' + NS.UI.escapeHtml(label) + '</span>' +
      '<span>' + valueHtml + '</span>' +
    '</div>';
  }

  function renderBacktestPage(viewport) {
    var UI = NS.UI;
    var cfg = appState.backtestConfig;

    viewport.innerHTML =
      '<div class="mits-ms-page">' +
        '<div class="mits-ms-notice-bar is-demo" style="border-radius:8px;border:1px solid var(--mits-amber-border);">' +
          '<div><strong>PHASE 1 UI-ONLY MODULE:</strong> Backtest Lab configures strategy parameters for Phase 2+ Python backtest execution. Zero historical results are simulated or fabricated here.</div>' +
        '</div>' +

        '<div class="mits-ms-backtest-layout">' +
          '<div class="mits-ms-card">' +
            '<div class="mits-ms-card-header"><div class="mits-ms-card-title">Strategy &amp; Portfolio Construction</div></div>' +
            '<div class="mits-ms-card-body" style="display:flex;flex-direction:column;gap:12px;">' +
              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Strategy Selection</label>' +
              '<select id="mits-ms-bt-strat" class="mits-ms-select" style="width:100%;">' +
                ['MITS V1.0 Composite Momentum', 'High-Resilience Momentum Filter', 'Emerging Lifecycle Rotation'].map(function (o) {
                  return '<option value="' + o + '"' + (cfg.strategy === o ? ' selected' : '') + '>' + o + '</option>';
                }).join('') +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Profile Horizon</label>' +
              '<select id="mits-ms-bt-prof" class="mits-ms-select" style="width:100%;">' +
                '<option value="swing"' + (cfg.profile === 'swing' ? ' selected' : '') + '>Swing Profile (2–8 Weeks)</option>' +
                '<option value="positional"' + (cfg.profile === 'positional' ? ' selected' : '') + '>Positional Profile (3–12 Months)</option>' +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Portfolio Construction</label>' +
              '<select id="mits-ms-bt-port" class="mits-ms-select" style="width:100%;">' +
                ['15 Equal-Weighted Stocks', '20 Equal-Weighted Stocks', '25 Volatility-Adjusted Stocks'].map(function (o) {
                  return '<option value="' + o + '"' + (cfg.portfolioSize === o ? ' selected' : '') + '>' + o + '</option>';
                }).join('') +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Rebalancing Schedule</label>' +
              '<select id="mits-ms-bt-reb" class="mits-ms-select" style="width:100%;">' +
                ['Weekly (Friday EOD)', 'Monthly (Month-End EOD)'].map(function (o) {
                  return '<option value="' + o + '"' + (cfg.rebalance === o ? ' selected' : '') + '>' + o + '</option>';
                }).join('') +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Benchmark Selection</label>' +
              '<select id="mits-ms-bt-bench" class="mits-ms-select" style="width:100%;">' +
                ['NIFTY 500 TRI', 'NIFTY 50 TRI'].map(function (o) {
                  return '<option value="' + o + '"' + (cfg.benchmark === o ? ' selected' : '') + '>' + o + '</option>';
                }).join('') +
              '</select></div>' +

              '<div><label class="mits-ms-muted" style="font-size:11.5px;display:block;margin-bottom:4px;">Transaction Cost &amp; Slippage (bps)</label>' +
              '<input type="number" id="mits-ms-bt-cost" class="mits-ms-input mits-ms-input-plain" value="' + UI.escapeHtml(cfg.costBps) + '" min="0" max="100"/></div>' +

              '<button type="button" class="mits-ms-btn mits-ms-btn-primary" id="mits-ms-bt-apply">Apply UI Configuration</button>' +
              '<div id="mits-ms-bt-feedback" style="font-size:11.5px;color:var(--mits-emerald);display:none;">Configuration updated in UI preview state.</div>' +
            '</div>' +
          '</div>' +

          '<div style="display:flex;flex-direction:column;gap:18px;">' +
            '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:14px;">' +
              kpiCard('CAGR', 'Pending Engine', 'Awaiting EOD simulation', 'neutral') +
              kpiCard('Maximum Drawdown', 'Pending Engine', 'Awaiting EOD simulation', 'neutral') +
              kpiCard('Sharpe Ratio', 'Pending Engine', 'Awaiting EOD simulation', 'neutral') +
              kpiCard('Win Rate', 'Pending Engine', 'Awaiting EOD simulation', 'neutral') +
            '</div>' +
            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Portfolio Equity Curve vs ' + UI.escapeHtml(cfg.benchmark) + '</div><div class="mits-ms-card-subtitle">Structural placeholder — Phase 2 Python backtesting output target</div></div></div>' +
              '<div class="mits-ms-card-body" id="mits-ms-bt-curve"></div>' +
            '</div>' +
            '<div class="mits-ms-card">' +
              '<div class="mits-ms-card-header"><div class="mits-ms-card-title-group"><div class="mits-ms-card-title">Historical Performance &amp; Rebalance Ledger</div><div class="mits-ms-card-subtitle">No fabricated performance records displayed</div></div></div>' +
              '<div class="mits-ms-card-body">' + UI.emptyStateHtml('Backtest Execution Disabled in Phase 1', 'Historical EOD simulations, turnover logs, and drawdown attribution tables will populate automatically once the Phase 2+ backtesting engine publishes verified outputs.') + '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    NS.Charts.renderEquityCurvePlaceholder(viewport.querySelector('#mits-ms-bt-curve'), {
      profileLabel: cfg.profile === 'positional' ? 'Positional (3–12M)' : 'Swing (2–8W)',
      rebalance: cfg.rebalance,
      benchmark: cfg.benchmark,
      costBps: cfg.costBps
    });

    viewport.querySelector('#mits-ms-bt-apply').addEventListener('click', function () {
      cfg.strategy = viewport.querySelector('#mits-ms-bt-strat').value;
      cfg.profile = viewport.querySelector('#mits-ms-bt-prof').value;
      cfg.portfolioSize = viewport.querySelector('#mits-ms-bt-port').value;
      cfg.rebalance = viewport.querySelector('#mits-ms-bt-reb').value;
      cfg.benchmark = viewport.querySelector('#mits-ms-bt-bench').value;
      cfg.costBps = viewport.querySelector('#mits-ms-bt-cost').value || '15';
      renderBacktestPage(viewport);
      var fb = viewport.querySelector('#mits-ms-bt-feedback');
      if (fb) fb.style.display = 'block';
    });
  }

  function renderApp() {
    var root = getRoot();
    if (!root) return;
    renderNoticeAndHeader();
    var viewport = root.querySelector('#mits-ms-viewport');
    if (!viewport) return;

    if (appState.isLoading) {
      viewport.innerHTML = '<div class="mits-ms-card"><div class="mits-ms-card-body" style="padding:36px;text-align:center;color:var(--mits-text-secondary);">Loading MITS 360° EOD Workspace...</div></div>';
      return;
    }

    if (appState.loadError) {
      viewport.innerHTML =
        '<div class="mits-ms-unavailable-panel">' +
          '<div style="font-size:18px;font-weight:700;color:#fca5a5;">Latest EOD data unavailable.</div>' +
          '<div style="font-size:13px;color:var(--mits-text-secondary);">' + NS.UI.escapeHtml(appState.loadError.message) + '</div>' +
          '<div style="font-size:12px;color:var(--mits-text-muted);">Strict EOD Data Integrity Policy: Production mode will never silently fall back to sample or demo fixtures when EOD JSON data is unavailable.</div>' +
          '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;">' +
            '<button type="button" class="mits-ms-btn mits-ms-btn-primary" id="mits-ms-err-retry">Retry EOD Endpoint</button>' +
            '<button type="button" class="mits-ms-btn" id="mits-ms-err-settings">Configure Production JSON Endpoint</button>' +
          '</div>' +
        '</div>';
      viewport.querySelector('#mits-ms-err-retry').addEventListener('click', loadDashboard);
      viewport.querySelector('#mits-ms-err-settings').addEventListener('click', openSettingsModal);
      return;
    }

    switch (appState.activePage) {
      case 'overview': renderOverviewPage(viewport); break;
      case 'leaders': renderLeadersPage(viewport); break;
      case 'rising': renderRisingPage(viewport); break;
      case 'survival': renderSurvivalPage(viewport); break;
      case 'sectors': renderSectorsPage(viewport); break;
      case 'weakening': renderWeakeningPage(viewport); break;
      case 'backtest': renderBacktestPage(viewport); break;
      case 'deep-dive': renderDeepDivePage(viewport); break;
      default: renderOverviewPage(viewport);
    }
  }

  function openSettingsModal() {
    var root = getRoot();
    var modal = root.querySelector('#mits-ms-settings-modal');
    if (!modal) return;
    var st = NS.DataAdapter.getState();
    root.querySelector('#mits-ms-set-url').value = st.customEndpoint;
    root.querySelector('#mits-ms-set-fault').value = st.simulatedFault;
    modal.style.display = 'flex';
  }

  function closeSettingsModal() {
    var root = getRoot();
    var modal = root.querySelector('#mits-ms-settings-modal');
    if (modal) modal.style.display = 'none';
  }

  function wireGlobalEvents() {
    var root = getRoot();
    if (!root) return;

    // Sidebar navigation
    root.querySelectorAll('.mits-ms-nav-item[data-page]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        navigateTo(btn.getAttribute('data-page'));
      });
    });

    // Mobile drawer
    var menuBtn = root.querySelector('#mits-ms-mobile-menu-btn');
    var backdrop = root.querySelector('#mits-ms-sidebar-backdrop');
    if (menuBtn) menuBtn.addEventListener('click', function () { NS.Navigation.openMobileSidebar(root, true); });
    if (backdrop) backdrop.addEventListener('click', function () { NS.Navigation.openMobileSidebar(root, false); });

    // Swing / Positional Switcher
    root.querySelectorAll('.mits-ms-profile-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        appState.activeProfile = btn.getAttribute('data-profile');
        appState.leadersFilter.page = 1;
        renderApp();
      });
    });

    // Global Search Autocomplete
    var searchInput = root.querySelector('#mits-ms-global-search');
    var searchDrop = root.querySelector('#mits-ms-search-dropdown');
    if (searchInput && searchDrop) {
      searchInput.addEventListener('input', function () {
        var q = searchInput.value.trim().toLowerCase();
        if (!q || !appState.dataBundle) {
          searchDrop.style.display = 'none';
          return;
        }
        var matches = getAllUniqueStocksForSearch().filter(function (s) {
          return s.symbol.toLowerCase().indexOf(q) !== -1 || s.companyName.toLowerCase().indexOf(q) !== -1;
        }).slice(0, 7);

        if (!matches.length) {
          searchDrop.innerHTML = '<div style="padding:10px 12px;font-size:12px;color:var(--mits-text-muted);">No matching NIFTY 500 symbol found.</div>';
        } else {
          searchDrop.innerHTML = matches.map(function (m) {
            return '<button type="button" class="mits-ms-search-option" data-symbol="' + NS.UI.escapeHtml(m.symbol) + '">' +
              '<span><strong>' + NS.UI.escapeHtml(m.symbol) + '</strong> <span class="mits-ms-muted" style="font-size:11.5px;">' + NS.UI.escapeHtml(m.companyName) + '</span></span>' +
              '<span class="mits-ms-num" style="font-size:11.5px;color:var(--mits-emerald);">' + m.momentumScore.toFixed(1) + '</span>' +
            '</button>';
          }).join('');
          searchDrop.querySelectorAll('.mits-ms-search-option').forEach(function (opt) {
            opt.addEventListener('click', function () {
              searchDrop.style.display = 'none';
              searchInput.value = '';
              navigateTo('deep-dive', { symbol: opt.getAttribute('data-symbol') });
            });
          });
        }
        searchDrop.style.display = 'block';
      });

      document.addEventListener('click', function (e) {
        if (!root.querySelector('#mits-ms-search-wrap').contains(e.target)) {
          searchDrop.style.display = 'none';
        }
      });
    }

    // Settings Modal
    root.querySelector('#mits-ms-settings-btn').addEventListener('click', openSettingsModal);
    root.querySelector('#mits-ms-settings-close').addEventListener('click', closeSettingsModal);
    root.querySelector('#mits-ms-settings-cancel').addEventListener('click', closeSettingsModal);
    root.querySelector('#mits-ms-settings-save').addEventListener('click', function () {
      NS.DataAdapter.setCustomEndpoint(root.querySelector('#mits-ms-set-url').value);
      NS.DataAdapter.setSimulatedFault(root.querySelector('#mits-ms-set-fault').value);
      closeSettingsModal();
      loadDashboard();
    });

    // User Profile Placeholder Modal
    var profBtn = root.querySelector('#mits-ms-user-btn');
    var profModal = root.querySelector('#mits-ms-profile-modal');
    var profClose = root.querySelector('#mits-ms-profile-close');
    if (profBtn && profModal) {
      profBtn.addEventListener('click', function () { profModal.style.display = 'flex'; });
      profClose.addEventListener('click', function () { profModal.style.display = 'none'; });
    }
  }

  function loadDashboard() {
    appState.isLoading = true;
    appState.loadError = null;
    renderApp();
    NS.DataAdapter.loadAllDashboardData().then(function (result) {
      appState.isLoading = false;
      if (!result.ok) {
        appState.dataBundle = null;
        appState.loadError = result;
      } else {
        appState.loadError = null;
        appState.dataBundle = result.payload;
      }
      renderApp();
    });
  }

  NS.App = {
    init: function () {
      try {
        var params = new URLSearchParams(global.location.search || '');
        var qpPage = params.get('page');
        var qpSym = params.get('symbol');
        if (qpPage && NS.Navigation && NS.Navigation.PAGES && NS.Navigation.PAGES[qpPage]) {
          appState.activePage = qpPage;
        }
        if (qpSym) {
          appState.selectedSymbol = String(qpSym).trim().toUpperCase();
        }
      } catch (e) { /* ignore URL param errors */ }
      wireGlobalEvents();
      loadDashboard();
    },
    navigateTo: navigateTo
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', NS.App.init);
  } else {
    NS.App.init();
  }
})(window);
