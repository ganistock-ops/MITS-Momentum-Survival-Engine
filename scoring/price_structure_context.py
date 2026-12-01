"""
MITS 360° - Price Structure & Volatility Context (Phase 2)
Isolated Read-Only Technical Context Module.

Strict Principles:
- Uses NSE End-of-Day (EOD) historical OHLCV data exclusively.
- Never modifies Momentum Scoring, Ranking, Eligibility, or Lifecycle outputs.
- Provides factual price structure, ATR volatility reference bands, and market
  regime context — never prescriptive BUY/SELL signals or profit targets.
- Enforces Phase 1 safeguards:
    * Minimum 126 valid trading sessions required.
    * Trailing 60-session corporate-action discontinuity check (unadjusted splits/bonuses).
    * Strictly causal Swing Low (k=3) and 20-Day Resistance (no look-ahead bias).
    * Missing values returned explicitly as None (never coerced to 0).
"""

from typing import Any, Dict, List, Optional
import numpy as np
import pandas as pd

MIN_HISTORY_SESSIONS = 126
ANOMALY_LOOKBACK_SESSIONS = 60
CORP_ACTION_LOW_RATIO = 0.65
CORP_ACTION_HIGH_RATIO = 1.55
SWING_LOW_K = 3
RESISTANCE_WINDOW = 20
ATR_EXTENSION_CAUTION = 2.0
ATR_BAND_MULTIPLIER = 2.0


def compute_nifty500_regime_context(indices_df: pd.DataFrame, as_of_date: Optional[str] = None) -> Dict[str, Any]:
    """
    Computes NIFTY 500 market regime context strictly using Phase 1 validated logic:
      - BULL_CONSTRUCTIVE: NIFTY 500 Close > 50 DMA and 20-session 50 DMA slope > 0
      - CORRECTION_CHOP:   Otherwise (when >= 70 sessions exist)
    Returns explicit unavailable status if insufficient benchmark history exists.
    """
    if indices_df is None or indices_df.empty:
        return {
            "status": "UNAVAILABLE",
            "label": "NIFTY 500 Regime Unavailable",
            "eodDate": None,
            "close": None,
            "dma50": None,
            "dma50Slope20": None,
            "explanation": "Benchmark NIFTY 500 EOD index series is unavailable.",
        }

    n500 = indices_df[indices_df["index_symbol"] == "NIFTY 500"].copy()
    if as_of_date:
        n500 = n500[n500["trade_date"] <= as_of_date]
    n500 = n500.sort_values("trade_date").drop_duplicates(subset=["trade_date"]).reset_index(drop=True)
    n500 = n500[pd.to_numeric(n500["close"], errors="coerce") > 0]

    if len(n500) < 70:
        latest_dt = str(n500["trade_date"].iloc[-1]) if not n500.empty else None
        return {
            "status": "INSUFFICIENT_HISTORY",
            "label": "Insufficient Benchmark History (< 70 sessions)",
            "eodDate": latest_dt,
            "close": round(float(n500["close"].iloc[-1]), 2) if not n500.empty else None,
            "dma50": None,
            "dma50Slope20": None,
            "explanation": "At least 70 NIFTY 500 EOD sessions are required to evaluate 50 DMA and its 20-session slope.",
        }

    closes = n500["close"].astype(float)
    dma50_ser = closes.rolling(50).mean()
    latest_close = float(closes.iloc[-1])
    latest_dma50 = float(dma50_ser.iloc[-1])
    prev_dma50 = float(dma50_ser.iloc[-21])
    slope20 = latest_dma50 - prev_dma50
    latest_dt = str(n500["trade_date"].iloc[-1])
    dist_pct = (latest_close / latest_dma50 - 1.0) * 100.0

    is_bull = (latest_close > latest_dma50) and (slope20 > 0.0)
    if is_bull:
        status = "BULL_CONSTRUCTIVE"
        label = "BULL_CONSTRUCTIVE (NIFTY 500 > 50 DMA)"
        explanation = (
            f"NIFTY 500 ({latest_close:,.2f}) closed {dist_pct:+.2f}% above its rising 50 DMA ({latest_dma50:,.2f}) on {latest_dt}. "
            "Informational context only — not a market timing prediction."
        )
    else:
        status = "CORRECTION_CHOP"
        label = "CAUTION: CORRECTION / CHOP REGIME"
        explanation = (
            f"NIFTY 500 ({latest_close:,.2f}) is {'below' if latest_close <= latest_dma50 else 'above'} its 50 DMA ({latest_dma50:,.2f}) "
            f"with a {'negative/flat' if slope20 <= 0 else 'positive'} 20-day 50 DMA slope ({slope20:+.2f}). "
            "Phase 1 calibration observed elevated breakout failure rates under non-constructive index conditions."
        )

    return {
        "status": status,
        "label": label,
        "eodDate": latest_dt,
        "close": round(latest_close, 2),
        "dma50": round(latest_dma50, 2),
        "distFromDma50Pct": round(dist_pct, 2),
        "dma50Slope20": round(slope20, 2),
        "explanation": explanation,
    }


def detect_corporate_action_anomalies(
    df: pd.DataFrame,
    lookback_sessions: int = ANOMALY_LOOKBACK_SESSIONS,
) -> Dict[str, Any]:
    """
    Scans EOD bars for unadjusted corporate-action discontinuities (open / prev_close <= 0.65 or >= 1.55).
    Separates anomalies inside the active calculation window from older historical anomalies
    so a symbol is never permanently blacklisted for a stale past event.
    """
    if df.empty or len(df) < 2:
        return {"inWindow": False, "windowAnomalies": [], "priorAnomalies": []}

    closes = df["close"].astype(float).values
    opens = df["open"].astype(float).values
    dates = df["trade_date"].astype(str).values
    n = len(df)
    window_start_idx = max(1, n - lookback_sessions)

    window_anomalies: List[Dict[str, Any]] = []
    prior_anomalies: List[Dict[str, Any]] = []

    for i in range(1, n):
        prev_c = closes[i - 1]
        cur_o = opens[i]
        if prev_c <= 0 or cur_o <= 0:
            continue
        ratio = cur_o / prev_c
        if ratio <= CORP_ACTION_LOW_RATIO or ratio >= CORP_ACTION_HIGH_RATIO:
            item = {
                "date": dates[i],
                "prevClose": round(float(prev_c), 2),
                "open": round(float(cur_o), 2),
                "overnightRatio": round(float(ratio), 4),
            }
            if i >= window_start_idx:
                window_anomalies.append(item)
            else:
                prior_anomalies.append(item)

    return {
        "inWindow": len(window_anomalies) > 0,
        "windowAnomalies": window_anomalies,
        "priorAnomalies": prior_anomalies,
    }


def find_confirmed_swing_low(df: pd.DataFrame, k: int = SWING_LOW_K) -> Optional[Dict[str, Any]]:
    """
    Finds the most recent confirmed causal Swing Low (k=3).
    Pivot i is evaluated only up to (n - 1 - k) so bars i+1..i+k are completed EOD candles.
    """
    n = len(df)
    if n < (2 * k + 1):
        return None

    lows = df["low"].astype(float).values
    dates = df["trade_date"].astype(str).values

    for i in range(n - 1 - k, k - 1, -1):
        center = lows[i]
        left = lows[i - k : i]
        right = lows[i + 1 : i + k + 1]
        if np.all(center <= left) and np.all(center <= right):
            return {
                "price": round(float(center), 2),
                "date": dates[i],
                "sessionsAgo": int((n - 1) - i),
            }
    return None


def compute_20d_resistance_reference(df: pd.DataFrame, window: int = RESISTANCE_WINDOW) -> Optional[Dict[str, Any]]:
    """
    Computes 20-Day Resistance Reference using strictly the 20 completed EOD sessions
    preceding the latest session (bars t-20 to t-1), avoiding same-bar circularity.
    """
    if len(df) < window + 1:
        return None

    prior_slice = df.iloc[-(window + 1) : -1]
    highs = prior_slice["high"].astype(float)
    max_pos = int(np.argmax(highs.values))
    res_px = float(highs.iloc[max_pos])
    res_dt = str(prior_slice["trade_date"].iloc[max_pos])
    return {
        "price": round(res_px, 2),
        "date": res_dt,
        "lookbackSessions": window,
    }


def compute_price_structure_context(
    stock_df: pd.DataFrame,
    market_regime: Dict[str, Any],
    as_of_date: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Computes the complete, read-only MITS Price Structure & Volatility Context payload
    for one stock from verified historical EOD OHLCV records.
    """
    if stock_df is None or stock_df.empty:
        return {
            "version": "1.0",
            "eodDate": None,
            "cmp": None,
            "dataQuality": {
                "status": "UNAVAILABLE",
                "label": "MISSING EOD DATA",
                "sessionsAvailable": 0,
                "minRequiredSessions": MIN_HISTORY_SESSIONS,
                "warnings": ["No valid historical EOD OHLCV records found."],
            },
            "ema20Extension": None,
            "dma50Extension": None,
            "swingLowReference": None,
            "resistance20D": None,
            "atr14VolatilityBand": None,
            "marketRegime": market_regime,
            "priceLadderLevels": [],
        }

    df = stock_df.copy()
    df["trade_date"] = pd.to_datetime(df["trade_date"], errors="coerce").dt.strftime("%Y-%m-%d")
    if as_of_date:
        df = df[df["trade_date"] <= as_of_date]
    for col in ("open", "high", "low", "close"):
        df[col] = pd.to_numeric(df[col], errors="coerce")
    df = df.dropna(subset=["trade_date", "open", "high", "low", "close"])
    df = df[(df["open"] > 0) & (df["high"] > 0) & (df["low"] > 0) & (df["close"] > 0) & (df["high"] >= df["low"])]
    df = df.sort_values("trade_date").drop_duplicates(subset=["trade_date"], keep="last").reset_index(drop=True)

    sessions_count = len(df)
    if sessions_count == 0:
        return compute_price_structure_context(pd.DataFrame(), market_regime, as_of_date)

    latest_dt = str(df["trade_date"].iloc[-1])
    cmp_val = round(float(df["close"].iloc[-1]), 2)

    # 1. History Safeguard (< 126 trading sessions)
    if sessions_count < MIN_HISTORY_SESSIONS:
        return {
            "version": "1.0",
            "eodDate": latest_dt,
            "cmp": cmp_val,
            "dataQuality": {
                "status": "INSUFFICIENT_HISTORY",
                "label": "INSUFFICIENT HISTORY – CONTEXT LIMITED",
                "sessionsAvailable": sessions_count,
                "minRequiredSessions": MIN_HISTORY_SESSIONS,
                "warnings": [
                    f"Only {sessions_count} valid EOD sessions available (minimum {MIN_HISTORY_SESSIONS} required per Phase 1 calibration). "
                    "Derived structure and volatility levels are suppressed."
                ],
                "windowAnomalies": [],
                "priorAnomaliesCount": 0,
            },
            "ema20Extension": None,
            "dma50Extension": None,
            "swingLowReference": None,
            "resistance20D": None,
            "atr14VolatilityBand": None,
            "marketRegime": market_regime,
            "priceLadderLevels": [],
        }

    # 2. Corporate Action Discontinuity Safeguard (trailing 60 sessions)
    ca_info = detect_corporate_action_anomalies(df, lookback_sessions=ANOMALY_LOOKBACK_SESSIONS)
    if ca_info["inWindow"]:
        first_anom = ca_info["windowAnomalies"][0]
        return {
            "version": "1.0",
            "eodDate": latest_dt,
            "cmp": cmp_val,
            "dataQuality": {
                "status": "CORPORATE_ACTION_WARNING",
                "label": "DATA QUALITY WARNING – UNADJUSTED PRICE DISCONTINUITY",
                "sessionsAvailable": sessions_count,
                "minRequiredSessions": MIN_HISTORY_SESSIONS,
                "warnings": [
                    f"Potential unadjusted corporate-action price step on {first_anom['date']} "
                    f"(Prev Close ₹{first_anom['prevClose']} -> Open ₹{first_anom['open']}, {first_anom['overnightRatio']}x). "
                    "ATR14, moving-average extensions, swing low, and 20D resistance are suppressed to prevent distorted readings."
                ],
                "windowAnomalies": ca_info["windowAnomalies"],
                "priorAnomaliesCount": len(ca_info["priorAnomalies"]),
            },
            "ema20Extension": None,
            "dma50Extension": None,
            "swingLowReference": None,
            "resistance20D": None,
            "atr14VolatilityBand": None,
            "marketRegime": market_regime,
            "priceLadderLevels": [],
        }

    # 3. Core EOD Calculations
    closes = df["close"].astype(float)
    highs = df["high"].astype(float)
    lows = df["low"].astype(float)
    prev_closes = closes.shift(1)

    ema20_val = float(closes.ewm(span=20, adjust=False).mean().iloc[-1])
    dma50_val = float(closes.rolling(50).mean().iloc[-1])

    tr = np.maximum(
        highs - lows,
        np.maximum((highs - prev_closes).abs(), (lows - prev_closes).abs()),
    )
    atr14_raw = tr.rolling(14).mean().iloc[-1]
    atr14_val = float(atr14_raw) if pd.notna(atr14_raw) and float(atr14_raw) > 0 else None
    atr_pct = round((atr14_val / cmp_val) * 100.0, 2) if atr14_val is not None else None

    # A. EMA20 Price Extension
    ema_abs = round(cmp_val - ema20_val, 2)
    ema_pct = round((cmp_val / ema20_val - 1.0) * 100.0, 2) if ema20_val > 0 else None
    ema_atr_ext = round((cmp_val - ema20_val) / atr14_val, 2) if atr14_val is not None else None
    if ema_atr_ext is not None and ema_atr_ext > ATR_EXTENSION_CAUTION:
        ema_status = "EXTENDED – CAUTION"
        ema_note = (
            f"Closed {ema_atr_ext:+.2f} ATR ({ema_pct:+.2f}%) above EMA20. "
            "Informational caution only — price is stretched relative to its 20-day mean; not a Sell signal."
        )
    elif ema_atr_ext is not None and ema_atr_ext < 0:
        ema_status = "BELOW EMA20"
        ema_note = f"Closed {ema_atr_ext:+.2f} ATR ({ema_pct:+.2f}%) below EMA20."
    else:
        ema_status = "WITHIN NORMAL RANGE"
        ema_note = (
            f"Closed {ema_atr_ext:+.2f} ATR ({ema_pct:+.2f}%) above EMA20 (within 2.0 ATR normal band)."
            if ema_atr_ext is not None
            else "ATR unavailable for normalized extension."
        )

    ema20_ext = {
        "cmp": cmp_val,
        "ema20": round(ema20_val, 2),
        "absDistance": ema_abs,
        "pctDistance": ema_pct,
        "atrExtension": ema_atr_ext,
        "cautionThresholdAtr": ATR_EXTENSION_CAUTION,
        "statusLabel": ema_status,
        "calculationDate": latest_dt,
        "explanation": ema_note,
    }

    # B. DMA50 Price Extension
    dma50_abs = round(cmp_val - dma50_val, 2)
    dma50_pct = round((cmp_val / dma50_val - 1.0) * 100.0, 2) if dma50_val > 0 else None
    dma50_atr_ext = round((cmp_val - dma50_val) / atr14_val, 2) if atr14_val is not None else None
    dma50_pos = "ABOVE DMA50" if cmp_val > dma50_val else ("BELOW DMA50" if cmp_val < dma50_val else "AT DMA50")
    dma50_note = (
        f"Trading {'above' if cmp_val > dma50_val else 'below'} its 50-day simple moving average "
        f"(₹{dma50_val:,.2f}) by ₹{abs(dma50_abs):,.2f} ({dma50_pct:+.2f}%). Informational trend context only."
    )

    dma50_ext = {
        "cmp": cmp_val,
        "dma50": round(dma50_val, 2),
        "absDistance": dma50_abs,
        "pctDistance": dma50_pct,
        "atrExtension": dma50_atr_ext,
        "positionLabel": dma50_pos,
        "calculationDate": latest_dt,
        "explanation": dma50_note,
    }

    # C. Swing Low Reference (k=3 confirmed only)
    sw_raw = find_confirmed_swing_low(df, k=SWING_LOW_K)
    if sw_raw is not None:
        sw_dist_rs = round(cmp_val - sw_raw["price"], 2)
        sw_dist_pct = round((cmp_val / sw_raw["price"] - 1.0) * 100.0, 2)
        swing_low_ref = {
            "price": sw_raw["price"],
            "date": sw_raw["date"],
            "sessionsAgo": sw_raw["sessionsAgo"],
            "k": SWING_LOW_K,
            "distanceFromCmpRs": sw_dist_rs,
            "distanceFromCmpPct": sw_dist_pct,
            "disclaimer": "Confirmed historical swing low (k=3) — structural reference only, not a guaranteed support level.",
        }
    else:
        swing_low_ref = None

    # D. 20-Day Resistance Reference (bars t-20 to t-1)
    res_raw = compute_20d_resistance_reference(df, window=RESISTANCE_WINDOW)
    if res_raw is not None:
        res_dist_rs = round(cmp_val - res_raw["price"], 2)
        res_dist_pct = round((cmp_val / res_raw["price"] - 1.0) * 100.0, 2)
        res_note = (
            f"Highest intraday high across the {RESISTANCE_WINDOW} completed sessions prior to {latest_dt} "
            f"(recorded on {res_raw['date']}). Reference level only — not a breakout recommendation."
        )
        resistance_20d = {
            "price": res_raw["price"],
            "date": res_raw["date"],
            "lookbackSessions": RESISTANCE_WINDOW,
            "distanceFromCmpRs": res_dist_rs,
            "distanceFromCmpPct": res_dist_pct,
            "isCmpAboveReference": cmp_val > res_raw["price"],
            "methodology": res_note,
        }
    else:
        resistance_20d = None

    # E. ATR14 Volatility Risk Band (2.0 x ATR14)
    if atr14_val is not None:
        band_delta = ATR_BAND_MULTIPLIER * atr14_val
        lower_band = round(max(0.0, cmp_val - band_delta), 2)
        upper_band = round(cmp_val + band_delta, 2)
        atr_band = {
            "cmp": cmp_val,
            "atr14": round(atr14_val, 2),
            "atrPct": atr_pct,
            "multiplier": ATR_BAND_MULTIPLIER,
            "lowerReference": lower_band,
            "upperReference": upper_band,
            "label": "VOLATILITY REFERENCE BAND – NOT A STOP-LOSS",
            "explanation": (
                f"Expected ±2.0 × ATR14 (±₹{band_delta:,.2f} or ±{round(ATR_BAND_MULTIPLIER * atr_pct, 2):.2f}%) "
                "volatility envelope around current EOD close. Informational volatility band only — not an automatic stop-loss."
            ),
        }
    else:
        atr_band = None

    # Build sorted Price Structure Ladder levels for UI SVG visualization
    ladder_levels: List[Dict[str, Any]] = []
    if atr_band:
        ladder_levels.append({"key": "ATR_LOWER", "label": "-2.0 ATR Band", "price": atr_band["lowerReference"], "role": "band"})
    if swing_low_ref:
        ladder_levels.append({"key": "SWING_LOW", "label": "Swing Low (k=3)", "price": swing_low_ref["price"], "role": "reference"})
    ladder_levels.append({"key": "DMA50", "label": "50 DMA", "price": round(dma50_val, 2), "role": "ma"})
    ladder_levels.append({"key": "EMA20", "label": "20 EMA", "price": round(ema20_val, 2), "role": "ma"})
    ladder_levels.append({"key": "CMP", "label": "EOD Close", "price": cmp_val, "role": "cmp"})
    if resistance_20d:
        ladder_levels.append({"key": "RES20", "label": "20D Resistance", "price": resistance_20d["price"], "role": "resistance"})
    if atr_band:
        ladder_levels.append({"key": "ATR_UPPER", "label": "+2.0 ATR Band", "price": atr_band["upperReference"], "role": "band"})
    ladder_levels.sort(key=lambda x: x["price"])

    warnings: List[str] = []
    if ca_info["priorAnomalies"]:
        last_prior = ca_info["priorAnomalies"][-1]
        warnings.append(
            f"Note: An older price discontinuity ({last_prior['overnightRatio']}x on {last_prior['date']}) exists outside "
            f"the active {ANOMALY_LOOKBACK_SESSIONS}-session window; current 60-session metrics remain unaffected."
        )

    return {
        "version": "1.0",
        "eodDate": latest_dt,
        "cmp": cmp_val,
        "dataQuality": {
            "status": "VALID",
            "label": "VALID EOD STRUCTURE",
            "sessionsAvailable": sessions_count,
            "minRequiredSessions": MIN_HISTORY_SESSIONS,
            "warnings": warnings,
            "windowAnomalies": [],
            "priorAnomaliesCount": len(ca_info["priorAnomalies"]),
        },
        "ema20Extension": ema20_ext,
        "dma50Extension": dma50_ext,
        "swingLowReference": swing_low_ref,
        "resistance20D": resistance_20d,
        "atr14VolatilityBand": atr_band,
        "marketRegime": market_regime,
        "priceLadderLevels": ladder_levels,
    }
