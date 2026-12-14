"""
MITS 360° - Momentum Survival Engine
Official NSE CM UDiFF Common Bhavcopy Final Downloader & Parser.

Strict EOD Policy:
- Downloads NSE UDiFF Common Bhavcopy Final after market close.
- Preserves original raw ZIP at data/raw/nse/<YYYY>/<YYYY-MM-DD>.zip + raw_download_manifest.json.
- Filters NIFTY 500 constituents & EQ equity series ONLY.
- Validates ZIP integrity, OHLCV sanity, and actual TradDt EOD date.
- Deduplicates (symbol, trade_date) records & reports missing symbols without fabrication.
"""

import hashlib
import io
import json
import logging
import time
import zipfile
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
import pandas as pd
import requests

from ingestion.config import (
    DEFAULT_HEADERS,
    MAX_RETRIES,
    RAW_MANIFEST_PATH,
    RAW_NSE_DIR,
    REQUEST_TIMEOUT,
    RETRY_BACKOFF,
    URL_SEC_BHAVDATA_TEMPLATE,
    URL_UDIFF_BHAVCOPY_ARCHIVE_BACKUP,
    URL_UDIFF_BHAVCOPY_TEMPLATE,
)

logger = logging.getLogger(__name__)


class BhavcopyDownloader:
    """Downloads, validates, preserves raw ZIPs, and parses official NSE UDiFF Bhavcopy."""

    REQUIRED_UDIFF_COLS = [
        "TradDt",
        "TckrSymb",
        "SctySrs",
        "OpnPric",
        "HghPric",
        "LwPric",
        "ClsPric",
        "TtlTradgVol",
    ]

    def __init__(
        self,
        session: Optional[requests.Session] = None,
        raw_nse_dir: Optional[Path] = None,
        raw_manifest_path: Optional[Path] = None,
    ):
        self.session = session or requests.Session()
        self.session.headers.update(DEFAULT_HEADERS)
        self.raw_nse_dir = raw_nse_dir or RAW_NSE_DIR
        self.raw_manifest_path = raw_manifest_path or RAW_MANIFEST_PATH

    def download_with_retry(self, url: str) -> Optional[bytes]:
        for attempt in range(1, MAX_RETRIES + 1):
            try:
                resp = self.session.get(url, timeout=REQUEST_TIMEOUT)
                if resp.status_code == 200 and len(resp.content) > 500:
                    return resp.content
                if resp.status_code == 404:
                    logger.info("NSE archive returned 404 for %s (holiday or not yet published).", url)
                    return None
                logger.warning("Attempt %d/%d returned HTTP %s for %s", attempt, MAX_RETRIES, resp.status_code, url)
            except Exception as exc:
                logger.warning("Attempt %d/%d failed for %s: %s", attempt, MAX_RETRIES, url, exc)
            if attempt < MAX_RETRIES:
                time.sleep(RETRY_BACKOFF * attempt)
        return None

    def fetch_delivery_data(self, target_date: date) -> Optional[pd.DataFrame]:
        url = URL_SEC_BHAVDATA_TEMPLATE.format(ddMMyyyy=target_date.strftime("%d%m%Y"))
        raw = self.download_with_retry(url)
        if not raw:
            return None
        try:
            df = pd.read_csv(io.StringIO(raw.decode("utf-8", errors="ignore")))
            df.columns = [c.strip().upper() for c in df.columns]
            if "SERIES" in df.columns:
                df = df[df["SERIES"].astype(str).str.strip().str.upper() == "EQ"]
            if "SYMBOL" not in df.columns or "DELIV_QTY" not in df.columns:
                return None
            df["SYMBOL"] = df["SYMBOL"].astype(str).str.strip().str.upper()
            df["DELIV_QTY"] = pd.to_numeric(df["DELIV_QTY"].astype(str).str.replace("-", "0"), errors="coerce")
            if "DELIV_PER" in df.columns:
                df["DELIV_PER"] = pd.to_numeric(df["DELIV_PER"].astype(str).str.replace("-", "0"), errors="coerce")
            else:
                df["DELIV_PER"] = None
            return df[["SYMBOL", "DELIV_QTY", "DELIV_PER"]].drop_duplicates(subset=["SYMBOL"])
        except Exception as exc:
            logger.warning("Delivery CSV parse skipped for %s: %s", target_date, exc)
            return None

    @staticmethod
    def validate_and_extract_zip(zip_bytes: bytes) -> str:
        """Validates ZIP CRC integrity and extracts the first CSV text payload."""
        bio = io.BytesIO(zip_bytes)
        if not zipfile.is_zipfile(bio):
            raise ValueError("Downloaded Bhavcopy payload is not a valid ZIP archive.")
        bio.seek(0)
        with zipfile.ZipFile(bio, "r") as zf:
            bad_member = zf.testzip()
            if bad_member is not None:
                raise ValueError(f"ZIP CRC integrity check failed on member: {bad_member}")
            csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
            if not csv_names:
                raise ValueError("Bhavcopy ZIP contains no CSV file.")
            with zf.open(csv_names[0]) as csv_f:
                return csv_f.read().decode("utf-8", errors="ignore")

    def _record_raw_manifest(self, entry: Dict[str, Any]) -> None:
        self.raw_manifest_path.parent.mkdir(parents=True, exist_ok=True)
        existing: Dict[str, Any] = {"entries": {}}
        if self.raw_manifest_path.exists():
            try:
                existing = json.loads(self.raw_manifest_path.read_text(encoding="utf-8"))
                if "entries" not in existing or not isinstance(existing["entries"], dict):
                    existing = {"entries": {}}
            except Exception:
                existing = {"entries": {}}
        existing["entries"][entry["eod_date"]] = entry
        existing["latest_eod_date"] = max(existing["entries"].keys())
        self.raw_manifest_path.write_text(json.dumps(existing, indent=2), encoding="utf-8")

    def preserve_raw_zip(
        self,
        zip_bytes: bytes,
        eod_date: str,
        original_filename: str,
        source_url: str,
        checksum: str,
        equity_records: int,
        missing_symbols_count: int,
    ) -> Path:
        year = eod_date[:4]
        dest_dir = self.raw_nse_dir / year
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest_path = dest_dir / f"{eod_date}.zip"
        dest_path.write_bytes(zip_bytes)

        self._record_raw_manifest(
            {
                "eod_date": eod_date,
                "original_filename": original_filename,
                "saved_relative_path": f"data/raw/nse/{year}/{eod_date}.zip",
                "download_timestamp_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "source_url": source_url,
                "sha256_checksum": checksum,
                "file_size_bytes": len(zip_bytes),
                "equity_records": equity_records,
                "missing_symbols_count": missing_symbols_count,
                "status": "PRESERVED_VALID",
            }
        )
        return dest_path

    def parse_udiff_csv(
        self,
        csv_text: str,
        allowed_symbols: Set[str],
        delivery_df: Optional[pd.DataFrame] = None,
    ) -> Tuple[List[Dict[str, Any]], str, int]:
        """
        Parses UDiFF Bhavcopy CSV, selects NIFTY 500 EQ series, validates OHLCV,
        deduplicates by (symbol, trade_date), and extracts actual TradDt.
        Returns: (records, actual_trade_date, total_raw_rows)
        """
        df = pd.read_csv(io.StringIO(csv_text))
        total_raw = len(df)
        df.columns = [c.strip() for c in df.columns]

        for col in self.REQUIRED_UDIFF_COLS:
            if col not in df.columns:
                raise ValueError(f"UDiFF Bhavcopy missing required column: '{col}'")

        df["SctySrs"] = df["SctySrs"].astype(str).str.strip().str.upper()
        df["TckrSymb"] = df["TckrSymb"].astype(str).str.strip().str.upper()
        df = df[df["SctySrs"] == "EQ"]
        if allowed_symbols:
            df = df[df["TckrSymb"].isin(allowed_symbols)]

        if df.empty:
            raise ValueError("No NIFTY 500 EQ records found in UDiFF Bhavcopy.")

        actual_dates = pd.to_datetime(df["TradDt"], errors="coerce").dropna().dt.strftime("%Y-%m-%d").unique()
        if len(actual_dates) == 0:
            raise ValueError("UDiFF Bhavcopy contains no valid TradDt EOD date.")
        actual_trade_date = str(sorted(actual_dates)[-1])

        if delivery_df is not None and not delivery_df.empty:
            df = df.merge(delivery_df, left_on="TckrSymb", right_on="SYMBOL", how="left")

        seen_keys: Set[Tuple[str, str]] = set()
        records: List[Dict[str, Any]] = []

        for _, row in df.iterrows():
            sym = str(row["TckrSymb"]).strip().upper()
            row_dt = pd.to_datetime(row["TradDt"], errors="coerce")
            if pd.isna(row_dt) or not sym or sym == "NAN":
                continue
            dt_str = row_dt.strftime("%Y-%m-%d")

            key = (sym, dt_str)
            if key in seen_keys:
                continue

            try:
                opn = float(row["OpnPric"])
                hgh = float(row["HghPric"])
                low = float(row["LwPric"])
                cls = float(row["ClsPric"])
                prev_cls = float(row["PrvsClsgPric"]) if pd.notna(row.get("PrvsClsgPric")) else None
                vol = int(float(row["TtlTradgVol"]))
                turnover = float(row["TtlTrfVal"]) if pd.notna(row.get("TtlTrfVal")) else None
                num_trades = int(float(row["TtlNbOfTxsExctd"])) if pd.notna(row.get("TtlNbOfTxsExctd")) else None
            except (TypeError, ValueError):
                continue

            if opn <= 0 or hgh <= 0 or low <= 0 or cls <= 0 or hgh < low or vol < 0:
                continue

            deliv_qty = int(row["DELIV_QTY"]) if "DELIV_QTY" in row and pd.notna(row["DELIV_QTY"]) else None
            deliv_pct = float(row["DELIV_PER"]) if "DELIV_PER" in row and pd.notna(row["DELIV_PER"]) else None

            seen_keys.add(key)
            records.append(
                {
                    "symbol": sym,
                    "trade_date": dt_str,
                    "open": round(opn, 2),
                    "high": round(hgh, 2),
                    "low": round(low, 2),
                    "close": round(cls, 2),
                    "prev_close": round(prev_cls, 2) if prev_cls is not None else None,
                    "volume": vol,
                    "turnover": round(turnover, 2) if turnover is not None else None,
                    "num_trades": num_trades,
                    "delivery_qty": deliv_qty,
                    "delivery_pct": round(deliv_pct, 2) if deliv_pct is not None else None,
                }
            )

        return records, actual_trade_date, total_raw

    def download_eod(
        self,
        target_date: date,
        allowed_symbols: Set[str],
        save_raw_zip: bool = True,
    ) -> Optional[Dict[str, Any]]:
        """Downloads, validates, and preserves UDiFF Bhavcopy ZIP for target_date."""
        if target_date.weekday() >= 5:
            logger.info("Skipping weekend date %s", target_date)
            return None

        date_str = target_date.strftime("%Y%m%d")
        original_filename = f"BhavCopy_NSE_CM_0_0_0_{date_str}_F_0000.csv.zip"
        candidate_urls = [
            URL_UDIFF_BHAVCOPY_TEMPLATE.format(date_str=date_str),
            URL_UDIFF_BHAVCOPY_ARCHIVE_BACKUP.format(date_str=date_str),
        ]

        zip_bytes = None
        used_url = candidate_urls[0]
        for url in candidate_urls:
            zip_bytes = self.download_with_retry(url)
            if zip_bytes:
                used_url = url
                break

        if not zip_bytes:
            return None

        checksum = hashlib.sha256(zip_bytes).hexdigest()
        csv_text = self.validate_and_extract_zip(zip_bytes)

        delivery_df = self.fetch_delivery_data(target_date)
        records, actual_date, total_raw = self.parse_udiff_csv(csv_text, allowed_symbols, delivery_df)
        expected_date = target_date.strftime("%Y-%m-%d")
        if actual_date != expected_date:
            logger.error(
                "Downloaded UDiFF Bhavcopy date mismatch for %s: TradDt=%s (source=%s). Rejecting stale/mismatched file.",
                expected_date,
                actual_date,
                used_url,
            )
            return None

        found_syms = {r["symbol"] for r in records}
        missing_syms = sorted(allowed_symbols - found_syms) if allowed_symbols else []
        if missing_syms:
            logger.warning(
                "Missing %d NIFTY 500 symbols on %s (prices not fabricated): %s",
                len(missing_syms),
                actual_date,
                missing_syms[:15],
            )

        raw_saved_path = None
        if save_raw_zip:
            raw_saved_path = str(
                self.preserve_raw_zip(
                    zip_bytes=zip_bytes,
                    eod_date=actual_date,
                    original_filename=original_filename,
                    source_url=used_url,
                    checksum=checksum,
                    equity_records=len(records),
                    missing_symbols_count=len(missing_syms),
                )
            )

        result = {
            "trade_date": actual_date,
            "original_filename": original_filename,
            "source_url": used_url,
            "raw_zip_path": raw_saved_path,
            "total_raw": total_raw,
            "equity_records": len(records),
            "missing_symbols": missing_syms,
            "missing_symbols_count": len(missing_syms),
            "checksum": checksum,
            "downloaded_at_utc": datetime.now(timezone.utc).isoformat(),
            "records": records,
        }
        if not save_raw_zip:
            result["_zip_bytes"] = zip_bytes
            result["_csv_text"] = csv_text
            result["_delivery_df"] = delivery_df
        return result
