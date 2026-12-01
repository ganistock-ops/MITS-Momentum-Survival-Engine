# MITS Smart Entry Guidance – Historical Calibration & Validation Report (Phase 1)

**Repository:** `https://github.com/ganistock-ops/MITS-Momentum-Survival-Engine`  
**Branch:** `upgrade/smart-entry-guidance` *(Isolated research only — `main`, `stable-v1.0-2026-12-01`, scoring engine, pipelines, and UI untouched)*  
**Data Policy:** Historical NSE End-of-Day (EOD) OHLCV Data Only (`2025-10-30` to `2026-12-01`)

---

## Executive Summary & Verdict

**Recommendation: REVISE BEFORE IMPLEMENTATION (Reject Prescriptive "Buy Signal / 2R-3R Target" Design).**

Walk-forward testing across **267 trading sessions** and **497 historical NIFTY 500 EQ equity series** demonstrates that while **pullback proximity (`EMA20` vs extended) and volatility-scaled stops (`2.0 × ATR14` vs fixed `-5%`)** provide meaningful structural risk discrimination in constructive markets, a mechanical EOD entry/target engine (`BUY ZONE ACTIVE`, `1.3x` breakout confirmation, and `2R / 3R` targets) **did not hold positive expectancy Out-of-Sample (`2026-07-06` to `2026-11-27`)**:

- **In-Sample (`2026-02-04` to `2026-07-03`):** EMA20 rebound pullbacks on leaders (`PB3` + `2.0 ATR` stop) returned **`+3.32%` (`+0.35R`, `30.5%` T1 hit, `41.3%` stop hit)** vs **`0.00%` (`-0.03R`)** for weak stocks and **`+1.69%` (`+0.03R`)** for extended leaders (`> +2.0 ATR`).
- **Out-of-Sample (`2026-07-06` to `2026-11-27`):** Expectancy turned negative across all mechanical rules (`PB3`: **`-1.11%` / `-0.21R`**, `16.5%` T1 hit; `BO3`: **`-0.95%` / `-0.14R`**, **`34.0%`** false breakout rate within 5 sessions).
- **Root Causes Identified:** (1) Choppy/narrow market breadth (`NIFTY 500 <= 50 DMA` on 54% of OOS signals where avg return dropped to `-1.82%`), (2) high 5-day false-breakout rates (`24.9%–43.5%`), and (3) **unadjusted corporate splits/bonuses** in raw EOD Bhavcopy (`TECHM`, `HEGAM`, `VEDL`, plus `2025-11-07` historical step transitions) that distort ATR, moving averages, and returns.

Therefore, we recommend **not** deploying prescriptive `"Buy Zone Active"` signals or `2R/3R` targets, and instead revising the feature into a **factual Risk, Volatility & Extension Context module** (supporting `EMA20` / `Swing Low` reference levels, `2.0 × ATR14` risk framing, `NIFTY 500` market-regime warnings, and corporate-action anomaly gating).

---

## 1. Data Availability and Quality Assessment

Audited directly from [stocks_ohlcv.parquet](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/data/historical/stocks_ohlcv.parquet), [indices_ohlcv.parquet](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/data/historical/indices_ohlcv.parquet), and [nifty500_universe_latest.csv](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/data/universe/nifty500_universe_latest.csv):

| Metric | Observed Value |
|---|---|
| Total equity OHLCV rows | `131,623` |
| Unique symbols in Parquet | `497` (`495` active NIFTY 500 EQ + `2` removed constituents preserved: `HFCL`, `STLTECH`) |
| Trading date range | `2025-10-30` to `2026-12-01` (`267` trading sessions) |
| Sessions per symbol | Min `116`, Median `267.0`, Max `267` |
| Short-history symbols (`< 126` sessions) | `4` (`VAML`: 116, `VEDPOWER`: 116, `VISL`: 116, `VOGL`: 116) |
| Very short history (`< 63` sessions) | `0` |
| Bad OHLC rows (`high < low` or `<= 0`) / Zero volume | `0` / `0` |
| Overnight gap frequency (`>= 5%` / `>= 10%`) | `0.577%` / `0.059%` of symbol-days |
| NIFTY 500 full-period return (`2025-10-30` to `2026-12-01`) | `+1.71%` (`IS: -0.99%`, `OOS: +2.20%`) |

### Critical Data Quality Finding: Unadjusted Corporate Actions
Screening for overnight step drops (`open / prev_close <= 0.65`) identified **21 occurrences across 20 symbols**:
1. **`2025-11-07` / `2025-11-03` (17 symbols, during warm-up):** Step transitions (`0.10x–0.51x`) between early historical cache records and unadjusted EOD prices (`AIIL`, `ANANDRATHI`, `ANGELONE`, `BEML`, `CAMS`, `CONCORDBIO`, `CUPID`, `ECLERX`, `HDFCAMC`, `IRB`, `KOTAKBANK`, `LALPATHLAB`, `LICI`, `MCX`, `NUVAMA`, `TDPOWERSYS`, `ZFCVINDIA`).
2. **During active IS/OOS windows (3 symbols):**
   - `VEDL` (`2026-04-30`: `773.60 -> 289.50`, `0.374x`)
   - `HEGAM` (`2026-09-07`: `728.25 -> 260.00`, `0.357x`)
   - `TECHM` (`2026-11-19`: `1750.00 -> 863.10`, `0.493x`; `2026-11-30`: `1813.90 -> 911.00`, `0.502x`), inflating `TECHM`'s raw 14-day ATR to **`24.09%`**.

---

## 2. Testing Methodology

Implemented in the isolated research script [smart_entry_calibration.py](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/research/smart_entry_calibration.py):

- **Zero Look-Ahead Bias:** All moving averages (`ema20`, `dma50`, `dma200`), `atr14`, prior resistance (`res20`, `res40`), confirmed swing-low pivots (`k = 3`, known only at `i + 3`), and cross-sectional causal momentum percentile (`mom_pct`, 50% 3M return + 50% 3M RS vs NIFTY 500) use data strictly `<= date[t]`.
- **Realistic EOD Execution:** Signals generated at `close[t]` execute at **`open[t+1]`**. Signals whose `open[t+1] <= stop_px` are marked `GAP_INVALIDATED` rather than filled at a phantom price.
- **Gap-Aware & Conservative Stop Ordering:** On any forward bar `k` inside the `H = 25`-day swing window:
  1. If `open[k] <= stop_px`, exit at **`open[k]`** (captures overnight gap-through-stop slippage).
  2. If `low[k] <= stop_px` and `high[k] >= target` occur on the same daily candle, **stop-loss is assumed hit first** (no optimistic intraday path guessing).
- **Transaction Cost & De-duplication:** **`25 bps` (`0.25%`)** conservative NSE equity delivery/swing round-trip cost (STT + exchange + stamp + slippage) deducted from every trade; **`5`-trading-day cooldown** per symbol prevents counting consecutive days of the same zone as independent wins.
- **Chronological Split:** First `65` sessions (`2025-10-30` to `2026-02-03`) reserved strictly for indicator warm-up; remaining `200` active sessions split 50/50:
  - **In-Sample Calibration (IS):** `2026-02-04` to `2026-07-03` (`100` sessions)
  - **Out-of-Sample Validation (OOS):** `2026-07-06` to `2026-11-27` (`100` sessions, untouched during parameter selection)

---

## 3. Stocks and Historical Periods Tested

- **Full-Universe Historical Runs:** All `497` symbols across `200` active IS+OOS sessions (including removed constituents `HFCL` and `STLTECH` to reduce survivorship bias within the available dataset).
- **Latest Snapshot (`2026-12-01`) Representative Archetypes Audited:**
  - *Strong Momentum Leaders:* `CUPID` (`mom_pct 100.0`, `+3.39 ATR`), `WELSPUNLIV` (`mom_pct 99.8`, `+1.66 ATR`)
  - *Healthy Pullback / Buy Zone:* `SUNTV` (`+0.21 ATR`, `mom_pct 99.4`), `PVRINOX` (`+0.53 ATR`, `mom_pct 98.8`)
  - *Breakout Awaited (Tight Coil):* `ATHERENERG` (`range10/ATR 2.11`), `PNB` (`range10/ATR 2.46`), `SANSERA` (`range10/ATR 3.14`)
  - *Excessively Extended Leaders:* `GLENMARK` (`+4.00 ATR`), `BOSCHLTD` (`+3.44 ATR`), `ANTHEM` (`+3.43 ATR`)
  - *Weak Momentum:* `AARTIIND` (`mom_pct 13.7`), `AAVAS` (`mom_pct 24.2`)
  - *High Volatility / Anomaly:* `TECHM` (`ATR% 24.09%`, split artifact), `PFOCUS` (`ATR% 7.22%`), `APLAPOLLO` (`ATR% 7.02%`)
  - *Recently Listed (`< 126` sessions):* `VAML`, `VEDPOWER`, `VISL`, `VOGL` (`116` sessions each)
  - *OOS Successful vs Failed Breakouts:* Successful (`ATHERENERG` `2026-07-08` -> `+24.15%`, `PVRINOX` `2026-10-12` -> `+23.39%`); Failed (`PIRAMALFIN` `2026-08-26` -> `-20.30%`, `WELCORP` `2026-09-29` -> `-11.69%`)

---

## 4. Pullback-Entry Calibration Results (In-Sample: `2026-02-04` to `2026-07-03`)

All pullback variants below used the baseline structural stop `min(SwingLow, EMA20) - 0.5 ATR` and `2.0R / 3.0R` targets:

| Variant | Signals | T1 Hit % | T2 Hit % | Stop Hit % | Avg MFE % | Avg MAE % | Avg Net Ret % | Avg R | Avg Risk % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `PB1`: EMA20 `[-0.5, +0.5 ATR]` + Leader | 1,066 | 27.9% | 16.1% | 45.0% | +10.46% | -5.97% | +2.25% | +0.23R | 8.39% |
| `PB2`: EMA20 Tight `[-0.25, +0.35 ATR]` + Bull Candle | 484 | 30.8% | 18.4% | 45.7% | +10.51% | -5.99% | +2.65% | +0.30R | 7.91% |
| **`PB3`: EMA20 `[-0.5, +0.6 ATR]` + Rebound (`C > C[t-1]`)** | **741** | **29.3%** | **18.4%** | **42.5%** | **+10.76%** | **-6.05%** | **+2.64%** | **+0.30R** | **8.36%** |
| `PB4`: DMA50 Pullback `[-0.5, +0.6 ATR]` | 848 | 30.0% | 17.8% | 48.6% | +10.09% | -5.86% | +2.16% | +0.24R | 7.61% |
| `PB_CTRL_EXT`: Extended Leader (`> +2.0 ATR` above EMA20) | 867 | 4.4% | 1.3% | 13.0% | +11.99% | -8.23% | +1.69% | +0.03R | **19.35%** |
| `PB_CTRL_WEAK`: Weak Stock (`<40th pct`) at EMA20 | 1,903 | 20.4% | 11.1% | 47.5% | +8.11% | -5.94% | 0.00% | -0.03R | 7.76% |

**In-Sample Findings:**
1. Requiring a momentum leader (`>= 70th pct`) + rebound confirmation (`PB3`) reduced stop-outs (`42.5%`) and delivered `+0.30R` (`+2.64%`), whereas entering weak stocks at EMA20 yielded `0.00%` (`-0.03R`).
2. Anchoring a stop to `EMA20` when a stock is already extended (`PB_CTRL_EXT`, `> +2.0 ATR`) produced an unworkable **`19.35%`** average risk distance, making `2R` (`+38.7%`) virtually unreachable (`4.4%` T1 hit rate).

---

## 5. Breakout-Entry Calibration Results (In-Sample: `2026-02-04` to `2026-07-03`)

| Variant | Signals | T1 Hit % | T2 Hit % | Stop Hit % | False BO (5d) % | Avg MFE % | Avg MAE % | Avg Net Ret % | Avg R | Avg Risk % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `BO1`: 20D Close > Res20 (No Vol) | 834 | 5.2% | 1.6% | 17.5% | **33.6%** | +11.24% | -8.17% | +1.23% | +0.02R | 17.40% |
| `BO2`: 20D Close > Res20 + `RelVol >= 1.1x` | 646 | 5.6% | 1.7% | 15.3% | 29.3% | +11.62% | -8.10% | +1.65% | +0.06R | 17.55% |
| **`BO3`: 20D Close > Res20 + `RelVol >= 1.3x` + Top 35% Bar** | **461** | **4.8%** | **1.5%** | **14.3%** | **24.9%** | **+11.68%** | **-7.96%** | **+1.70%** | **+0.05R** | **17.47%** |
| `BO4`: 20D + `RelVol >= 1.5x` + Top 35% + `<= 0.75 ATR` | 245 | 5.3% | 1.6% | 15.9% | 38.0% | +11.13% | -8.05% | +1.55% | +0.06R | 16.40% |
| `BO5`: 40D Close > Res40 + `RelVol >= 1.3x` + `<= 0.75 ATR` | 363 | 5.8% | 2.2% | 16.3% | 39.7% | +11.08% | -8.47% | +0.99% | +0.03R | 17.21% |
| `BO_CTRL_EXT`: Over-Extended Breakout (`> +1.0 ATR`) | 135 | 3.7% | 1.5% | 7.4% | 5.9% | +13.20% | -8.04% | +3.11% | +0.12R | 19.97% |

**In-Sample Findings:**
1. Volume + bar-strength confirmation (`BO3`: `RelVol >= 1.3x`, close in top 35% of bar) cut 5-day false breakouts from **`33.6%` (`BO1`) down to `24.9%`**, though nearly 1 in 4 breakouts still failed within 5 days.
2. Capping breakout distance (`<= 0.75 ATR` in `BO4`/`BO5`) raised false breakout rate (`38.0%–39.7%`) because tight breakouts sit closer to `Res20 - 0.5 ATR`.
3. Most importantly, using an `EMA20`-anchored stop (`17.4%` risk) on breakouts ruined R:R; switching `BO3` to a `2.0 × ATR14` stop (`7.41%` risk) immediately lifted T1 hit rates from `4.8%` to `26.0%–34.9%` (Section 7).

---

## 6. Stop-Loss Calibration Results (In-Sample on `PB3`, `n = 741`)

| Stop-Loss Method | T1 (2R) Hit % | T2 (3R) Hit % | Stop Hit % | Avg MFE % | Avg MAE % | Avg Net Ret % | Avg R | Avg Risk % |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `min(SwingLow, EMA20) - 0.5 ATR` | 29.3% | 18.4% | 42.5% | +10.76% | -6.05% | +2.64% | +0.30R | 8.36% |
| `SwingLow(k=3) - 0.5 ATR` | 29.1% | 18.4% | 43.3% | +10.47% | -5.94% | +2.47% | +0.28R | 8.19% |
| `1.5 × ATR14` | 37.2% | 23.2% | 53.7% | +9.88% | -5.46% | +2.30% | +0.31R | 6.12% |
| **`2.0 × ATR14`** | **30.5%** | **14.2%** | **41.3%** | **+11.96%** | **-6.12%** | **+3.32%** | **+0.35R** | **8.15%** |
| `Fixed -5%` (Control) | 37.7% | 25.9% | **60.1%** | +7.91% | -4.92% | +1.26% | +0.25R | 5.00% |

**Stop-Loss Verdict:** Fixed percentage stops (`-5%`) get whipsawed **`60.1%`** of the time and choke MFE (`+7.91%` vs `+11.96%`). **`2.0 × ATR14`** delivered the lowest stop-out rate (`41.3%`) and highest expectancy (`+0.35R`, `+3.32%`).

---

## 7. Target and Risk/Reward Analysis (In-Sample on `2.0 × ATR14` Stop)

| Strategy & Target Pair | Signals | T1 Hit % | T2 Hit % | Stop Hit % | Avg MFE % | Avg MAE % | Avg Net Ret % | Avg R | Hybrid 50/50 R |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `PB3`: **1.5R / 2.5R** | 741 | **42.0%** | **21.3%** | 41.2% | +11.44% | -6.11% | +3.13% | +0.33R | +0.27R |
| `PB3`: 2.0R / 3.0R | 741 | 30.5% | 14.2% | 41.3% | +11.96% | -6.12% | +3.32% | +0.35R | +0.31R |
| `PB3`: 2.5R / 4.0R | 741 | 21.3% | 6.2% | 41.3% | +12.50% | -6.12% | +3.53% | +0.37R | +0.35R |
| `BO3`: **1.5R / 2.5R** | 461 | **34.9%** | **15.8%** | 50.5% | +9.45% | -6.25% | +0.72% | +0.04R | +0.04R |
| `BO3`: 2.0R / 3.0R | 461 | 26.0% | 11.3% | 50.8% | +9.84% | -6.26% | +0.86% | +0.05R | +0.06R |
| `BO3`: 2.5R / 4.0R | 461 | 15.8% | 5.6% | 50.8% | +10.39% | -6.27% | +0.93% | +0.06R | +0.05R |

**Target Verdict:** `3.0R` and `4.0R` targets were rarely reached within 25 sessions (`6.2%–14.2%` IS, dropping to **`6.1%–6.7%` OOS**). Even `2.0R` hit only `26%–30.5%` IS (`16.5%–16.7%` OOS). Fixed `2R/3R` targets overstate what typical NSE EOD swing moves achieve inside 5 weeks.

---

## 8. Entry-Status Classification Rules & OOS Distribution (`2026-07-06` to `2026-11-27`)

Evaluated across **49,700** symbol-day observations in the strictly untouched OOS window (20-trading-day forward `open[t+1] -> close[t+21]` net of `25 bps`):

| Entry Status | Objective Rule Tested | OOS Obs | Share % | Avg 20D Net Ret % | 20D Win Rate % |
|---|---|---:|---:|---:|---:|
| `INSUFFICIENT HISTORY` | `< 126` trading sessions | 551 | 1.1% | **-4.50%** | **31.2%** |
| `BUY ZONE ACTIVE` | Leader (`>=70th pct`, `>DMA50`, `>=5 Cr`), `PB3` or `BO3` active | 1,932 | 3.9% | -1.37% | 40.1% |
| `BREAKOUT AWAITED` | Leader coiled (`range10/ATR <= 3.5`, `0 < Res20 - C <= 1.25 ATR`) | 2,841 | 5.7% | -1.36% | 40.0% |
| `WAIT FOR PULLBACK` | Leader with `+0.6 ATR < ext_atr <= +2.5 ATR` | 3,487 | 7.0% | -1.24% | 42.0% |
| `EXTENDED / AVOID ENTRY` | Weak/non-leader, `<DMA50`, illiquid, or `ext_atr > +2.5 ATR` | 40,889 | 82.3% | -0.82% | 40.6% |

**Classification Finding:** `INSUFFICIENT HISTORY` (`< 126` sessions) strongly underperformed (`-4.50%`, `31.2%` win rate), validating the strict exclusion of short-history IPOs. However, `BUY ZONE ACTIVE` did **not** separate positively from `WAIT FOR PULLBACK` or `EXTENDED / AVOID ENTRY` during the OOS period.

---

## 9. Out-of-Sample Validation Results (`2026-07-06` to `2026-11-27`)

### A. Primary OOS Strategy vs. Control Comparison (`2.0 × ATR14` Stop, `2R / 3R` Targets)

| OOS Strategy / Control | Signals | T1 Hit % | T2 Hit % | Stop Hit % | False BO % | Avg MFE % | Avg MAE % | Avg Net Ret % | Avg R |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `OOS Pullback (PB3)` | 734 | 16.5% | 6.1% | 57.5% | 0.0% | +7.28% | -6.35% | **-1.11%** | **-0.21R** |
| `OOS Breakout (BO3)` | 418 | 16.7% | 6.7% | 51.7% | **34.0%** | +6.35% | -5.73% | **-0.95%** | **-0.14R** |
| `OOS Control: Extended (> +2.0 ATR)` | 693 | 15.4% | 5.3% | 45.0% | 0.0% | +6.43% | -5.39% | -0.63% | -0.09R |
| `OOS Control: Weak (<40th pct)` | 1,772 | 16.3% | 6.8% | 53.0% | 0.0% | +5.84% | -5.08% | -0.93% | -0.20R |

### B. OOS Segmentation by Market Regime, Volatility & Momentum Tier (`PB3 + BO3` Combined, `n = 1,152`)

| Segment | Signals | T1 Hit % | T2 Hit % | Stop Hit % | False BO % | Avg MFE % | Avg MAE % | Avg Net Ret % | Avg R |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Bull / Constructive Regime** (`N500 > 50 DMA`) | 528 | **22.0%** | 8.3% | 53.2% | 10.8% | +7.80% | -5.69% | -0.14% | -0.08R |
| **Correction / Chop Regime** (`N500 <= 50 DMA`) | 624 | **12.0%** | 4.6% | 57.2% | 13.6% | +6.21% | -6.49% | **-1.82%** | **-0.28R** |
| Low/Mod Volatility (`ATR% < 3.0%`) | 424 | 15.3% | 6.8% | 61.1% | 12.0% | +4.94% | -4.83% | -1.44% | -0.31R |
| High Volatility (`ATR% >= 3.0%`) | 728 | 17.3% | 6.0% | 52.1% | 12.5% | +8.10% | -6.88% | -0.82% | -0.12R |
| Top Elite Tier (`>= 85th pct`) | 596 | 18.0% | 7.0% | 55.4% | 14.9% | +7.57% | -6.64% | -0.81% | -0.13R |
| Strong Tier (`70–85th pct`) | 556 | 15.1% | 5.6% | 55.4% | 9.5% | +6.26% | -5.58% | -1.31% | -0.25R |

### C. Clean-Universe & Bull-Regime Sensitivity Check (`research/check_regime_and_corporate_actions.py`, Split-Suspect Symbols Removed, `1.5R / 2.5R`, `>= 126` Sessions, `DMA50 > DMA200`)

| Clean OOS Sensitivity Variant | Signals | T1 Hit % | T2 Hit % | Stop Hit % | False BO % | Avg Net Ret % | Avg R |
|---|---:|---:|---:|---:|---:|---:|---:|
| Clean PB (`1.5R/2.5R`, All Regimes) | 270 | 19.3% | 6.7% | 65.2% | 0.0% | -2.26% | -0.37R |
| Clean PB (`1.5R/2.5R`, **Bull Regime Only**) | 32 | **21.9%** | **12.5%** | **50.0%** | 0.0% | -0.12% | -0.13R |
| Clean PB (`1.5 ATR` Stop, `1.5R/2.5R`, Bull Only) | 32 | 18.8% | 15.6% | 65.6% | 0.0% | -0.82% | -0.28R |
| Clean BO (`1.5R/2.5R`, All Regimes) | 108 | 19.4% | 11.1% | 54.6% | **43.5%** | -0.75% | -0.11R |
| Clean BO (`1.5R/2.5R`, Bull Regime Only) | 14 | 7.1% | 0.0% | 85.7% | 21.4% | -4.89% | -0.83R |

**Out-of-Sample Verdict:** Even after removing split-suspect symbols, requiring `DMA50 > DMA200`, tightening targets to `1.5R/2.5R`, and gating by `NIFTY 500 > 50 DMA`, **OOS expectancy did not turn positive**. Market-regime filtering (`-0.12%` Bull vs `-2.26%` All Regimes) and `2.0 ATR` stops (`50.0%` stop-out vs `65.6%` for `1.5 ATR`) were the only two parameters that clearly improved capital preservation OOS.

---

## 10. Recommended Parameters (Revised Evidence-Based Framework)

Based strictly on observed evidence, candidate thresholds from earlier proposals are adjusted as follows:

| Parameter | Candidate Hypothesis | Empirical Finding | Revised Recommendation |
|---|---|---|---|
| **Pullback Zone** | `EMA20 ± 0.5 ATR` | Worked IS (`+3.32%`), neutral/negative OOS (`-1.11%`) | Present as **Reference Support Zone** (`[EMA20 - 0.5 ATR, EMA20 + 0.6 ATR]` when `C > DMA50`), NOT as a "Buy Now" trigger |
| **Breakout Trigger** | `Close > Res20`, `RelVol >= 1.3x` | Cut IS false BO from `33.6%` to `24.9%`, but OOS false BO remained `34.0%–43.5%` | **Reject** standalone EOD breakout buy signals; show `20D High (Res20)` purely as a **Resistance Watch Level** with a high false-breakout warning during `NIFTY 500 <= 50 DMA` |
| **Stop-Loss Reference** | Structural Swing Low / EMA20 vs ATR | `EMA20` stop caused `17–20%` risk on extended stocks; `-5%` fixed hit `60.1%` stops; `2.0 × ATR14` had lowest stop-outs (`41.3%` IS, `50.0%` Bull OOS) | Use **`min(max(SwingLow - 0.5 ATR, Entry - 2.5 ATR), Entry - 2.0 ATR)`** purely as a **Volatility Risk Band** (educational invalidation level) |
| **Targets & R:R Gate** | Fixed `2.0R / 3.0R` & `1.5R` Gate | `3.0R` hit only `6.1%–6.7%` OOS; `2.0R` hit `16.5%–16.7%` OOS | **Drop fixed `2R/3R` profit targets.** Replace with **historical 20D ATR range / prior resistance context** rather than target price promises |
| **Extension Guardrail** | `> +2.0 ATR` above EMA20 | Avoids wide `19.35%` structural stop distances and `4.4%` T1 hit rate | **Retain** as an **`EXTENDED (> +2.0 ATR above EMA20)`** caution badge |
| **History & Corporate Action Gate** | `< 126` sessions + split check | `< 126`d had `-4.50%` 20D ret (`31.2%` win rate); unadjusted splits (`TECHM`, `HEGAM`, `VEDL`) corrupt ATR/MAs | **Mandatory:** Force `INSUFFICIENT HISTORY` if `< 126` days AND force `CORP_ACTION_ANOMALY` if any trailing 60-day `|open / prev_close - 1| >= 25%` |
| **Market Regime Gate** | Unconditional signals | `NIFTY 500 <= 50 DMA` had `-1.82%` avg return and `12.0%` T1 hit rate OOS | **Mandatory:** Display `Market Regime: Caution (NIFTY 500 <= 50 DMA)` whenever benchmark is below 50 DMA |

---

## 11. Limitations and Unresolved Issues

1. **Short Historical Horizon (`267` Sessions / ~13 Months):** Only `100` IS days and `100` OOS days exist after the `65`-day warm-up. That covers a sideways/choppy Indian equity year (`NIFTY 500 +1.71%` total), not a multi-year bull/bear cycle.
2. **Unadjusted Corporate Actions in Raw EOD Feed:** NSE UDiFF Bhavcopy publishes raw unadjusted prices. Without a corporate-action adjustment feed (splits, bonuses, demergers), stocks like `TECHM`, `HEGAM`, and `VEDL` create distorted ATRs and moving averages.
3. **Intraday Path Uncertainty:** Daily OHLCV bars cannot distinguish high-before-low; our conservative stop-first tie-breaker avoids optimistic bias, but exact intraday slippage remains unobserved.
4. **Partial Survivorship Coverage:** While `HFCL` and `STLTECH` are preserved in Parquet, historical NIFTY 500 constituents dropped prior to `2025-10-30` are absent.
5. **Transaction Cost Estimation:** Modeled at a flat `25 bps` round-trip (`0.25%`) without modeling market-impact slippage for larger capital sizes (mitigated partly by the `>= ₹5 Cr` daily turnover gate).

---

## 12. Reproducible Evidence & Commands

All results in this report were generated from the isolated scripts on branch `upgrade/smart-entry-guidance` without modifying any production file:

```powershell
# 1. Run full chronological IS/OOS calibration & dump JSON evidence
python "research\smart_entry_calibration.py" > "research\calibration_results.json"

# 2. Run corporate-action anomaly detection & bull-regime OOS sensitivity check
$env:PYTHONPATH = "."
python "research\check_regime_and_corporate_actions.py"
```

Artifacts created (isolated in `research/` and root report):
- [smart_entry_calibration.py](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/research/smart_entry_calibration.py)
- [check_regime_and_corporate_actions.py](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/research/check_regime_and_corporate_actions.py)
- [calibration_results.json](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/research/calibration_results.json)
- [MITS_SMART_ENTRY_HISTORICAL_CALIBRATION_REPORT.md](file:///c:/Users/ganis/Desktop/MITS-Momentum%20Scanner/MITS_SMART_ENTRY_HISTORICAL_CALIBRATION_REPORT.md)

---

## Final Recommendation

**Do NOT proceed to production implementation of prescriptive "Buy Zone / Breakout Signal / 2R-3R Target" guidance as originally scoped.**

1. **Why:** Out-of-sample validation across `2026-07-06` to `2026-11-27` proved that mechanical EOD pullback and breakout triggers with fixed `2R/3R` targets yielded negative expectancy (`-1.11%` / `-0.95%`), high false-breakout rates (`34.0%–43.5%`), and no separation between `BUY ZONE ACTIVE` (`-1.37%`) and `EXTENDED / AVOID ENTRY` (`-0.82%`).
2. **Recommended Path:** Revise **Phase 2** (subject to your approval) into a **non-prescriptive "Price Structure & Volatility Context" card** inside Stock Deep Dive that shows:
   - **Extension Gauge vs `20 EMA` & `50 DMA`** (flagging `> +2.0 ATR` extension)
   - **Reference Support (`EMA20`, `Swing Low k=3`), `20D Resistance`, and `2.0 × ATR14` Risk Envelope** *(no `BUY NOW` or `Target 1 / Target 2` promises)*
   - **Market Regime Banner (`NIFTY 500 > 50 DMA` vs `<= 50 DMA`)**
   - **Corporate-Action Anomaly & Short-History (`< 126`d) Safeguards**

Awaiting your review and decision (**Revise scope as recommended**, **Gather multi-year adjusted history first**, or **Reject feature**). No production changes have been made.
