# MITS 360° – Momentum Survival Engine

**Tagline:** *Identify Strength. Measure Resilience. Track Momentum.*  
**Phase:** Phase 1 — Complete Institutional Frontend UI & WordPress-Ready Standalone Website  
**Data Policy:** NSE End-of-Day (EOD) Only (No intraday feeds, no websockets, no live price APIs)

---

## Workspace Overview

This repository is an independent institutional-grade Indian Equity Momentum Investing & Stock Ranking Dashboard designed for **NSE 500 + NIFTY Midcap 150** unique equities across two profiles:

- **Swing Momentum:** 2–8 weeks horizon, 1M & 3M momentum emphasis, weekly EOD ranking view.
- **Positional Momentum:** 3–12 months horizon, 3M/6M/9M/12M emphasis, 50/100/200 DMA structure, drawdown survival emphasis, monthly EOD ranking view.

### Folder Structure

- `index.html` — Complete local development dashboard.
- `wordpress/mits-momentum-survival.html` — Standalone, scoped, Elementor/WordPress-ready HTML deployment file.
- `wordpress/README.md` — Deployment, Elementor embedding, and GitHub JSON integration guide.
- `css/` — Scoped `.mits-ms-*` institutional design system (`style.css`, `dashboard.css`, `components.css`, `responsive.css`).
- `js/` — Modular vanilla JS UI (`app.js`, `navigation.js`, `charts.js`, `tables.js`, `ui-components.js`, `data-adapter.js`).
- `config/data-source.js` — Configurable data-source switch (`demo` vs `production` GitHub Pages / HTTPS JSON endpoint).
- `data/schemas/` — JSON Schema definitions for all `data/published/*.json` endpoints.
- `data/ui-samples/` — Clearly labeled `DEMO DATA` fixtures for Phase 1 UI development and testing.
- `data/published/`, `engine/`, `scoring/`, `backtesting/`, `ingestion/`, `scripts/`, `tests/` — Reserved clean directories for Phase 2+ Python backend implementation.

---

## Local Quick Start (Actual NSE EOD Data)

Double-click `start_dashboard.bat` (or run the built-in local HTTP server inside `MITS-Momentum Scanner`):

```bash
python scripts/serve_dashboard.py --port 8080
```

- **Local Dashboard (Real NSE EOD JSONs):** `http://127.0.0.1:8080/index.html`
- **WordPress Standalone Local Preview:** `http://127.0.0.1:8080/wordpress/mits-momentum-survival.html?eod_base=../data/published`

> **Note:** Opening `index.html` via `file://` is blocked by browser CORS policies when fetching local JSON files. Always open via the local HTTP server (`start_dashboard.bat`).
> **Backtest Lab:** Remains a Phase 1 UI-only configuration shell with zero fabricated equity curves or results.
