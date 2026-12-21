import json
from pathlib import Path
import unittest

import numpy as np
import pandas as pd

from scoring.darvas_box import (
    DARVAS_VOL_CONFIRM_MULT,
    STATUS_BREAKOUT,
    STATUS_CONFIRMED,
    STATUS_FORMING,
    STATUS_INVALIDATED,
    compute_darvas_box_snapshot,
    evaluate_darvas_box,
)
from scripts.validate_published_json import validate_published_outputs


def _make_ohlcv(rows):
    dates = pd.bdate_range("2026-01-01", periods=len(rows)).strftime("%Y-%m-%d").tolist()
    return pd.DataFrame(
        [
            {
                "symbol": "TEST",
                "trade_date": dt,
                "open": float(o),
                "high": float(h),
                "low": float(l),
                "close": float(c),
                "volume": float(v),
            }
            for dt, (o, h, l, c, v) in zip(dates, rows)
        ]
    )


class TestDarvasBoxUnit(unittest.TestCase):
    def _base_uptrend(self, n=56, start=100.0, step=1.0):
        rows = []
        for i in range(n):
            p = start + i * step
            rows.append((p - 0.5, p + 1.0, p - 1.0, p, 100000.0))
        return rows

    def test_top_reset_and_unconfirmed_bottom_cannot_trigger_false_breakout(self):
        rows = self._base_uptrend(56, start=100.0, step=1.0)
        # Bar 56 (t0): new 50D high 160, low 150, close 158 (> SMA50)
        rows.append((155, 160, 150, 158, 120000))
        # Bar 53: higher high 164 BEFORE top confirmation -> resets Box Top to 164
        rows.append((158, 164, 156, 162, 120000))
        # Bars 54-56: 3 lower highs (<= 164), confirming Box Top = 164, while setting lower lows
        rows.append((161, 163, 155, 156, 100000))
        rows.append((156, 160, 152, 153, 100000))
        rows.append((153, 158, 148, 149, 100000))  # new lowest low 148 on bar 56 -> Box Bottom NOT confirmed yet!

        # Check right at bar 56: must be Box Forming (NOT Box Confirmed)
        df_56 = _make_ohlcv(rows)
        res_56 = evaluate_darvas_box(df_56)
        self.assertIsNotNone(res_56)
        self.assertEqual(res_56["uiStatus"], STATUS_FORMING)
        self.assertEqual(res_56["boxTop"], 164.0)
        self.assertIsNone(res_56["botConfirmedDate"])

        # Bar 57: sudden close 166 > 164 while Box Bottom was still unconfirmed -> MUST NOT emit Breakout Confirmed!
        df_pierce = _make_ohlcv(rows + [(150, 167, 149, 166, 200000)])
        res_pierce = evaluate_darvas_box(df_pierce)
        self.assertIsNotNone(res_pierce)
        self.assertNotEqual(res_pierce["uiStatus"], STATUS_BREAKOUT)
        self.assertEqual(res_pierce["uiStatus"], STATUS_FORMING)
        self.assertEqual(res_pierce["boxTop"], 167.0)

    def test_confirmed_box_normal_volume_breakout_and_no_repeat_trigger(self):
        rows = self._base_uptrend(56, start=100.0, step=1.0)
        # Peak bar: High=165, Low=154, Close=160
        rows.append((158, 165, 154, 160, 100000))
        # 3 sessions holding High <= 165 and Low >= 154 -> confirms BOTH Top (165) and Bottom (154), Height=6.67%
        rows.append((159, 163, 155, 157, 100000))
        rows.append((157, 162, 155, 158, 100000))
        rows.append((158, 164, 156, 161, 100000))

        df_conf = _make_ohlcv(rows)
        res_conf = evaluate_darvas_box(df_conf)
        self.assertIsNotNone(res_conf)
        self.assertEqual(res_conf["uiStatus"], STATUS_CONFIRMED)
        self.assertEqual(res_conf["boxTop"], 165.0)
        self.assertEqual(res_conf["boxBottom"], 154.0)

        # Breakout bar with NORMAL volume (1.1x < 1.5x): MUST still qualify as Breakout Confirmed!
        df_bo1 = _make_ohlcv(rows + [(161, 168, 160, 167, 110000)])
        res_bo1 = evaluate_darvas_box(df_bo1)
        self.assertIsNotNone(res_bo1)
        self.assertEqual(res_bo1["uiStatus"], STATUS_BREAKOUT)
        self.assertTrue(res_bo1["isFreshBreakoutToday"])
        self.assertFalse(res_bo1["volumeConfirmed"])
        self.assertLess(res_bo1["volumeRatio"], DARVAS_VOL_CONFIRM_MULT)
        first_bo_date = res_bo1["breakoutDate"]

        # Next day closes higher (167.5) without pulling back to start a higher box -> breakoutDate MUST NOT repeat/shift!
        df_bo2 = _make_ohlcv(rows + [(161, 168, 160, 167, 110000), (167, 168, 165, 167.5, 220000)])
        res_bo2 = evaluate_darvas_box(df_bo2)
        self.assertEqual(res_bo2["uiStatus"], STATUS_BREAKOUT)
        self.assertEqual(res_bo2["breakoutDate"], first_bo_date)
        self.assertFalse(res_bo2["isFreshBreakoutToday"])

    def test_high_volume_confirmed_flag_and_invalidation(self):
        rows = self._base_uptrend(56, start=100.0, step=1.0)
        rows.append((158, 165, 154, 160, 100000))
        rows.append((159, 163, 155, 157, 100000))
        rows.append((157, 162, 155, 158, 100000))
        rows.append((158, 164, 156, 161, 100000))

        # High-volume breakout (2.0x avg vol >= 1.5x)
        df_hv = _make_ohlcv(rows + [(162, 170, 161, 168, 200000)])
        res_hv = evaluate_darvas_box(df_hv)
        self.assertEqual(res_hv["uiStatus"], STATUS_BREAKOUT)
        self.assertTrue(res_hv["volumeConfirmed"])
        self.assertGreaterEqual(res_hv["volumeRatio"], DARVAS_VOL_CONFIRM_MULT)

        # Breakdown below Box Bottom (close 150 < 154) -> Box Invalidated
        df_inv = _make_ohlcv(rows + [(156, 157, 149, 150, 150000)])
        res_inv = evaluate_darvas_box(df_inv)
        self.assertEqual(res_inv["uiStatus"], STATUS_INVALIDATED)
        self.assertIsNotNone(res_inv["invalidDate"])

    def test_corporate_action_discontinuity_and_lookahead_safety(self):
        rows = self._base_uptrend(60, start=100.0, step=1.0)
        # Unadjusted 1:1 split discontinuity on bar 60 (open 80 vs prev_close 159 -> ratio ~0.50 <= 0.65)
        rows.append((80, 82, 78, 81, 300000))
        df_disc = _make_ohlcv(rows)
        res_disc = evaluate_darvas_box(df_disc)
        self.assertIsNotNone(res_disc)
        self.assertEqual(res_disc["uiStatus"], "DISCONTINUITY_SKIPPED")

        # Causal as_of_date check: adding future crash must NOT change earlier confirmed box snapshot
        clean_rows = self._base_uptrend(56, start=100.0, step=1.0) + [
            (158, 165, 154, 160, 100000),
            (159, 163, 155, 157, 100000),
            (157, 162, 155, 158, 100000),
            (158, 164, 156, 161, 100000),
        ]
        df_future = _make_ohlcv(clean_rows + [(156, 157, 140, 142, 300000)])
        as_of_before = str(df_future["trade_date"].iloc[-2])
        res_before = evaluate_darvas_box(df_future, as_of_date=as_of_before)
        res_exact = evaluate_darvas_box(df_future.iloc[:-1], as_of_date=as_of_before)
        self.assertEqual(res_before, res_exact)
        self.assertEqual(res_before["uiStatus"], STATUS_CONFIRMED)


class TestDarvasBoxRealDataAndPublisher(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parent.parent
        cls.published_dir = root / "data" / "published"
        cls.stocks_df = pd.read_parquet(root / "data" / "historical" / "stocks_ohlcv.parquet")
        with open(cls.published_dir / "manifest.json", encoding="utf-8") as f:
            cls.manifest = json.load(f)
        with open(cls.published_dir / "swing_rankings.json", encoding="utf-8") as f:
            cls.swing_df = pd.DataFrame(json.load(f)["records"])
        cls.eod_date = cls.manifest["eodDate"]

    def test_published_darvas_box_matches_parquet_and_no_volume_gate_excludes_breakouts(self):
        db_path = self.published_dir / "darvas_box.json"
        self.assertTrue(db_path.exists(), "Published darvas_box.json must exist")
        with open(db_path, encoding="utf-8") as f:
            published = json.load(f)

        recomp = compute_darvas_box_snapshot(
            stocks_df=self.stocks_df,
            meta_df=self.swing_df,
            as_of_date=self.eod_date,
        )
        self.assertEqual(published["summary"], recomp["summary"])
        self.assertEqual(published["records"], recomp["records"])
        self.assertFalse(published["methodology"]["volumeConfirmMandatoryForBreakout"])
        self.assertIn("darvas_box.json", self.manifest["endpoints"])

        val_summary = validate_published_outputs(self.published_dir)
        self.assertEqual(val_summary["darvas_box.json"]["eodDate"], self.eod_date)

    def test_zero_repainting_between_latest_and_prior_session(self):
        dates = sorted(self.stocks_df["trade_date"].astype(str).unique())
        self.assertGreater(len(dates), 2)
        prev_date = dates[-2]
        snap_prev = compute_darvas_box_snapshot(self.stocks_df, self.swing_df, prev_date)
        snap_curr = compute_darvas_box_snapshot(self.stocks_df, self.swing_df, self.eod_date)

        prev_bo = {r["symbol"]: r["breakoutDate"] for r in snap_prev["records"] if r["status"] == STATUS_BREAKOUT}
        for rec in snap_curr["records"]:
            if rec["status"] == STATUS_BREAKOUT and rec["symbol"] in prev_bo:
                self.assertEqual(rec["breakoutDate"], prev_bo[rec["symbol"]])


if __name__ == "__main__":
    unittest.main()
