"""
MITS 360° - Backtest Engine Orchestrator & Isolated Artifact Storage (data/backtests/).
Generates reproducible backtest results without altering production EOD feeds.
"""

from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
from typing import Any, Dict, List, Optional, Tuple

import pandas as pd

from backtesting.data_validator import validate_historical_data
from backtesting.metrics import compute_performance_metrics
from backtesting.portfolio_engine import BacktestConfig, run_simulation, select_rebalance_signal_dates
from engine.json_publisher import sanitize_json
from ingestion.config import BASE_DIR
from ingestion.historical_store import HistoricalStore
from ingestion.nse_universe import Nifty500Universe
from scoring.momentum_modules import compute_snapshot_features
from scoring.profiles import POSITIONAL_PROFILE, SWING_PROFILE

BACKTESTS_DIR = BASE_DIR / "data" / "backtests"
STATIC_BACKTESTS_DIR = BASE_DIR / "assets" / "backtests"
ENGINE_VERSION = "V2.0-BACKTEST-PHASE2"


def config_signature(cfg: BacktestConfig) -> str:
    raw = "|".join(
        [
            str(cfg.strategy),
            str(cfg.profile).lower(),
            str(cfg.portfolio_size),
            str(cfg.rebalance),
            str(cfg.benchmark),
            f"{float(cfg.cost_bps):.2f}",
            str(cfg.start_date or "AUTO"),
            str(cfg.end_date or "AUTO"),
        ]
    )
    h = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:10]
    prof = "pos" if str(cfg.profile).lower() == "positional" else "sw"
    reb = "m" if "monthly" in str(cfg.rebalance).lower() else "w"
    return f"bt_{prof}_{reb}_{h}"


def execute_backtest(
    config: Optional[BacktestConfig] = None,
    output_dir: Optional[Path] = BACKTESTS_DIR,
    save_artifact: bool = True,
    pit_cache: Optional[Dict[Tuple[str, str], pd.DataFrame]] = None,
    preloaded_data: Optional[Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]] = None,
) -> Dict[str, Any]:
    cfg = config or BacktestConfig()
    if preloaded_data is not None:
        stocks_df, indices_df, universe_df = preloaded_data
    else:
        store = HistoricalStore()
        stocks_df = store.load_stocks()
        indices_df = store.load_indices()
        universe_df = Nifty500Universe().load_universe()

    val = validate_historical_data(
        stocks_df=stocks_df,
        indices_df=indices_df,
        universe_df=universe_df,
        benchmark_name=cfg.benchmark,
        requested_start_date=cfg.start_date,
        requested_end_date=cfg.end_date,
    )
    if not val.get("isSufficient"):
        return sanitize_json(
            {
                "status": val.get("status", "FAILED"),
                "engineVersion": ENGINE_VERSION,
                "executedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "error": val.get("error", "Historical data validation failed."),
                "dataQuality": val,
            }
        )

    sim_res = run_simulation(
        config=cfg,
        stocks_df=stocks_df,
        indices_df=indices_df,
        universe_df=universe_df,
        validation_report=val,
        pit_cache=pit_cache,
    )
    metrics = compute_performance_metrics(
        sim_result=sim_res,
        initial_capital=cfg.initial_capital,
        risk_free_rate_annual=cfg.risk_free_rate_annual,
    )

    sig_id = config_signature(cfg)
    payload = sanitize_json(
        {
            "status": "COMPLETED",
            "runId": sig_id,
            "engineVersion": ENGINE_VERSION,
            "executedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "config": {
                "strategy": cfg.strategy,
                "profile": cfg.profile,
                "portfolioSize": cfg.portfolio_size,
                "rebalance": cfg.rebalance,
                "benchmark": cfg.benchmark,
                "costBps": float(cfg.cost_bps),
                "requestedStartDate": cfg.start_date,
                "requestedEndDate": cfg.end_date,
                "effectiveStartDate": val["effectiveStartDate"],
                "effectiveEndDate": val["effectiveEndDate"],
                "initialCapitalRs": float(cfg.initial_capital),
                "riskFreeRateAnnualPct": round(float(cfg.risk_free_rate_annual) * 100.0, 2),
            },
            "dataQuality": val,
            "executionStats": sim_res["executionStats"],
            "metrics": {k: v for k, v in metrics.items() if k != "drawdownCurve"},
            "equityCurve": [
                {
                    "date": pt["date"],
                    "portfolioIndex": pt["portfolioIndex"],
                    "benchmarkIndex": pt["benchmarkIndex"],
                    "portfolioValue": pt["portfolioValue"],
                    "benchmarkRaw": pt["benchmarkRaw"],
                    "drawdownPct": dd["drawdownPct"],
                    "holdingsCount": pt["holdingsCount"],
                    "cashPct": pt["cashPct"],
                }
                for pt, dd in zip(sim_res["equityCurve"], metrics["drawdownCurve"])
            ],
            "currentHoldings": sim_res["currentHoldings"],
            "tradeLedger": sim_res["tradeLedger"],
            "closedTrades": sim_res["closedTrades"],
            "rebalanceLogs": sim_res["rebalanceLogs"],
            "stockAttribution": sim_res["stockAttribution"],
        }
    )

    if save_artifact and output_dir is not None:
        output_dir.mkdir(parents=True, exist_ok=True)
        out_file = output_dir / f"{sig_id}.json"
        out_file.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        (output_dir / "latest_backtest.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")

    return payload


_WORKER_DATA: Optional[Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]] = None


def _init_pit_worker():
    global _WORKER_DATA
    store = HistoricalStore()
    _WORKER_DATA = (
        store.load_stocks(),
        store.load_indices(),
        Nifty500Universe().load_universe(),
    )


def _compute_pit_task(task: Tuple[str, str]) -> Tuple[str, str, pd.DataFrame]:
    prof_key, sig_dt = task
    if _WORKER_DATA is None:
        _init_pit_worker()
    stocks_df, indices_df, universe_df = _WORKER_DATA
    prof_cfg = POSITIONAL_PROFILE if prof_key == "positional" else SWING_PROFILE
    df = compute_snapshot_features(stocks_df, indices_df, universe_df, sig_dt, prof_cfg)
    return prof_key, sig_dt, df


def warm_pit_cache_parallel(
    configs: List[BacktestConfig],
    pit_cache: Dict[Tuple[str, str], pd.DataFrame],
    preloaded_data: Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame],
) -> None:
    """Computes missing (profile, signal_date) snapshots in parallel across worker processes."""
    stocks_df, indices_df, universe_df = preloaded_data
    all_dates = sorted(stocks_df["trade_date"].astype(str).unique().tolist())

    missing_tasks: List[Tuple[str, str]] = []
    seen = set()
    for cfg in configs:
        val = validate_historical_data(
            stocks_df=stocks_df,
            indices_df=indices_df,
            universe_df=universe_df,
            benchmark_name=cfg.benchmark,
            requested_start_date=cfg.start_date,
            requested_end_date=cfg.end_date,
        )
        if not val.get("isSufficient"):
            continue
        eff_start = val["effectiveStartDate"]
        eff_end = val["effectiveEndDate"]
        sim_dates = [d for d in all_dates if eff_start <= d <= eff_end]
        sig_dates = select_rebalance_signal_dates(sim_dates, cfg.rebalance)
        prof_key = "positional" if str(cfg.profile).strip().lower() == "positional" else "swing"
        for sdt in sig_dates:
            key = (prof_key, sdt)
            if key not in pit_cache and key not in seen:
                seen.add(key)
                missing_tasks.append(key)

    if len(missing_tasks) < 4:
        return

    workers = max(1, min(4, os.cpu_count() or 1, len(missing_tasks)))
    try:
        with ProcessPoolExecutor(max_workers=workers, initializer=_init_pit_worker) as pool:
            for prof_key, sig_dt, snap_df in pool.map(_compute_pit_task, missing_tasks):
                pit_cache[(prof_key, sig_dt)] = snap_df
    except Exception:
        # Safe fallback: caller will compute sequentially into pit_cache
        pass


def generate_preset_backtests(
    output_dir: Path = BACKTESTS_DIR,
    mirror_dir: Optional[Path] = STATIC_BACKTESTS_DIR,
) -> Dict[str, Any]:
    """
    Pre-computes the standard approved Backtest Lab presets into isolated `data/backtests/` JSONs
    (and mirrors static preset copies to `assets/backtests/` for GitHub Pages) so both static
    GitHub Pages and local execution stay fast and 100% Python-backed.
    """
    presets: List[BacktestConfig] = [
        BacktestConfig(profile="swing", portfolio_size="20 Equal-Weighted Stocks", rebalance="Weekly (Friday EOD)", benchmark="NIFTY 500 TRI", cost_bps=15.0),
        BacktestConfig(profile="positional", portfolio_size="20 Equal-Weighted Stocks", rebalance="Monthly (Month-End EOD)", benchmark="NIFTY 500 TRI", cost_bps=15.0),
        BacktestConfig(profile="positional", portfolio_size="20 Equal-Weighted Stocks", rebalance="Weekly (Friday EOD)", benchmark="NIFTY 500 TRI", cost_bps=15.0),
        BacktestConfig(profile="swing", portfolio_size="15 Equal-Weighted Stocks", rebalance="Weekly (Friday EOD)", benchmark="NIFTY 500 TRI", cost_bps=15.0),
        BacktestConfig(profile="swing", portfolio_size="25 Volatility-Adjusted Stocks", rebalance="Weekly (Friday EOD)", benchmark="NIFTY 500 TRI", cost_bps=15.0),
        BacktestConfig(profile="swing", portfolio_size="20 Equal-Weighted Stocks", rebalance="Weekly (Friday EOD)", benchmark="NIFTY 50 TRI", cost_bps=15.0),
    ]

    output_dir.mkdir(parents=True, exist_ok=True)
    store = HistoricalStore()
    preloaded = (
        store.load_stocks(),
        store.load_indices(),
        Nifty500Universe().load_universe(),
    )
    pit_cache: Dict[Tuple[str, str], pd.DataFrame] = {}
    warm_pit_cache_parallel(presets, pit_cache, preloaded)

    index_entries: List[Dict[str, Any]] = []
    default_payload = None

    for i, cfg in enumerate(presets):
        res = execute_backtest(
            cfg,
            output_dir=output_dir,
            save_artifact=True,
            pit_cache=pit_cache,
            preloaded_data=preloaded,
        )
        if i == 0:
            default_payload = res
        index_entries.append(
            {
                "runId": res["runId"],
                "file": f"{res['runId']}.json",
                "status": res["status"],
                "config": res["config"],
                "summary": {
                    "cagrPct": res["metrics"]["cagrPct"],
                    "maxDrawdownPct": res["metrics"]["maxDrawdownPct"],
                    "sharpeRatio": res["metrics"]["sharpeRatio"],
                    "winRatePct": res["metrics"]["winRatePct"],
                },
            }
        )

    if default_payload is not None:
        (output_dir / "latest_backtest.json").write_text(json.dumps(default_payload, indent=2), encoding="utf-8")

    manifest = sanitize_json(
        {
            "engineVersion": ENGINE_VERSION,
            "generatedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "defaultRunId": default_payload["runId"] if default_payload else None,
            "runs": index_entries,
        }
    )
    (output_dir / "runs_index.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    if mirror_dir is not None and mirror_dir.resolve() != output_dir.resolve():
        mirror_dir.mkdir(parents=True, exist_ok=True)
        mirror_files = ["latest_backtest.json", "runs_index.json"] + [e["file"] for e in index_entries]
        for fname in mirror_files:
            src = output_dir / fname
            if src.exists():
                shutil.copy2(src, mirror_dir / fname)

    return manifest
