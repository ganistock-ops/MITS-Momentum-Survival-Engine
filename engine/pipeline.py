"""
MITS 360° - Momentum Survival Engine
End-to-End EOD Pipeline Orchestrator (Daily Ingestion, Latest-Available & Rebuild Modes).
"""

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from engine.json_publisher import publish_all_json
from ingestion.bhavcopy_downloader import BhavcopyDownloader
from ingestion.config import LOGS_DIR, PUBLISHED_DIR
from ingestion.historical_store import HistoricalStore
from ingestion.index_downloader import IndexDownloader
from ingestion.nse_universe import Nifty500Universe
from scoring.ranking_engine import run_dual_profile_scoring

IST_OFFSET = timezone(timedelta(hours=5, minutes=30))

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] [%(levelname)s] %(name)s: %(message)s",
    handlers=[
        logging.StreamHandler(),
        logging.FileHandler(LOGS_DIR / "pipeline.log", encoding="utf-8"),
    ],
)
logger = logging.getLogger("mits.pipeline")


def _find_latest_trading_bhavcopy(
    bhav_dl: BhavcopyDownloader,
    idx_dl: IndexDownloader,
    start_date: date,
    allowed_symbols: set,
    max_lookback_days: int = 7,
) -> tuple[Optional[Dict[str, Any]], Optional[List[Dict[str, Any]]]]:
    for offset in range(max_lookback_days):
        cand = start_date - timedelta(days=offset)
        if cand.weekday() >= 5:
            continue
        bhav_res = bhav_dl.download_eod(cand, allowed_symbols=allowed_symbols, save_raw_zip=True)
        if bhav_res is not None:
            idx_res = idx_dl.download_eod(cand)
            return bhav_res, idx_res
    return None, None


def run_pipeline(
    mode: str = "daily",
    target_date: Optional[date] = None,
    latest_available: bool = False,
) -> Dict[str, Any]:
    """
    Runs the MITS 360° Momentum Survival Engine pipeline.

    Modes:
      - 'daily': Refreshes universe (best-effort), downloads latest EOD UDiFF Bhavcopy & Indices,
                 preserves raw ZIP in data/raw/nse/<YYYY>/<YYYY-MM-DD>.zip, appends incrementally,
                 executes V1.0 scoring, and publishes production JSONs + manifest.json.
                 If today is a holiday / file unavailable (and latest_available is False),
                 exits gracefully WITHOUT creating fake data or overwriting valid JSONs.
      - 'rebuild': Recomputes V1.0 scores and publishes all JSONs from existing historical Parquet store.
    """
    universe_mgr = Nifty500Universe()
    store = HistoricalStore()
    missing_symbols: List[str] = []

    if mode == "daily":
        if target_date is None:
            target_date = datetime.now(IST_OFFSET).date()

        logger.info("Starting DAILY EOD pipeline for target IST date %s (latest_available=%s)", target_date, latest_available)
        universe_mgr.refresh_from_nse()
        allowed_syms = universe_mgr.get_active_symbols()

        bhav_dl = BhavcopyDownloader()
        idx_dl = IndexDownloader()

        if latest_available:
            bhav_res, idx_res = _find_latest_trading_bhavcopy(bhav_dl, idx_dl, target_date, allowed_syms)
        else:
            bhav_res = bhav_dl.download_eod(target_date, allowed_symbols=allowed_syms, save_raw_zip=True)
            idx_res = idx_dl.download_eod(target_date) if bhav_res is not None else None

        if bhav_res is None:
            logger.warning(
                "Official NSE UDiFF Bhavcopy unavailable for %s (NSE holiday or delayed publication). "
                "Preserving existing historical database and prior valid JSON outputs.",
                target_date,
            )
            return {
                "status": "NO_NEW_EOD_AVAILABLE",
                "requested_date": target_date.strftime("%Y-%m-%d"),
                "latest_historical_date": store.get_latest_stock_date(),
            }

        missing_symbols = bhav_res.get("missing_symbols", [])
        stock_stats = store.append_stock_records(bhav_res["records"])
        index_stats = store.append_index_records(idx_res or [])
        logger.info(
            "Incremental store update (raw_zip=%s): stocks=%s, indices=%s, missing_symbols=%d",
            bhav_res.get("raw_zip_path"),
            stock_stats,
            index_stats,
            len(missing_symbols),
        )
    elif mode != "rebuild":
        raise ValueError(f"Unsupported pipeline mode: {mode}")

    universe_df = universe_mgr.load_universe()
    # Ensure data/universe/nifty500.json stays synchronized
    universe_mgr._write_universe_json(universe_df, datetime.now(timezone.utc).isoformat())

    stocks_df = store.load_stocks()
    indices_df = store.load_indices()

    if stocks_df.empty or indices_df.empty:
        raise RuntimeError("Historical OHLCV Parquet store is empty. Run history import or daily ingestion first.")

    logger.info(
        "Running V1.0 Dual-Profile Momentum Engine across %d NIFTY 500 constituents (latest EOD: %s)...",
        len(universe_df),
        stocks_df["trade_date"].max(),
    )
    scoring_res = run_dual_profile_scoring(stocks_df, indices_df, universe_df)
    pub_summary = publish_all_json(
        scoring_res,
        stocks_df,
        indices_df,
        published_dir=PUBLISHED_DIR,
        missing_symbols=missing_symbols,
    )
    logger.info("Pipeline completed successfully: %s", pub_summary)

    return {
        "status": "SUCCESS",
        "mode": mode,
        "summary": pub_summary,
    }
