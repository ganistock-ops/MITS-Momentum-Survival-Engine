"""
MITS 360° - CLI Runner for Historical NSE EOD Backtesting Engine.
"""

import argparse
import json
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backtesting.portfolio_engine import BacktestConfig
from backtesting.runner import execute_backtest, generate_preset_backtests


def main() -> int:
    parser = argparse.ArgumentParser(description="MITS 360° Historical EOD Backtest Runner")
    parser.add_argument("--presets", action="store_true", help="Precompute standard Backtest Lab presets into data/backtests/")
    parser.add_argument("--profile", choices=["swing", "positional"], default="swing")
    parser.add_argument("--portfolio-size", type=str, default="20 Equal-Weighted Stocks")
    parser.add_argument("--rebalance", type=str, default="Weekly (Friday EOD)")
    parser.add_argument("--benchmark", type=str, default="NIFTY 500 TRI")
    parser.add_argument("--cost-bps", type=float, default=15.0)
    parser.add_argument("--start-date", type=str, default=None)
    parser.add_argument("--end-date", type=str, default=None)
    args = parser.parse_args()

    if args.presets:
        manifest = generate_preset_backtests()
        print(json.dumps(manifest, indent=2))
        return 0

    cfg = BacktestConfig(
        profile=args.profile,
        portfolio_size=args.portfolio_size,
        rebalance=args.rebalance,
        benchmark=args.benchmark,
        cost_bps=args.cost_bps,
        start_date=args.start_date,
        end_date=args.end_date,
    )
    res = execute_backtest(cfg, save_artifact=True)
    summary = {
        "status": res.get("status"),
        "runId": res.get("runId"),
        "config": res.get("config"),
        "metrics": res.get("metrics"),
        "executionStats": res.get("executionStats"),
    }
    print(json.dumps(summary, indent=2))
    return 0 if res.get("status") == "COMPLETED" else 1


if __name__ == "__main__":
    sys.exit(main())
