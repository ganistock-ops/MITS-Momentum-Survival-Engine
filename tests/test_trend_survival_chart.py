"""
MITS 360° - Trend & Survival Chart Data Builder Tests
Compatible with `python -m unittest`.
"""

import json
import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from ingestion.historical_store import HistoricalStore
from scoring.trend_survival_chart import (
    MAX_CHART_SESSIONS,
    MIN_FULL_CONTEXT_SESSIONS,
    _compute_daily_nifty500_maps,
    compute_trend_survival_chart_data,
)


def _synth_stock(n: int = 140, split_idx: int = None) -> pd.DataFrame:
    dates = pd.bdate_range(end="2026-12-04", periods=n).strftime("%Y-%m-%d").tolist()
    rows = []
    for i, dt in enumerate(dates):
        close = 200.0 + i * 0.5
        open_p = close - 0.5
        if split_idx is not None and i >= split_idx:
            close = close * 0.4
            open_p = open_p * 0.4
        rows.append(
            {
                "symbol": "SYNTHCHART",
                "trade_date": dt,
                "open": open_p,
                "high": close + 2.0,
                "low": max(1.0, close - 2.0),
                "close": close,
                "volume": 50000 + i * 100,
                "delivery_pct": np.nan if i % 10 == 0 else 55.0,
            }
        )
    return pd.DataFrame(rows)


def _synth_index(n: int = 140) -> pd.DataFrame:
    dates = pd.bdate_range(end="2026-12-04", periods=n).strftime("%Y-%m-%d").tolist()
    return pd.DataFrame(
        {
            "index_symbol": ["NIFTY 500"] * n,
            "trade_date": dates,
            "close": [22000.0 + i * 15.0 for i in range(n)],
        }
    )


class TestTrendSurvivalChartUnit(unittest.TestCase):
    def test_empty_and_short_series_handled_honestly(self):
        self.assertIsNone(compute_trend_survival_chart_data(pd.DataFrame()))
        short_df = _synth_stock(n=15)
        res = compute_trend_survival_chart_data(short_df, _synth_index(15))
        self.assertIsNotNone(res)
        self.assertEqual(res["sessionsCount"], 15)
        self.assertEqual(res["minFullContextSessions"], MIN_FULL_CONTEXT_SESSIONS)
        self.assertTrue(all(v is None for v in res["ema20"]))
        self.assertTrue(all(v is None for v in res["dma50"]))
        # Early index bars < 70 sessions must have regime=None (never fabricated)
        self.assertTrue(all(r is None for r in res["regime"]))

    def test_discontinuity_breaks_ema_dma_and_preserves_null_delivery(self):
        # 140 sessions with an unadjusted split step at bar 110
        df = _synth_stock(n=140, split_idx=110)
        res = compute_trend_survival_chart_data(df, _synth_index(140))
        self.assertIsNotNone(res)
        self.assertTrue(res["hasDiscontinuities"])
        self.assertEqual(len(res["discontinuities"]), 1)
        self.assertEqual(res["discontinuities"][0]["index"], 110)
        # Missing delivery_pct stays None rather than zero-filled
        self.assertIsNone(res["dp"][0])
        self.assertEqual(res["dp"][1], 55.0)
        # Moving averages reset cleanly at segment start 110 (segment length = 30 < 50)
        self.assertIsNotNone(res["ema20"][109])
        self.assertIsNone(res["ema20"][110])
        self.assertIsNotNone(res["ema20"][139])
        self.assertIsNone(res["dma50"][139])


class TestTrendSurvivalChartRealData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        store = HistoricalStore()
        cls.stocks_df = store.load_stocks()
        cls.indices_df = store.load_indices()
        cls.latest_date = str(cls.stocks_df["trade_date"].max())
        cls.n500_maps = _compute_daily_nifty500_maps(cls.indices_df, as_of_date=cls.latest_date)

    def test_representative_nse_cases_and_published_json(self):
        # 1. Latest stored EOD checks (invariant as trading days progress)
        div_df = self.stocks_df[self.stocks_df["symbol"] == "DIVISLAB"]
        div_c = compute_trend_survival_chart_data(div_df, as_of_date=self.latest_date, nifty500_maps=self.n500_maps)
        self.assertEqual(div_c["sessionsCount"], min(270, MAX_CHART_SESSIONS))
        self.assertFalse(div_c["hasDiscontinuities"])
        self.assertIsNotNone(div_c["ema20"][-1])
        self.assertIsNotNone(div_c["dma50"][-1])
        self.assertIsNotNone(div_c["atrUpper"][-1])
        self.assertIn(div_c["regime"][-1], (0, 1))

        # 2. Pinned historical snapshot (2026-12-04) verifying anomaly & short-history safeguards deterministically
        pinned_dt = "2026-12-04"
        pinned_maps = _compute_daily_nifty500_maps(self.indices_df, as_of_date=pinned_dt)

        # TECHM: corporate-action anomalies detected & trailing EMA/DMA cleanly suppressed
        techm_df = self.stocks_df[self.stocks_df["symbol"] == "TECHM"]
        techm_c = compute_trend_survival_chart_data(techm_df, as_of_date=pinned_dt, nifty500_maps=pinned_maps)
        self.assertTrue(techm_c["hasDiscontinuities"])
        self.assertGreaterEqual(len(techm_c["discontinuities"]), 1)
        self.assertIsNone(techm_c["ema20"][-1])

        # VAML: shorter history on 2026-12-04 (119 sessions < 126) preserved honestly
        vaml_df = self.stocks_df[self.stocks_df["symbol"] == "VAML"]
        vaml_c = compute_trend_survival_chart_data(vaml_df, as_of_date=pinned_dt, nifty500_maps=pinned_maps)
        self.assertLess(vaml_c["sessionsCount"], MIN_FULL_CONTEXT_SESSIONS)
        self.assertEqual(len(vaml_c["dates"]), vaml_c["sessionsCount"])


if __name__ == "__main__":
    unittest.main()
