/**
 * MITS 360° - Momentum Survival Engine
 * Production Data Source Configuration (Phase 2 - Real NSE EOD Data)
 *
 * Production Workflow:
 * NSE UDiFF EOD Bhavcopy -> Python Ingestion & V1.0 Scoring Engine -> data/published/*.json
 * -> GitHub Commit / GitHub Pages -> WordPress / Dashboard UI
 *
 * IMPORTANT:
 * - DEMO DATA mode is disabled in production.
 * - Replace `productionBaseUrl` with your verified GitHub Pages / HTTPS JSON URL when deploying externally.
 * - If real data is unavailable, the UI displays "Latest EOD data unavailable." without silent fallback.
 */
(function (global) {
  'use strict';

  global.MITS_DATA_SOURCE_CONFIG = {
    version: '1.0.0',
    mode: 'production',

    /**
     * Local relative path for index.html when served from project root,
     * OR set to your verified GitHub Pages / HTTPS published JSON directory:
     * e.g. 'https://<your-org>.github.io/<your-repo>/data/published'
     */
    productionBaseUrl: './data/published',

    /**
     * Expected JSON endpoints inside the published directory.
     */
    endpoints: {
      manifest: 'manifest.json',
      marketOverview: 'market_overview.json',
      momentumLeaders: 'momentum_leaders.json',
      swingRankings: 'swing_rankings.json',
      positionalRankings: 'positional_rankings.json',
      momentumRising: 'momentum_rising.json',
      momentumSurvival: 'momentum_survival.json',
      sectorMomentum: 'sector_momentum.json',
      momentumWeakening: 'momentum_weakening.json',
      squeezeMomentum: 'squeeze_momentum.json',
      darvasBox: 'darvas_box.json',
      vcpMomentum: 'vcp_momentum.json',
      stockDetailsDir: 'stock_details'
    },

    staleThresholdDays: 5,
    requestTimeoutMs: 10000
  };
})(window);
