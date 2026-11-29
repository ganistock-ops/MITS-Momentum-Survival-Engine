# MITS 360° – Momentum Survival Engine (WordPress Deployment Guide)

This directory contains the standalone, production-oriented WordPress embed deliverable:

- `mits-momentum-survival.html`

It shares the exact design system, scoring layout, SVG charts, and interactive logic of the local development dashboard (`../index.html`) with **zero local Antigravity path dependencies**, **zero Node.js/build requirements**, and **strictly scoped CSS** (`.mits-ms-root` and `.mits-ms-*`).

---

## 1. How to Open and Preview Locally

1. Start the project's local HTTP server (`start_dashboard.bat` or `python scripts/serve_dashboard.py --port 8080`).
   Then visit `http://127.0.0.1:8080/wordpress/mits-momentum-survival.html?eod_base=../data/published` (or `http://127.0.0.1:8080/index.html` for the local development dashboard).
2. In production, the embed is pre-configured to fetch live NSE EOD JSONs from `https://ganistock-ops.github.io/MITS-Momentum-Survival-Engine/data/published` (validating `manifest.json` first and invalidating browser caches via `cacheBustToken`). If the endpoint is unreachable, it explicitly displays `"Latest EOD data unavailable."` and never falls back to demo fixtures.

---

## 2. How to Test the Complete Dashboard

Verify all interactive capabilities directly inside `mits-momentum-survival.html`:

1. **Sidebar Navigation:** Switch between `Overview`, `Momentum Leaders`, `Momentum Rising`, `Momentum Survival`, `Sector Momentum`, `Momentum Weakening`, and `Backtest Lab`.
2. **Profile Switcher:** Toggle `Swing (2–8W)` vs `Positional (3–12M)` in the top header and observe KPI, ranking, and score updates.
3. **Momentum Leaders Table:** Test column sorting, symbol/company search, sector/category/score filters, and pagination.
4. **Stock Deep Dive:** Click any stock row, scatter plot point, or use the global header search autocomplete to open the 13-section Stock Deep Dive view.
5. **Data Reliability Testing:** Click the **Settings (Gear)** icon in the header to test switching to `Production EOD JSON Mode` (verifying `"Latest EOD data unavailable."` without silent demo fallback) as well as simulated `404`, `Invalid JSON`, `Network Timeout`, `Stale EOD`, and `Missing Stock Record` states.

---

## 3. How to Use in WordPress Elementor (HTML Widget)

1. Open the target WordPress page in **Edit with Elementor**.
2. Drag a **Full Width** / **Boxed (100% Container)** section onto the canvas (recommended dark page canvas or padded container).
3. Search for the **HTML** widget (`</> HTML`) in the Elementor panel and drop it into the section.
4. Copy the entire contents of `wordpress/mits-momentum-survival.html`.
5. Paste into the Elementor **HTML Code** editor box.
6. Save / Publish the page.

### WordPress Theme Isolation Notes
- All CSS rules are scoped strictly inside `.mits-ms-root` and `.mits-ms-*` classes.
- No global `body`, `html`, `header`, `footer`, or `nav` theme rules are modified.
- Zero ES module imports (`import`/`export`) or external charting libraries are used; all charts render via native responsive SVG.

---

## 4. How to Embed via WordPress Custom HTML Block (Gutenberg)

1. Edit the WordPress Page or Post in the Block Editor.
2. Add a **Custom HTML** block (inside a Wide or Full-Width Group block for optimal table width).
3. Paste the full contents of `wordpress/mits-momentum-survival.html`.
4. Preview and Publish.

---

## 5. How to Configure the Future Production JSON Data Source

Inside `mits-momentum-survival.html`, locate `window.MITS_DATA_SOURCE_CONFIG` inside the `<script>` tag:

```js
window.MITS_DATA_SOURCE_CONFIG = {
  mode: 'production',
  productionBaseUrl: 'https://ganistock-ops.github.io/MITS-Momentum-Survival-Engine/data/published',
  ...
};
```

- **GitHub Pages (Recommended):** Enable GitHub Pages on your future EOD data repository and point `productionBaseUrl` to the published directory URL.
- **Public GitHub Raw / HTTPS Endpoint:** Any CORS-enabled HTTPS endpoint serving the `data/published/*.json` schema contracts works identically.
- **Strict Failure Behavior:** In `production` mode, if `productionBaseUrl` is empty, unreachable, or returns invalid JSON, the dashboard explicitly shows `"Latest EOD data unavailable."` and never substitutes demo data silently.

---

## 6. How Future EOD JSON Updates Deploy via GitHub

Once the Phase 2+ Python backend is implemented:

1. After NSE market close, the Python ingestion, scoring, and ranking pipeline generates updated JSON artifacts matching `../data/schemas/`.
2. The pipeline commits/publishes the updated JSON files (`market_overview.json`, `swing_rankings.json`, `positional_rankings.json`, `momentum_rising.json`, `momentum_survival.json`, `sector_momentum.json`, `momentum_weakening.json`, and `stock_details/<SYMBOL>.json`).
3. The embedded WordPress HTML widget fetches the latest JSON directly from `productionBaseUrl` with `cache: 'no-store'` — **no WordPress page edit or frontend rebuild is required** whenever daily EOD data updates.
