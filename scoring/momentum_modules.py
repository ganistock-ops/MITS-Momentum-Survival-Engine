"""
MITS 360° - Momentum Survival Engine
V1.0 Six-Module Feature Extraction, Outlier Winsorization & Percentile Normalization.

Modules:
  A. Multi-Timeframe Momentum (20%)
  B. Relative Strength (20%)
  C. Trend Persistence (20%)
  D. Survival & Resilience (20%)
  E. Volume Confirmation (10%)
  F. Risk & Stability (10%)

Strict Data Rule:
  Missing data is NEVER silently coerced to 0. Insufficient survival/resilience
  observations explicitly return None and status='INSUFFICIENT_HISTORY'.
"""

from typing import Any, Dict, List, Optional
import numpy as np
import pandas as pd

from scoring.eligibility import evaluate_eligibility
from scoring.profiles import MODULE_WEIGHTS, ProfileConfig, SECTOR_ID_TO_INDEX

TRADING_DAYS_1M = 21
TRADING_DAYS_3M = 63
TRADING_DAYS_6M = 126
TRADING_DAYS_9M = 189
TRADING_DAYS_12M = 252


def _pct_return(closes: np.ndarray, lookback: int) -> Optional[float]:
    if len(closes) <= lookback:
        return None
    prev = closes[-1 - lookback]
    curr = closes[-1]
    if prev <= 0 or np.isnan(prev) or np.isnan(curr):
        return None
    return float((curr / prev - 1.0) * 100.0)


def _ema(series: pd.Series, span: int) -> Optional[float]:
    if len(series) < span:
        return None
    val = series.ewm(span=span, adjust=False).mean().iloc[-1]
    return float(val) if pd.notna(val) else None


def _sma(series: pd.Series, window: int) -> Optional[float]:
    if len(series) < window:
        return None
    val = series.rolling(window=window).mean().iloc[-1]
    return float(val) if pd.notna(val) else None


def _percentile_normalize(series: pd.Series, higher_is_better: bool = True) -> pd.Series:
    """
    Winsorizes at [1%, 99%] to suppress extreme outliers, then maps valid values
    to cross-sectional percentile ranks in [0, 100]. Preserves NaN without zero-filling.
    """
    valid = series.dropna()
    out = pd.Series(np.nan, index=series.index, dtype=float)
    if len(valid) < 2:
        if len(valid) == 1:
            out.loc[valid.index] = 50.0
        return out
    lo = valid.quantile(0.01)
    hi = valid.quantile(0.99)
    clipped = valid.clip(lower=lo, upper=hi)
    ranks = clipped.rank(pct=True, method="average") * 100.0
    if not higher_is_better:
        ranks = 100.0 - ranks
    out.loc[valid.index] = ranks.round(2)
    return out


def _weighted_module_score(components: List[tuple], row_idx: Any) -> Optional[float]:
    total_w = 0.0
    total_v = 0.0
    for ser, weight in components:
        val = ser.loc[row_idx]
        if pd.notna(val):
            total_w += weight
            total_v += float(val) * weight
    if total_w <= 0:
        return None
    return round(total_v / total_w, 2)


def compute_snapshot_features(
    stocks_df: pd.DataFrame,
    indices_df: pd.DataFrame,
    universe_df: pd.DataFrame,
    as_of_date: str,
    profile: ProfileConfig,
) -> pd.DataFrame:
    """
    Computes all raw metrics and normalized V1.0 module scores across NIFTY 500
    constituents as of `as_of_date` (inclusive).
    """
    s_df = stocks_df[stocks_df["trade_date"] <= as_of_date].copy()
    i_df = indices_df[indices_df["trade_date"] <= as_of_date].copy()

    # Build Benchmark & Sector Index close maps keyed by (index_symbol -> Series indexed by trade_date)
    index_series_map: Dict[str, pd.Series] = {}
    for idx_sym, grp in i_df.groupby("index_symbol"):
        g = grp.sort_values("trade_date").drop_duplicates(subset=["trade_date"])
        index_series_map[idx_sym] = pd.Series(g["close"].values, index=g["trade_date"].values, dtype=float)

    bench_ser = index_series_map.get("NIFTY 500")
    bench_rets = bench_ser.pct_change().dropna() if bench_ser is not None and not bench_ser.empty else pd.Series(dtype=float)

    # Benchmark survival baseline over profile survival window
    bench_dd_val = None
    bench_vol_adj = None
    if bench_ser is not None and len(bench_ser) >= 60:
        b_win = bench_ser.iloc[-min(len(bench_ser), profile.survival_window_days):]
        b_peak = b_win.cummax()
        b_dd = (b_win / b_peak - 1.0) * 100.0
        bench_dd_val = float(b_dd.min())
        b_rets = b_win.pct_change().dropna()
        if len(b_rets) >= 30 and b_rets.std() > 0:
            bench_vol_adj = float((b_rets.mean() * 252) / (b_rets.std() * np.sqrt(252)))

    univ_meta = universe_df.set_index("symbol").to_dict("index")
    grouped_stocks = {sym: grp.sort_values("trade_date") for sym, grp in s_df.groupby("symbol")}

    raw_rows: List[Dict[str, Any]] = []

    for sym, meta in univ_meta.items():
        grp = grouped_stocks.get(sym)
        if grp is None or grp.empty:
            continue

        latest_dt = str(grp["trade_date"].iloc[-1])
        has_latest_eod = latest_dt == as_of_date
        closes = grp["close"].astype(float).values
        highs = grp["high"].astype(float).values
        lows = grp["low"].astype(float).values
        opens = grp["open"].astype(float).values
        vols = grp["volume"].astype(float).values
        close_ser = pd.Series(closes, index=grp["trade_date"].values, dtype=float)
        n_obs = len(closes)
        cmp_val = float(closes[-1])

        # --- Module A: Multi-Timeframe Returns ---
        r1m = _pct_return(closes, TRADING_DAYS_1M)
        r3m = _pct_return(closes, TRADING_DAYS_3M)
        r6m = _pct_return(closes, TRADING_DAYS_6M)
        r9m = _pct_return(closes, TRADING_DAYS_9M)
        r12m = _pct_return(closes, TRADING_DAYS_12M)

        # --- Module B: Relative Strength ---
        sec_id = str(meta.get("sector_id", "UNMAPPED"))
        sec_idx_sym = SECTOR_ID_TO_INDEX.get(sec_id, "NIFTY 500")
        sec_ser = index_series_map.get(sec_idx_sym, bench_ser)

        rs_nifty = None
        rs_sector = None
        rs_lookback = profile.rs_lookback_days
        if bench_ser is not None and not bench_ser.empty:
            common_b = close_ser.index.intersection(bench_ser.index)
            if len(common_b) > min(rs_lookback, 21):
                lb = min(rs_lookback, len(common_b) - 1)
                ratio_b = close_ser.loc[common_b] / bench_ser.loc[common_b]
                if ratio_b.iloc[-1 - lb] > 0:
                    rs_nifty = float((ratio_b.iloc[-1] / ratio_b.iloc[-1 - lb]) * 100.0)

        if sec_ser is not None and not sec_ser.empty:
            common_s = close_ser.index.intersection(sec_ser.index)
            if len(common_s) > min(rs_lookback, 21):
                lb = min(rs_lookback, len(common_s) - 1)
                ratio_s = close_ser.loc[common_s] / sec_ser.loc[common_s]
                if ratio_s.iloc[-1 - lb] > 0:
                    rs_sector = float((ratio_s.iloc[-1] / ratio_s.iloc[-1 - lb]) * 100.0)

        # --- Module C: Trend Persistence ---
        ema20 = _ema(close_ser, 20)
        dma50 = _sma(close_ser, 50)
        dma100 = _sma(close_ser, 100)
        dma200 = _sma(close_ser, 200)

        ma_points = 0.0
        ma_avail = 0
        if ema20 is not None:
            ma_avail += 1
            if cmp_val > ema20:
                ma_points += 1.0
        if dma50 is not None:
            ma_avail += 1
            if cmp_val > dma50:
                ma_points += 1.0
        if dma100 is not None:
            ma_avail += 1
            if cmp_val > dma100:
                ma_points += 1.0
        if dma200 is not None:
            ma_avail += 1
            if cmp_val > dma200:
                ma_points += 1.0
        if ema20 is not None and dma50 is not None and ema20 > dma50:
            ma_avail += 1
            ma_points += 1.0
        if dma50 is not None and dma200 is not None and dma50 > dma200:
            ma_avail += 1
            ma_points += 1.0

        ma_alignment_pct = (ma_points / ma_avail * 100.0) if ma_avail > 0 else None

        days_above_50_pct = None
        if n_obs >= 50:
            rolling50 = close_ser.rolling(50).mean()
            win_len = min(profile.persistence_window_days, n_obs - 49)
            if win_len >= 10:
                sub_c = close_ser.iloc[-win_len:]
                sub_m = rolling50.iloc[-win_len:]
                days_above_50_pct = float((sub_c > sub_m).mean() * 100.0)

        # Higher High / Higher Low check over 20-day blocks across last 60 sessions
        hh_hl_score = None
        hh_hl_flag = False
        if n_obs >= 60:
            h1, h2, h3 = highs[-60:-40].max(), highs[-40:-20].max(), highs[-20:].max()
            l1, l2, l3 = lows[-60:-40].min(), lows[-40:-20].min(), lows[-20:].min()
            hh_pts = int(h2 > h1) + int(h3 > h2) + int(l2 > l1) + int(l3 > l2)
            hh_hl_score = float(hh_pts / 4.0 * 100.0)
            hh_hl_flag = hh_pts >= 3

        # --- Module D: Survival & Resilience ---
        surv_obs_status = "INSUFFICIENT_HISTORY"
        max_dd_pct = None
        downside_capture = None
        recovery_days = None
        rel_dd_pct = None
        vol_adj_perf = None
        dist_52w_high_pct = None

        if n_obs >= 20:
            h_52w = float(highs[-min(n_obs, 252):].max())
            if h_52w > 0:
                dist_52w_high_pct = float((cmp_val / h_52w - 1.0) * 100.0)

        if n_obs >= 63:
            w_ser = close_ser.iloc[-min(n_obs, profile.survival_window_days):]
            peaks = w_ser.cummax()
            dd_series = (w_ser / peaks - 1.0) * 100.0
            max_dd_pct = float(dd_series.min())

            # Recovery Duration from trough of maximum drawdown
            trough_pos = int(np.argmin(dd_series.values))
            pre_trough_peak = float(peaks.iloc[trough_pos])
            if abs(max_dd_pct) < 1e-6:
                recovery_days = 0
            else:
                post_trough = w_ser.iloc[trough_pos:]
                recovered = post_trough[post_trough >= pre_trough_peak]
                if not recovered.empty:
                    rec_idx = post_trough.index.get_loc(recovered.index[0])
                    recovery_days = int(rec_idx)
                else:
                    # Not yet recovered from drawdown trough -> duration ongoing (days since trough)
                    recovery_days = int(len(post_trough) - 1)

            if bench_dd_val is not None:
                rel_dd_pct = float(max_dd_pct - bench_dd_val)

            s_rets = w_ser.pct_change().dropna()
            if len(s_rets) >= 30 and s_rets.std() > 0:
                vol_adj_perf = float((s_rets.mean() * 252) / (s_rets.std() * np.sqrt(252)))

            # Downside capture only when >= 10 benchmark down days exist in overlapping window
            if not bench_rets.empty:
                joined = pd.concat([s_rets.rename("s"), bench_rets.rename("b")], axis=1).dropna()
                down_days = joined[joined["b"] < 0]
                if len(down_days) >= 10 and down_days["b"].mean() < 0:
                    downside_capture = float((down_days["s"].mean() / down_days["b"].mean()) * 100.0)
                    surv_obs_status = "OBSERVED"

        # --- Module E: Volume Confirmation ---
        rel_vol = None
        vol_exp_pct = None
        up_down_vol_ratio = None
        pv_confirm_score = None
        avg20_vol_lakhs = None
        delivery_pct = None

        if n_obs >= 21:
            avg20_v = float(vols[-20:].mean())
            avg20_vol_lakhs = avg20_v / 100000.0
            if avg20_v > 0:
                rel_vol = float(vols[-1] / avg20_v)
            if n_obs >= 60:
                avg60_v = float(vols[-60:].mean())
                if avg60_v > 0:
                    vol_exp_pct = float((avg20_v / avg60_v - 1.0) * 100.0)
            # Up-day vs Down-day volume over last 20 sessions
            c21 = closes[-21:]
            v20 = vols[-20:]
            rets20 = np.diff(c21)
            up_v = v20[rets20 > 0].mean() if np.any(rets20 > 0) else np.nan
            dn_v = v20[rets20 < 0].mean() if np.any(rets20 < 0) else np.nan
            if pd.notna(up_v) and pd.notna(dn_v) and dn_v > 0:
                up_down_vol_ratio = float(up_v / dn_v)
            elif pd.notna(up_v) and (pd.isna(dn_v) or dn_v == 0):
                up_down_vol_ratio = 2.0

            # Price-Volume confirmation: correlation of signed return * relative volume
            if rel_vol is not None and up_down_vol_ratio is not None:
                pv_confirm_score = float(min(3.0, max(0.0, up_down_vol_ratio)) * 0.6 + min(3.0, rel_vol) * 0.4)

        if "delivery_pct" in grp.columns:
            d_vals = pd.to_numeric(grp["delivery_pct"].iloc[-20:], errors="coerce").dropna()
            if not d_vals.empty:
                delivery_pct = float(d_vals.mean())

        # --- Module F: Risk & Stability ---
        atr_pct = None
        hist_vol_pct = None
        abnormal_gaps_count = None
        avg_turnover_cr = None
        turnover_cv = None

        if n_obs >= 15:
            prev_c = closes[-15:-1]
            tr = np.maximum(
                highs[-14:] - lows[-14:],
                np.maximum(np.abs(highs[-14:] - prev_c), np.abs(lows[-14:] - prev_c)),
            )
            atr14 = float(np.mean(tr))
            if cmp_val > 0:
                atr_pct = float((atr14 / cmp_val) * 100.0)

        if n_obs >= 31:
            log_rets = np.diff(np.log(closes[-min(n_obs, 126):]))
            if len(log_rets) >= 20:
                hist_vol_pct = float(np.std(log_rets) * np.sqrt(252) * 100.0)

        if n_obs >= 21:
            gap_pct = np.abs(opens[-min(n_obs - 1, 63):] / closes[-min(n_obs, 64):-1] - 1.0) * 100.0
            abnormal_gaps_count = int(np.sum(gap_pct >= 5.0))

        if "turnover" in grp.columns:
            t_vals = pd.to_numeric(grp["turnover"].iloc[-20:], errors="coerce").dropna()
            if not t_vals.empty:
                # Detect rupees vs crores heuristic (Bhavcopy TtlTrfVal is in Rupees)
                mean_t = float(t_vals.mean())
                t_cr = t_vals / 1e7 if mean_t > 1e5 else t_vals
                avg_turnover_cr = float(t_cr.mean())
                if avg_turnover_cr > 0:
                    turnover_cv = float(t_cr.std() / avg_turnover_cr)

        if avg_turnover_cr is None and n_obs >= 20:
            t_est = (closes[-20:] * vols[-20:]) / 1e7
            avg_turnover_cr = float(np.mean(t_est))
            if avg_turnover_cr > 0:
                turnover_cv = float(np.std(t_est) / avg_turnover_cr)

        elig = evaluate_eligibility(n_obs, has_latest_eod, avg_turnover_cr, abnormal_gaps_count)

        raw_rows.append(
            {
                "symbol": sym,
                "companyName": str(meta.get("company_name", sym)),
                "sector": str(meta.get("sector_name", "Unmapped")),
                "sectorId": sec_id,
                "sectorIndexSymbol": sec_idx_sym,
                "cmp": round(cmp_val, 2),
                "tradingDaysCount": n_obs,
                "latestTradeDate": latest_dt,
                "hasLatestEod": has_latest_eod,
                "eligibilityStatus": elig["status"],
                "eligibilityReason": elig["reason"],
                "r1m": r1m,
                "r3m": r3m,
                "r6m": r6m,
                "r9m": r9m,
                "r12m": r12m,
                "rsNifty": rs_nifty,
                "rsSector": rs_sector,
                "ema20": round(ema20, 2) if ema20 is not None else None,
                "dma50": round(dma50, 2) if dma50 is not None else None,
                "dma100": round(dma100, 2) if dma100 is not None else None,
                "dma200": round(dma200, 2) if dma200 is not None else None,
                "maAlignmentPct": ma_alignment_pct,
                "daysAbove50DmaPct": round(days_above_50_pct, 1) if days_above_50_pct is not None else None,
                "hhHlScore": hh_hl_score,
                "hhHlFlag": hh_hl_flag,
                "resilienceObservationStatus": surv_obs_status,
                "maxDrawdownPct": round(max_dd_pct, 2) if max_dd_pct is not None else None,
                "downsideCapture": round(downside_capture, 2) if downside_capture is not None else None,
                "recoveryDays": recovery_days,
                "relativeDrawdownPct": round(rel_dd_pct, 2) if rel_dd_pct is not None else None,
                "volAdjPerf": round(vol_adj_perf, 2) if vol_adj_perf is not None else None,
                "dist52WHighPct": round(dist_52w_high_pct, 2) if dist_52w_high_pct is not None else None,
                "relVolume": round(rel_vol, 2) if rel_vol is not None else None,
                "avg20DVolumeLakhs": round(avg20_vol_lakhs, 2) if avg20_vol_lakhs is not None else None,
                "volumeExpansionPct": round(vol_exp_pct, 2) if vol_exp_pct is not None else None,
                "upDownVolumeRatio": round(up_down_vol_ratio, 2) if up_down_vol_ratio is not None else None,
                "pvConfirmRaw": pv_confirm_score,
                "deliveryPct": round(delivery_pct, 2) if delivery_pct is not None else None,
                "atrPct": round(atr_pct, 2) if atr_pct is not None else None,
                "histVolPct": round(hist_vol_pct, 2) if hist_vol_pct is not None else None,
                "abnormalGapsCount": abnormal_gaps_count,
                "avgDailyTurnoverCr": round(avg_turnover_cr, 2) if avg_turnover_cr is not None else None,
                "turnoverCv": round(turnover_cv, 3) if turnover_cv is not None else None,
                "benchMaxDdPct": round(bench_dd_val, 2) if bench_dd_val is not None else None,
                "benchVolAdj": round(bench_vol_adj, 2) if bench_vol_adj is not None else None,
            }
        )

    df = pd.DataFrame(raw_rows)
    if df.empty:
        return df

    # --- Cross-Sectional Percentile Normalization ---
    # Module A: Multi-Timeframe Momentum
    p_1m = _percentile_normalize(df["r1m"], True)
    p_3m = _percentile_normalize(df["r3m"], True)
    p_6m = _percentile_normalize(df["r6m"], True)
    p_9m = _percentile_normalize(df["r9m"], True)
    p_12m = _percentile_normalize(df["r12m"], True)

    mtm_w = profile.mtm_weights
    df["scoreMtm"] = [
        _weighted_module_score(
            [(p_1m, mtm_w["1M"]), (p_3m, mtm_w["3M"]), (p_6m, mtm_w["6M"]), (p_9m, mtm_w["9M"]), (p_12m, mtm_w["12M"])],
            i,
        )
        for i in df.index
    ]

    # Module B: Relative Strength (40% vs NIFTY 500, 35% vs Sector, 25% vs Universe)
    p_rs_nifty = _percentile_normalize(df["rsNifty"], True)
    p_rs_sector = _percentile_normalize(df["rsSector"], True)
    # Universe RS proxy via composite 3M/6M return percentile
    rs_univ_raw = df["r3m"] if profile.name == "swing" else df["r6m"].fillna(df["r3m"])
    p_rs_univ = _percentile_normalize(rs_univ_raw, True)
    df["scoreRs"] = [
        _weighted_module_score([(p_rs_nifty, 0.40), (p_rs_sector, 0.35), (p_rs_univ, 0.25)], i)
        for i in df.index
    ]

    # Module C: Trend Persistence
    p_ma = _percentile_normalize(df["maAlignmentPct"], True)
    p_d50 = _percentile_normalize(df["daysAbove50DmaPct"], True)
    p_hh = _percentile_normalize(df["hhHlScore"], True)
    df["scoreTrend"] = [
        _weighted_module_score([(p_ma, 0.45), (p_d50, 0.35), (p_hh, 0.20)], i)
        for i in df.index
    ]

    # Module D: Survival & Resilience (Strict: only compute when OBSERVED!)
    obs_mask = df["resilienceObservationStatus"] == "OBSERVED"
    p_dd = _percentile_normalize(df["maxDrawdownPct"].where(obs_mask), True)  # Less negative (-5 > -20) is higher
    p_dc = _percentile_normalize(df["downsideCapture"].where(obs_mask), False)  # Lower capture is better
    p_rec = _percentile_normalize(df["recoveryDays"].where(obs_mask), False)  # Shorter recovery is better
    p_reldd = _percentile_normalize(df["relativeDrawdownPct"].where(obs_mask), True)
    p_vap = _percentile_normalize(df["volAdjPerf"].where(obs_mask), True)
    p_52w = _percentile_normalize(df["dist52WHighPct"].where(obs_mask), True)  # Closer to 0% is higher
    df["scoreSurvival"] = [
        _weighted_module_score(
            [(p_dd, 0.20), (p_dc, 0.20), (p_rec, 0.15), (p_reldd, 0.15), (p_vap, 0.15), (p_52w, 0.15)],
            i,
        )
        if df.loc[i, "resilienceObservationStatus"] == "OBSERVED"
        else np.nan
        for i in df.index
    ]

    # Module E: Volume Confirmation
    p_rv = _percentile_normalize(df["relVolume"], True)
    p_ve = _percentile_normalize(df["volumeExpansionPct"], True)
    p_ud = _percentile_normalize(df["upDownVolumeRatio"], True)
    p_pv = _percentile_normalize(df["pvConfirmRaw"], True)
    p_del = _percentile_normalize(df["deliveryPct"], True)
    df["scoreVolume"] = [
        _weighted_module_score([(p_rv, 0.25), (p_ve, 0.20), (p_ud, 0.25), (p_pv, 0.20), (p_del, 0.10)], i)
        for i in df.index
    ]

    # Module F: Risk & Stability
    p_atr = _percentile_normalize(df["atrPct"], False)
    p_hvol = _percentile_normalize(df["histVolPct"], False)
    p_rdd = _percentile_normalize(df["maxDrawdownPct"], True)
    p_gaps = _percentile_normalize(df["abnormalGapsCount"], False)
    p_liq = _percentile_normalize(df["avgDailyTurnoverCr"], True)
    p_tcv = _percentile_normalize(df["turnoverCv"], False)
    df["scoreRisk"] = [
        _weighted_module_score(
            [(p_atr, 0.20), (p_hvol, 0.20), (p_rdd, 0.20), (p_gaps, 0.15), (p_liq, 0.15), (p_tcv, 0.10)],
            i,
        )
        for i in df.index
    ]

    # Composite Momentum Score (renormalized strictly across available modules; missing survival is never zero-filled)
    comp_scores = []
    for i in df.index:
        sc = _weighted_module_score(
            [
                (df["scoreMtm"], MODULE_WEIGHTS["multi_timeframe"]),
                (df["scoreRs"], MODULE_WEIGHTS["relative_strength"]),
                (df["scoreTrend"], MODULE_WEIGHTS["trend_persistence"]),
                (df["scoreSurvival"], MODULE_WEIGHTS["survival_resilience"]),
                (df["scoreVolume"], MODULE_WEIGHTS["volume_confirmation"]),
                (df["scoreRisk"], MODULE_WEIGHTS["risk_stability"]),
            ],
            i,
        )
        comp_scores.append(sc if sc is not None else 0.0)
    df["momentumScore"] = comp_scores

    # Rank Eligible & Active Stocks first, then remaining tracked stocks
    df = df.sort_values(
        by=["hasLatestEod", "momentumScore", "r3m", "symbol"],
        ascending=[False, False, False, True],
    ).reset_index(drop=True)
    df["rank"] = np.arange(1, len(df) + 1)

    return df
