"""
MITS 360° - Independent Backtest Engine Validation Suite (Step 13 Checks).
Tests manual math verification, transaction costs, lookahead prevention,
drawdown/Sharpe/CAGR/WinRate formulas, missing data, TRI vs NON-TRI, and determinism.
"""

import math
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backtesting.data_validator import resolve_benchmark_series, validate_historical_data
from backtesting.metrics import compute_performance_metrics
from backtesting.portfolio_engine import BacktestConfig, run_simulation, select_rebalance_signal_dates
from backtesting.runner import execute_backtest
from ingestion.historical_store import HistoricalStore
from ingestion.nse_universe import Nifty500Universe


def _build_synthetic_market(n_days: int = 160):
    dates = pd.bdate_range(start="2026-01-05", periods=n_days).strftime("%Y-%m-%d").tolist()
    stock_rows = []
    idx_rows = []
    univ_rows = []

    symbols = ["AAA", "BBB", "CCC", "DDD"]
    # Slopes intentionally rotate mid-sample so trades close with both gains and losses
    for sym_i, sym in enumerate(symbols):
        univ_rows.append(
            {
                "symbol": sym,
                "company_name": f"{sym} Ltd",
                "sector_id": "IT",
                "sector_name": "Nifty IT",
                "sector_index": "NIFTY IT",
                "series": "EQ",
            }
        )
        for d_i, dt in enumerate(dates):
            if sym == "AAA":
                px = 100.0 + d_i * 0.50 if d_i < 140 else 170.0 - (d_i - 140) * 1.2
            elif sym == "BBB":
                px = 100.0 + d_i * 0.25 if d_i < 135 else 133.75 + (d_i - 135) * 2.0
            elif sym == "CCC":
                px = 200.0 - d_i * 0.15
            else:
                px = 150.0 + (d_i % 5) * 0.4
            px = max(20.0, px)
            stock_rows.append(
                {
                    "symbol": sym,
                    "trade_date": dt,
                    "open": round(px * 0.998, 4),
                    "high": round(px * 1.012, 4),
                    "low": round(px * 0.990, 4),
                    "close": round(px, 4),
                    "prev_close": round(px, 4),
                    "volume": 500000.0,
                    "turnover": 500000.0 * px,
                }
            )

    for d_i, dt in enumerate(dates):
        b_px = 20000.0 + d_i * 15.0
        for idx_sym in ("NIFTY 500", "NIFTY IT"):
            idx_rows.append(
                {
                    "index_symbol": idx_sym,
                    "index_name": idx_sym,
                    "trade_date": dt,
                    "open": b_px,
                    "high": b_px + 20.0,
                    "low": b_px - 20.0,
                    "close": b_px,
                }
            )

    return pd.DataFrame(stock_rows), pd.DataFrame(idx_rows), pd.DataFrame(univ_rows)


class TestBacktestEngineUnit(unittest.TestCase):
    def test_manual_metrics_formulas_exact(self):
        # Hand-verifiable 4-point equity curve spanning 365 calendar days:
        # Day 0: 1,000,000 -> Day 1: 1,100,000 (+10%) -> Day 2: 990,000 (-10% from peak!) -> Day 3 (365d later): 1,210,000 (+21% total)
        sim = {
            "equityCurve": [
                {"date": "2025-11-01", "portfolioValue": 1_000_000.0, "holdingsCount": 2, "cashPct": 10.0, "benchmarkRaw": 20000.0},
                {"date": "2026-03-01", "portfolioValue": 1_100_000.0, "holdingsCount": 2, "cashPct": 10.0, "benchmarkRaw": 21000.0},
                {"date": "2026-07-01", "portfolioValue": 990_000.0, "holdingsCount": 2, "cashPct": 10.0, "benchmarkRaw": 20500.0},
                {"date": "2026-11-01", "portfolioValue": 1_210_000.0, "holdingsCount": 2, "cashPct": 10.0, "benchmarkRaw": 22000.0},
            ],
            "closedTrades": [
                {"symbol": "AAA", "netPnl": 50_000.0},
                {"symbol": "BBB", "netPnl": -10_000.0},
                {"symbol": "CCC", "netPnl": 25_000.0},
            ],
            "tradeLedger": [{"id": 1}, {"id": 2}, {"id": 3}],
            "stockAttribution": [{"symbol": "AAA", "returnPct": 12.5}, {"symbol": "BBB", "returnPct": -4.0}],
            "totalTurnoverNotional": 500_000.0,
            "totalTransactionCosts": 750.0,
        }
        m = compute_performance_metrics(sim, initial_capital=1_000_000.0, risk_free_rate_annual=0.06)
        # 365 days from 2025-11-01 to 2026-11-01 -> CAGR = (1.21/1.0)^(365/365)-1 = 21.0%
        self.assertEqual(m["calendarDays"], 365)
        self.assertEqual(m["totalReturnPct"], 21.0)
        self.assertEqual(m["cagrPct"], 21.0)
        # Max DD = 990,000 / 1,100,000 - 1 = -10.0%
        self.assertEqual(m["maxDrawdownPct"], -10.0)
        # Win rate = 2 / 3 = 66.67%
        self.assertEqual(m["winningClosedTrades"], 2)
        self.assertEqual(m["losingClosedTrades"], 1)
        self.assertEqual(m["winRatePct"], 66.67)

        # Manual Sharpe verification
        vals = np.array([1_000_000.0, 1_100_000.0, 990_000.0, 1_210_000.0])
        rets = np.diff(vals) / vals[:-1]
        rf_d = (1.06) ** (1.0 / 252.0) - 1.0
        expected_sharpe = round(float(np.mean(rets - rf_d) / np.std(rets, ddof=1) * np.sqrt(252.0)), 2)
        self.assertEqual(m["sharpeRatio"], expected_sharpe)

    def test_lookahead_bias_prevention_and_benchmark_handling(self):
        s_df, i_df, u_df = _build_synthetic_market(n_days=160)
        val = validate_historical_data(s_df, i_df, u_df, benchmark_name="NIFTY 500 TRI")
        self.assertTrue(val["isSufficient"])
        self.assertEqual(val["benchmarkInfo"]["benchmarkStatus"], "NON_TRI_APPROXIMATION")

        # Verify ACTUAL_TRI is preferred automatically if NIFTY 500 TRI exists
        tri_rows = i_df[i_df["index_symbol"] == "NIFTY 500"].copy()
        tri_rows["index_symbol"] = "NIFTY 500 TRI"
        tri_ser, tri_info = resolve_benchmark_series(pd.concat([i_df, tri_rows]), "NIFTY 500 TRI")
        self.assertEqual(tri_info["benchmarkStatus"], "ACTUAL_TRI")
        self.assertTrue(tri_info["isTri"])

        cfg = BacktestConfig(profile="swing", portfolio_size="2 Equal-Weighted Stocks", rebalance="Weekly (Friday EOD)", cost_bps=15.0)
        sim1 = run_simulation(cfg, s_df, i_df, u_df, val)

        # Every executed trade MUST occur strictly AFTER its signal date (t+1)
        for tr in sim1["tradeLedger"]:
            self.assertGreater(tr["execDate"], tr["signalDate"])

        # Corrupt final week prices dramatically; first rebalance signal & execution prices must stay bit-for-bit identical!
        s_mod = s_df.copy()
        last_3_dates = sorted(s_mod["trade_date"].unique())[-3:]
        s_mod.loc[s_mod["trade_date"].isin(last_3_dates), "close"] = 9999.0
        val_mod = validate_historical_data(s_mod, i_df, u_df, benchmark_name="NIFTY 500 TRI")
        sim2 = run_simulation(cfg, s_mod, i_df, u_df, val_mod)

        self.assertEqual(sim1["tradeLedger"][0], sim2["tradeLedger"][0])
        self.assertEqual(sim1["rebalanceLogs"][0], sim2["rebalanceLogs"][0])

    def test_insufficient_history_and_missing_open_fallback(self):
        s_short, i_short, u_df = _build_synthetic_market(n_days=100)
        val_short = validate_historical_data(s_short, i_short, u_df)
        self.assertFalse(val_short["isSufficient"])
        self.assertEqual(val_short["status"], "INSUFFICIENT_HISTORICAL_DATA")

        # Test Open fallback to Close when Open is NaN on an execution date
        s_df, i_df, u_df = _build_synthetic_market(n_days=160)
        val = validate_historical_data(s_df, i_df, u_df)
        dates = sorted(s_df["trade_date"].unique())
        sim_dates = [d for d in dates if val["effectiveStartDate"] <= d <= val["effectiveEndDate"]]
        sigs = select_rebalance_signal_dates(sim_dates, "Weekly (Friday EOD)")
        first_exec_dt = sim_dates[sim_dates.index(sigs[0]) + 1]
        s_df.loc[s_df["trade_date"] == first_exec_dt, "open"] = np.nan

        cfg = BacktestConfig(portfolio_size="2 Equal-Weighted Stocks", rebalance="Weekly (Friday EOD)", cost_bps=15.0)
        sim_fb = run_simulation(cfg, s_df, i_df, u_df, val)
        self.assertGreater(sim_fb["executionStats"]["openFallbackToCloseCount"], 0)
        # Ensure cash never becomes negative
        self.assertTrue(all(pt["cash"] >= -1e-6 for pt in sim_fb["equityCurve"]))

    def test_reproducibility_on_real_nse_parquet(self):
        cfg = BacktestConfig(
            profile="positional",
            portfolio_size="20 Equal-Weighted Stocks",
            rebalance="Monthly (Month-End EOD)",
            benchmark="NIFTY 500 TRI",
            cost_bps=15.0,
        )
        with tempfile.TemporaryDirectory() as td1, tempfile.TemporaryDirectory() as td2:
            r1 = execute_backtest(cfg, output_dir=Path(td1), save_artifact=True)
            r2 = execute_backtest(cfg, output_dir=Path(td2), save_artifact=True)
            self.assertEqual(r1["status"], "COMPLETED")
            self.assertEqual(r1["metrics"], r2["metrics"])
            self.assertEqual(r1["tradeLedger"], r2["tradeLedger"])
            self.assertEqual(r1["equityCurve"], r2["equityCurve"])
            for tr in r1["tradeLedger"]:
                self.assertGreater(tr["execDate"], tr["signalDate"])
            self.assertTrue(all(pt["cashPct"] >= -1e-6 for pt in r1["equityCurve"]))


if __name__ == "__main__":
    unittest.main()
