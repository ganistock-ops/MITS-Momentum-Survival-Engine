import json
from pathlib import Path
import unittest

import pandas as pd

from scoring.vcp_momentum import (
    STATUS_BREAKOUT,
    STATUS_CONFIRMED,
    STATUS_DEVELOPING,
    STATUS_INVALIDATED,
    STATUS_NEAR_PIVOT,
    VCP_BREAKOUT_VOL_CONFIRM_MULT,
    compute_vcp_momentum_snapshot,
    evaluate_vcp_stock,
)
from scripts.validate_published_json import validate_published_outputs


def _make_df(rows):
    dates = pd.bdate_range("2025-11-01", periods=len(rows)).strftime("%Y-%m-%d").tolist()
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


def _stage2_base(n=225):
    rows = []
    for i in range(n):
        c = 100.0 + i * 0.55
        rows.append((c - 0.5, c + 1.0, c - 1.0, c, 100000.0))
    return rows


def _valid_two_contraction_rows():
    rows = _stage2_base(225)
    # Peak H1 = 232, then contraction C1 down to L1 = 190 (~18.1% depth), then rebound to H2 = 228
    # Note: keep bounce closes near/above SMA50 (~208-215) at setup completion
    seq = [
        # H1 peak & confirmation (k=2)
        (225, 228, 224, 227, 110000),
        (228, 232, 225, 229, 120000),
        (228, 230, 220, 221, 95000),
        (220, 222, 210, 211, 90000),
        # L1 trough = 190 & confirmation (k=2)
        (210, 211, 195, 196, 85000),
        (196, 198, 190, 192, 80000),
        (192, 204, 192, 203, 90000),
        (203, 215, 202, 214, 95000),
        # Rebound to H2 = 228 & confirmation (k=2)
        (215, 224, 214, 222, 95000),
        (222, 228, 220, 226, 95000),
        (225, 227, 218, 219, 55000),
        (219, 222, 215, 216, 45000),
        # L2 trough = 212 (~7.02% depth vs C1 18.10%) with clear dry-up (40k vs ~100k prior avg)
        (216, 218, 212, 214, 40000),
        (214, 219, 213, 218, 40000),
        (218, 222, 216, 221, 40000),  # Near pivot: 221 vs 228 (-3.07%)
    ]
    return rows + seq


class TestVcpMomentumUnit(unittest.TestCase):
    def test_valid_progressive_contractions_near_pivot_and_breakout_without_vol_gate(self):
        base_rows = _valid_two_contraction_rows()
        df_np = _make_df(base_rows)
        res_np = evaluate_vcp_stock(df_np)
        self.assertIsNotNone(res_np)
        self.assertEqual(res_np["uiStatus"], STATUS_NEAR_PIVOT)
        self.assertEqual(res_np["numContractions"], 2)
        self.assertEqual(res_np["pivotPrice"], 228.0)
        self.assertLess(res_np["contractions"][1]["depthPct"], res_np["contractions"][0]["depthPct"])
        self.assertLessEqual(res_np["volumeDryupRatio"], 0.90)

        # Normal volume breakout (1.1x < 1.5x): must still trigger Breakout Confirmed!
        df_bo = _make_df(base_rows + [(222, 232, 221, 231, 105000)])
        res_bo = evaluate_vcp_stock(df_bo)
        self.assertEqual(res_bo["uiStatus"], STATUS_BREAKOUT)
        self.assertFalse(res_bo["volumeConfirmed"])
        self.assertTrue(res_bo["isFreshBreakoutToday"])
        first_bo_date = res_bo["breakoutDate"]

        # Subsequent close above same pivot must NOT repaint or re-trigger breakoutDate
        df_bo2 = _make_df(base_rows + [(222, 232, 221, 231, 105000), (231, 236, 230, 235, 190000)])
        res_bo2 = evaluate_vcp_stock(df_bo2)
        self.assertEqual(res_bo2["uiStatus"], STATUS_BREAKOUT)
        self.assertEqual(res_bo2["breakoutDate"], first_bo_date)
        self.assertFalse(res_bo2["isFreshBreakoutToday"])

        # High volume breakout (>= 1.5x) marks volumeConfirmed=True
        df_hv = _make_df(base_rows + [(222, 232, 221, 231, 180000)])
        res_hv = evaluate_vcp_stock(df_hv)
        self.assertEqual(res_hv["uiStatus"], STATUS_BREAKOUT)
        self.assertTrue(res_hv["volumeConfirmed"])
        self.assertGreaterEqual(res_hv["breakoutVolRatio"], VCP_BREAKOUT_VOL_CONFIRM_MULT)

    def test_post_breakout_invalidation_4pct_mits_rule_and_contraction_floor(self):
        base_rows = _valid_two_contraction_rows()
        # Breakout bar closes at 231 above pivot 228 (finalContractionLow = 212)
        bo_rows = base_rows + [(222, 232, 221, 231, 160000)]

        # MITS 4% risk rule: 0.96 * 228 = 218.88. Closing at 217 (> 212 floor, < 218.88) MUST invalidate!
        df_stop4 = _make_df(bo_rows + [(229, 229, 216, 217, 130000)])
        res_stop4 = evaluate_vcp_stock(df_stop4)
        self.assertEqual(res_stop4["uiStatus"], STATUS_INVALIDATED)
        self.assertIn("MITS risk rule", res_stop4["invalidReason"])

        # Closing below final contraction low (212) MUST also invalidate
        df_floor = _make_df(bo_rows + [(220, 221, 209, 210, 140000)])
        res_floor = evaluate_vcp_stock(df_floor)
        self.assertEqual(res_floor["uiStatus"], STATUS_INVALIDATED)

    def test_non_progressive_and_single_contraction_never_confirm_vcp(self):
        rows = _stage2_base(225)
        # Only 1 contraction -> Contractions Developing (never VCP Setup Confirmed / Near Pivot)
        one_c = rows + [
            (225, 232, 224, 229, 100000),
            (228, 230, 218, 219, 90000),
            (218, 220, 205, 206, 80000),
            (206, 212, 207, 211, 70000),
            (211, 220, 210, 219, 45000),
        ]
        res_one = evaluate_vcp_stock(_make_df(one_c))
        self.assertIsNotNone(res_one)
        self.assertEqual(res_one["uiStatus"], STATUS_DEVELOPING)
        self.assertEqual(res_one["numContractions"], 1)

        # Non-progressive: C1 = ~10% (230 -> 207), C2 widens to ~16% (226 -> 190) -> must NOT confirm!
        non_prog = rows + [
            (225, 230, 224, 228, 100000),
            (227, 228, 215, 216, 90000),
            (215, 217, 207, 208, 85000),
            (208, 220, 208, 219, 90000),
            (219, 226, 217, 224, 95000),
            (223, 224, 205, 206, 90000),
            (205, 207, 190, 192, 85000),
            (193, 210, 193, 209, 50000),
            (209, 218, 208, 217, 45000),
        ]
        res_np = evaluate_vcp_stock(_make_df(non_prog))
        self.assertNotIn(res_np["uiStatus"], (STATUS_CONFIRMED, STATUS_NEAR_PIVOT, STATUS_BREAKOUT))

    def test_insufficient_history_discontinuity_and_lookahead_safety(self):
        short_df = _make_df(_stage2_base(180))
        res_short = evaluate_vcp_stock(short_df)
        self.assertEqual(res_short["uiStatus"], "INSUFFICIENT_HISTORY")

        disc_rows = _stage2_base(225) + [(110, 112, 108, 111, 200000)]  # open/prev_close ~ 0.49 <= 0.65
        res_disc = evaluate_vcp_stock(_make_df(disc_rows))
        self.assertEqual(res_disc["uiStatus"], "DISCONTINUITY_SKIPPED")

        # Causal lookahead check: future breakout/crash must not alter earlier Near Pivot snapshot
        full_df = _make_df(_valid_two_contraction_rows() + [(222, 235, 221, 234, 250000)])
        prior_dt = str(full_df["trade_date"].iloc[-2])
        res_asof = evaluate_vcp_stock(full_df, as_of_date=prior_dt)
        res_trunc = evaluate_vcp_stock(full_df.iloc[:-1], as_of_date=prior_dt)
        self.assertEqual(res_asof, res_trunc)
        self.assertEqual(res_asof["uiStatus"], STATUS_NEAR_PIVOT)


class TestVcpRealDataAndPublisher(unittest.TestCase):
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

    def test_published_vcp_matches_parquet_and_validates(self):
        vcp_path = self.published_dir / "vcp_momentum.json"
        self.assertTrue(vcp_path.exists(), "Published vcp_momentum.json must exist")
        with open(vcp_path, encoding="utf-8") as f:
            pub = json.load(f)

        rsi_map = {str(r["symbol"]): r.get("rsi14") for _, r in self.swing_df.iterrows()}
        recomp = compute_vcp_momentum_snapshot(
            stocks_df=self.stocks_df,
            meta_df=self.swing_df,
            as_of_date=self.eod_date,
            rsi14_map=rsi_map,
        )
        self.assertEqual(pub["summary"], recomp["summary"])
        self.assertEqual(pub["records"], recomp["records"])
        self.assertFalse(pub["methodology"]["volumeConfirmMandatoryForBreakout"])
        self.assertIn("4% pivot rule", pub["methodology"]["postBreakoutInvalidationRule"])
        self.assertIn("vcp_momentum.json", self.manifest["endpoints"])

        val_summary = validate_published_outputs(self.published_dir)
        self.assertEqual(val_summary["vcp_momentum.json"]["eodDate"], self.eod_date)

    def test_zero_repainting_between_prior_and_latest_eod(self):
        dates = sorted(self.stocks_df["trade_date"].astype(str).unique())
        prev_dt = dates[-2]
        snap_prev = compute_vcp_momentum_snapshot(self.stocks_df, self.swing_df, prev_dt)
        snap_curr = compute_vcp_momentum_snapshot(self.stocks_df, self.swing_df, self.eod_date)

        prev_bo = {r["symbol"]: r["breakoutDate"] for r in snap_prev["records"] if r["status"] == STATUS_BREAKOUT}
        for rec in snap_curr["records"]:
            if rec["status"] == STATUS_BREAKOUT and rec["symbol"] in prev_bo:
                self.assertEqual(rec["breakoutDate"], prev_bo[rec["symbol"]])


if __name__ == "__main__":
    unittest.main()
