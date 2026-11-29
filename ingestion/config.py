"""
MITS 360° - Momentum Survival Engine
Centralized Configuration for NSE EOD Ingestion, Historical Storage & Publishing.
"""

from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"

UNIVERSE_DIR = DATA_DIR / "universe"
SECTOR_MAP_DIR = DATA_DIR / "sector_mapping"
HISTORICAL_DIR = DATA_DIR / "historical"
HISTORY_ALT_DAILY_DIR = DATA_DIR / "history" / "daily"
HISTORY_ALT_INDEX_DIR = DATA_DIR / "history" / "index"
DAILY_STOCKS_DIR = HISTORICAL_DIR / "daily_stocks"
DAILY_INDICES_DIR = HISTORICAL_DIR / "daily_indices"
RAW_NSE_DIR = DATA_DIR / "raw" / "nse"
PROCESSED_DIR = DATA_DIR / "processed"
PUBLISHED_DIR = DATA_DIR / "published"
STOCK_DETAILS_DIR = PUBLISHED_DIR / "stock_details"
LOGS_DIR = DATA_DIR / "logs"

for _d in [
    UNIVERSE_DIR,
    SECTOR_MAP_DIR,
    HISTORICAL_DIR,
    HISTORY_ALT_DAILY_DIR,
    HISTORY_ALT_INDEX_DIR,
    DAILY_STOCKS_DIR,
    DAILY_INDICES_DIR,
    RAW_NSE_DIR,
    PROCESSED_DIR,
    PUBLISHED_DIR,
    STOCK_DETAILS_DIR,
    LOGS_DIR,
]:
    _d.mkdir(parents=True, exist_ok=True)

STOCKS_PARQUET_PATH = HISTORICAL_DIR / "stocks_ohlcv.parquet"
INDICES_PARQUET_PATH = HISTORICAL_DIR / "indices_ohlcv.parquet"
RAW_MANIFEST_PATH = RAW_NSE_DIR / "raw_download_manifest.json"

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Connection": "keep-alive",
}

# Official NSE & NIFTY Indices Endpoints
URL_NIFTY500_CSV = "https://archives.nseindia.com/content/indices/ind_nifty500list.csv"
URL_NIFTY500_BACKUP = "https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv"

URL_UDIFF_BHAVCOPY_TEMPLATE = (
    "https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_{date_str}_F_0000.csv.zip"
)
URL_UDIFF_BHAVCOPY_ARCHIVE_BACKUP = (
    "https://archives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_{date_str}_F_0000.csv.zip"
)
URL_SEC_BHAVDATA_TEMPLATE = (
    "https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_{ddMMyyyy}.csv"
)
URL_INDEX_CLOSE_TEMPLATES = [
    "https://nsearchives.nseindia.com/content/indices/ind_close_all_{ddMMyyyy}.csv",
    "https://archives.nseindia.com/content/indices/ind_close_all_{ddMMyyyy}.csv",
    "https://www.niftyindices.com/content/indices/ind_close_all_{ddMMyyyy}.csv",
]

REQUEST_TIMEOUT = 20
MAX_RETRIES = 4
RETRY_BACKOFF = 3.0

CALCULATION_VERSION = "V1.0"
DATA_SOURCE_LABEL = "NSE CM UDiFF Common Bhavcopy Final & NSE Index Archives (EOD Only)"
