"""
MITS 360° - VCP Momentum Scanner (Mark Minervini Volatility Contraction Pattern)

Isolated, Strictly Causal Daily NSE EOD Module:
1. Core Minervini VCP Concepts:
   - Stage 2 Established Uptrend (Trend Template): price above rising 150-DMA & 200-DMA,
     150-DMA > 200-DMA, 200-DMA trending higher (>=20 sessions), 50-DMA > 150-DMA & 200-DMA,
     price >= 25% above 52W low and within 25% of 52W high, plus relative strength context.
   - Progressive Volatility Contractions (2+ waves, not forced to 4): decreasing contraction
     depths with constructive higher/held lows, volume dry-up near pivot, and tight price action.
2. Practical Deterministic EOD Implementation:
   - Causal pivot segmentation (k=2 completed right-side bars, no future look-ahead or repainting).
   - Pivot price set from the final tight contraction high with no prior closes above pivot.
   - Breakout triggered on first completed EOD candle where Close > Confirmed VCP Pivot and Close > SMA(50).
   - Breakout Volume >= 1.5x prior 50D avg is reported strictly as an informational Volume Confirmation
     indicator (NOT a mandatory breakout condition).
3. Additional MITS Filters & Risk-Management Rules (Explicitly Labeled):
   - Corporate-action discontinuity isolation (`open / prev_close <= 0.65 or >= 1.55`); requires
     >= 220 clean post-discontinuity sessions.
   - Anti-illiquidity filter: 50D median volume >= 50,000 shares.
   - Additional MITS post-breakout risk-management rule (NOT an original Minervini rule):
     classifies a breakout setup as invalidated if EOD Close < Final Contraction Low OR
     EOD Close < 0.96 * Pivot (> 4% below confirmed pivot).
"""

import math
from typing import Any, Dict, List, Optional, Tuple
import numpy as np
import pandas as pd

from scoring.price_structure_context import CORP_ACTION_HIGH_RATIO, CORP_ACTION_LOW_RATIO

VCP_MIN_HISTORY = 220
VCP_BASE_LOOKBACK = 100
VCP_PIVOT_K = 2
VCP_MIN_FIRST_DEPTH_PCT = 6.0
VCP_MAX_FIRST_DEPTH_PCT = 38.0
VCP_CONTRACTION_COMPRESSION = 0.90
VCP_FLOOR_TOLERANCE = 0.97
VCP_MAX_FINAL_DEPTH_PCT = 12.0
VCP_DRYUP_MAX_RATIO = 0.90
VCP_MIN_MEDIAN_VOL = 50000.0
VCP_NEAR_PIVOT_PCT = -4.0
VCP_BREAKOUT_VOL_CONFIRM_MULT = 1.5
VCP_POST_BREAKOUT_STOP_PCT = 4.0  # Additional MITS risk rule: Close < 0.96 * Pivot
VCP_BREAKOUT_DISPLAY_WINDOW = 10
VCP_INVALID_DISPLAY_WINDOW = 5

STATUS_TREND = "Trend Qualified"
STATUS_DEVELOPING = "Contractions Developing"
STATUS_CONFIRMED = "VCP Setup Confirmed"
STATUS_NEAR_PIVOT = "Near Pivot"
STATUS_BREAKOUT = "Breakout Confirmed"
STATUS_INVALIDATED = "Setup Invalidated"


def _find_discontinuities(opens: np.ndarray, closes: np.ndarray) -> List[Tuple[int, float]]:
    anoms: List[Tuple[int, float]] = []
    for i in range(1, len(closes)):
        pc = float(closes[i - 1])
        co = float(opens[i])
        if pc > 0.0 and co > 0.0:
            ratio = co / pc
            if ratio <= CORP_ACTION_LOW_RATIO or ratio >= CORP_ACTION_HIGH_RATIO:
                anoms.append((i, ratio))
    return anoms


def _check_trend_template(
    highs: np.ndarray,
    lows: np.ndarray,
    closes: np.ndarray,
    t: int,
    start_seg: int,
) -> Tuple[bool, Dict[str, Any]]:
    if (t - start_seg + 1) < VCP_MIN_HISTORY:
        return False, {}

    c = float(closes[t])
    sma50 = float(np.mean(closes[t - 49:t + 1]))
    sma150 = float(np.mean(closes[t - 149:t + 1]))
    sma200 = float(np.mean(closes[t - 199:t + 1]))
    sma200_prev20 = float(np.mean(closes[t - 219:t - 19]))
    w52_start = max(start_seg, t - 251)
    low_52w = float(np.min(lows[w52_start:t + 1]))
    high_52w = float(np.max(highs[w52_start:t + 1]))

    stage2_ok = (
        c > sma150
        and c > sma200
        and sma150 > sma200
        and sma200 > sma200_prev20
        and sma50 > sma150
        and sma50 > sma200
        and low_52w > 0.0
        and high_52w > 0.0
        and c >= 1.25 * low_52w
        and c >= 0.75 * high_52w
    )
    return stage2_ok, {
        "sma50": round(sma50, 2),
        "sma150": round(sma150, 2),
        "sma200": round(sma200, 2),
        "high52w": round(high_52w, 2),
        "low52w": round(low_52w, 2),
        "aboveSma50": c > sma50,
    }


def _extract_causal_pivots(
    highs: np.ndarray,
    lows: np.ndarray,
    t: int,
    start_idx: int,
    k: int = VCP_PIVOT_K,
) -> List[Tuple[str, int, float]]:
    """Extracts strictly causal alternating (H, L) pivots up to bar t - k."""
    pivots: List[Tuple[str, int, float]] = []
    lo_bound = max(start_idx + k, k)
    hi_bound = t - k
    for i in range(lo_bound, hi_bound + 1):
        win_h = highs[i - k:i + k + 1]
        win_l = lows[i - k:i + k + 1]
        is_ph = highs[i] >= np.max(win_h) and highs[i] > np.max(highs[i - k:i])
        is_pl = lows[i] <= np.min(win_l) and lows[i] < np.min(lows[i - k:i])
        if is_ph and not is_pl:
            pivots.append(("H", i, float(highs[i])))
        elif is_pl and not is_ph:
            pivots.append(("L", i, float(lows[i])))

    alt: List[Tuple[str, int, float]] = []
    for kind, idx, val in pivots:
        if not alt:
            alt.append((kind, idx, val))
        elif alt[-1][0] == kind:
            if (kind == "H" and val >= alt[-1][2]) or (kind == "L" and val <= alt[-1][2]):
                alt[-1] = (kind, idx, val)
        else:
            alt.append((kind, idx, val))
    return alt


def _analyze_base_at_bar(
    dates: List[str],
    highs: np.ndarray,
    lows: np.ndarray,
    closes: np.ndarray,
    vols: np.ndarray,
    t: int,
    start_seg: int,
) -> Optional[Dict[str, Any]]:
    base_lookback = max(start_seg, t - VCP_BASE_LOOKBACK)
    pivots = _extract_causal_pivots(highs, lows, t, base_lookback, k=VCP_PIVOT_K)
    if len(pivots) < 2:
        return None

    ph_positions = [idx for idx, p in enumerate(pivots) if p[0] == "H"]
    if not ph_positions:
        return None

    anchor_pos = max(ph_positions, key=lambda idx: pivots[idx][2])
    seq = pivots[anchor_pos:]
    if len(seq) < 2:
        return None

    contractions: List[Dict[str, Any]] = []
    i = 0
    while i + 1 < len(seq):
        if seq[i][0] == "H" and seq[i + 1][0] == "L":
            h_idx, h_val = seq[i][1], seq[i][2]
            l_idx, l_val = seq[i + 1][1], seq[i + 1][2]
            end_idx = seq[i + 2][1] if (i + 2 < len(seq)) else t
            depth = ((h_val - l_val) / h_val * 100.0) if h_val > 0.0 else 0.0
            contractions.append(
                {
                    "startIdx": h_idx,
                    "startDate": dates[h_idx],
                    "lowIdx": l_idx,
                    "lowDate": dates[l_idx],
                    "endIdx": end_idx,
                    "high": round(h_val, 2),
                    "low": round(l_val, 2),
                    "depthPct": round(depth, 2),
                    "duration": int(end_idx - h_idx + 1),
                    "avgVol": round(float(np.mean(vols[h_idx:end_idx + 1])), 1),
                }
            )
            i += 2
        else:
            i += 1

    # Capture tight forming right-edge contraction following the latest confirmed pivot high
    if len(seq) % 2 == 1 and seq[-1][0] == "H":
        h_idx, h_val = seq[-1][1], seq[-1][2]
        if (t - h_idx) >= 3:
            seg_lows = lows[h_idx:t + 1]
            rel_min = int(np.argmin(seg_lows))
            right_low = float(seg_lows[rel_min])
            if (t - (h_idx + rel_min)) >= 1:
                depth = ((h_val - right_low) / h_val * 100.0) if h_val > 0.0 else 0.0
                contractions.append(
                    {
                        "startIdx": h_idx,
                        "startDate": dates[h_idx],
                        "lowIdx": h_idx + rel_min,
                        "lowDate": dates[h_idx + rel_min],
                        "endIdx": t,
                        "high": round(h_val, 2),
                        "low": round(right_low, 2),
                        "depthPct": round(depth, 2),
                        "duration": int(t - h_idx + 1),
                        "avgVol": round(float(np.mean(vols[h_idx:t + 1])), 1),
                    }
                )

    if not contractions:
        return None

    c0_depth = contractions[0]["depthPct"]
    if c0_depth < VCP_MIN_FIRST_DEPTH_PCT or c0_depth > VCP_MAX_FIRST_DEPTH_PCT:
        return None

    prog: List[Dict[str, Any]] = [contractions[0]]
    for c in contractions[1:]:
        if (
            c["depthPct"] < prog[-1]["depthPct"] * VCP_CONTRACTION_COMPRESSION
            and c["low"] >= prog[0]["low"] * VCP_FLOOR_TOLERANCE
        ):
            prog.append(c)
        else:
            break

    last_c = prog[-1]
    pivot_price = float(last_c["high"])
    prior_max_close = (
        float(np.max(closes[last_c["startIdx"] + 1:t]))
        if t > (last_c["startIdx"] + 1)
        else float(closes[last_c["startIdx"]])
    )

    prior_vol_win = vols[max(start_seg, t - 55):t - 5] if (t - start_seg) >= 55 else vols[max(start_seg, t - 20):t]
    prior_50_vol = float(np.mean(prior_vol_win)) if len(prior_vol_win) > 0 else float(vols[t])
    med_vol_50 = float(np.median(vols[max(start_seg, t - 50):t])) if t > start_seg else float(vols[t])
    recent_5_vol = float(np.mean(vols[t - 5:t])) if (t - start_seg) >= 5 else float(vols[t])
    dryup_ratio = (recent_5_vol / prior_50_vol) if prior_50_vol > 0.0 else None

    return {
        "contractions": prog,
        "count": len(prog),
        "depths": [c["depthPct"] for c in prog],
        "finalDepth": float(last_c["depthPct"]),
        "finalLow": float(last_c["low"]),
        "pivotPrice": round(pivot_price, 2),
        "priorMaxClose": prior_max_close,
        "dryupRatio": round(dryup_ratio, 2) if dryup_ratio is not None else None,
        "medVol50": med_vol_50,
        "prior50Vol": prior_50_vol,
    }


def evaluate_vcp_stock(
    stock_df: Optional[pd.DataFrame],
    as_of_date: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    Runs the strictly causal Minervini VCP EOD state machine up to `as_of_date`.
    Returns state metadata or None if insufficient/invalid history or non-Stage-2.
    """
    if stock_df is None or stock_df.empty:
        return None

    df = stock_df.copy()
    df["trade_date"] = pd.to_datetime(df["trade_date"], errors="coerce").dt.strftime("%Y-%m-%d")
    if as_of_date:
        df = df[df["trade_date"] <= str(as_of_date)]

    for col in ("open", "high", "low", "close", "volume"):
        df[col] = pd.to_numeric(df.get(col), errors="coerce")

    df = df.dropna(subset=["trade_date", "open", "high", "low", "close", "volume"])
    df = df[
        (df["open"] > 0.0)
        & (df["high"] > 0.0)
        & (df["low"] > 0.0)
        & (df["close"] > 0.0)
        & (df["volume"] > 0.0)
        & (df["high"] >= df["low"])
    ]
    df = df.sort_values("trade_date").drop_duplicates(subset=["trade_date"], keep="last").reset_index(drop=True)

    n = len(df)
    if n == 0:
        return None

    dates = df["trade_date"].astype(str).tolist()
    opens = df["open"].to_numpy(dtype=float)
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    closes = df["close"].to_numpy(dtype=float)
    vols = df["volume"].to_numpy(dtype=float)

    discs = _find_discontinuities(opens, closes)
    start_seg = discs[-1][0] if discs else 0
    if (n - start_seg) < VCP_MIN_HISTORY:
        return {
            "uiStatus": "DISCONTINUITY_SKIPPED" if discs else "INSUFFICIENT_HISTORY",
            "eodDate": dates[-1],
            "cleanSessions": int(n - start_seg),
        }

    eval_start = max(start_seg + VCP_MIN_HISTORY - 1, n - 30)
    state = "NONE"
    active_pivot: Optional[float] = None
    active_floor: Optional[float] = None
    active_setup: Optional[Dict[str, Any]] = None

    bo_date: Optional[str] = None
    bo_idx: Optional[int] = None
    bo_vol_ratio: Optional[float] = None
    bo_close: Optional[float] = None
    bo_candle_info: Optional[str] = None

    inv_date: Optional[str] = None
    inv_idx: Optional[int] = None
    inv_reason: Optional[str] = None

    for t in range(eval_start, n):
        tt_ok, tt_info = _check_trend_template(highs, lows, closes, t, start_seg)
        c = float(closes[t])

        if state == "BREAKOUT_CONFIRMED":
            # Post-breakout invalidation: below final contraction floor OR >4% below pivot (MITS risk rule) OR Stage 2 lost
            stop_pivot_floor = active_pivot * (1.0 - VCP_POST_BREAKOUT_STOP_PCT / 100.0) if active_pivot else 0.0
            if c < active_floor:
                state = "SETUP_INVALIDATED"
                inv_date = dates[t]
                inv_idx = t
                inv_reason = "Close fell below final contraction low"
                bo_date = None
                bo_idx = None
                bo_vol_ratio = None
                bo_close = None
                bo_candle_info = None
                continue
            if c < stop_pivot_floor:
                state = "SETUP_INVALIDATED"
                inv_date = dates[t]
                inv_idx = t
                inv_reason = "Close >4% below confirmed pivot (MITS risk rule)"
                bo_date = None
                bo_idx = None
                bo_vol_ratio = None
                bo_close = None
                bo_candle_info = None
                continue
            if not tt_ok:
                state = "SETUP_INVALIDATED"
                inv_date = dates[t]
                inv_idx = t
                inv_reason = "Stage-2 Trend Template invalidated"
                bo_date = None
                bo_idx = None
                bo_vol_ratio = None
                bo_close = None
                bo_candle_info = None
                continue
            if (t - bo_idx) > VCP_BREAKOUT_DISPLAY_WINDOW:
                state = "NONE"
                active_pivot = None
                active_floor = None
                active_setup = None
                bo_date = None
                bo_idx = None
                bo_vol_ratio = None
                bo_close = None
                bo_candle_info = None

        elif state == "SETUP_INVALIDATED":
            if (t - inv_idx) >= VCP_INVALID_DISPLAY_WINDOW:
                state = "NONE"
                active_pivot = None
                active_floor = None
                active_setup = None
                inv_date = None
                inv_idx = None
                inv_reason = None

        if state in ("NONE", "TREND_QUALIFIED", "CONTRACTIONS_DEVELOPING", "VCP_CONFIRMED", "NEAR_PIVOT"):
            if not tt_ok:
                if state in ("VCP_CONFIRMED", "NEAR_PIVOT"):
                    state = "SETUP_INVALIDATED"
                    inv_date = dates[t]
                    inv_idx = t
                    inv_reason = "Stage-2 Trend Template invalidated"
                else:
                    state = "NONE"
                    active_pivot = None
                    active_floor = None
                    active_setup = None
                continue

            # Check breakout of an already confirmed VCP setup first (price-based, no volume gate)
            if state in ("VCP_CONFIRMED", "NEAR_PIVOT") and active_pivot is not None:
                if c > active_pivot and tt_info.get("aboveSma50"):
                    prior_50_win = vols[max(start_seg, t - 55):t - 5] if (t - start_seg) >= 55 else vols[max(start_seg, t - 20):t]
                    prior_50_vol = float(np.mean(prior_50_win)) if len(prior_50_win) > 0 else float(vols[t])
                    bo_vol_ratio = round(float(vols[t]) / prior_50_vol, 2) if prior_50_vol > 0.0 else None
                    bo_date = dates[t]
                    bo_idx = t
                    bo_close = round(c, 2)
                    rng = float(highs[t] - lows[t])
                    close_pos = round(((c - float(lows[t])) / rng) * 100.0, 0) if rng > 0.0 else 100.0
                    candle_dir = "Bullish" if c > float(opens[t]) else "Pivot Close"
                    bo_candle_info = f"{candle_dir} ({int(close_pos)}% range)"
                    state = "BREAKOUT_CONFIRMED"
                    continue
                if active_floor is not None and c < active_floor:
                    state = "SETUP_INVALIDATED"
                    inv_date = dates[t]
                    inv_idx = t
                    inv_reason = "Close fell below final contraction low"
                    continue

            base = _analyze_base_at_bar(dates, highs, lows, closes, vols, t, start_seg)
            if base is None or base["medVol50"] < VCP_MIN_MEDIAN_VOL:
                state = "TREND_QUALIFIED"
                active_pivot = None
                active_floor = None
                active_setup = None
            elif base["count"] == 1:
                state = "CONTRACTIONS_DEVELOPING"
                active_pivot = base["pivotPrice"]
                active_floor = base["finalLow"]
                active_setup = base
            else:
                tight_ok = base["finalDepth"] <= VCP_MAX_FINAL_DEPTH_PCT
                dry_ok = base["dryupRatio"] is not None and base["dryupRatio"] <= VCP_DRYUP_MAX_RATIO
                dist_pct = ((c - base["pivotPrice"]) / base["pivotPrice"]) * 100.0
                if (
                    tight_ok
                    and dry_ok
                    and tt_info.get("aboveSma50")
                    and -15.0 <= dist_pct <= 0.0
                    and base["priorMaxClose"] <= base["pivotPrice"]
                ):
                    active_pivot = base["pivotPrice"]
                    active_floor = base["finalLow"]
                    active_setup = base
                    state = "NEAR_PIVOT" if dist_pct >= VCP_NEAR_PIVOT_PCT else "VCP_CONFIRMED"
                else:
                    state = "CONTRACTIONS_DEVELOPING"
                    active_pivot = base["pivotPrice"]
                    active_floor = base["finalLow"]
                    active_setup = base

    ui_status = {
        "TREND_QUALIFIED": STATUS_TREND,
        "CONTRACTIONS_DEVELOPING": STATUS_DEVELOPING,
        "VCP_CONFIRMED": STATUS_CONFIRMED,
        "NEAR_PIVOT": STATUS_NEAR_PIVOT,
        "BREAKOUT_CONFIRMED": STATUS_BREAKOUT,
        "SETUP_INVALIDATED": STATUS_INVALIDATED,
    }.get(state)

    if ui_status is None:
        return None

    latest_close = float(closes[-1])
    pivot_val = active_pivot if active_pivot is not None else (active_setup["pivotPrice"] if active_setup else None)
    dist_to_pivot = (
        round(((latest_close - pivot_val) / pivot_val) * 100.0, 2)
        if (pivot_val is not None and pivot_val > 0.0)
        else None
    )

    contractions = active_setup["contractions"] if active_setup else []
    depth_str = " -> ".join(f"{c['depthPct']:.1f}%" for c in contractions) if contractions else None
    is_bo = state == "BREAKOUT_CONFIRMED"

    return {
        "uiStatus": ui_status,
        "internalState": state,
        "eodDate": dates[-1],
        "close": round(latest_close, 2),
        "pivotPrice": round(pivot_val, 2) if pivot_val is not None else None,
        "distanceToPivotPct": dist_to_pivot,
        "numContractions": len(contractions),
        "contractionDepthSequence": depth_str,
        "contractions": [{k: v for k, v in c.items() if k not in ("startIdx", "lowIdx", "endIdx")} for c in contractions],
        "finalContractionDepth": round(float(contractions[-1]["depthPct"]), 2) if contractions else None,
        "finalContractionLow": round(float(active_floor), 2) if active_floor is not None else None,
        "volumeDryupRatio": active_setup["dryupRatio"] if active_setup else None,
        "breakoutVolRatio": bo_vol_ratio if is_bo else None,
        "volumeConfirmed": bool(is_bo and bo_vol_ratio is not None and bo_vol_ratio >= VCP_BREAKOUT_VOL_CONFIRM_MULT),
        "breakoutDate": bo_date if is_bo else None,
        "breakoutDistancePct": dist_to_pivot if is_bo else None,
        "isFreshBreakoutToday": bool(is_bo and bo_date == dates[-1]),
        "breakoutCandleInfo": bo_candle_info if is_bo else None,
        "invalidDate": inv_date if state == "SETUP_INVALIDATED" else None,
        "invalidReason": inv_reason if state == "SETUP_INVALIDATED" else None,
    }


def compute_vcp_momentum_snapshot(
    stocks_df: pd.DataFrame,
    meta_df: Optional[pd.DataFrame],
    as_of_date: str,
    rsi14_map: Optional[Dict[str, Optional[float]]] = None,
) -> Dict[str, Any]:
    """
    Generates complete causal VCP Scanner JSON snapshot across NIFTY 500 EQ stocks
    up to `as_of_date`, reusing existing relativeStrength and validated RSI14 without
    modifying rankings, scoring, or eligibility.
    """
    sym_meta: Dict[str, Dict[str, Any]] = {}
    all_sectors = set()
    if meta_df is not None and not meta_df.empty:
        for _, row in meta_df.iterrows():
            sym = str(row.get("symbol", "")).strip().upper()
            if not sym:
                continue
            sec = str(row.get("sector", "") or "Unmapped").strip() or "Unmapped"
            comp = str(row.get("companyName", sym) or sym).strip()
            rs_raw = row.get("relativeStrength")
            if rs_raw is None or (isinstance(rs_raw, float) and math.isnan(rs_raw)):
                rs_raw = row.get("rsNifty")
            rs_clean = round(float(rs_raw), 1) if pd.notna(rs_raw) and math.isfinite(float(rs_raw)) else None
            sym_meta[sym] = {"companyName": comp, "sector": sec, "relativeStrength": rs_clean}
            all_sectors.add(sec)

    empty_summary = {
        "universeEvaluated": len(sym_meta),
        "trendQualifiedTotal": 0,
        "trendQualifiedOnlyCount": 0,
        "vcpDevelopingCount": 0,
        "vcpConfirmedCount": 0,
        "nearPivotCount": 0,
        "breakoutConfirmedCount": 0,
        "freshBreakoutsToday": 0,
        "volConfirmedBreakoutsCount": 0,
        "normalVolBreakoutsCount": 0,
        "setupInvalidatedCount": 0,
        "discontinuitySkippedCount": 0,
        "insufficientHistoryCount": len(sym_meta),
    }

    if stocks_df is None or stocks_df.empty:
        return {"summary": empty_summary, "availableSectors": sorted(all_sectors), "records": []}

    sub = stocks_df[stocks_df["trade_date"].astype(str) <= str(as_of_date)].copy()
    sub["symbol"] = sub["symbol"].astype(str).str.strip().str.upper()
    grouped = {str(sym): grp for sym, grp in sub.groupby("symbol", sort=False)}
    target_symbols = sorted(sym_meta.keys()) if sym_meta else sorted(grouped.keys())
    rsi_lookup = rsi14_map or {}

    counts = {
        STATUS_TREND: 0,
        STATUS_DEVELOPING: 0,
        STATUS_CONFIRMED: 0,
        STATUS_NEAR_PIVOT: 0,
        STATUS_BREAKOUT: 0,
        STATUS_INVALIDATED: 0,
    }
    fresh_today = 0
    vol_conf_bo = 0
    norm_vol_bo = 0
    disc_skipped = 0
    insuff_hist = 0
    records: List[Dict[str, Any]] = []

    for sym in target_symbols:
        res = evaluate_vcp_stock(grouped.get(sym), as_of_date=as_of_date)
        if res is None:
            continue
        ui_status = res["uiStatus"]
        if ui_status == "DISCONTINUITY_SKIPPED":
            disc_skipped += 1
            continue
        if ui_status == "INSUFFICIENT_HISTORY":
            insuff_hist += 1
            continue

        info = sym_meta.get(sym, {"companyName": sym, "sector": "Unmapped", "relativeStrength": None})
        sec = info["sector"] or "Unmapped"
        all_sectors.add(sec)
        counts[ui_status] += 1

        if ui_status == STATUS_BREAKOUT:
            if res["isFreshBreakoutToday"]:
                fresh_today += 1
            if res["volumeConfirmed"]:
                vol_conf_bo += 1
            else:
                norm_vol_bo += 1

        raw_rsi = rsi_lookup.get(sym)
        rsi_clean = (
            round(float(raw_rsi), 2)
            if raw_rsi is not None and isinstance(raw_rsi, (int, float, np.integer, np.floating)) and math.isfinite(float(raw_rsi))
            else None
        )

        records.append(
            {
                "symbol": sym,
                "companyName": info["companyName"],
                "sector": sec,
                "close": res["close"],
                "pivotPrice": res["pivotPrice"],
                "distanceToPivotPct": res["distanceToPivotPct"],
                "numContractions": res["numContractions"],
                "contractionDepthSequence": res["contractionDepthSequence"],
                "contractions": res["contractions"],
                "finalContractionDepth": res["finalContractionDepth"],
                "finalContractionLow": res["finalContractionLow"],
                "volumeDryupRatio": res["volumeDryupRatio"],
                "breakoutVolRatio": res["breakoutVolRatio"],
                "volumeConfirmed": res["volumeConfirmed"],
                "relativeStrength": info["relativeStrength"],
                "rsi14": rsi_clean,
                "status": ui_status,
                "internalState": res["internalState"],
                "breakoutDate": res["breakoutDate"],
                "breakoutDistancePct": res["breakoutDistancePct"],
                "isFreshBreakoutToday": res["isFreshBreakoutToday"],
                "breakoutCandleInfo": res["breakoutCandleInfo"],
                "invalidDate": res["invalidDate"],
                "invalidReason": res["invalidReason"],
                "eodDate": str(as_of_date),
            }
        )

    priority = {
        STATUS_BREAKOUT: 0,
        STATUS_NEAR_PIVOT: 1,
        STATUS_CONFIRMED: 2,
        STATUS_DEVELOPING: 3,
        STATUS_TREND: 4,
        STATUS_INVALIDATED: 5,
    }
    records.sort(
        key=lambda r: (
            priority.get(r["status"], 9),
            -(r["distanceToPivotPct"] if r["distanceToPivotPct"] is not None else -999.0),
            r["symbol"],
        )
    )

    trend_total = (
        counts[STATUS_TREND]
        + counts[STATUS_DEVELOPING]
        + counts[STATUS_CONFIRMED]
        + counts[STATUS_NEAR_PIVOT]
        + counts[STATUS_BREAKOUT]
    )

    return {
        "summary": {
            "universeEvaluated": len(target_symbols),
            "trendQualifiedTotal": trend_total,
            "trendQualifiedOnlyCount": counts[STATUS_TREND],
            "vcpDevelopingCount": counts[STATUS_DEVELOPING],
            "vcpConfirmedCount": counts[STATUS_CONFIRMED],
            "nearPivotCount": counts[STATUS_NEAR_PIVOT],
            "breakoutConfirmedCount": counts[STATUS_BREAKOUT],
            "freshBreakoutsToday": fresh_today,
            "volConfirmedBreakoutsCount": vol_conf_bo,
            "normalVolBreakoutsCount": norm_vol_bo,
            "setupInvalidatedCount": counts[STATUS_INVALIDATED],
            "discontinuitySkippedCount": disc_skipped,
            "insufficientHistoryCount": insuff_hist,
        },
        "availableSectors": sorted(all_sectors),
        "records": records,
    }
