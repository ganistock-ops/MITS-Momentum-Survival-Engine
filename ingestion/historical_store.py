"""
MITS 360° - Momentum Survival Engine
Incremental Parquet & Daily CSV Historical Storage Manager.
Preserves all prior historical records and enforces duplicate-free upserts.
"""

import logging
from pathlib import Path
from typing import Any, Dict, List, Optional
import pandas as pd

from ingestion.config import (
    DAILY_INDICES_DIR,
    DAILY_STOCKS_DIR,
    HISTORY_ALT_DAILY_DIR,
    HISTORY_ALT_INDEX_DIR,
    INDICES_PARQUET_PATH,
    STOCKS_PARQUET_PATH,
)

logger = logging.getLogger(__name__)

STOCK_COLUMNS = [
    "symbol",
    "trade_date",
    "open",
    "high",
    "low",
    "close",
    "prev_close",
    "volume",
    "turnover",
    "num_trades",
    "delivery_qty",
    "delivery_pct",
]

INDEX_COLUMNS = [
    "index_symbol",
    "index_name",
    "trade_date",
    "open",
    "high",
    "low",
    "close",
    "points_change",
    "change_pct",
    "volume",
    "turnover_cr",
    "pe",
    "pb",
    "div_yield",
    "created_at",
]


class HistoricalStore:
    """Manages incremental append-safe historical OHLCV storage."""

    def __init__(
        self,
        stocks_parquet: Optional[Path] = None,
        indices_parquet: Optional[Path] = None,
        daily_stocks_dir: Optional[Path] = None,
        daily_indices_dir: Optional[Path] = None,
        history_daily_dir: Optional[Path] = None,
        history_index_dir: Optional[Path] = None,
    ):
        self.stocks_parquet = stocks_parquet or STOCKS_PARQUET_PATH
        self.indices_parquet = indices_parquet or INDICES_PARQUET_PATH
        self.daily_stocks_dir = daily_stocks_dir or DAILY_STOCKS_DIR
        self.daily_indices_dir = daily_indices_dir or DAILY_INDICES_DIR
        self.history_daily_dir = history_daily_dir or ((daily_stocks_dir / "history") if daily_stocks_dir else HISTORY_ALT_DAILY_DIR)
        self.history_index_dir = history_index_dir or ((daily_indices_dir / "history") if daily_indices_dir else HISTORY_ALT_INDEX_DIR)
        self.daily_stocks_dir.mkdir(parents=True, exist_ok=True)
        self.daily_indices_dir.mkdir(parents=True, exist_ok=True)

    def load_stocks(self) -> pd.DataFrame:
        if not self.stocks_parquet.exists():
            return pd.DataFrame(columns=STOCK_COLUMNS)
        df = pd.read_parquet(self.stocks_parquet)
        df["symbol"] = df["symbol"].astype(str).str.strip().str.upper()
        df["trade_date"] = pd.to_datetime(df["trade_date"]).dt.strftime("%Y-%m-%d")
        return df

    def load_indices(self) -> pd.DataFrame:
        if not self.indices_parquet.exists():
            return pd.DataFrame(columns=INDEX_COLUMNS)
        df = pd.read_parquet(self.indices_parquet)
        df["index_symbol"] = df["index_symbol"].astype(str).str.strip().str.upper()
        df["trade_date"] = pd.to_datetime(df["trade_date"]).dt.strftime("%Y-%m-%d")
        return df

    def get_latest_stock_date(self) -> Optional[str]:
        df = self.load_stocks()
        if df.empty:
            return None
        return str(df["trade_date"].max())

    def append_stock_records(self, records: List[Dict[str, Any]]) -> Dict[str, int]:
        if not records:
            return {"incoming": 0, "added_new": 0, "total_rows": len(self.load_stocks())}

        new_df = pd.DataFrame(records)
        for col in STOCK_COLUMNS:
            if col not in new_df.columns:
                new_df[col] = None
        new_df = new_df[STOCK_COLUMNS].copy()
        new_df["symbol"] = new_df["symbol"].astype(str).str.strip().str.upper()
        new_df["trade_date"] = pd.to_datetime(new_df["trade_date"]).dt.strftime("%Y-%m-%d")
        new_df = new_df[(new_df["close"] > 0) & (new_df["open"] > 0) & (new_df["high"] > 0) & (new_df["low"] > 0)]
        new_df = new_df.drop_duplicates(subset=["symbol", "trade_date"], keep="last")

        # Save incremental daily CSV & compressed history snapshot
        for dt_str, grp in new_df.groupby("trade_date"):
            ymd = dt_str.replace("-", "")
            grp.to_csv(self.daily_stocks_dir / f"daily_bhavcopy_{ymd}.csv", index=False)
            self.history_daily_dir.mkdir(parents=True, exist_ok=True)
            grp.to_csv(self.history_daily_dir / f"{dt_str}.csv.gz", index=False, compression="gzip")

        existing = self.load_stocks()
        before_count = len(existing)
        if existing.empty:
            merged = new_df
        else:
            merged = pd.concat([existing, new_df], ignore_index=True)
            merged = merged.drop_duplicates(subset=["symbol", "trade_date"], keep="last")

        merged = merged.sort_values(["trade_date", "symbol"]).reset_index(drop=True)
        self.stocks_parquet.parent.mkdir(parents=True, exist_ok=True)
        merged.to_parquet(self.stocks_parquet, index=False, compression="snappy")

        added_new = max(0, len(merged) - before_count)
        logger.info("Historical stocks updated: incoming=%d, added_new=%d, total=%d", len(new_df), added_new, len(merged))
        return {"incoming": len(new_df), "added_new": added_new, "total_rows": len(merged)}

    def append_index_records(self, records: List[Dict[str, Any]]) -> Dict[str, int]:
        if not records:
            return {"incoming": 0, "added_new": 0, "total_rows": len(self.load_indices())}

        new_df = pd.DataFrame(records)
        for col in INDEX_COLUMNS:
            if col not in new_df.columns:
                new_df[col] = None
        new_df = new_df[INDEX_COLUMNS].copy()
        new_df["index_symbol"] = new_df["index_symbol"].astype(str).str.strip().str.upper()
        new_df["trade_date"] = pd.to_datetime(new_df["trade_date"]).dt.strftime("%Y-%m-%d")
        new_df = new_df.drop_duplicates(subset=["index_symbol", "trade_date"], keep="last")

        for dt_str, grp in new_df.groupby("trade_date"):
            ymd = dt_str.replace("-", "")
            grp.to_csv(self.daily_indices_dir / f"daily_indices_{ymd}.csv", index=False)
            self.history_index_dir.mkdir(parents=True, exist_ok=True)
            grp.to_csv(self.history_index_dir / f"{dt_str}.csv.gz", index=False, compression="gzip")

        existing = self.load_indices()
        before_count = len(existing)
        if existing.empty:
            merged = new_df
        else:
            merged = pd.concat([existing, new_df], ignore_index=True)
            merged = merged.drop_duplicates(subset=["index_symbol", "trade_date"], keep="last")

        merged = merged.sort_values(["trade_date", "index_symbol"]).reset_index(drop=True)
        self.indices_parquet.parent.mkdir(parents=True, exist_ok=True)
        merged.to_parquet(self.indices_parquet, index=False, compression="snappy")

        return {"incoming": len(new_df), "added_new": max(0, len(merged) - before_count), "total_rows": len(merged)}
