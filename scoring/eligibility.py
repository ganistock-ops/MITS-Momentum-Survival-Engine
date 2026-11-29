"""
MITS 360° - Momentum Survival Engine
Independent Eligibility Engine (Strictly separate from Momentum Score).
"""

from typing import Dict, Optional


def evaluate_eligibility(
    trading_days_count: int,
    has_latest_eod: bool,
    avg_daily_turnover_cr: Optional[float],
    abnormal_gaps_count: Optional[int],
) -> Dict[str, str]:
    """
    Determines stock eligibility independently of Momentum Score:
    - Eligible: Active on latest EOD, >= 126 trading sessions, Avg Daily Turnover >= Rs 5 Cr, <= 3 abnormal gaps.
    - Watch: Active on latest EOD, 63-125 sessions OR turnover Rs 2-5 Cr OR > 3 abnormal gaps.
    - Disqualified: Missing latest EOD OR < 63 sessions OR turnover < Rs 2 Cr (or unavailable turnover).
    """
    if not has_latest_eod:
        return {"status": "Disqualified", "reason": "Missing latest EOD price observation"}
    if trading_days_count < 63:
        return {"status": "Disqualified", "reason": f"Insufficient trading history ({trading_days_count} < 63 sessions)"}
    if avg_daily_turnover_cr is None or avg_daily_turnover_cr < 2.0:
        return {"status": "Disqualified", "reason": "Insufficient daily liquidity (< Rs 2 Cr turnover)"}

    if trading_days_count < 126:
        return {"status": "Watch", "reason": f"Partial history ({trading_days_count} sessions; < 126)"}
    if avg_daily_turnover_cr < 5.0:
        return {"status": "Watch", "reason": "Moderate liquidity (Rs 2–5 Cr daily turnover)"}
    if abnormal_gaps_count is not None and abnormal_gaps_count > 3:
        return {"status": "Watch", "reason": f"Elevated abnormal price gaps ({abnormal_gaps_count})"}

    return {"status": "Eligible", "reason": "Meets history, liquidity, and EOD presence criteria"}
