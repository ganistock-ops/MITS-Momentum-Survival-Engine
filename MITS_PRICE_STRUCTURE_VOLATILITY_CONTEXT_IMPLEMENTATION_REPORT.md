# MITS 360° – Momentum Survival Engine
## Phase 2 Implementation Report: MITS Price Structure & Volatility Context

**Branch:** `upgrade/smart-entry-guidance`  
**Base Production Commit / Tag:** `72d394c8ac16c46c773e86779c4e19c407098851` (`stable-v1.0-2026-12-01`, `backup/stable-v1.0-2026-12-01`)  
**Production Branch Status:** `main` is completely untouched (`72d394c8ac16c46c773e86779c4e19c407098851`). No merge, push, or GitHub Pages deployment was performed.  
**Data Cutoff Verified:** NSE EOD `2026-12-01` (`495` NIFTY 500 stock detail JSONs, `490` Eligible, `17` sectors).

---

## 1. Architectural Scope & Non-Interference Guarantees

Consistent with the Phase 1 Historical Calibration Report (`MITS_SMART_ENTRY_HISTORICAL_CALIBRATION_REPORT.md`), **MITS Price Structure & Volatility Context** is implemented strictly as an isolated, factual NSE End-of-Day (EOD) informational module:

1. **Zero Prescriptive Signals:** No Buy/Sell labels, no automated entry triggers, no fixed stop-loss orders, and no profit targets are emitted anywhere in backend payloads or UI panels.
2. **Scoring Engine Invariance:** Existing V1.0 scoring, ranking, eligibility, and lifecycle modules (`scoring/momentum_modules.py`, `scoring/ranking_engine.py`, `scoring/eligibility.py`, `scoring/lifecycle.py`, `scoring/profiles.py`), data ingestion (`ingestion/*`), GitHub Actions (`.github/workflows/*`), WordPress standalone build (`wordpress/mits-momentum-survival.html`), and production JSON outputs (`data/published/*`) were **not modified**.
3. **Optional Additive Schema:** `engine/json_publisher.py` adds an optional `"priceStructureContext"` key inside individual `stock_details/<SYMBOL>.json` payloads (`include_price_structure: bool = True`). All top-level published feeds (`manifest.json`, `market_overview.json`, `momentum_leaders.json`, `swing_rankings.json`, `positional_rankings.json`, `momentum_rising.json`, `momentum_survival.json`, `sector_momentum.json`, `momentum_weakening.json`) remain schema-identical.
4. **Strict UI Backward Compatibility:** `js/price-structure-widget.js` renders nothing if `stockDetail.priceStructureContext` is absent, ensuring older or un-enriched JSON feeds continue rendering Stock Deep Dive cleanly with zero errors.

---

## 2. Backend Module & Exact EOD Calculations (`scoring/price_structure_context.py`)

All formulas run strictly on validated historical NSE EOD OHLCV bars (`open`, `high`, `low`, `close > 0`, `high >= low`, sorted ascending by `trade_date`, deduplicated). Missing/invalid metrics are explicitly returned as `None` (rendered as `Unavailable`), never coerced to `0`.

| Component | Exact Methodology Implemented | Safeguard / Labeling |
|---|---|---|
| **A. EMA20 Price Extension** | `ema20 = close.ewm(span=20, adjust=False).mean()`<br>`absDistance = CMP - EMA20`<br>`pctDistance = (CMP / EMA20 - 1) * 100`<br>`atrExtension = (CMP - EMA20) / ATR14` | `EXTENDED – CAUTION` when `atrExtension > +2.0` (informational stretch notice, not a Sell signal); `BELOW EMA20` when `< 0`; otherwise `WITHIN NORMAL RANGE`. |
| **B. DMA50 Price Extension** | `dma50 = close.rolling(50).mean()`<br>`absDistance = CMP - DMA50`<br>`pctDistance = (CMP / DMA50 - 1) * 100`<br>`atrExtension = (CMP - DMA50) / ATR14` | `ABOVE DMA50`, `BELOW DMA50`, or `AT DMA50`. |
| **C. Swing Low Reference (`k=3`)** | Strictly causal pivot search scanning `i` up to `n - 1 - k` (`k = 3`), requiring `low[i] <= low[i-3..i-1]` and `low[i] <= low[i+1..i+3]`. Selects most recent confirmed pivot. | Explicitly labeled as historical structural reference only — not a guaranteed support level. |
| **D. 20-Day Resistance Reference** | `max(high)` across strictly the 20 completed EOD sessions *prior* to latest bar `t` (`iloc[-21:-1]`), eliminating same-bar circularity / look-ahead. | Reports reference price, date, rupee/% distance from CMP, and `isCmpAboveReference` without breakout recommendations. |
| **E. ATR14 Volatility Risk Band** | `TR = max(H-L, |H-PrevC|, |L-PrevC|)`<br>`ATR14 = TR.rolling(14).mean()`<br>`lowerReference = max(0, CMP - 2.0 * ATR14)`<br>`upperReference = CMP + 2.0 * ATR14` | Permanently badged `VOLATILITY REFERENCE BAND – NOT A STOP-LOSS`. |
| **F. NIFTY 500 Market Regime** | Benchmark close vs 50 DMA (`rolling(50).mean()`) and 20-session 50 DMA slope (`dma50[t] - dma50[t-20]`, min `70` sessions). | `BULL_CONSTRUCTIVE` when `Close > 50 DMA` and `slope20 > 0`; else `CORRECTION_CHOP` (caution warning). |
| **G. Data Quality Safeguards** | 1) History gate: `< 126` valid EOD sessions.<br>2) Corporate-action discontinuity scan: `open / prev_close <= 0.65` or `>= 1.55` inside trailing `60` sessions. | `< 126` sessions -> `INSUFFICIENT HISTORY – CONTEXT LIMITED` (suppresses derived levels).<br>Trailing 60d step -> `DATA QUALITY WARNING – UNADJUSTED PRICE DISCONTINUITY` (suppresses derived levels without permanently blacklisting older stale anomalies). |

---

## 3. Verifiable Real NSE EOD Examples (As-Of `2026-12-01`)

Computed directly from stored NSE EOD Parquet series (`data/historical/stocks_ohlcv.parquet` & `indices_ohlcv.parquet`) in the isolated preview dataset (`research/preview_published/`):

- **Benchmark Regime (`NIFTY 500`, `2026-12-01`):** Close `24,248.80`, 50 DMA `22,726.65` (`+6.70%`), 20-day 50 DMA slope `+162.09` -> `BULL_CONSTRUCTIVE (NIFTY 500 > 50 DMA)`.
- **`LAURUSLABS` (`267` sessions, Healthy Trend):** CMP `₹2,519.30` | EMA20 `₹2,377.81` (`+₹141.49`, `+5.95%`, `+1.57 ATR` — `WITHIN NORMAL RANGE`) | DMA50 `₹2,183.76` (`+15.37%`, `+3.72 ATR`, `ABOVE DMA50`) | Confirmed Swing Low (`k=3`) `₹2,190.00` (`2026-11-16`, `10` sessions ago) | 20D Resistance `₹2,573.70` (`2026-11-30`, `-2.11%`) | ATR14 `₹90.26` (`3.58%`), Volatility Band `₹2,338.79` – `₹2,699.81`.
- **`GLENMARK` (`267` sessions, Extended Leader):** CMP `₹2,915.00` | EMA20 `₹2,644.14` (`+₹270.86`, `+10.24%`, `+4.00 ATR` — **`EXTENDED – CAUTION`**) | DMA50 `₹2,442.95` (`+19.32%`, `+6.97 ATR`) | Confirmed Swing Low `₹2,600.20` (`2026-11-17`) | 20D Resistance `₹2,847.00` (`2026-11-27`, CMP `+2.39%` above reference) | ATR14 `₹67.74` (`2.32%`), Volatility Band `₹2,779.53` – `₹3,050.47`.
- **`SUNTV` (`267` sessions, Normal Consolidation):** CMP `₹651.05` | EMA20 `₹643.81` (`+1.12%`, `+0.21 ATR` — `WITHIN NORMAL RANGE`) | DMA50 `₹606.83` (`+7.29%`) | Confirmed Swing Low `₹599.00` (`2026-11-26`) | 20D Resistance `₹713.85` (`2026-11-19`, `-8.80%`) | ATR14 `₹34.49` (`5.30%`), Volatility Band `₹582.06` – `₹720.04`.
- **`AARTIIND` (`267` sessions, Below Moving Averages):** CMP `₹444.30` | EMA20 `₹451.63` (`-1.62%`, `-0.57 ATR` — `BELOW EMA20`) | DMA50 `₹464.56` (`-4.36%`, `-1.56 ATR` — `BELOW DMA50`) | Confirmed Swing Low `₹433.30` (`2026-11-25`) | 20D Resistance `₹492.80` (`2026-11-13`, `-9.84%`) | ATR14 `₹12.98` (`2.92%`), Volatility Band `₹418.34` – `₹470.26`.
- **`TECHM` (`267` sessions, Recent Corporate-Action Anomaly):** Caught trailing-60-session price discontinuities on `2026-11-19` (`1750.0 -> 863.1`, `0.4932x`), `2026-11-27` (`927.35 -> 1863.3`, `2.0093x`), and `2026-11-30` (`1813.9 -> 911.0`, `0.5022x`). Status: `CORPORATE_ACTION_WARNING` — all derived structure/volatility levels suppressed (`None`).
- **`VAML` (`116` sessions, Insufficient History):** Fewer than `126` EOD sessions -> `INSUFFICIENT_HISTORY` (`INSUFFICIENT HISTORY – CONTEXT LIMITED`), all derived structure/volatility levels suppressed (`None`).
- **`VEDL` (`267` sessions, Stale Older Anomaly):** Detected historical `0.3742x` discontinuity on `2026-04-30` outside the trailing 60-session window (`priorAnomaliesCount = 1`); current metrics remain `VALID` with an informational warning note rather than permanent blacklisting.

---

## 4. Test & Verification Results

### 4.1 Automated Unit, Safeguard, Real-Data & Regression Suite
- **Command:** `python -m unittest discover -s tests -v`
- **Result:** **16 / 16 passed (`OK`)** in `97.472s` after final edits:
  - `10/10` existing `tests/test_momentum_engine.py` tests passed unmodified.
  - `4/4` synthetic unit tests (`TestPriceStructureContextUnit`) passed: exact EMA20/DMA50/ATR14 formulas, strict `k=3` causality (ignoring unconfirmed `-2` bar low), strict `t-20..t-1` resistance window (ignoring bar `t` intraday high), `EXTENDED – CAUTION` threshold, `< 126` sessions gate, trailing-60d vs older anomaly separation, and explicit `None` handling.
  - `2/2` real NSE EOD & regression invariance tests (`TestPriceStructureRealDataAndRegression`) passed: validated `LAURUSLABS`, `GLENMARK`, `VAML`, `TECHM`, and `VEDL` on stored NSE Parquet data; verified all `495` NIFTY 500 symbols' Swing & Positional scores (to published `0.1` precision), ranks, and eligibility statuses match untouched `data/published/`; verified `publish_all_json(..., include_price_structure=True)` emits `priceStructureContext` without altering top-level feeds while `include_price_structure=False` preserves the legacy schema.

### 4.2 Production Artifact Validation (`data/published/`)
- **Command:** `python scripts\validate_published_json.py`
- **Result:** Exited `0` — verified untouched production feeds (`eodDate: 2026-12-01`, `495` stock detail files, `490` eligible, `17` sectors).

### 4.3 Browser Verification, Backward Compatibility & Responsive Layout
Verified using headless Microsoft Edge via Chrome DevTools Protocol against a local no-cache HTTP server:
- **Backward Compatibility (`index.html?page=deep-dive&symbol=LAURUSLABS` reading untouched `data/published/`):** Zero JS runtime errors, Stock Deep Dive rendered cleanly, and the Price Structure card cleanly omitted when `priceStructureContext` is absent.
- **Desktop (`1440px`):** Tested `LAURUSLABS`, `GLENMARK` (`EXTENDED – CAUTION`), `TECHM` (`DATA QUALITY WARNING`), and `VAML` (`INSUFFICIENT HISTORY`). Zero JS runtime errors, SVG Price Structure Reference Ladder rendered cleanly with legend, `scrollW = 1425 / 1440`.
- **Tablet (`820x1080`):** Clean 2-column responsive grid transition (`scrollW = 805 / 820`, `psc = 755 / 755`).
- **Mobile (`390x844`):** Clean single-column vertical stack, SVG scales cleanly within viewport, zero horizontal overflow (`scrollW = 390 / 390`, `psc = 360 / 360`).

---

## 5. Modified & Added Files (`upgrade/smart-entry-guidance` Only)

| File | Action | Purpose |
|---|---|---|
| [scoring/price_structure_context.py](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/scoring/price_structure_context.py) | Created | Isolated factual EOD structure, ATR volatility band, NIFTY 500 regime, and data quality module |
| [engine/json_publisher.py](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/engine/json_publisher.py) | Modified | Optional `"priceStructureContext"` enrichment in `stock_details/<SYMBOL>.json` (`include_price_structure=True`) |
| [css/price-structure.css](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/css/price-structure.css) | Created | Scoped `.mits-ms-root .mits-ms-psc-*` responsive CSS (Desktop 3-col / Tablet 2-col / Mobile 1-col) |
| [js/price-structure-widget.js](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/js/price-structure-widget.js) | Created | Conditional widget + overlap-aware SVG Price Structure Reference Ladder |
| [js/app.js](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/js/app.js) | Modified | Added `#mits-ms-dd-psc-mount`, conditional `PriceStructureWidget.renderCard` call, and optional URL query deep-linking (`?page=&symbol=`) |
| [index.html](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/index.html) | Modified | Included `./css/price-structure.css` and `./js/price-structure-widget.js` |
| [tests/test_price_structure_context.py](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/tests/test_price_structure_context.py) | Created | Isolated unit, safeguard, real EOD, and Momentum Scoring regression invariance suite |
| [research/preview_published/](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/research/preview_published/) | Created (Preview) | Non-production isolated copy of `2026-12-01` JSONs enriched with `priceStructureContext` for local browser review |

---

## 6. Known Limitations & Next Steps Pending User Approval

- **Unadjusted Splits/Bonuses in Upstream Bhavcopy:** Historical OHLCV series are unadjusted; trailing-60-session discontinuities (`<= 0.65x` or `>= 1.55x`) intentionally suppress `priceStructureContext` metrics rather than computing false extensions/ATR bands. Smaller unadjusted dividends or `< 35%` adjustments are outside this threshold.
- **WordPress Standalone File Untouched:** Per Phase 2 isolation rules, `wordpress/mits-momentum-survival.html` was not modified; porting the widget into the standalone WordPress embed should occur only when preparing production release after review.
- **Awaiting User Approval:** Everything remains isolated on branch `upgrade/smart-entry-guidance`. You may inspect locally by running `python scripts/serve_dashboard.py` and opening `http://127.0.0.1:8080/index.html?eod_base=./research/preview_published&page=deep-dive&symbol=GLENMARK` before authorizing any commit, production JSON regeneration, or merge into `main`.
