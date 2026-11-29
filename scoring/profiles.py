"""
MITS 360° - Momentum Survival Engine
Approved V1.0 Scoring Architecture & Profile Configurations (Swing vs Positional).
"""

from dataclasses import dataclass
from typing import Dict

# Approved V1.0 Module Weights (Total = 100)
MODULE_WEIGHTS: Dict[str, float] = {
    "multi_timeframe": 0.20,
    "relative_strength": 0.20,
    "trend_persistence": 0.20,
    "survival_resilience": 0.20,
    "volume_confirmation": 0.10,
    "risk_stability": 0.10,
}

SECTOR_ID_TO_INDEX: Dict[str, str] = {
    "AUTO": "NIFTY AUTO",
    "BANK": "NIFTY BANK",
    "PSU_BANK": "NIFTY PSU BANK",
    "PVT_BANK": "NIFTY PVT BANK",
    "FIN_SERVICE": "NIFTY FIN SERVICE",
    "FMCG": "NIFTY FMCG",
    "IT": "NIFTY IT",
    "MEDIA": "NIFTY MEDIA",
    "METAL": "NIFTY METAL",
    "PHARMA": "NIFTY PHARMA",
    "HEALTHCARE": "NIFTY HEALTHCARE",
    "REALTY": "NIFTY REALTY",
    "ENERGY": "NIFTY ENERGY",
    "OIL_GAS": "NIFTY OIL & GAS",
    "INFRA": "NIFTY INFRA",
    "COMMODITIES": "NIFTY COMMODITIES",
    "CONSUMER_DURABLES": "NIFTY CONSUMER DURABLES",
}


@dataclass(frozen=True)
class ProfileConfig:
    name: str
    label: str
    horizon: str
    rebalance_cadence: str
    comparison_lag_days: int  # 5 trading days (~1W) for swing, 21 trading days (~1M) for positional
    mtm_weights: Dict[str, float]
    rs_lookback_days: int
    persistence_window_days: int
    survival_window_days: int
    emphasis_summary: str


SWING_PROFILE = ProfileConfig(
    name="swing",
    label="Swing Momentum",
    horizon="2–8 Weeks",
    rebalance_cadence="Weekly (Friday EOD)",
    comparison_lag_days=5,
    mtm_weights={"1M": 0.35, "3M": 0.35, "6M": 0.15, "9M": 0.10, "12M": 0.05},
    rs_lookback_days=63,
    persistence_window_days=63,
    survival_window_days=126,
    emphasis_summary="1M & 3M Price Momentum, Short-Term Trend Persistence, Volume Expansion",
)

# Approved V1.0 Positional Baseline: 1M: 10%, 3M: 20%, 6M: 30%, 9M: 20%, 12M: 20%
POSITIONAL_PROFILE = ProfileConfig(
    name="positional",
    label="Positional Momentum",
    horizon="3–12 Months",
    rebalance_cadence="Monthly (Month-End EOD)",
    comparison_lag_days=21,
    mtm_weights={"1M": 0.10, "3M": 0.20, "6M": 0.30, "9M": 0.20, "12M": 0.20},
    rs_lookback_days=126,
    persistence_window_days=126,
    survival_window_days=252,
    emphasis_summary="3M/6M/9M/12M Momentum, 50/100/200 DMA Structure, Drawdown Survival",
)

PROFILES: Dict[str, ProfileConfig] = {
    "swing": SWING_PROFILE,
    "positional": POSITIONAL_PROFILE,
}


def classify_momentum_score(score: float) -> str:
    if score >= 85.0:
        return "Elite Momentum"
    if score >= 75.0:
        return "Strong Momentum"
    if score >= 65.0:
        return "Emerging Momentum"
    if score >= 50.0:
        return "Weakening / Watch"
    return "Weak Momentum"
