"""
MITS 360° - Squeeze Momentum Scanner (Bollinger Bands 20, 1.0 Upper Breakout)

Isolated, Read-Only EOD Breakout Scanner:
- Uses completed daily NSE EOD closing prices ONLY (trade_date <= as_of_date).
- Formula (matching TradingView `ta.bb(close, 20, 1.0)`):
    Basis / Middle Band = SMA(20) = mean(close[-20:])
    StdDev(20)          = population standard deviation (ddof=0) over close[-20:]
    Upper Band          = SMA(20) + 1.0 * StdDev(20)
    Lower Band          = SMA(20) - 1.0 * StdDev(20)
- Signal condition (strict inequality):
    Completed Daily Close > Upper Bollinger Band (20, 1.0)
- Reuses validated Wilder EOD RSI14 values without modifying core scoring, rankings,
  eligibility, lifecycle, or portfolio logic.
"""

import math
from typing import Any, Dict, List, Optional
import numpy as np
import pandas as pd

BB_LENGTH = 20
BB_STD_MULT = 1.0


def evaluate_bollinger_breakout(
    closes: np.ndarray,
    length: int = BB_LENGTH,
    std_mult: float = BB_STD_MULT,
) -> Optional[Dict[str, float]]:
    """
    Computes Bollinger Bands (length=20, std_mult=1.0, ddof=0) from chronological
    completed EOD closes. Returns None if insufficient (<20) or invalid closes exist.
    """
    if closes is None or len(closes) == 0:
        return None
    arr = np.asarray(closes, dtype=float)
    valid = arr[np.isfinite(arr) & (arr > 0.0)]
    if len(valid) < length:
        return None

    win = valid[-length:]
    latest_close = float(win[-1])
    sma20 = float(np.mean(win))
    # TradingView `ta.stdev(source, length)` uses population standard deviation (ddof=0)
    std20 = float(np.std(win, ddof=0))
    if not (math.isfinite(sma20) and math.isfinite(std20)) or sma20 <= 0.0:
        return None

    upper_band = sma20 + std_mult * std20
    lower_band = sma20 - std_mult * std20
    if not (math.isfinite(upper_band) and upper_band > 0.0):
        return None

    # Strict inequality: stocks merely touching Upper Band (close == upper_band) do not qualify
    is_breakout = latest_close > upper_band
    dist_pct = ((latest_close - upper_band) / upper_band) * 100.0

    return {
        "close": latest_close,
        "sma20": sma20,
        "std20": std20,
        "upper_band": upper_band,
        "lower_band": lower_band,
        "dist_above_upper_pct": dist_pct,
        "is_breakout": is_breakout,
    }


def is_first_bullish_breakout(
    closes: np.ndarray,
    opens: Optional[np.ndarray],
    length: int = BB_LENGTH,
    std_mult: float = BB_STD_MULT,
) -> bool:
    """
    Checks additive First Bullish Upper BB Breakout criteria:
      - Previous EOD candle (t-1): Previous Close <= Previous Upper BB (20, 1.0)
      - Current EOD candle  (t)  : Current Close > Current Upper BB (20, 1.0)
                                   AND Current Close > Current Open (bullish candle)
    Requires at least `length + 1` valid positive closes (so both t and t-1 have a full
    20-session Bollinger window) and a valid positive finite Current Open.
    """
    if closes is None or opens is None or len(closes) == 0 or len(opens) != len(closes):
        return False

    c_arr = np.asarray(closes, dtype=float)
    o_arr = np.asarray(opens, dtype=float)
    valid_mask = np.isfinite(c_arr) & (c_arr > 0.0)
    valid_c = c_arr[valid_mask]
    valid_o = o_arr[valid_mask]

    if len(valid_c) < length + 1:
        return False

    cur_open = float(valid_o[-1])
    cur_close = float(valid_c[-1])
    if not (math.isfinite(cur_open) and cur_open > 0.0 and cur_close > cur_open):
        return False

    cur_bb = evaluate_bollinger_breakout(valid_c, length=length, std_mult=std_mult)
    if cur_bb is None or not cur_bb["is_breakout"]:
        return False

    prev_bb = evaluate_bollinger_breakout(valid_c[:-1], length=length, std_mult=std_mult)
    if prev_bb is None:
        return False

    return not prev_bb["is_breakout"]


def compute_squeeze_momentum_snapshot(
    stocks_df: Optional[pd.DataFrame],
    meta_df: Optional[pd.DataFrame],
    as_of_date: str,
    rsi14_map: Optional[Dict[str, Optional[float]]] = None,
    length: int = BB_LENGTH,
    std_mult: float = BB_STD_MULT,
) -> Dict[str, Any]:
    """
    Evaluates all tracked NSE universe symbols on completed EOD closes <= as_of_date
    and returns qualifying Bollinger (20, 1.0) Upper-Band breakout records.
    """
    # Build metadata lookup from existing scoring/universe rows (symbol -> companyName, sector)
    sym_meta: Dict[str, Dict[str, str]] = {}
    all_sectors_set = set()
    if meta_df is not None and not meta_df.empty and "symbol" in meta_df.columns:
        for _, r in meta_df.iterrows():
            sym = str(r.get("symbol", "")).strip().upper()
            if not sym:
                continue
            comp = str(r.get("companyName", r.get("company_name", sym)) or sym).strip()
            sec = str(r.get("sector", r.get("sector_name", "Unmapped")) or "Unmapped").strip()
            sym_meta[sym] = {"companyName": comp, "sector": sec}
            if sec:
                all_sectors_set.add(sec)

    if stocks_df is None or stocks_df.empty or "close" not in stocks_df.columns:
        return {
            "summary": {
                "universeEvaluated": len(sym_meta),
                "qualifyingCount": 0,
                "insufficientHistoryCount": len(sym_meta),
                "sectorsRepresented": 0,
            },
            "availableSectors": sorted(all_sectors_set),
            "sectorBreakdown": [],
            "records": [],
        }

    sub = stocks_df[stocks_df["trade_date"].astype(str) <= str(as_of_date)].copy()
    sub["symbol"] = sub["symbol"].astype(str).str.strip().str.upper()
    sub = sub.sort_values(["symbol", "trade_date"]).drop_duplicates(subset=["symbol", "trade_date"], keep="last")

    grouped_closes: Dict[str, np.ndarray] = {}
    grouped_opens: Dict[str, Optional[np.ndarray]] = {}
    has_open_col = "open" in sub.columns
    for sym, grp in sub.groupby("symbol", sort=False):
        s_key = str(sym)
        grouped_closes[s_key] = grp["close"].to_numpy(dtype=float)
        grouped_opens[s_key] = grp["open"].to_numpy(dtype=float) if has_open_col else None

    target_symbols = sorted(sym_meta.keys()) if sym_meta else sorted(grouped_closes.keys())
    rsi_lookup = rsi14_map or {}

    qualifying: List[Dict[str, Any]] = []
    insufficient_count = 0
    first_bullish_count = 0
    sector_counts: Dict[str, int] = {}

    for sym in target_symbols:
        closes = grouped_closes.get(sym)
        if closes is None:
            insufficient_count += 1
            continue
        bb = evaluate_bollinger_breakout(closes, length=length, std_mult=std_mult)
        if bb is None:
            insufficient_count += 1
            continue
        if not bb["is_breakout"]:
            continue

        opens = grouped_opens.get(sym)
        first_bull = is_first_bullish_breakout(closes, opens, length=length, std_mult=std_mult)
        if first_bull:
            first_bullish_count += 1

        info = sym_meta.get(sym, {"companyName": sym, "sector": "Unmapped"})
        sec = info["sector"] or "Unmapped"
        all_sectors_set.add(sec)
        sector_counts[sec] = sector_counts.get(sec, 0) + 1

        raw_rsi = rsi_lookup.get(sym)
        rsi_val = (
            round(float(raw_rsi), 2)
            if raw_rsi is not None and isinstance(raw_rsi, (int, float, np.integer, np.floating)) and math.isfinite(float(raw_rsi))
            else None
        )

        qualifying.append(
            {
                "symbol": sym,
                "companyName": info["companyName"],
                "sector": sec,
                "close": round(bb["close"], 2),
                "sma20": round(bb["sma20"], 2),
                "stdDev20": round(bb["std20"], 4),
                "upperBand": round(bb["upper_band"], 2),
                "lowerBand": round(bb["lower_band"], 2),
                "rsi14": rsi_val,
                "distAboveUpperPct": round(bb["dist_above_upper_pct"], 2),
                "isFirstBullishBreakout": bool(first_bull),
                "eodDate": str(as_of_date),
            }
        )

    qualifying.sort(key=lambda r: (-r["distAboveUpperPct"], r["symbol"]))
    sector_breakdown = [
        {"sector": sec, "count": cnt}
        for sec, cnt in sorted(sector_counts.items(), key=lambda kv: (-kv[1], kv[0]))
    ]

    return {
        "summary": {
            "universeEvaluated": len(target_symbols),
            "qualifyingCount": len(qualifying),
            "firstBullishCount": first_bullish_count,
            "insufficientHistoryCount": insufficient_count,
            "sectorsRepresented": len(sector_counts),
        },
        "availableSectors": sorted(all_sectors_set),
        "sectorBreakdown": sector_breakdown,
        "records": qualifying,
    }
