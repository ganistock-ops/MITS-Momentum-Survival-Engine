/**
 * MITS 360° - Momentum Survival Engine
 * Navigation & View Routing Controller
 */
(function (global) {
  'use strict';

  var NS = (global.MITS_MS = global.MITS_MS || {});

  var PAGES = {
    overview: { title: 'Overview Dashboard', kicker: 'Market Intelligence Summary' },
    leaders: { title: 'Momentum Leaders', kicker: 'Universe Stock Rankings' },
    rising: { title: 'Momentum Rising', kicker: 'Rank Acceleration & Category Upgrades' },
    survival: { title: 'Momentum Survival', kicker: 'Drawdown Resilience & Recovery' },
    'cross-matrix': { title: 'Cross-Profile Matrix', kicker: 'Impulse vs Foundation - Swing (2-8W) x Positional (3-12M)' },
    'squeeze-momentum': { title: 'Squeeze Momentum', kicker: 'Bollinger Bands (20, 1.0) - Daily EOD Upper-Band Breakouts' },
    'darvas-box': { title: 'Darvas Box', kicker: 'Daily EOD Darvas Box Theory - Forming, Confirmed & Breakouts' },
    'vcp-scanner': { title: 'VCP Scanner', kicker: 'Mark Minervini Volatility Contraction Pattern - Daily EOD' },
    sectors: { title: 'Sector Momentum', kicker: 'Sector Leadership & Breadth' },
    weakening: { title: 'Momentum Weakening', kicker: 'Deterioration, Exhaustion & Breakdowns' },
    compare: { title: 'Stock Comparison', kicker: 'Side-by-Side EOD Intelligence' },
    backtest: { title: 'Backtest Lab', kicker: 'Historical EOD Backtesting Engine' },
    watchlist: { title: 'Watchlist & EOD Score Alerts', kicker: 'Browser-Local Watchlist - NSE EOD Alerts' },
    'deep-dive': { title: 'Stock Deep Dive', kicker: 'Institutional Equity Research' }
  };

  NS.Navigation = {
    PAGES: PAGES,
    getPageMeta: function (pageId) {
      return PAGES[pageId] || PAGES.overview;
    },
    syncSidebarHighlight: function (rootEl, activePage) {
      if (!rootEl) return;
      rootEl.querySelectorAll('.mits-ms-nav-item[data-page]').forEach(function (btn) {
        var isMatch = btn.getAttribute('data-page') === activePage;
        btn.classList.toggle('is-active', isMatch);
        if (isMatch) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      });
    },
    openMobileSidebar: function (rootEl, open) {
      if (!rootEl) return;
      var sb = rootEl.querySelector('#mits-ms-sidebar');
      var bd = rootEl.querySelector('#mits-ms-sidebar-backdrop');
      if (sb) sb.classList.toggle('is-open', Boolean(open));
      if (bd) bd.classList.toggle('is-open', Boolean(open));
    }
  };
})(window);
