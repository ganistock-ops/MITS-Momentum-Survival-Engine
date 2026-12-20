"""
MITS 360° - Squeeze Momentum Scanner (Bollinger Bands 20, 1.0) Tests
Compatible with `python -m unittest`.
"""

import json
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

from engine.json_publisher import compute_wilder_rsi14_map, publish_all_json
from ingestion.historical_store import HistoricalStore
from ingestion.nse_universe import Nifty500Universe
from scoring.lifecycle import derive_trend_status
from scoring.momentum_modules import compute_snapshot_features
from scoring.profiles import POSITIONAL_PROFILE, PROFILES, SWING_PROFILE, classify_momentum_score
from scoring.squeeze_momentum import (
    BB_LENGTH,
    BB_STD_MULT,
    compute_squeeze_momentum_snapshot,
    evaluate_bollinger_breakout,
    is_first_bullish_breakout,
)
from scripts.validate_published_json import validate_published_outputs


class TestSqueezeMomentumUnit(unittest.TestCase):
    def test_tradingview_bollinger_population_stdev_exact_formula(self):
        # 20 deterministic closes matching TradingView `ta.bb(close, 20, 1.0)` (ddof=0)
        closes = np.array(
            [100, 102, 101, 103, 105, 104, 106, 108, 107, 109,
             110, 112, 111, 113, 114, 115, 116, 117, 118, 125],
            dtype=float,
        )
        res = evaluate_bollinger_breakout(closes, length=BB_LENGTH, std_mult=BB_STD_MULT)
        self.assertIsNotNone(res)

        expected_sma = float(np.mean(closes))
        expected_std = math.sqrt(sum((x - expected_sma) ** 2 for x in closes) / 20.0)
        expected_upper = expected_sma + 1.0 * expected_std
        expected_lower = expected_sma - 1.0 * expected_std
        expected_dist = ((125.0 - expected_upper) / expected_upper) * 100.0

        self.assertAlmostEqual(res["sma20"], expected_sma, places=8)
        self.assertAlmostEqual(res["std20"], expected_std, places=8)
        self.assertAlmostEqual(res["upper_band"], expected_upper, places=8)
        self.assertAlmostEqual(res["lower_band"], expected_lower, places=8)
        self.assertAlmostEqual(res["dist_above_upper_pct"], expected_dist, places=8)
        self.assertTrue(res["is_breakout"])

    def test_strict_greater_excludes_band_touch_and_below(self):
        # Construct 20 bars where last close EQUALS exact Upper Band (flat 19 values + x? Solve analytically):
        # With 19 values = 100 and 1 value = x:
        # mean = 100 + d/20, variance = 19*(d/20)^2 + (19d/20)^2 / 20 = 19*d^2 / 400 -> std = d*sqrt(19)/20
        # upper = 100 + d*(1 + sqrt(19))/20. For d > 0: since 1 + sqrt(19) < 20, x > upper always;
        # Instead construct explicit target: take 19 arbitrary closes and solve exact x where x == mean + std?
        # Simpler: inspect evaluated upper on series, check exact touch == False when series has zero stdev (all 100.0 -> upper == 100.0 == close)
        flat = np.full(20, 100.0, dtype=float)
        res_flat = evaluate_bollinger_breakout(flat)
        self.assertIsNotNone(res_flat)
        self.assertAlmostEqual(res_flat["upper_band"], 100.0, places=8)
        self.assertFalse(res_flat["is_breakout"], "Touching Upper Band (close == upperBand) must NOT trigger breakout")

        below = np.array([110.0] * 19 + [100.0], dtype=float)
        res_below = evaluate_bollinger_breakout(below)
        self.assertFalse(res_below["is_breakout"])

    def test_insufficient_history_and_invalid_closes_handled_safely(self):
        self.assertIsNone(evaluate_bollinger_breakout(np.array([100.0] * 19)))
        self.assertIsNone(evaluate_bollinger_breakout(np.array([])))
        with_nans = np.array([100.0] * 18 + [np.nan, 0.0, -5.0, 105.0])
        # Only 19 valid positive finite closes -> must return None (<20)
        self.assertIsNone(evaluate_bollinger_breakout(with_nans))

    def test_snapshot_respects_as_of_date_excludes_lookahead_and_preserves_null_rsi(self):
        dates = pd.bdate_range(start="2026-11-16", periods=22).strftime("%Y-%m-%d").tolist()
        as_of = dates[19]  # 20th session; bars 20 & 21 are future dates that must be ignored!

        rows = []
        # SYM_OK: steady 100 for 19 bars, jumps to 120 on as_of -> breakout, valid RSI
        # SYM_NO_RSI: steady 50 for 19 bars, jumps to 65 on as_of -> breakout, null RSI (no rsi entry)
        # SYM_FLAT: stays 100 through as_of, jumps to 150 AFTER as_of -> MUST NOT appear on as_of!
        # SYM_SHORT: only 15 bars <= as_of -> excluded
        for i, dt in enumerate(dates):
            rows.append({"symbol": "SYM_OK", "trade_date": dt, "close": 120.0 if i == 19 else 100.0 + i * 0.1})
            rows.append({"symbol": "SYM_NO_RSI", "trade_date": dt, "close": 65.0 if i == 19 else 50.0 + i * 0.05})
            rows.append({"symbol": "SYM_FLAT", "trade_date": dt, "close": 150.0 if i > 19 else 100.0})
            if i >= 5:
                rows.append({"symbol": "SYM_SHORT", "trade_date": dt, "close": 200.0})

        stocks_df = pd.DataFrame(rows)
        meta_df = pd.DataFrame([
            {"symbol": "SYM_OK", "companyName": "Ok Ltd", "sector": "Nifty IT"},
            {"symbol": "SYM_NO_RSI", "companyName": "No Rsi Ltd", "sector": "Nifty Pharma"},
            {"symbol": "SYM_FLAT", "companyName": "Flat Ltd", "sector": "Nifty Bank"},
            {"symbol": "SYM_SHORT", "companyName": "Short Ltd", "sector": "Nifty Auto"},
        ])
        snap = compute_squeeze_momentum_snapshot(
            stocks_df=stocks_df,
            meta_df=meta_df,
            as_of_date=as_of,
            rsi14_map={"SYM_OK": 72.45, "SYM_NO_RSI": None},
        )
        syms = [r["symbol"] for r in snap["records"]]
        self.assertEqual(set(syms), {"SYM_OK", "SYM_NO_RSI"})
        self.assertNotIn("SYM_FLAT", syms, "Future close after as_of_date must not cause look-ahead breakout")
        self.assertNotIn("SYM_SHORT", syms)
        self.assertEqual(snap["summary"]["universeEvaluated"], 4)
        self.assertEqual(snap["summary"]["qualifyingCount"], 2)
        self.assertEqual(snap["summary"]["insufficientHistoryCount"], 1)
        self.assertEqual(snap["availableSectors"], ["Nifty Auto", "Nifty Bank", "Nifty IT", "Nifty Pharma"])

        by_sym = {r["symbol"]: r for r in snap["records"]}
        self.assertEqual(by_sym["SYM_OK"]["rsi14"], 72.45)
        self.assertIsNone(by_sym["SYM_NO_RSI"]["rsi14"])
        self.assertGreater(by_sym["SYM_OK"]["close"], by_sym["SYM_OK"]["upperBand"])
        self.assertGreater(by_sym["SYM_OK"]["distAboveUpperPct"], 0.0)

    def test_first_bullish_breakout_and_consecutive_rearm_rules(self):
        # 21+ bars covering all edge cases:
        # 1. First bullish breakout: t-1 close <= t-1 upperBB, t close > t upperBB & t close > t open
        #    (both tiny bullish body & open above upperBB still qualify as long as close > open!)
        base_20 = np.full(20, 100.0, dtype=float)
        # t-1 close == 100.0 == upperBB -> not a breakout; at t: open=101, close=115 (> upper, > open)
        closes_first = np.append(base_20, [115.0])
        opens_first = np.append(np.full(20, 100.0), [101.0])
        self.assertTrue(is_first_bullish_breakout(closes_first, opens_first))

        # Open already above upperBB (e.g. open=114.9, close=115.0, tiny +0.09% body) -> STILL qualifies!
        opens_gap_above = np.append(np.full(20, 100.0), [114.9])
        self.assertTrue(is_first_bullish_breakout(closes_first, opens_gap_above))

        # 2. Bearish candle (close <= open) -> MUST BE EXCLUDED even though prev_close <= prev_upper and cur_close > cur_upper
        opens_bear = np.append(np.full(20, 100.0), [118.0])
        self.assertFalse(is_first_bullish_breakout(closes_first, opens_bear))
        # Doji (close == open) -> excluded
        opens_doji = np.append(np.full(20, 100.0), [115.0])
        self.assertFalse(is_first_bullish_breakout(closes_first, opens_doji))

        # 3. Consecutive close above upperBB -> t-1 ALREADY closed above upperBB, so t must be EXCLUDED!
        closes_consec = np.append(base_20, [115.0, 125.0])
        opens_consec = np.append(np.full(20, 100.0), [101.0, 116.0])
        self.assertFalse(is_first_bullish_breakout(closes_consec, opens_consec))

        # 4. Return to <= upperBB then break out bullish again -> RE-ARMS cleanly!
        # Rebuild 20 bars around 100, break out at t-2 (120), pull back below upperBB at t-1 (90),
        # then break out bullish again at t (130, open 95) -> True!
        closes_rearm = np.concatenate([np.full(20, 100.0), [120.0, 90.0, 130.0]])
        opens_rearm = np.concatenate([np.full(20, 100.0), [101.0, 118.0, 95.0]])
        prev_bb = evaluate_bollinger_breakout(closes_rearm[:-1])
        cur_bb = evaluate_bollinger_breakout(closes_rearm)
        self.assertIsNotNone(prev_bb)
        self.assertFalse(prev_bb["is_breakout"])
        self.assertTrue(cur_bb["is_breakout"])
        self.assertTrue(is_first_bullish_breakout(closes_rearm, opens_rearm))

        # 5. Exact 20 bars (missing 21st prior window) or invalid/NaN open -> safe False
        self.assertFalse(is_first_bullish_breakout(np.append(np.full(19, 100.0), [115.0]), np.full(20, 100.0)))
        self.assertFalse(is_first_bullish_breakout(closes_first, np.append(np.full(20, 100.0), [np.nan])))
        self.assertFalse(is_first_bullish_breakout(closes_first, np.append(np.full(20, 100.0), [0.0])))


class TestSqueezeMomentumRealDataAndPublisher(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        store = HistoricalStore()
        cls.stocks_df = store.load_stocks()
        cls.indices_df = store.load_indices()
        cls.universe_df = Nifty500Universe().load_universe()
        cls.published_dir = ROOT_DIR / "data" / "published"
        cls.latest_date = str(cls.stocks_df["trade_date"].max())

    def test_real_nse_squeeze_matches_published_json_and_rsi_invariance(self):
        sq_path = self.published_dir / "squeeze_momentum.json"
        self.assertTrue(sq_path.exists(), "Published squeeze_momentum.json must exist")
        sq_json = json.loads(sq_path.read_text(encoding="utf-8"))

        self.assertEqual(sq_json["meta"]["eodDate"], self.latest_date)
        self.assertFalse(sq_json["meta"]["isDemoData"])
        self.assertEqual(sq_json["meta"]["dataStatus"], "VALID_EOD")

        # Cross-check independent direct parquet recomputation vs published squeeze_momentum.json
        rsi_map = compute_wilder_rsi14_map(self.stocks_df, self.latest_date, period=14)
        recomp = compute_squeeze_momentum_snapshot(
            self.stocks_df,
            self.universe_df,
            as_of_date=self.latest_date,
            rsi14_map=rsi_map,
        )
        self.assertEqual(len(sq_json["records"]), len(recomp["records"]))
        pub_map = {r["symbol"]: r for r in sq_json["records"]}
        for rec in recomp["records"]:
            p = pub_map[rec["symbol"]]
            self.assertEqual(p["close"], rec["close"])
            self.assertEqual(p["upperBand"], rec["upperBand"])
            self.assertEqual(p["distAboveUpperPct"], rec["distAboveUpperPct"])
            self.assertEqual(p["rsi14"], rec["rsi14"])
            self.assertEqual(p["isFirstBullishBreakout"], rec["isFirstBullishBreakout"])
            self.assertGreater(p["close"], p["upperBand"])
        self.assertEqual(
            sq_json["summary"]["firstBullishCount"],
            sum(1 for r in sq_json["records"] if r.get("isFirstBullishBreakout") is True),
        )

        # Validate complete published bundle (including squeeze_momentum.json & manifest endpoint registration)
        val_summary = validate_published_outputs(self.published_dir)
        self.assertEqual(val_summary["squeeze_momentum.json"]["eodDate"], self.latest_date)
        manifest = json.loads((self.published_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertIn("squeeze_momentum.json", manifest["endpoints"])


if __name__ == "__main__":
    unittest.main()
