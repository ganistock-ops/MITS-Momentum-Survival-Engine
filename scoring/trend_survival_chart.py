"""
MITS 360° - Trend & Survival Chart EOD Data Builder (Read-Only Additive Context)

Strict Principles:
- Uses only existing NSE historical EOD Parquet datasets (`stocks_ohlcv`, `indices_ohlcv`).
- Never modifies Momentum Scoring, Ranking, Eligibility, Lifecycle, Backtest, or Watchlist logic.
- Reuses existing NIFTY 500 Market Regime definition and corporate-action discontinuity detection.
- Never draws misleading continuity or moving averages across unadjusted split/bonus steps:
  each segment between discontinuities initializes EMA20, DMA50, and ATR14 independently.
- Missing values (e.g., unavailable delivery_pct, warm-up bars, early regime dates) remain None.
"""

from typing import Any, Dict, List, Optional
import numpy as np
import pandas as pd

from scoring.price_structure_context import detect_corporate_action_anomalies

MAX_CHART_SESSIONS = 270
MIN_FULL_CONTEXT_SESSIONS = 126


def _compute_daily_nifty500_maps(indices_df: Optional[pd.DataFrame], as_of_date: Optional[str]) -> Dict[str, Dict[str, Any]]:
    """Precomputes daily NIFTY 500 close and causal Market Regime (1=BULL_CONSTRUCTIVE, 0=CORRECTION_CHOP, None=<70 bars)."""
    if indices_df is None or indices_df.empty:
        return {"close": {}, "regime": {}}

    n500 = indices_df[indices_df["index_symbol"] == "NIFTY 500"].copy()
    if n500.empty:
        return {"close": {}, "regime": {}}

    n500["trade_date"] = pd.to_datetime(n500["trade_date"], errors="coerce").dt.strftime("%Y-%m-%d")
    if as_of_date:
        n500 = n500[n500["trade_date"] <= str(as_of_date)]
    n500["close"] = pd.to_numeric(n500["close"], errors="coerce")
    n500 = n500.dropna(subset=["trade_date", "close"])
    n500 = n500[n500["close"] > 0]
    n500 = n500.sort_values("trade_date").drop_duplicates(subset=["trade_date"], keep="last").reset_index(drop=True)

    if n500.empty:
        return {"close": {}, "regime": {}}

    closes = n500["close"].astype(float)
    dma50 = closes.rolling(50).mean()
    dma50_prev20 = dma50.shift(20)
    dates = n500["trade_date"].astype(str).tolist()

    close_map: Dict[str, float] = {}
    regime_map: Dict[str, Optional[int]] = {}
    for i, dt in enumerate(dates):
        c_val = float(closes.iloc[i])
        close_map[dt] = round(c_val, 2)
        m_val = dma50.iloc[i]
        m_prev = dma50_prev20.iloc[i]
        if pd.notna(m_val) and pd.notna(m_prev):
            slope20 = float(m_val) - float(m_prev)
            regime_map[dt] = 1 if (c_val > float(m_val) and slope20 > 0.0) else 0
        else:
            regime_map[dt] = None

    return {"close": close_map, "regime": regime_map}


def compute_trend_survival_chart_data(
    stock_df: Optional[pd.DataFrame],
    indices_df: Optional[pd.DataFrame] = None,
    as_of_date: Optional[str] = None,
    nifty500_maps: Optional[Dict[str, Dict[str, Any]]] = None,
    max_sessions: int = MAX_CHART_SESSIONS,
) -> Optional[Dict[str, Any]]:
    """
    Builds compact, discontinuity-aware daily EOD OHLCV + Trend Ribbon + Delivery + Regime payload
    for one stock up to `as_of_date`. Returns None if no valid EOD records exist.
    """
    if stock_df is None or stock_df.empty:
        return None

    df = stock_df.copy()
    df["trade_date"] = pd.to_datetime(df["trade_date"], errors="coerce").dt.strftime("%Y-%m-%d")
    if as_of_date:
        df = df[df["trade_date"] <= str(as_of_date)]

    for col in ("open", "high", "low", "close"):
        df[col] = pd.to_numeric(df[col], errors="coerce")
    df["volume"] = pd.to_numeric(df.get("volume"), errors="coerce")
    if "delivery_pct" in df.columns:
        df["delivery_pct"] = pd.to_numeric(df["delivery_pct"], errors="coerce")
    else:
        df["delivery_pct"] = np.nan

    df = df.dropna(subset=["trade_date", "open", "high", "low", "close"])
    df = df[(df["open"] > 0) & (df["high"] > 0) & (df["low"] > 0) & (df["close"] > 0) & (df["high"] >= df["low"])]
    df = df.sort_values("trade_date").drop_duplicates(subset=["trade_date"], keep="last").reset_index(drop=True)

    if df.empty:
        return None

    if max_sessions and len(df) > max_sessions:
        df = df.iloc[-max_sessions:].reset_index(drop=True)

    n = len(df)
    dates = df["trade_date"].astype(str).tolist()
    opens = [round(float(x), 2) for x in df["open"].values]
    highs = [round(float(x), 2) for x in df["high"].values]
    lows = [round(float(x), 2) for x in df["low"].values]
    closes = [round(float(x), 2) for x in df["close"].values]

    vols: List[Optional[int]] = []
    for raw_v in df["volume"].values:
        if pd.notna(raw_v) and np.isfinite(raw_v) and raw_v >= 0:
            vols.append(int(round(float(raw_v))))
        else:
            vols.append(None)

    dps: List[Optional[float]] = []
    for raw_dp in df["delivery_pct"].values:
        if pd.notna(raw_dp) and np.isfinite(raw_dp) and 0.0 <= float(raw_dp) <= 100.0:
            dps.append(round(float(raw_dp), 1))
        else:
            dps.append(None)

    # Detect ALL unadjusted corporate-action discontinuities across visible history
    ca_info = detect_corporate_action_anomalies(df, lookback_sessions=n)
    date_to_idx = {dt: idx for idx, dt in enumerate(dates)}
    discontinuities: List[Dict[str, Any]] = []
    split_indices: List[int] = []
    for item in ca_info.get("windowAnomalies", []):
        idx = date_to_idx.get(item["date"])
        if idx is not None and idx > 0:
            split_indices.append(idx)
            discontinuities.append(
                {
                    "index": int(idx),
                    "date": item["date"],
                    "prevClose": item["prevClose"],
                    "open": item["open"],
                    "overnightRatio": item["overnightRatio"],
                }
            )
    split_indices = sorted(set(split_indices))

    # Build contiguous clean segments separated at every discontinuity
    boundaries = [0] + split_indices + [n]
    ema20_out: List[Optional[float]] = [None] * n
    dma50_out: List[Optional[float]] = [None] * n
    atr_up_out: List[Optional[float]] = [None] * n
    atr_lo_out: List[Optional[float]] = [None] * n

    c_series_all = df["close"].astype(float)
    h_series_all = df["high"].astype(float)
    l_series_all = df["low"].astype(float)

    for b_idx in range(len(boundaries) - 1):
        start = boundaries[b_idx]
        end = boundaries[b_idx + 1]
        seg_len = end - start
        if seg_len <= 0:
            continue

        seg_c = c_series_all.iloc[start:end].reset_index(drop=True)
        seg_h = h_series_all.iloc[start:end].reset_index(drop=True)
        seg_l = l_series_all.iloc[start:end].reset_index(drop=True)

        seg_ema20 = seg_c.ewm(span=20, adjust=False).mean()
        seg_dma50 = seg_c.rolling(50).mean()

        seg_prev_c = seg_c.shift(1)
        seg_tr = np.maximum(
            seg_h - seg_l,
            np.maximum((seg_h - seg_prev_c).abs(), (seg_l - seg_prev_c).abs()),
        )
        seg_atr14 = seg_tr.rolling(14).mean()

        for k in range(seg_len):
            g_i = start + k
            e_val = float(seg_ema20.iloc[k]) if (k >= 19 and pd.notna(seg_ema20.iloc[k])) else None
            d_val = float(seg_dma50.iloc[k]) if (k >= 49 and pd.notna(seg_dma50.iloc[k])) else None
            a_val = float(seg_atr14.iloc[k]) if (k >= 14 and pd.notna(seg_atr14.iloc[k]) and float(seg_atr14.iloc[k]) > 0) else None

            if e_val is not None:
                ema20_out[g_i] = round(e_val, 2)
            if d_val is not None:
                dma50_out[g_i] = round(d_val, 2)
            if a_val is not None and e_val is not None:
                atr_up_out[g_i] = round(e_val + 2.0 * a_val, 2)
                atr_lo_out[g_i] = round(max(0.0, e_val - 2.0 * a_val), 2)

    maps = nifty500_maps if nifty500_maps is not None else _compute_daily_nifty500_maps(indices_df, as_of_date)
    bc_map = maps.get("close", {})
    reg_map = maps.get("regime", {})
    bench_closes = [bc_map.get(dt) for dt in dates]
    regimes = [reg_map.get(dt) for dt in dates]

    return {
        "version": "1.0",
        "eodDate": dates[-1],
        "sessionsCount": n,
        "minFullContextSessions": MIN_FULL_CONTEXT_SESSIONS,
        "hasDiscontinuities": len(discontinuities) > 0,
        "discontinuities": discontinuities,
        "dates": dates,
        "o": opens,
        "h": highs,
        "l": lows,
        "c": closes,
        "v": vols,
        "dp": dps,
        "ema20": ema20_out,
        "dma50": dma50_out,
        "atrUpper": atr_up_out,
        "atrLower": atr_lo_out,
        "bc": bench_closes,
        "regime": regimes,
    }
