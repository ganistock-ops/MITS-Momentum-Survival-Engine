"""
MITS 360° - Darvas Box Scanner (Read-Only EOD Module)

Implements a deterministic, strictly causal Daily EOD adaptation of Nicholas Darvas's
Box Theory without look-ahead bias or historical repainting:
1. Original Darvas Theory:
   - Tracks advancing stocks hitting new highs, pausing into bounded rectangular
     consolidation boxes (Box Top ceiling held without new highs, Box Bottom floor
     held without new lows), breaking out above Box Top, or invalidating below Box Bottom.
2. Practical EOD Adaptation (explicitly parameterized, never claimed as fixed Darvas rules):
   - Uses completed daily NSE EOD OHLCV candles (`trade_date <= as_of_date`).
   - Seeds Box Top on a new 50-session high while Close > SMA(50).
   - Confirms Box Top after K_TOP = 3 consecutive completed sessions with High <= candTop
     (resetting candTop if a higher High prints before confirmation).
   - Confirms Box Bottom after K_BOT = 3 consecutive completed sessions holding Low >= candBot
     after Box Top confirmation; any pierce above candTop before Box Bottom confirms is
     rejected as unconfirmed range expansion and resets Box Top search rather than
     triggering a false breakout.
   - Confirms Breakout strictly on the FIRST completed EOD bar in BOX_CONFIRMED where
     Close > confirmed Box Top (price-based rule; 1.5x volume threshold is published purely
     as an observational Volume Confirmation indicator, NEVER a breakout prerequisite).
   - Prevents duplicate daily repeat-breakouts on subsequent closes above the same Box Top.
3. MITS Safeguards:
   - Corporate-action discontinuity reset (`open / prev_close <= 0.65 or >= 1.55`).
   - Box containment bounds (`2.0% <= boxHeightPct <= 20.0%`, max duration `45` sessions).
   - Causal prior-20-session average volume (`vols[t-20:t]`, excluding breakout candle).
"""

import math
from typing import Any, Dict, List, Optional, Tuple
import numpy as np
import pandas as pd

from scoring.price_structure_context import CORP_ACTION_HIGH_RATIO, CORP_ACTION_LOW_RATIO

DARVAS_TOP_CONFIRM_SESSIONS = 3
DARVAS_BOTTOM_CONFIRM_SESSIONS = 3
DARVAS_SEED_HIGH_LOOKBACK = 50
DARVAS_MIN_HISTORY = 60
DARVAS_MIN_BOX_HEIGHT_PCT = 2.0
DARVAS_MAX_BOX_HEIGHT_PCT = 20.0
DARVAS_MAX_BOX_DURATION = 45
DARVAS_VOL_CONFIRM_MULT = 1.5
DARVAS_INVALID_DISPLAY_WINDOW = 5
DARVAS_BREAKOUT_DISPLAY_WINDOW = 10

STATUS_FORMING = "Box Forming"
STATUS_CONFIRMED = "Box Confirmed"
STATUS_BREAKOUT = "Breakout Confirmed"
STATUS_INVALIDATED = "Box Invalidated"


def _find_discontinuities(opens: np.ndarray, closes: np.ndarray) -> List[Tuple[int, float]]:
    """Returns indices where overnight open/prev_close signals an unadjusted corporate action."""
    anomalies: List[Tuple[int, float]] = []
    for i in range(1, len(closes)):
        prev_c = float(closes[i - 1])
        cur_o = float(opens[i])
        if prev_c > 0.0 and cur_o > 0.0:
            ratio = cur_o / prev_c
            if ratio <= CORP_ACTION_LOW_RATIO or ratio >= CORP_ACTION_HIGH_RATIO:
                anomalies.append((i, ratio))
    return anomalies


def evaluate_darvas_box(
    stock_df: Optional[pd.DataFrame],
    as_of_date: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    Runs the causal Darvas Box EOD state machine for a single stock up to `as_of_date`.
    Returns a state record dict if active/invalidated/discontinuity-skipped, or None if IDLE
    or insufficient clean history (< DARVAS_MIN_HISTORY).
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
    if n < DARVAS_MIN_HISTORY:
        return {"uiStatus": "INSUFFICIENT_HISTORY", "eodDate": str(df["trade_date"].iloc[-1]) if n > 0 else None}

    dates = df["trade_date"].astype(str).tolist()
    opens = df["open"].to_numpy(dtype=float)
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    closes = df["close"].to_numpy(dtype=float)
    vols = df["volume"].to_numpy(dtype=float)

    disc_list = _find_discontinuities(opens, closes)
    start_seg = 0
    if disc_list:
        latest_disc_idx, _ = disc_list[-1]
        if (n - latest_disc_idx) < DARVAS_MIN_HISTORY:
            return {
                "uiStatus": "DISCONTINUITY_SKIPPED",
                "eodDate": dates[-1],
                "discontinuityDate": dates[latest_disc_idx],
            }
        start_seg = latest_disc_idx

    state = "IDLE"
    box_start_idx: Optional[int] = None
    cand_top: Optional[float] = None
    top_holds = 0
    top_confirmed_date: Optional[str] = None

    cand_bot: Optional[float] = None
    bot_idx: Optional[int] = None
    bot_holds = 0
    bot_confirmed_date: Optional[str] = None

    breakout_idx: Optional[int] = None
    breakout_date: Optional[str] = None
    breakout_close: Optional[float] = None
    breakout_vol_ratio: Optional[float] = None
    post_bo_peak: Optional[float] = None
    post_bo_peak_idx: Optional[int] = None

    invalid_idx: Optional[int] = None
    invalid_date: Optional[str] = None

    def _seed_top(bar_idx: int) -> None:
        nonlocal state, box_start_idx, cand_top, top_holds, top_confirmed_date
        nonlocal cand_bot, bot_idx, bot_holds, bot_confirmed_date, breakout_idx
        state = "FORMING_TOP"
        box_start_idx = bar_idx
        cand_top = float(highs[bar_idx])
        top_holds = 0
        top_confirmed_date = None
        cand_bot = float(lows[bar_idx])
        bot_idx = bar_idx
        bot_holds = 0
        bot_confirmed_date = None
        breakout_idx = None

    for t in range(start_seg + DARVAS_SEED_HIGH_LOOKBACK, n):
        avg_vol_window = vols[max(start_seg, t - 20):t]
        avg_vol_20 = float(np.mean(avg_vol_window)) if len(avg_vol_window) > 0 else float(vols[t])
        vol_ratio = (float(vols[t]) / avg_vol_20) if avg_vol_20 > 0.0 else None

        prior_high_max = float(np.max(highs[max(start_seg, t - DARVAS_SEED_HIGH_LOOKBACK):t]))
        sma50 = float(np.mean(closes[max(start_seg, t - 49):t + 1]))

        if state == "IDLE":
            if highs[t] > prior_high_max and closes[t] > sma50:
                _seed_top(t)

        elif state == "FORMING_TOP":
            if highs[t] > cand_top:
                _seed_top(t)
            else:
                top_holds += 1
                if lows[t] < cand_bot:
                    cand_bot = float(lows[t])
                    bot_idx = t
                cur_height_pct = ((cand_top - cand_bot) / cand_top) * 100.0 if cand_top > 0.0 else 999.0
                if cur_height_pct > DARVAS_MAX_BOX_HEIGHT_PCT or (t - box_start_idx) > DARVAS_MAX_BOX_DURATION:
                    state = "IDLE"
                elif top_holds >= DARVAS_TOP_CONFIRM_SESSIONS:
                    top_confirmed_date = dates[t]
                    bot_holds = t - bot_idx
                    state = "FORMING_BOTTOM"
                    if bot_holds >= DARVAS_BOTTOM_CONFIRM_SESSIONS:
                        if DARVAS_MIN_BOX_HEIGHT_PCT <= cur_height_pct <= DARVAS_MAX_BOX_HEIGHT_PCT:
                            state = "BOX_CONFIRMED"
                            bot_confirmed_date = dates[t]
                        else:
                            state = "IDLE"

        elif state == "FORMING_BOTTOM":
            if highs[t] > cand_top:
                # Pierce above ceiling BEFORE Box Bottom confirms is never a confirmed box breakout
                _seed_top(t)
            else:
                if lows[t] < cand_bot:
                    cand_bot = float(lows[t])
                    bot_idx = t
                    bot_holds = 0
                else:
                    bot_holds += 1
                cur_height_pct = ((cand_top - cand_bot) / cand_top) * 100.0 if cand_top > 0.0 else 999.0
                if cur_height_pct > DARVAS_MAX_BOX_HEIGHT_PCT or (t - box_start_idx) > DARVAS_MAX_BOX_DURATION:
                    state = "IDLE"
                elif bot_holds >= DARVAS_BOTTOM_CONFIRM_SESSIONS:
                    if DARVAS_MIN_BOX_HEIGHT_PCT <= cur_height_pct <= DARVAS_MAX_BOX_HEIGHT_PCT:
                        state = "BOX_CONFIRMED"
                        bot_confirmed_date = dates[t]
                    else:
                        state = "IDLE"

        elif state == "BOX_CONFIRMED":
            # Breakout condition: strictly price-based (Completed EOD Close > Confirmed Box Top)
            # Volume ratio is recorded purely as an informational indicator.
            if closes[t] > cand_top:
                state = "BREAKOUT_CONFIRMED"
                breakout_idx = t
                breakout_date = dates[t]
                breakout_close = float(closes[t])
                breakout_vol_ratio = vol_ratio
                post_bo_peak = float(highs[t])
                post_bo_peak_idx = t
            elif closes[t] < cand_bot:
                state = "BOX_INVALIDATED"
                invalid_idx = t
                invalid_date = dates[t]
            elif (t - box_start_idx) > DARVAS_MAX_BOX_DURATION:
                state = "IDLE"

        elif state == "BREAKOUT_CONFIRMED":
            if closes[t] < cand_bot:
                state = "BOX_INVALIDATED"
                invalid_idx = t
                invalid_date = dates[t]
            else:
                if highs[t] > post_bo_peak:
                    post_bo_peak = float(highs[t])
                    post_bo_peak_idx = t
                elif (
                    t > breakout_idx
                    and post_bo_peak > cand_top
                    and highs[t] <= post_bo_peak
                    and (t - post_bo_peak_idx) >= 1
                    and (t - breakout_idx) >= 2
                ):
                    # Stacked upper box formation begins after higher breakout peak pauses
                    state = "FORMING_TOP"
                    box_start_idx = post_bo_peak_idx
                    cand_top = float(post_bo_peak)
                    top_holds = t - post_bo_peak_idx
                    top_confirmed_date = None
                    seg_lows = lows[post_bo_peak_idx:t + 1]
                    rel_min_idx = int(np.argmin(seg_lows))
                    cand_bot = float(seg_lows[rel_min_idx])
                    bot_idx = post_bo_peak_idx + rel_min_idx
                    bot_holds = t - bot_idx
                    bot_confirmed_date = None
                    breakout_idx = None
                elif (t - breakout_idx) > DARVAS_BREAKOUT_DISPLAY_WINDOW:
                    state = "IDLE"

        elif state == "BOX_INVALIDATED":
            if highs[t] > prior_high_max and closes[t] > sma50:
                _seed_top(t)
            elif (t - invalid_idx) >= DARVAS_INVALID_DISPLAY_WINDOW:
                state = "IDLE"

    ui_status = {
        "FORMING_TOP": STATUS_FORMING,
        "FORMING_BOTTOM": STATUS_FORMING,
        "BOX_CONFIRMED": STATUS_CONFIRMED,
        "BREAKOUT_CONFIRMED": STATUS_BREAKOUT,
        "BOX_INVALIDATED": STATUS_INVALIDATED,
    }.get(state)

    if ui_status is None or cand_top is None or cand_bot is None or box_start_idx is None:
        return None

    latest_close = float(closes[-1])
    latest_avg_window = vols[max(start_seg, n - 21):n - 1]
    latest_avg_vol = float(np.mean(latest_avg_window)) if len(latest_avg_window) > 0 else float(vols[-1])
    latest_vol_ratio = (float(vols[-1]) / latest_avg_vol) if latest_avg_vol > 0.0 else None

    active_vol_ratio = breakout_vol_ratio if state == "BREAKOUT_CONFIRMED" else latest_vol_ratio
    vol_ratio_clean = (
        round(float(active_vol_ratio), 2)
        if active_vol_ratio is not None and math.isfinite(float(active_vol_ratio))
        else None
    )
    latest_vol_clean = (
        round(float(latest_vol_ratio), 2)
        if latest_vol_ratio is not None and math.isfinite(float(latest_vol_ratio))
        else None
    )

    box_height = cand_top - cand_bot
    box_height_pct = (box_height / cand_top) * 100.0 if cand_top > 0.0 else 0.0
    dist_from_top_pct = ((latest_close - cand_top) / cand_top) * 100.0 if cand_top > 0.0 else 0.0
    is_breakout = state == "BREAKOUT_CONFIRMED"

    return {
        "uiStatus": ui_status,
        "internalState": state,
        "eodDate": dates[-1],
        "close": round(latest_close, 2),
        "boxTop": round(cand_top, 2),
        "boxBottom": round(cand_bot, 2),
        "boxHeight": round(box_height, 2),
        "boxHeightPct": round(box_height_pct, 2),
        "duration": int(n - box_start_idx),
        "formationDate": dates[box_start_idx],
        "topConfirmedDate": top_confirmed_date,
        "botConfirmedDate": bot_confirmed_date,
        "breakoutDate": breakout_date if is_breakout else None,
        "breakoutClose": round(breakout_close, 2) if (is_breakout and breakout_close is not None) else None,
        "isFreshBreakoutToday": bool(is_breakout and breakout_date == dates[-1]),
        "breakoutDistancePct": round(dist_from_top_pct, 2) if is_breakout else None,
        "distanceToTopPct": round(dist_from_top_pct, 2),
        "volumeRatio": vol_ratio_clean,
        "latestVolumeRatio": latest_vol_clean,
        "volumeConfirmed": bool(vol_ratio_clean is not None and vol_ratio_clean >= DARVAS_VOL_CONFIRM_MULT),
        "invalidDate": invalid_date if state == "BOX_INVALIDATED" else None,
    }


def compute_darvas_box_snapshot(
    stocks_df: pd.DataFrame,
    meta_df: Optional[pd.DataFrame],
    as_of_date: str,
) -> Dict[str, Any]:
    """
    Computes the complete Darvas Box Scanner payload across all NIFTY 500 EQ stocks
    strictly up to `as_of_date`. Never mutates scoring, rankings, or eligibility.
    """
    sym_meta: Dict[str, Dict[str, str]] = {}
    all_sectors_set = set()
    if meta_df is not None and not meta_df.empty:
        for _, row in meta_df.iterrows():
            sym = str(row.get("symbol", "")).strip().upper()
            if not sym:
                continue
            sec = str(row.get("sector", "") or "Unmapped").strip() or "Unmapped"
            comp = str(row.get("companyName", sym) or sym).strip()
            sym_meta[sym] = {"companyName": comp, "sector": sec}
            all_sectors_set.add(sec)

    if stocks_df is None or stocks_df.empty:
        return {
            "summary": {
                "universeEvaluated": len(sym_meta),
                "boxFormingCount": 0,
                "boxConfirmedCount": 0,
                "breakoutConfirmedCount": 0,
                "freshBreakoutsToday": 0,
                "volumeConfirmedBreakoutsCount": 0,
                "normalVolumeBreakoutsCount": 0,
                "boxInvalidatedCount": 0,
                "discontinuitySkippedCount": 0,
                "insufficientHistoryCount": len(sym_meta),
            },
            "availableSectors": sorted(all_sectors_set),
            "records": [],
        }

    sub = stocks_df[stocks_df["trade_date"].astype(str) <= str(as_of_date)].copy()
    sub["symbol"] = sub["symbol"].astype(str).str.strip().str.upper()

    grouped: Dict[str, pd.DataFrame] = {
        str(sym): grp for sym, grp in sub.groupby("symbol", sort=False)
    }

    target_symbols = sorted(sym_meta.keys()) if sym_meta else sorted(grouped.keys())
    records: List[Dict[str, Any]] = []

    counts = {
        STATUS_FORMING: 0,
        STATUS_CONFIRMED: 0,
        STATUS_BREAKOUT: 0,
        STATUS_INVALIDATED: 0,
    }
    fresh_today = 0
    vol_conf_bo = 0
    norm_vol_bo = 0
    disc_skipped = 0
    insuff_count = 0

    for sym in target_symbols:
        grp = grouped.get(sym)
        res = evaluate_darvas_box(grp, as_of_date=as_of_date)
        if res is None:
            continue
        ui_status = res["uiStatus"]
        if ui_status == "INSUFFICIENT_HISTORY":
            insuff_count += 1
            continue
        if ui_status == "DISCONTINUITY_SKIPPED":
            disc_skipped += 1
            continue

        info = sym_meta.get(sym, {"companyName": sym, "sector": "Unmapped"})
        sec = info["sector"] or "Unmapped"
        all_sectors_set.add(sec)

        counts[ui_status] += 1
        if ui_status == STATUS_BREAKOUT:
            if res["isFreshBreakoutToday"]:
                fresh_today += 1
            if res["volumeConfirmed"]:
                vol_conf_bo += 1
            else:
                norm_vol_bo += 1

        records.append(
            {
                "symbol": sym,
                "companyName": info["companyName"],
                "sector": sec,
                "close": res["close"],
                "boxTop": res["boxTop"],
                "boxBottom": res["boxBottom"],
                "boxHeight": res["boxHeight"],
                "boxHeightPct": res["boxHeightPct"],
                "duration": res["duration"],
                "formationDate": res["formationDate"],
                "topConfirmedDate": res["topConfirmedDate"],
                "botConfirmedDate": res["botConfirmedDate"],
                "breakoutDate": res["breakoutDate"],
                "breakoutClose": res["breakoutClose"],
                "isFreshBreakoutToday": res["isFreshBreakoutToday"],
                "breakoutDistancePct": res["breakoutDistancePct"],
                "distanceToTopPct": res["distanceToTopPct"],
                "volumeRatio": res["volumeRatio"],
                "latestVolumeRatio": res["latestVolumeRatio"],
                "volumeConfirmed": res["volumeConfirmed"],
                "invalidDate": res["invalidDate"],
                "status": ui_status,
                "internalState": res["internalState"],
                "eodDate": str(as_of_date),
            }
        )

    status_priority = {
        STATUS_BREAKOUT: 0,
        STATUS_CONFIRMED: 1,
        STATUS_FORMING: 2,
        STATUS_INVALIDATED: 3,
    }
    records.sort(
        key=lambda r: (
            status_priority.get(r["status"], 9),
            -(r["breakoutDistancePct"] if r["breakoutDistancePct"] is not None else r["distanceToTopPct"]),
            r["symbol"],
        )
    )

    return {
        "summary": {
            "universeEvaluated": len(target_symbols),
            "boxFormingCount": counts[STATUS_FORMING],
            "boxConfirmedCount": counts[STATUS_CONFIRMED],
            "breakoutConfirmedCount": counts[STATUS_BREAKOUT],
            "freshBreakoutsToday": fresh_today,
            "volumeConfirmedBreakoutsCount": vol_conf_bo,
            "normalVolumeBreakoutsCount": norm_vol_bo,
            "boxInvalidatedCount": counts[STATUS_INVALIDATED],
            "discontinuitySkippedCount": disc_skipped,
            "insufficientHistoryCount": insuff_count,
        },
        "availableSectors": sorted(all_sectors_set),
        "records": records,
    }
