"""
MITS 360° - Momentum Survival Engine
Dual-Profile Ranking Engine (Swing & Positional), Historical Rank Trajectories & Sector Aggregation.
"""

import logging
from typing import Any, Dict, List, Tuple
import numpy as np
import pandas as pd

from scoring.lifecycle import classify_lifecycle, derive_trend_status
from scoring.momentum_modules import compute_snapshot_features
from scoring.profiles import POSITIONAL_PROFILE, PROFILES, SWING_PROFILE, classify_momentum_score

logger = logging.getLogger(__name__)


def _pick_historical_checkpoints(trade_dates: List[str], max_points: int = 12) -> List[str]:
    if len(trade_dates) <= max_points:
        return trade_dates
    idxs = np.linspace(0, len(trade_dates) - 1, max_points, dtype=int)
    return [trade_dates[i] for i in sorted(set(idxs.tolist()))]


def run_dual_profile_scoring(
    stocks_df: pd.DataFrame,
    indices_df: pd.DataFrame,
    universe_df: pd.DataFrame,
) -> Dict[str, Any]:
    """
    Executes Swing and Positional ranking pipelines across the latest EOD date
    plus lagged prior EOD dates and historical trajectory checkpoints.
    """
    trade_dates = sorted(stocks_df["trade_date"].unique().tolist())
    if not trade_dates:
        raise RuntimeError("No historical EOD stock dates available for scoring.")

    latest_date = trade_dates[-1]
    results: Dict[str, Any] = {
        "latest_date": latest_date,
        "trade_dates": trade_dates,
        "profiles": {},
        "history_trajectories": {"swing": {}, "positional": {}},
    }

    # Build 12 historical checkpoints across recent ~6 months for Stock Deep Dive rank history
    recent_dates = trade_dates[-min(len(trade_dates), 130):]
    checkpoints = _pick_historical_checkpoints(recent_dates, max_points=12)

    for prof_name, prof_cfg in PROFILES.items():
        curr_df = compute_snapshot_features(stocks_df, indices_df, universe_df, latest_date, prof_cfg)

        lag_idx = max(0, len(trade_dates) - 1 - prof_cfg.comparison_lag_days)
        prev_date = trade_dates[lag_idx] if lag_idx < len(trade_dates) - 1 else None
        prev_lookup: Dict[str, Dict[str, Any]] = {}
        if prev_date:
            prev_df = compute_snapshot_features(stocks_df, indices_df, universe_df, prev_date, prof_cfg)
            prev_lookup = prev_df.set_index("symbol").to_dict("index")

        enriched_rows: List[Dict[str, Any]] = []
        for _, row_ser in curr_df.iterrows():
            row = row_ser.to_dict()
            sym = row["symbol"]
            prev = prev_lookup.get(sym)
            prev_rank = int(prev["rank"]) if prev else None
            rank_chg = (prev_rank - int(row["rank"])) if prev_rank is not None else None
            score_chg = round(float(row["momentumScore"]) - float(prev["momentumScore"]), 2) if prev else None
            rs_chg = (
                round(float(row["rsNifty"]) - float(prev["rsNifty"]), 2)
                if prev and pd.notna(row.get("rsNifty")) and pd.notna(prev.get("rsNifty"))
                else None
            )

            lifecycle = classify_lifecycle(row, rank_chg, score_chg)
            trend_status = derive_trend_status(row)
            classification = classify_momentum_score(float(row["momentumScore"]))

            row["previousRank"] = prev_rank
            row["rankChange"] = rank_chg
            row["scoreChange"] = score_chg
            row["rsChange"] = rs_chg
            row["prevClassification"] = classify_momentum_score(float(prev["momentumScore"])) if prev else None
            row["lifecycleStage"] = lifecycle
            row["trendStatus"] = trend_status
            row["classification"] = classification
            enriched_rows.append(row)

        results["profiles"][prof_name] = {
            "config": prof_cfg,
            "prev_date": prev_date,
            "df": pd.DataFrame(enriched_rows),
        }

        # Historical rank trajectories for checkpoints
        for cp_dt in checkpoints:
            cp_df = (
                curr_df[["symbol", "rank"]]
                if cp_dt == latest_date
                else compute_snapshot_features(stocks_df, indices_df, universe_df, cp_dt, prof_cfg)[["symbol", "rank"]]
            )
            for _, r in cp_df.iterrows():
                results["history_trajectories"][prof_name].setdefault(r["symbol"], []).append(
                    {"date": cp_dt, "rank": int(r["rank"])}
                )

    return results
