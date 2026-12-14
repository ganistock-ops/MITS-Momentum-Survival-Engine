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


def _has_valid_index_eod(idx_res: Optional[List[Dict[str, Any]]], trade_date: str) -> bool:
    if not idx_res:
        return False
    return any(
        r.get("index_symbol") == "NIFTY 500" and r.get("trade_date") == trade_date and r.get("close")
        for r in idx_res
    )


def _find_latest_trading_bhavcopy(
    bhav_dl: BhavcopyDownloader,
    idx_dl: IndexDownloader,
    start_date: date,
    allowed_symbols: set,
    max_lookback_days: int = 10,
) -> tuple[Optional[Dict[str, Any]], Optional[List[Dict[str, Any]]]]:
    for offset in range(max_lookback_days):
        cand = start_date - timedelta(days=offset)
        if cand.weekday() >= 5:
            continue
        bhav_res = bhav_dl.download_eod(cand, allowed_symbols=allowed_symbols, save_raw_zip=False)
        if bhav_res is not None:
            trade_dt_str = bhav_res["trade_date"]
            idx_date = datetime.strptime(trade_dt_str, "%Y-%m-%d").date()
            idx_res = idx_dl.download_eod(idx_date)
            if _has_valid_index_eod(idx_res, trade_dt_str):
                return bhav_res, idx_res
            logger.warning(
                "Bhavcopy found for %s but NSE Index Close (NIFTY 500) is unavailable; refusing incomplete EOD fallback.",
                trade_dt_str,
            )
            return None, None
    return None, None


def run_pipeline(
    mode: str = "daily",
    target_date: Optional[date] = None,
    latest_available: bool = False,
) -> Dict[str, Any]:
    """
    Runs the MITS 360° Momentum Survival Engine pipeline.

    Modes:
      - 'daily': Downloads latest EOD UDiFF Bhavcopy & Indices, validates both stocks and NIFTY 500
                 index data before mutating history/universe/raw archives, executes V1.0 scoring,
                 and publishes production JSONs + manifest.json.
                 If today is a weekend/holiday or either Bhavcopy/Index file is unavailable,
                 exits gracefully WITHOUT mutating stored files or creating fake data.
      - 'rebuild': Recomputes V1.0 scores and publishes all JSONs from existing historical Parquet store.
    """
    universe_mgr = Nifty500Universe()
    store = HistoricalStore()
    missing_symbols: List[str] = []

    if mode == "daily":
        if target_date is None:
            target_date = datetime.now(IST_OFFSET).date()

        logger.info("Starting DAILY EOD pipeline for target IST date %s (latest_available=%s)", target_date, latest_available)

        if not latest_available and target_date.weekday() >= 5:
            logger.info(
                "Weekend date %s detected in DAILY mode (latest_available=False). "
                "Preserving existing historical database, universe snapshot, and prior valid JSON outputs.",
                target_date,
            )
            return {
                "status": "NO_NEW_EOD_AVAILABLE",
                "reason": "WEEKEND_NON_TRADING_DAY",
                "requested_date": target_date.strftime("%Y-%m-%d"),
                "latest_historical_date": store.get_latest_stock_date(),
            }

        if universe_mgr.universe_csv.exists():
            allowed_syms = universe_mgr.get_active_symbols()
        else:
            universe_mgr.refresh_from_nse()
            allowed_syms = universe_mgr.get_active_symbols()

        bhav_dl = BhavcopyDownloader()
        idx_dl = IndexDownloader()

        if latest_available:
            bhav_res, idx_res = _find_latest_trading_bhavcopy(bhav_dl, idx_dl, target_date, allowed_syms)
        else:
            bhav_res = bhav_dl.download_eod(target_date, allowed_symbols=allowed_syms, save_raw_zip=False)
            if bhav_res is not None:
                idx_date = datetime.strptime(bhav_res["trade_date"], "%Y-%m-%d").date()
                idx_res = idx_dl.download_eod(idx_date)
            else:
                idx_res = None

        if bhav_res is None:
            logger.warning(
                "Official NSE UDiFF Bhavcopy unavailable for %s (NSE holiday or delayed publication). "
                "Preserving existing historical database and prior valid JSON outputs.",
                target_date,
            )
            return {
                "status": "NO_NEW_EOD_AVAILABLE",
                "reason": "BHAVCOPY_UNAVAILABLE",
                "requested_date": target_date.strftime("%Y-%m-%d"),
                "latest_historical_date": store.get_latest_stock_date(),
            }

        trade_dt_str = bhav_res["trade_date"]
        if not _has_valid_index_eod(idx_res, trade_dt_str):
            logger.warning(
                "Official NSE Index Close CSV unavailable or missing NIFTY 500 for %s (delayed publication). "
                "Aborting BEFORE mutating Parquet/raw archives/published JSONs to preserve alignment.",
                trade_dt_str,
            )
            return {
                "status": "NO_NEW_EOD_AVAILABLE",
                "reason": "INDEX_EOD_UNAVAILABLE",
                "requested_date": trade_dt_str,
                "latest_historical_date": store.get_latest_stock_date(),
            }

        # Refresh NIFTY 500 universe only once valid Bhavcopy & Index EOD are confirmed
        if universe_mgr.refresh_from_nse():
            refreshed_syms = universe_mgr.get_active_symbols()
            if refreshed_syms != allowed_syms and bhav_res.get("_csv_text"):
                allowed_syms = refreshed_syms
                records, _, _ = bhav_dl.parse_udiff_csv(
                    bhav_res["_csv_text"],
                    allowed_syms,
                    bhav_res.get("_delivery_df"),
                )
                found_syms = {r["symbol"] for r in records}
                bhav_res["records"] = records
                bhav_res["equity_records"] = len(records)
                bhav_res["missing_symbols"] = sorted(allowed_syms - found_syms) if allowed_syms else []
                bhav_res["missing_symbols_count"] = len(bhav_res["missing_symbols"])

        zip_bytes = bhav_res.pop("_zip_bytes", None)
        bhav_res.pop("_csv_text", None)
        bhav_res.pop("_delivery_df", None)
        if zip_bytes is not None and not bhav_res.get("raw_zip_path"):
            bhav_res["raw_zip_path"] = str(
                bhav_dl.preserve_raw_zip(
                    zip_bytes=zip_bytes,
                    eod_date=trade_dt_str,
                    original_filename=bhav_res["original_filename"],
                    source_url=bhav_res["source_url"],
                    checksum=bhav_res["checksum"],
                    equity_records=bhav_res["equity_records"],
                    missing_symbols_count=bhav_res["missing_symbols_count"],
                )
            )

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

    latest_stock_dt = str(stocks_df["trade_date"].max())
    latest_index_dt = str(indices_df["trade_date"].max())
    if latest_stock_dt != latest_index_dt:
        raise RuntimeError(
            f"Historical stock/index EOD date mismatch: stocks={latest_stock_dt}, indices={latest_index_dt}"
        )

    logger.info(
        "Running V1.0 Dual-Profile Momentum Engine across %d NIFTY 500 constituents (latest EOD: %s)...",
        len(universe_df),
        latest_stock_dt,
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
