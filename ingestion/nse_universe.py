"""
MITS 360° - Momentum Survival Engine
NIFTY 500 Universe Manager (NIFTY 500 ONLY, EQ Series, Deduplicated, Sector-Mapped).
"""

import io
import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple
import pandas as pd
import requests

from ingestion.config import (
    DEFAULT_HEADERS,
    REQUEST_TIMEOUT,
    SECTOR_MAP_DIR,
    UNIVERSE_DIR,
    URL_NIFTY500_BACKUP,
    URL_NIFTY500_CSV,
)

logger = logging.getLogger(__name__)


class Nifty500Universe:
    """Loads, refreshes, deduplicates, and maps the official NIFTY 500 EQ equity universe."""

    def __init__(
        self,
        universe_csv: Optional[Path] = None,
        sector_map_csv: Optional[Path] = None,
    ):
        self.universe_csv = universe_csv or (UNIVERSE_DIR / "nifty500_universe_latest.csv")
        self.sector_map_csv = sector_map_csv or (SECTOR_MAP_DIR / "stock_sector_mapping.csv")

    def refresh_from_nse(self) -> bool:
        """Attempts to refresh NIFTY 500 constituents from NSE. Preserves existing cache on failure."""
        for url in (URL_NIFTY500_CSV, URL_NIFTY500_BACKUP):
            try:
                resp = requests.get(url, headers=DEFAULT_HEADERS, timeout=REQUEST_TIMEOUT)
                if resp.status_code == 200 and "Symbol" in resp.text:
                    raw_df = pd.read_csv(io.StringIO(resp.text))
                    cleaned = self._normalize_raw_nifty500(raw_df)
                    if len(cleaned) >= 480:
                        self._merge_and_save(cleaned)
                        logger.info("Refreshed NIFTY 500 universe (%d EQ symbols) from %s", len(cleaned), url)
                        return True
            except Exception as exc:
                logger.warning("Failed refreshing NIFTY 500 list from %s: %s", url, exc)
        return False

    def _normalize_raw_nifty500(self, df: pd.DataFrame) -> pd.DataFrame:
        col_map = {}
        for c in df.columns:
            lc = c.strip().lower()
            if "symbol" in lc:
                col_map[c] = "symbol"
            elif "company" in lc:
                col_map[c] = "company_name"
            elif "industry" in lc:
                col_map[c] = "industry"
            elif "series" in lc:
                col_map[c] = "series"
            elif "isin" in lc:
                col_map[c] = "isin"

        out = df.rename(columns=col_map).copy()
        for req in ("symbol", "company_name"):
            if req not in out.columns:
                raise ValueError(f"NIFTY 500 CSV missing required column '{req}'")

        out["symbol"] = out["symbol"].astype(str).str.strip().str.upper()
        out["company_name"] = out["company_name"].astype(str).str.strip()
        out["industry"] = out.get("industry", pd.Series(["Unclassified"] * len(out))).astype(str).str.strip()
        out["series"] = out.get("series", pd.Series(["EQ"] * len(out))).astype(str).str.strip().str.upper()
        out["isin"] = out.get("isin", pd.Series([""] * len(out))).astype(str).str.strip().str.upper()
        out["status"] = "ACTIVE"

        # Strict NIFTY 500 EQ equity filter & deduplication
        out = out[out["series"] == "EQ"]
        out = out[(out["symbol"].str.len() > 0) & (out["symbol"] != "NAN")]
        out = out.drop_duplicates(subset=["symbol"], keep="first").reset_index(drop=True)
        return out

    def _merge_and_save(self, new_df: pd.DataFrame) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        sector_lookup = self.load_sector_mapping()
        prev_df = pd.read_csv(self.universe_csv) if self.universe_csv.exists() else pd.DataFrame()
        prev_syms = set(prev_df["symbol"].astype(str).str.strip().str.upper()) if not prev_df.empty else set()
        curr_syms = set(new_df["symbol"].tolist())

        new_df["is_nifty500"] = True
        new_df["last_updated"] = now_iso
        new_df["sector_id"] = new_df["symbol"].map(lambda s: sector_lookup.get(s, {}).get("sector_id", "UNMAPPED"))
        new_df["sector_name"] = new_df["symbol"].map(lambda s: sector_lookup.get(s, {}).get("sector_name", "Unmapped"))
        new_df.to_csv(self.universe_csv, index=False)
        self._write_universe_json(new_df, now_iso)

        if prev_syms:
            added = sorted(curr_syms - prev_syms)
            removed = sorted(prev_syms - curr_syms)
            if added or removed:
                logger.info("NIFTY 500 constituent changes — Added: %s | Removed: %s", added, removed)

    def _write_universe_json(self, df: pd.DataFrame, updated_iso: str) -> None:
        json_path = self.universe_csv.parent / "nifty500.json"
        payload = {
            "updatedUtc": updated_iso,
            "universe": "NIFTY 500 (NSE EQ Series Only)",
            "count": int(len(df)),
            "constituents": df.fillna("").to_dict("records"),
        }
        json_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def load_sector_mapping(self) -> Dict[str, Dict[str, str]]:
        mapping: Dict[str, Dict[str, str]] = {}
        if not self.sector_map_csv.exists():
            return mapping
        df = pd.read_csv(self.sector_map_csv)
        for _, row in df.iterrows():
            sym = str(row.get("symbol", "")).strip().upper()
            if not sym:
                continue
            mapping[sym] = {
                "sector_id": str(row.get("primary_sector_id", "UNMAPPED")).strip(),
                "sector_name": str(row.get("primary_sector_name", "Unmapped")).strip(),
                "industry": str(row.get("industry", "")).strip(),
            }
        return mapping

    def load_universe(self) -> pd.DataFrame:
        if not self.universe_csv.exists():
            raise FileNotFoundError(f"NIFTY 500 universe CSV not found at {self.universe_csv}")
        df = pd.read_csv(self.universe_csv)
        df["symbol"] = df["symbol"].astype(str).str.strip().str.upper()
        if "series" in df.columns:
            df["series"] = df["series"].astype(str).str.strip().str.upper()
            df = df[df["series"] == "EQ"]
        if "status" in df.columns:
            df = df[df["status"].astype(str).str.strip().str.upper() != "SUSPENDED"]
        df = df[df["symbol"].str.len() > 0].drop_duplicates(subset=["symbol"], keep="first").reset_index(drop=True)

        # Ensure sector fields are populated
        sec_map = self.load_sector_mapping()
        if "sector_name" not in df.columns:
            df["sector_name"] = df["symbol"].map(lambda s: sec_map.get(s, {}).get("sector_name", "Unmapped"))
        if "sector_id" not in df.columns:
            df["sector_id"] = df["symbol"].map(lambda s: sec_map.get(s, {}).get("sector_id", "UNMAPPED"))
        return df

    def get_active_symbols(self) -> Set[str]:
        df = self.load_universe()
        return set(df["symbol"].tolist())
