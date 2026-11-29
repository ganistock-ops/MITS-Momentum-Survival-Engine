"""
MITS 360° - Momentum Survival Engine
Official NSE Benchmark & Sectoral Index EOD Downloader (ind_close_all_ddMMyyyy.csv).
"""

import io
import logging
from datetime import date, datetime, timezone
from typing import Any, Dict, List, Optional
import pandas as pd
import requests

from ingestion.config import DEFAULT_HEADERS, REQUEST_TIMEOUT, URL_INDEX_CLOSE_TEMPLATES

logger = logging.getLogger(__name__)

INDEX_NAME_MAPPINGS = {
    "Nifty 500": "NIFTY 500",
    "Nifty 50": "NIFTY 50",
    "Nifty Auto": "NIFTY AUTO",
    "Nifty Bank": "NIFTY BANK",
    "Nifty Financial Services": "NIFTY FIN SERVICE",
    "Nifty FMCG": "NIFTY FMCG",
    "Nifty IT": "NIFTY IT",
    "Nifty Media": "NIFTY MEDIA",
    "Nifty Metal": "NIFTY METAL",
    "Nifty Pharma": "NIFTY PHARMA",
    "Nifty Healthcare": "NIFTY HEALTHCARE",
    "Nifty Healthcare Index": "NIFTY HEALTHCARE",
    "Nifty Realty": "NIFTY REALTY",
    "Nifty Energy": "NIFTY ENERGY",
    "Nifty Infrastructure": "NIFTY INFRA",
    "Nifty Infra": "NIFTY INFRA",
    "Nifty Commodities": "NIFTY COMMODITIES",
    "Nifty Consumer Durables": "NIFTY CONSUMER DURABLES",
    "Nifty PSU Bank": "NIFTY PSU BANK",
    "Nifty Private Bank": "NIFTY PVT BANK",
    "Nifty Oil & Gas": "NIFTY OIL & GAS",
    "Nifty Oil and Gas": "NIFTY OIL & GAS",
}


class IndexDownloader:
    """Downloads official NSE daily closing values for NIFTY 500 and sectoral indices."""

    def __init__(self, session: Optional[requests.Session] = None):
        self.session = session or requests.Session()
        self.session.headers.update(DEFAULT_HEADERS)

    @staticmethod
    def _safe_float(val: Any) -> Optional[float]:
        try:
            s = str(val).strip().replace(",", "")
            if s in ("", "-", "nan", "None"):
                return None
            return float(s)
        except Exception:
            return None

    @staticmethod
    def _safe_int(val: Any) -> Optional[int]:
        try:
            s = str(val).strip().replace(",", "")
            if s in ("", "-", "nan", "None"):
                return None
            return int(float(s))
        except Exception:
            return None

    def parse_index_csv(self, csv_text: str, target_date: date) -> List[Dict[str, Any]]:
        df = pd.read_csv(io.StringIO(csv_text))
        df.columns = [c.strip() for c in df.columns]
        name_col = next((c for c in df.columns if "index" in c.lower() and "name" in c.lower()), None)
        if not name_col:
            raise ValueError("Index Name column missing in ind_close_all CSV")

        dt_str = target_date.strftime("%Y-%m-%d")
        now_iso = datetime.now(timezone.utc).isoformat()
        records: List[Dict[str, Any]] = []
        seen = set()

        for _, row in df.iterrows():
            raw_name = str(row[name_col]).strip()
            sym = next((v for k, v in INDEX_NAME_MAPPINGS.items() if k.lower() == raw_name.lower()), None)
            if not sym or sym in seen:
                continue
            cls_val = self._safe_float(row.get("Closing Index Value"))
            if cls_val is None or cls_val <= 0:
                continue
            seen.add(sym)
            records.append(
                {
                    "index_symbol": sym,
                    "index_name": raw_name,
                    "trade_date": dt_str,
                    "open": self._safe_float(row.get("Open Index Value")),
                    "high": self._safe_float(row.get("High Index Value")),
                    "low": self._safe_float(row.get("Low Index Value")),
                    "close": cls_val,
                    "points_change": self._safe_float(row.get("Points Change")),
                    "change_pct": self._safe_float(row.get("Change(%)")),
                    "volume": self._safe_int(row.get("Volume")),
                    "turnover_cr": self._safe_float(row.get("Turnover (Rs. Cr.)")),
                    "pe": self._safe_float(row.get("P/E")),
                    "pb": self._safe_float(row.get("P/B")),
                    "div_yield": self._safe_float(row.get("Div Yield")),
                    "created_at": now_iso,
                }
            )
        return records

    def download_eod(self, target_date: date) -> Optional[List[Dict[str, Any]]]:
        if target_date.weekday() >= 5:
            return None
        ddmmyyyy = target_date.strftime("%d%m%Y")
        for tmpl in URL_INDEX_CLOSE_TEMPLATES:
            url = tmpl.format(ddMMyyyy=ddmmyyyy)
            try:
                resp = self.session.get(url, timeout=REQUEST_TIMEOUT)
                if resp.status_code == 200 and len(resp.content) > 400:
                    text = resp.text.strip()
                    if text.startswith("<!DOCTYPE") or text.startswith("<html") or "Index Name" not in text:
                        continue
                    recs = self.parse_index_csv(text, target_date)
                    if recs:
                        return recs
            except Exception as exc:
                logger.debug("Index fetch error from %s: %s", url, exc)
        return None
