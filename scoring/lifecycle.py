"""
MITS 360° - Momentum Survival Engine
Multi-Observation 5-Stage Momentum Lifecycle Engine.

Stages (strictly separate from Momentum Score):
  1. EMERGING
  2. ACCELERATING
  3. SUSTAINING
  4. EXHAUSTION
  5. BREAKDOWN
"""

from typing import Any, Dict, Optional


def classify_lifecycle(row: Dict[str, Any], rank_change: Optional[int], score_change: Optional[float]) -> str:
    """
    Classifies lifecycle stage using multiple EOD observations:
    - Price vs 20 EMA, 50 DMA, 200 DMA
    - Relative Strength vs NIFTY 500
    - Multi-day rank & score trajectory
    - 1M vs 3M slope & % days above 50 DMA
    """
    cmp_val = row.get("cmp")
    ema20 = row.get("ema20")
    dma50 = row.get("dma50")
    dma200 = row.get("dma200")
    score = float(row.get("momentumScore") or 0.0)
    rs_nifty = row.get("rsNifty")
    r1m = row.get("r1m")
    r3m = row.get("r3m")
    d50_pct = row.get("daysAbove50DmaPct")
    up_dn_vol = row.get("upDownVolumeRatio")

    above_20 = ema20 is not None and cmp_val is not None and cmp_val > ema20
    above_50 = dma50 is not None and cmp_val is not None and cmp_val > dma50
    above_200 = dma200 is not None and cmp_val is not None and cmp_val > dma200
    rk_chg = int(rank_change) if rank_change is not None else 0
    sc_chg = float(score_change) if score_change is not None else 0.0

    # 1. BREAKDOWN: Structural loss of 50 DMA + weak score / deteriorating RS or below 200 DMA
    if not above_50 and (
        score < 54.0
        or (not above_200 and score < 62.0)
        or (rs_nifty is not None and rs_nifty < 96.0 and rk_chg <= -10)
    ):
        return "BREAKDOWN"

    # 2. EXHAUSTION: Previously elevated / stalling momentum showing multi-signal fatigue
    if (
        (score < 65.0 and (rk_chg <= -12 or sc_chg <= -3.0))
        or (not above_20 and not above_50 and score < 70.0)
        or (r1m is not None and r3m is not None and r1m < -3.0 and rk_chg <= -15)
        or (up_dn_vol is not None and up_dn_vol < 0.78 and rk_chg <= -10)
    ):
        return "EXHAUSTION"

    # 3. ACCELERATING: Strong rank/score surge with confirmed price + RS leadership
    if (
        score >= 68.0
        and above_20
        and above_50
        and (rk_chg >= 8 or sc_chg >= 2.5)
        and (rs_nifty is None or rs_nifty >= 100.0)
    ):
        return "ACCELERATING"

    # 4. SUSTAINING: Durable leadership above primary trend averages with persistent breadth
    if (
        score >= 72.0
        and above_50
        and (above_200 or dma200 is None)
        and (d50_pct is None or d50_pct >= 65.0)
        and rk_chg > -15
    ):
        return "SUSTAINING"

    # 5. EMERGING: Reclaiming trend structure / building early leadership base
    return "EMERGING"


def derive_trend_status(row: Dict[str, Any]) -> str:
    cmp_val = row.get("cmp")
    ema20 = row.get("ema20")
    dma50 = row.get("dma50")
    dma100 = row.get("dma100")
    dma200 = row.get("dma200")

    above_20 = ema20 is not None and cmp_val > ema20
    above_50 = dma50 is not None and cmp_val > dma50
    above_100 = dma100 is not None and cmp_val > dma100
    above_200 = dma200 is not None and cmp_val > dma200

    if above_20 and above_50 and above_100 and above_200 and ema20 > dma50 and dma50 > dma200:
        return "50/100/200 DMA Bullish"
    if above_20 and above_50 and above_200:
        return "Strong Uptrend"
    if above_50 and above_200:
        return "Above 50 & 200 DMA"
    if above_20 and not above_200:
        return "Reclaiming Trend"
    if not above_50 and above_200:
        return "Consolidating / Pullback"
    if not above_50 and not above_200:
        return "Below 50 & 200 DMA"
    return "Mixed Trend"
