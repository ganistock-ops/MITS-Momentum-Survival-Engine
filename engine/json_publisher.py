"""
MITS 360° - Momentum Survival Engine
Production JSON Publisher for data/published/ feeds and stock_details/.
"""

import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional
import numpy as np
import pandas as pd

from ingestion.config import (
    CALCULATION_VERSION,
    DATA_SOURCE_LABEL,
    PUBLISHED_DIR,
    STOCK_DETAILS_DIR,
)
from scoring.price_structure_context import (
    compute_nifty500_regime_context,
    compute_price_structure_context,
)
from scoring.profiles import MODULE_WEIGHTS
from scoring.darvas_box import (
    DARVAS_BOTTOM_CONFIRM_SESSIONS,
    DARVAS_MAX_BOX_DURATION,
    DARVAS_MAX_BOX_HEIGHT_PCT,
    DARVAS_MIN_BOX_HEIGHT_PCT,
    DARVAS_SEED_HIGH_LOOKBACK,
    DARVAS_TOP_CONFIRM_SESSIONS,
    DARVAS_VOL_CONFIRM_MULT,
    compute_darvas_box_snapshot,
)
from scoring.squeeze_momentum import (
    BB_LENGTH,
    BB_STD_MULT,
    compute_squeeze_momentum_snapshot,
)
from scoring.trend_survival_chart import (
    _compute_daily_nifty500_maps,
    compute_trend_survival_chart_data,
)
from scoring.vcp_momentum import (
    VCP_BREAKOUT_VOL_CONFIRM_MULT,
    VCP_DRYUP_MAX_RATIO,
    VCP_MAX_FINAL_DEPTH_PCT,
    VCP_MIN_HISTORY,
    VCP_NEAR_PIVOT_PCT,
    VCP_PIVOT_K,
    VCP_POST_BREAKOUT_STOP_PCT,
    compute_vcp_momentum_snapshot,
)


def sanitize_json(obj: Any) -> Any:
    """Recursively converts numpy/pandas scalars and NaN/Inf to pure JSON-safe Python values."""
    if isinstance(obj, dict):
        return {str(k): sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize_json(v) for v in obj]
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, (np.floating, float)):
        val = float(obj)
        return None if (math.isnan(val) or math.isinf(val)) else val
    if isinstance(obj, (np.bool_, bool)):
        return bool(obj)
    if obj is pd.NA or obj is None:
        return None
    return obj


def _write_json(path: Path, payload: Dict[str, Any], compact: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    clean = sanitize_json(payload)
    with open(path, "w", encoding="utf-8") as f:
        if compact:
            json.dump(clean, f, separators=(",", ":"), allow_nan=False)
        else:
            json.dump(clean, f, indent=2, allow_nan=False)


def _r_dict(row: Dict[str, Any]) -> Dict[str, Optional[float]]:
    def rnd(v: Any) -> Optional[float]:
        if v is None or (isinstance(v, float) and math.isnan(v)):
            return None
        return round(float(v), 2)

    return {
        "1M": rnd(row.get("r1m")),
        "3M": rnd(row.get("r3m")),
        "6M": rnd(row.get("r6m")),
        "9M": rnd(row.get("r9m")),
        "12M": rnd(row.get("r12m")),
    }


def compute_wilder_rsi14(closes: np.ndarray, period: int = 14) -> Optional[float]:
    """
    Computes Wilder's smoothed 14-period Daily EOD RSI from chronological completed closing prices.
    Requires at least `period + 1` valid positive closing prices; otherwise returns None.
    """
    if closes is None or len(closes) == 0:
        return None
    arr = np.asarray(closes, dtype=float)
    valid = arr[np.isfinite(arr) & (arr > 0.0)]
    if len(valid) < period + 1:
        return None

    deltas = np.diff(valid)
    gains = np.where(deltas > 0.0, deltas, 0.0)
    losses = np.where(deltas < 0.0, -deltas, 0.0)

    avg_gain = float(np.mean(gains[:period]))
    avg_loss = float(np.mean(losses[:period]))

    for i in range(period, len(gains)):
        avg_gain = (avg_gain * (period - 1) + float(gains[i])) / period
        avg_loss = (avg_loss * (period - 1) + float(losses[i])) / period

    if avg_gain == 0.0 and avg_loss == 0.0:
        return 50.0
    if avg_loss == 0.0:
        return 100.0
    if avg_gain == 0.0:
        return 0.0

    rs = avg_gain / avg_loss
    rsi = 100.0 - (100.0 / (1.0 + rs))
    rsi = max(0.0, min(100.0, float(rsi)))
    return round(rsi, 2)


def compute_wilder_rsi14_map(
    stocks_df: Optional[pd.DataFrame],
    as_of_date: str,
    period: int = 14,
) -> Dict[str, Optional[float]]:
    """Computes latest completed EOD Wilder RSI14 per symbol strictly using trade_date <= as_of_date."""
    if stocks_df is None or stocks_df.empty or "close" not in stocks_df.columns:
        return {}
    sub = stocks_df[stocks_df["trade_date"].astype(str) <= str(as_of_date)].copy()
    if sub.empty:
        return {}
    sub = sub.sort_values(["symbol", "trade_date"]).drop_duplicates(subset=["symbol", "trade_date"], keep="last")
    rsi_map: Dict[str, Optional[float]] = {}
    for sym, grp in sub.groupby("symbol", sort=False):
        rsi_map[str(sym)] = compute_wilder_rsi14(grp["close"].to_numpy(dtype=float), period=period)
    return rsi_map


def _to_ranking_record(row: Dict[str, Any], rsi14: Optional[float] = None) -> Dict[str, Any]:
    rs = row.get("rsNifty")
    rsi_val = round(float(rsi14), 2) if rsi14 is not None and not pd.isna(rsi14) else None
    return {
        "symbol": row["symbol"],
        "companyName": row["companyName"],
        "sector": row["sector"],
        "cmp": round(float(row["cmp"]), 2),
        "rank": int(row["rank"]),
        "previousRank": int(row["previousRank"]) if row.get("previousRank") is not None else None,
        "rankChange": int(row["rankChange"]) if row.get("rankChange") is not None else None,
        "momentumScore": round(float(row["momentumScore"]), 1),
        "scoreChange": round(float(row["scoreChange"]), 1) if row.get("scoreChange") is not None else None,
        "classification": row["classification"],
        "eligibilityStatus": row["eligibilityStatus"],
        "eligibilityReason": row["eligibilityReason"],
        "lifecycleStage": row["lifecycleStage"],
        "trendStatus": row["trendStatus"],
        "relativeStrength": round(float(rs), 1) if rs is not None and not pd.isna(rs) else 100.0,
        "returns": _r_dict(row),
        "rsi14": rsi_val,
    }


def _build_profile_overview(df: pd.DataFrame, cfg: Any) -> Dict[str, Any]:
    total = int(len(df))
    elite = int((df["classification"] == "Elite Momentum").sum())
    strong = int((df["classification"] == "Strong Momentum").sum())
    emerging = int((df["classification"] == "Emerging Momentum").sum())
    watch = int((df["classification"] == "Weakening / Watch").sum())
    weak = int((df["classification"] == "Weak Momentum").sum())

    above50 = float((df["cmp"] > df["dma50"]).where(df["dma50"].notna()).mean() * 100.0) if df["dma50"].notna().any() else 0.0
    above200 = float((df["cmp"] > df["dma200"]).where(df["dma200"].notna()).mean() * 100.0) if df["dma200"].notna().any() else 0.0
    median_score = float(df["momentumScore"].median()) if total else 0.0
    health = round(min(100.0, max(0.0, 0.50 * median_score + 0.30 * above50 + 0.20 * above200)), 1)

    if health >= 70:
        health_label = "Broad Institutional Uptrend"
    elif health >= 58:
        health_label = "Constructive Breadth"
    elif health >= 45:
        health_label = "Selective Leadership"
    else:
        health_label = "Defensive / Narrow Breadth"

    top100 = df.head(100)
    adv100 = int((top100["r1m"].fillna(0) > 0).sum())
    dec100 = int(len(top100) - adv100)
    new_top50 = int(((df["rank"] <= 50) & (df["previousRank"].fillna(999) > 50)).sum())

    dist = [
        {"band": "85–100", "label": "Elite Momentum", "count": elite, "pct": round(elite / max(1, total) * 100, 1), "tone": "elite"},
        {"band": "75–84", "label": "Strong Momentum", "count": strong, "pct": round(strong / max(1, total) * 100, 1), "tone": "strong"},
        {"band": "65–74", "label": "Emerging Momentum", "count": emerging, "pct": round(emerging / max(1, total) * 100, 1), "tone": "emerging"},
        {"band": "50–64", "label": "Weakening / Watch", "count": watch, "pct": round(watch / max(1, total) * 100, 1), "tone": "watch"},
        {"band": "< 50", "label": "Weak Momentum", "count": weak, "pct": round(weak / max(1, total) * 100, 1), "tone": "weak"},
    ]

    stage_descs = {
        "EMERGING": "Early leadership ignition above short-term trend averages.",
        "ACCELERATING": "Rapid rank ascent backed by positive relative strength.",
        "SUSTAINING": "Established leaders maintaining trend & drawdown resilience.",
        "EXHAUSTION": "Momentum stall, rank fatigue, or narrowing participation.",
        "BREAKDOWN": "Structural loss of 50 DMA / deteriorating relative strength.",
    }
    lc_counts = df["lifecycleStage"].value_counts().to_dict()
    lc_dist = [
        {
            "stage": st,
            "count": int(lc_counts.get(st, 0)),
            "pct": round(int(lc_counts.get(st, 0)) / max(1, total) * 100, 1),
            "description": stage_descs[st],
        }
        for st in ["EMERGING", "ACCELERATING", "SUSTAINING", "EXHAUSTION", "BREAKDOWN"]
    ]

    return {
        "profileName": cfg.label,
        "horizon": cfg.horizon,
        "rebalanceCadence": cfg.rebalance_cadence,
        "emphasis": cfg.emphasis_summary,
        "kpis": {
            "totalStocksTracked": total,
            "eliteMomentumStocks": elite,
            "strongMomentumStocks": strong,
            "emergingMomentumStocks": emerging,
            "weakeningStocks": watch,
            "weakStocks": weak,
            "marketMomentumHealth": health,
            "healthLabel": health_label,
        },
        "scoreDistribution": dist,
        "lifecycleDistribution": lc_dist,
        "eodSummary": {
            "advancesInTop100": adv100,
            "declinesInTop100": dec100,
            "pctAbove50Dma": round(above50, 1),
            "pctAbove200Dma": round(above200, 1),
            "medianUniverseScore": round(median_score, 1),
            "newEntrantsTop50": new_top50,
        },
    }


def publish_all_json(
    scoring_results: Dict[str, Any],
    stocks_df: pd.DataFrame,
    indices_df: pd.DataFrame,
    published_dir: Path = PUBLISHED_DIR,
    missing_symbols: Optional[List[str]] = None,
    include_price_structure: bool = True,
    include_chart_data: bool = True,
) -> Dict[str, Any]:
    """Writes all 8 top-level JSON artifacts + per-stock detail JSONs for eligible NIFTY 500 stocks."""
    latest_date = scoring_results["latest_date"]
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    sw_bundle = scoring_results["profiles"]["swing"]
    po_bundle = scoring_results["profiles"]["positional"]
    sw_df = sw_bundle["df"]
    po_df = po_bundle["df"]

    base_meta = {
        "eodDate": latest_date,
        "lastUpdatedUtc": now_iso,
        "dataStatus": "VALID_EOD",
        "dataSource": DATA_SOURCE_LABEL,
        "universe": "NIFTY 500 (NSE EQ Series Only)",
        "totalUniqueSymbols": int(len(sw_df)),
        "calculationVersion": CALCULATION_VERSION,
        "isDemoData": False,
    }

    # 1. market_overview.json
    overview_payload = {
        "meta": base_meta,
        "profiles": {
            "swing": _build_profile_overview(sw_df, sw_bundle["config"]),
            "positional": _build_profile_overview(po_df, po_bundle["config"]),
        },
    }
    _write_json(published_dir / "market_overview.json", overview_payload)

    # 2. swing_rankings.json & 3. positional_rankings.json
    rsi14_map = compute_wilder_rsi14_map(stocks_df, latest_date, period=14)
    sw_records = [_to_ranking_record(r, rsi14=rsi14_map.get(str(r["symbol"]))) for _, r in sw_df.iterrows()]
    po_records = [_to_ranking_record(r, rsi14=rsi14_map.get(str(r["symbol"]))) for _, r in po_df.iterrows()]
    _write_json(
        published_dir / "swing_rankings.json",
        {"meta": {**base_meta, "previousRefDate": sw_bundle["prev_date"]}, "profile": "swing", "records": sw_records},
    )
    _write_json(
        published_dir / "positional_rankings.json",
        {"meta": {**base_meta, "previousRefDate": po_bundle["prev_date"]}, "profile": "positional", "records": po_records},
    )

    # 4. momentum_leaders.json (combined average score ranking across Eligible leaders)
    sw_map = sw_df.set_index("symbol", drop=False).to_dict("index")
    po_map = po_df.set_index("symbol", drop=False).to_dict("index")
    combined_rows = []
    for sym in sw_map:
        s_row = sw_map[sym]
        p_row = po_map.get(sym, s_row)
        avg_score = round((float(s_row["momentumScore"]) + float(p_row["momentumScore"])) / 2.0, 1)
        rec = _to_ranking_record(s_row, rsi14=rsi14_map.get(str(sym)))
        rec["momentumScore"] = avg_score
        combined_rows.append(rec)
    combined_rows.sort(key=lambda x: (-x["momentumScore"], x["rank"]))
    for i, r in enumerate(combined_rows, 1):
        r["rank"] = i
    _write_json(
        published_dir / "momentum_leaders.json",
        {"meta": base_meta, "profile": "combined", "records": combined_rows},
    )

    # 4b. squeeze_momentum.json (Independent Bollinger Bands 20, 1.0 EOD breakout scanner)
    squeeze_snap = compute_squeeze_momentum_snapshot(
        stocks_df=stocks_df,
        meta_df=sw_df,
        as_of_date=latest_date,
        rsi14_map=rsi14_map,
        length=BB_LENGTH,
        std_mult=BB_STD_MULT,
    )
    _write_json(
        published_dir / "squeeze_momentum.json",
        {
            "meta": base_meta,
            "indicator": {
                "name": "Bollinger Bands Upper Breakout",
                "basis": "SMA",
                "length": BB_LENGTH,
                "stdDevMult": BB_STD_MULT,
                "stdDevMethod": "population_ddof_0",
                "condition": "close > upperBand",
            },
            "summary": squeeze_snap["summary"],
            "availableSectors": squeeze_snap["availableSectors"],
            "sectorBreakdown": squeeze_snap["sectorBreakdown"],
            "records": squeeze_snap["records"],
        },
    )

    # 4c. darvas_box.json (Independent causal Darvas Box EOD scanner)
    darvas_snap = compute_darvas_box_snapshot(
        stocks_df=stocks_df,
        meta_df=sw_df,
        as_of_date=latest_date,
    )
    _write_json(
        published_dir / "darvas_box.json",
        {
            "meta": base_meta,
            "methodology": {
                "name": "MITS Darvas Box EOD Scanner",
                "seedHighLookback": DARVAS_SEED_HIGH_LOOKBACK,
                "topConfirmSessions": DARVAS_TOP_CONFIRM_SESSIONS,
                "bottomConfirmSessions": DARVAS_BOTTOM_CONFIRM_SESSIONS,
                "minBoxHeightPct": DARVAS_MIN_BOX_HEIGHT_PCT,
                "maxBoxHeightPct": DARVAS_MAX_BOX_HEIGHT_PCT,
                "maxBoxDuration": DARVAS_MAX_BOX_DURATION,
                "volumeConfirmMult": DARVAS_VOL_CONFIRM_MULT,
                "volumeConfirmMandatoryForBreakout": False,
                "breakoutCondition": "completed EOD close > confirmed Box Top",
            },
            "summary": darvas_snap["summary"],
            "availableSectors": darvas_snap["availableSectors"],
            "records": darvas_snap["records"],
        },
    )

    # 4d. vcp_momentum.json (Independent causal Mark Minervini VCP EOD scanner)
    vcp_snap = compute_vcp_momentum_snapshot(
        stocks_df=stocks_df,
        meta_df=sw_df,
        as_of_date=latest_date,
        rsi14_map=rsi14_map,
    )
    _write_json(
        published_dir / "vcp_momentum.json",
        {
            "meta": base_meta,
            "methodology": {
                "name": "MITS VCP Momentum Scanner",
                "minCleanSessions": VCP_MIN_HISTORY,
                "causalPivotK": VCP_PIVOT_K,
                "maxFinalContractionDepthPct": VCP_MAX_FINAL_DEPTH_PCT,
                "maxDryupRatio": VCP_DRYUP_MAX_RATIO,
                "nearPivotBandPct": VCP_NEAR_PIVOT_PCT,
                "breakoutVolumeConfirmMult": VCP_BREAKOUT_VOL_CONFIRM_MULT,
                "volumeConfirmMandatoryForBreakout": False,
                "breakoutCondition": "completed EOD close > confirmed VCP Pivot AND close > SMA50",
                "mitsPostBreakoutStopPct": VCP_POST_BREAKOUT_STOP_PCT,
                "postBreakoutInvalidationRule": (
                    "EOD Close < final contraction low OR EOD Close < 0.96 * Pivot "
                    "(4% pivot rule is an additional MITS risk-management rule, not an original Minervini VCP rule)"
                ),
            },
            "summary": vcp_snap["summary"],
            "availableSectors": vcp_snap["availableSectors"],
            "records": vcp_snap["records"],
        },
    )

    # 5. momentum_rising.json
    rising_records = []
    for prof_name, df_p in [("swing", sw_df), ("positional", po_df)]:
        sub = df_p[(df_p["rankChange"].fillna(0) >= 8) & (df_p["eligibilityStatus"] == "Eligible")].copy()
        sub = sub.sort_values(by=["rankChange", "scoreChange"], ascending=[False, False]).head(30)
        for _, row in sub.iterrows():
            entered = (
                row["classification"] in ("Elite Momentum", "Strong Momentum")
                and row.get("prevClassification") not in ("Elite Momentum", "Strong Momentum")
            )
            rising_records.append(
                {
                    "symbol": row["symbol"],
                    "companyName": row["companyName"],
                    "sector": row["sector"],
                    "profile": prof_name,
                    "currentRank": int(row["rank"]),
                    "previousRank": int(row["previousRank"]) if pd.notna(row["previousRank"]) else int(row["rank"]),
                    "rankImprovement": int(row["rankChange"]),
                    "momentumScore": round(float(row["momentumScore"]), 1),
                    "scoreChange": round(float(row["scoreChange"] or 0.0), 1),
                    "rsChange": round(float(row["rsChange"] or 0.0), 1),
                    "trendImprovement": row["trendStatus"],
                    "lifecycleStage": row["lifecycleStage"],
                    "classification": row["classification"],
                    "enteredStrongOrElite": bool(entered),
                }
            )
    _write_json(published_dir / "momentum_rising.json", {"meta": base_meta, "records": rising_records})

    # 6. momentum_weakening.json
    weakening_records = []
    for prof_name, df_p in [("swing", sw_df), ("positional", po_df)]:
        sub = df_p[
            (df_p["lifecycleStage"].isin(["EXHAUSTION", "BREAKDOWN"]))
            | (df_p["rankChange"].fillna(0) <= -15)
        ].copy()
        sub = sub.sort_values(by=["rankChange", "momentumScore"], ascending=[True, True]).head(30)
        for _, row in sub.iterrows():
            rk_chg = int(row["rankChange"]) if pd.notna(row["rankChange"]) else 0
            rs_chg = round(float(row["rsChange"] or 0.0), 1)
            st = row["lifecycleStage"]
            exh = "Severe" if (st == "BREAKDOWN" and float(row["momentumScore"]) < 45) else ("High" if st == "BREAKDOWN" else "Moderate")
            vol_det = (
                f"Up/Down Vol {row['upDownVolumeRatio']:.2f} (RelVol {row['relVolume']:.2f}x)"
                if pd.notna(row.get("upDownVolumeRatio")) and pd.notna(row.get("relVolume"))
                else "Volume observation limited"
            )
            alert = (
                f"BREAKDOWN ALERT: {row['trendStatus']}"
                if st == "BREAKDOWN"
                else f"Watch: {row['classification']} ({row['trendStatus']})"
            )
            weakening_records.append(
                {
                    "symbol": row["symbol"],
                    "companyName": row["companyName"],
                    "sector": row["sector"],
                    "profile": prof_name,
                    "currentRank": int(row["rank"]),
                    "previousRank": int(row["previousRank"]) if pd.notna(row["previousRank"]) else int(row["rank"]),
                    "rankDeterioration": rk_chg,
                    "momentumScore": round(float(row["momentumScore"]), 1),
                    "rsDecline": rs_chg,
                    "trendWeakening": row["trendStatus"],
                    "volumeDeterioration": vol_det,
                    "exhaustionSignal": exh,
                    "breakdownAlert": alert,
                    "lifecycleStage": st,
                }
            )
    _write_json(published_dir / "momentum_weakening.json", {"meta": base_meta, "records": weakening_records})

    # 7. momentum_survival.json
    bench_ser = indices_df[indices_df["index_symbol"] == "NIFTY 500"].sort_values("trade_date")["close"].astype(float)
    b_max_dd, b_dist_52w, b_vol_adj, b_rec_days = -12.0, -4.0, 1.0, 45
    if len(bench_ser) >= 60:
        b_win = bench_ser.iloc[-min(len(bench_ser), 252):]
        b_pk = b_win.cummax()
        b_dd = (b_win / b_pk - 1.0) * 100.0
        b_max_dd = round(float(b_dd.min()), 2)
        b_dist_52w = round(float((b_win.iloc[-1] / b_win.max() - 1.0) * 100.0), 2)
        b_rets = b_win.pct_change().dropna()
        if len(b_rets) >= 30 and b_rets.std() > 0:
            b_vol_adj = round(float((b_rets.mean() * 252) / (b_rets.std() * np.sqrt(252))), 2)
        t_pos = int(np.argmin(b_dd.values))
        post = b_win.iloc[t_pos:]
        rec_b = post[post >= b_pk.iloc[t_pos]]
        b_rec_days = int(post.index.get_loc(rec_b.index[0])) if not rec_b.empty else int(len(post) - 1)

    surv_records = []
    # Include top resilient + insufficient history examples cleanly from Positional profile
    po_surv_sorted = po_df.sort_values(
        by=["resilienceObservationStatus", "scoreSurvival", "momentumScore"],
        ascending=[False, False, False],
        na_position="last",
    )
    for _, row in po_surv_sorted.head(80).iterrows():
        is_obs = row["resilienceObservationStatus"] == "OBSERVED"
        surv_records.append(
            {
                "symbol": row["symbol"],
                "companyName": row["companyName"],
                "sector": row["sector"],
                "profile": "positional",
                "resilienceObservationStatus": row["resilienceObservationStatus"],
                "maxDrawdownPct": round(float(row["maxDrawdownPct"]), 1) if is_obs and pd.notna(row["maxDrawdownPct"]) else None,
                "downsideCapture": round(float(row["downsideCapture"]), 1) if is_obs and pd.notna(row["downsideCapture"]) else None,
                "recoveryDays": int(row["recoveryDays"]) if is_obs and pd.notna(row["recoveryDays"]) else None,
                "relativeDrawdownPct": round(float(row["relativeDrawdownPct"]), 1) if is_obs and pd.notna(row["relativeDrawdownPct"]) else None,
                "dist52WHighPct": round(float(row["dist52WHighPct"]), 1) if pd.notna(row["dist52WHighPct"]) else None,
                "volAdjPerf": round(float(row["volAdjPerf"]), 2) if is_obs and pd.notna(row["volAdjPerf"]) else None,
                "resilienceScore": round(float(row["scoreSurvival"]), 1) if is_obs and pd.notna(row["scoreSurvival"]) else None,
            }
        )

    _write_json(
        published_dir / "momentum_survival.json",
        {
            "meta": base_meta,
            "benchmark": {
                "name": "NIFTY 500",
                "maxDrawdownPct": b_max_dd,
                "downsideCapture": 100.0,
                "recoveryDays": b_rec_days,
                "dist52WHighPct": b_dist_52w,
                "volAdjReturn": b_vol_adj,
                "resilienceScore": 50.0,
            },
            "records": surv_records,
        },
    )

    # 8. sector_momentum.json
    total_leaders = max(1, int((po_df["classification"].isin(["Elite Momentum", "Strong Momentum"])).sum()))
    sec_rows = []
    for sector_name, grp in po_df.groupby("sector"):
        strong_cnt = int((grp["classification"].isin(["Elite Momentum", "Strong Momentum"])).sum())
        weak_cnt = int((grp["classification"].isin(["Weakening / Watch", "Weak Momentum"])).sum())
        avg_score = round(float(grp["momentumScore"].mean()), 1)
        avg_rs = round(float(grp["rsNifty"].dropna().mean()), 1) if grp["rsNifty"].notna().any() else 100.0
        avg_1m = round(float(grp["r1m"].dropna().mean()), 1) if grp["r1m"].notna().any() else 0.0
        avg_3m = round(float(grp["r3m"].dropna().mean()), 1) if grp["r3m"].notna().any() else 0.0
        avg_6m = round(float(grp["r6m"].dropna().mean()), 1) if grp["r6m"].notna().any() else 0.0

        if avg_score >= 72:
            s_trend = "Strong Uptrend"
        elif avg_score >= 62:
            s_trend = "Accelerating"
        elif avg_score >= 52:
            s_trend = "Consolidating"
        else:
            s_trend = "Weakening"

        sec_rows.append(
            {
                "sector": sector_name,
                "sectorMomentumScore": avg_score,
                "sectorRelativeStrength": avg_rs,
                "sectorTrend": s_trend,
                "strongStocksCount": strong_cnt,
                "weakeningStocksCount": weak_cnt,
                "totalTracked": int(len(grp)),
                "leadersContributionPct": round(strong_cnt / total_leaders * 100.0, 1),
                "avg1MReturn": avg_1m,
                "avg3MReturn": avg_3m,
                "avg6MReturn": avg_6m,
            }
        )
    sec_rows.sort(key=lambda x: (-x["sectorMomentumScore"], -x["strongStocksCount"]))
    for rank_i, sr in enumerate(sec_rows, 1):
        sr["sectorRank"] = rank_i
    _write_json(published_dir / "sector_momentum.json", {"meta": base_meta, "sectors": sec_rows})

    sec_lookup = {s["sector"]: s for s in sec_rows}

    # 9. stock_details/<SYMBOL>.json for EVERY Eligible NIFTY 500 stock (and Watch/Tracked stocks with valid history)
    details_dir = published_dir / "stock_details"
    details_dir.mkdir(parents=True, exist_ok=True)

    # Pre-index stocks & indices for fast RS series generation
    idx_close_by_sym: Dict[str, pd.Series] = {}
    for idx_sym, grp in indices_df.groupby("index_symbol"):
        g = grp.sort_values("trade_date").drop_duplicates("trade_date")
        idx_close_by_sym[idx_sym] = pd.Series(g["close"].astype(float).values, index=g["trade_date"].values)
    nifty500_ser = idx_close_by_sym.get("NIFTY 500", pd.Series(dtype=float))

    stock_groups = {sym: grp.sort_values("trade_date") for sym, grp in stocks_df.groupby("symbol")}
    hist_sw = scoring_results["history_trajectories"]["swing"]
    hist_po = scoring_results["history_trajectories"]["positional"]
    market_regime_ctx = compute_nifty500_regime_context(indices_df, as_of_date=latest_date) if include_price_structure else None
    nifty500_chart_maps = _compute_daily_nifty500_maps(indices_df, as_of_date=latest_date) if include_chart_data else None

    generated_details = 0
    for sym, s_row in sw_map.items():
        # Generate detail JSON for every eligible NIFTY 500 stock (and all tracked NIFTY 500 stocks with >=20 obs)
        if s_row["eligibilityStatus"] != "Eligible" and s_row["tradingDaysCount"] < 20:
            continue
        p_row = po_map.get(sym, s_row)
        grp = stock_groups.get(sym)
        if grp is None or grp.empty:
            continue

        # 12-point Relative Strength series anchored to first of last ~126 sessions = 100
        s_ser = pd.Series(grp["close"].astype(float).values, index=grp["trade_date"].values)
        sec_idx_ser = idx_close_by_sym.get(s_row["sectorIndexSymbol"], nifty500_ser)
        common_dates = sorted(s_ser.index.intersection(nifty500_ser.index).tolist())
        recent_common = common_dates[-min(len(common_dates), 126):]
        if len(recent_common) >= 2:
            pick_idx = np.linspace(0, len(recent_common) - 1, min(12, len(recent_common)), dtype=int)
            rs_dates = [recent_common[i] for i in sorted(set(pick_idx.tolist()))]
            base_s_b = float(s_ser.loc[rs_dates[0]] / nifty500_ser.loc[rs_dates[0]])
            stock_rs_series = [round(float((s_ser.loc[d] / nifty500_ser.loc[d]) / base_s_b * 100.0), 1) for d in rs_dates]
            if not sec_idx_ser.empty and rs_dates[0] in sec_idx_ser.index:
                base_sec_b = float(sec_idx_ser.loc[rs_dates[0]] / nifty500_ser.loc[rs_dates[0]])
                sec_rs_series = [
                    round(float((sec_idx_ser.loc[d] / nifty500_ser.loc[d]) / base_sec_b * 100.0), 1)
                    if d in sec_idx_ser.index
                    else 100.0
                    for d in rs_dates
                ]
            else:
                sec_rs_series = [100.0 for _ in rs_dates]
            bench_rs_series = [100.0 for _ in rs_dates]
        else:
            rs_dates = [latest_date]
            stock_rs_series, sec_rs_series, bench_rs_series = [100.0], [100.0], [100.0]

        def dist_pct(ma_val: Any) -> Optional[float]:
            if ma_val is None or pd.isna(ma_val) or float(ma_val) <= 0:
                return None
            return round((float(s_row["cmp"]) / float(ma_val) - 1.0) * 100.0, 2)

        sec_info = sec_lookup.get(s_row["sector"], {"sectorRank": 1, "sectorMomentumScore": 50.0, "sectorTrend": "Neutral"})
        is_obs = p_row["resilienceObservationStatus"] == "OBSERVED"

        detail_payload = {
            "meta": base_meta,
            "symbol": sym,
            "companyName": s_row["companyName"],
            "sector": s_row["sector"],
            "cmp": round(float(s_row["cmp"]), 2),
            "universeTag": "NIFTY 500 (EQ)",
            "profiles": {
                "swing": _to_ranking_record(s_row),
                "positional": _to_ranking_record(p_row),
            },
            "scoreBreakdown": {
                "multiTimeframeMomentum": {
                    "weight": int(MODULE_WEIGHTS["multi_timeframe"] * 100),
                    "score": round(float(p_row["scoreMtm"]), 1) if pd.notna(p_row["scoreMtm"]) else None,
                    "subMetrics": _r_dict(p_row),
                },
                "relativeStrength": {
                    "weight": int(MODULE_WEIGHTS["relative_strength"] * 100),
                    "score": round(float(p_row["scoreRs"]), 1) if pd.notna(p_row["scoreRs"]) else None,
                    "subMetrics": {
                        "rsNifty500": p_row["rsNifty"],
                        "rsSector": p_row["rsSector"],
                    },
                },
                "trendPersistence": {
                    "weight": int(MODULE_WEIGHTS["trend_persistence"] * 100),
                    "score": round(float(p_row["scoreTrend"]), 1) if pd.notna(p_row["scoreTrend"]) else None,
                    "subMetrics": {
                        "daysAbove50DmaPct": p_row["daysAbove50DmaPct"],
                        "hhHlConfirmed": bool(p_row["hhHlFlag"]),
                    },
                },
                "survivalResilience": {
                    "weight": int(MODULE_WEIGHTS["survival_resilience"] * 100),
                    "score": round(float(p_row["scoreSurvival"]), 1) if is_obs and pd.notna(p_row["scoreSurvival"]) else None,
                    "subMetrics": {"observationStatus": p_row["resilienceObservationStatus"]},
                },
                "volumeConfirmation": {
                    "weight": int(MODULE_WEIGHTS["volume_confirmation"] * 100),
                    "score": round(float(p_row["scoreVolume"]), 1) if pd.notna(p_row["scoreVolume"]) else None,
                    "subMetrics": {
                        "relVolume20D": p_row["relVolume"],
                        "upDownVolumeRatio": p_row["upDownVolumeRatio"],
                        "deliveryPct": p_row["deliveryPct"],
                    },
                },
                "riskStability": {
                    "weight": int(MODULE_WEIGHTS["risk_stability"] * 100),
                    "score": round(float(p_row["scoreRisk"]), 1) if pd.notna(p_row["scoreRisk"]) else None,
                    "subMetrics": {
                        "atrPct": p_row["atrPct"],
                        "histVolPct": p_row["histVolPct"],
                        "avgDailyTurnoverCr": p_row["avgDailyTurnoverCr"],
                    },
                },
            },
            "movingAverages": {
                "ema20": p_row["ema20"],
                "dma50": p_row["dma50"],
                "dma100": p_row["dma100"],
                "dma200": p_row["dma200"],
                "distFrom20EmaPct": dist_pct(p_row["ema20"]),
                "distFrom50DmaPct": dist_pct(p_row["dma50"]),
                "distFrom100DmaPct": dist_pct(p_row["dma100"]),
                "distFrom200DmaPct": dist_pct(p_row["dma200"]),
                "daysAbove50DmaPct": p_row["daysAbove50DmaPct"],
                "higherHighHigherLow": bool(p_row["hhHlFlag"]),
            },
            "volumeAnalysis": {
                "relativeVolume": p_row["relVolume"],
                "avg20DVolumeLakhs": p_row["avg20DVolumeLakhs"],
                "volumeExpansionPct": p_row["volumeExpansionPct"],
                "upDownVolumeRatio": p_row["upDownVolumeRatio"],
                "priceVolumeConfirmation": (
                    "Confirmed Accumulation"
                    if (p_row.get("upDownVolumeRatio") or 0) >= 1.15
                    else ("Distribution Pressure" if (p_row.get("upDownVolumeRatio") or 1.0) < 0.85 else "Neutral Volume")
                ),
                "deliveryVolumePct": p_row["deliveryPct"],
            },
            "survivalMetrics": {
                "observationStatus": p_row["resilienceObservationStatus"],
                "maxDrawdownPct": p_row["maxDrawdownPct"] if is_obs else None,
                "downsideCapture": p_row["downsideCapture"] if is_obs else None,
                "recoveryDays": p_row["recoveryDays"] if is_obs else None,
                "relativeDrawdownPct": p_row["relativeDrawdownPct"] if is_obs else None,
                "dist52WHighPct": p_row["dist52WHighPct"],
                "volAdjPerf": p_row["volAdjPerf"] if is_obs else None,
                "resilienceScore": round(float(p_row["scoreSurvival"]), 1) if is_obs and pd.notna(p_row["scoreSurvival"]) else None,
            },
            "riskMetrics": {
                "atrPct": p_row["atrPct"],
                "historicalVolPct": p_row["histVolPct"],
                "maxDrawdownPct": p_row["maxDrawdownPct"],
                "abnormalGapsCount": p_row["abnormalGapsCount"],
                "avgDailyTurnoverCr": p_row["avgDailyTurnoverCr"],
                "turnoverConsistency": (
                    "Institutional Grade"
                    if (p_row.get("turnoverCv") is not None and p_row["turnoverCv"] < 0.6)
                    else "Moderate Variance"
                ),
            },
            "relativeStrengthSeries": {
                "dates": rs_dates,
                "stockVsNifty500": stock_rs_series,
                "sectorVsNifty500": sec_rs_series,
                "nifty500Baseline": bench_rs_series,
            },
            "rankHistory": hist_po.get(sym) or hist_sw.get(sym) or [{"date": latest_date, "rank": int(p_row["rank"])}],
            "sectorComparison": {
                "sectorName": s_row["sector"],
                "sectorRank": sec_info["sectorRank"],
                "sectorScore": sec_info["sectorMomentumScore"],
                "sectorTrend": sec_info["sectorTrend"],
                "stockVsSectorDelta": round(float(p_row["momentumScore"]) - float(sec_info["sectorMomentumScore"]), 1),
            },
        }
        if include_price_structure and market_regime_ctx is not None:
            detail_payload["priceStructureContext"] = compute_price_structure_context(
                grp,
                market_regime=market_regime_ctx,
                as_of_date=latest_date,
            )
        if include_chart_data:
            chart_payload = compute_trend_survival_chart_data(
                grp,
                indices_df=indices_df,
                as_of_date=latest_date,
                nifty500_maps=nifty500_chart_maps,
            )
            if chart_payload is not None:
                detail_payload["trendSurvivalChart"] = chart_payload
        _write_json(details_dir / f"{sym}.json", detail_payload, compact=True)
        generated_details += 1

    eligible_swing = int((sw_df["eligibilityStatus"] == "Eligible").sum())
    eligible_pos = int((po_df["eligibilityStatus"] == "Eligible").sum())
    miss_list = list(missing_symbols or [])
    cache_token = f"{latest_date}_{int(datetime.now(timezone.utc).timestamp())}"

    manifest_payload = {
        "meta": base_meta,
        "eodDate": latest_date,
        "lastUpdatedUtc": now_iso,
        "calculationVersion": CALCULATION_VERSION,
        "dataSource": DATA_SOURCE_LABEL,
        "dataStatus": "VALID_EOD",
        "publicationStatus": "PUBLISHED",
        "cacheBustToken": cache_token,
        "isDemoData": False,
        "totalStocksProcessed": int(len(sw_df)),
        "eligibleSwing": eligible_swing,
        "eligiblePositional": eligible_pos,
        "stockDetailsGenerated": generated_details,
        "sectorsCount": len(sec_rows),
        "missingSymbolsCount": len(miss_list),
        "missingSymbols": miss_list[:50],
        "endpoints": [
            "manifest.json",
            "market_overview.json",
            "momentum_leaders.json",
            "swing_rankings.json",
            "positional_rankings.json",
            "momentum_rising.json",
            "momentum_survival.json",
            "sector_momentum.json",
            "momentum_weakening.json",
            "squeeze_momentum.json",
            "darvas_box.json",
            "vcp_momentum.json",
        ],
    }
    _write_json(published_dir / "manifest.json", manifest_payload)

    return {
        "eodDate": latest_date,
        "cacheBustToken": cache_token,
        "totalStocksProcessed": int(len(sw_df)),
        "eligibleSwing": eligible_swing,
        "eligiblePositional": eligible_pos,
        "stockDetailsGenerated": generated_details,
        "sectorsCount": len(sec_rows),
        "squeezeQualifyingCount": squeeze_snap["summary"]["qualifyingCount"],
        "darvasBreakoutConfirmedCount": darvas_snap["summary"]["breakoutConfirmedCount"],
        "vcpBreakoutConfirmedCount": vcp_snap["summary"]["breakoutConfirmedCount"],
        "missingSymbolsCount": len(miss_list),
    }
