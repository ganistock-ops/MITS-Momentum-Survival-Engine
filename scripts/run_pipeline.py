"""
MITS 360° - Momentum Survival Engine
CLI Runner for Daily NSE EOD Pipeline & Rebuild Execution.
"""

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from engine.pipeline import run_pipeline


def main() -> int:
    parser = argparse.ArgumentParser(description="MITS 360° Momentum Survival Engine EOD Pipeline")
    parser.add_argument("--mode", choices=["daily", "rebuild"], default="daily", help="Pipeline execution mode")
    parser.add_argument("--date", type=str, default=None, help="Optional target EOD date (YYYY-MM-DD)")
    parser.add_argument(
        "--latest-available",
        action="store_true",
        help="Walk back up to 7 days from target/today IST to download the latest published NSE trading-day Bhavcopy",
    )
    args = parser.parse_args()

    target_dt = datetime.strptime(args.date, "%Y-%m-%d").date() if args.date else None
    result = run_pipeline(mode=args.mode, target_date=target_dt, latest_available=args.latest_available)
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
