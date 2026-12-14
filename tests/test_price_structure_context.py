"""
MITS 360° - Price Structure & Volatility Context (Phase 2)
Isolated Unit, Safeguard, Real-Data, and Regression Invariance Tests.
Compatible with `python -m unittest`.
"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from engine.json_publisher import publish_all_json
from ingestion.historical_store import HistoricalStore
from ingestion.nse_universe import Nifty500Universe
from scoring.lifecycle import classify_lifecycle, derive_trend_status
from scoring.momentum_modules import compute_snapshot_features
from scoring.price_structure_context import (
    ATR_EXTENSION_CAUTION,
    MIN_HISTORY_SESSIONS,
    compute_20d_resistance_reference,
    compute_nifty500_regime_context,
    compute_price_structure_context,
    detect_corporate_action_anomalies,
    find_confirmed_swing_low,
)
from scoring.profiles import POSITIONAL_PROFILE, PROFILES, SWING_PROFILE, classify_momentum_score


def _make_synthetic_ohlcv(
    n_sessions: int = 140,
    base_price: float = 100.0,
    step: float = 0.25,
    symbol: str = "SYNTH",
) -> pd.DataFrame:
    dates = pd.bdate_range(end="2026-12-01", periods=n_sessions).strftime("%Y-%m-%d").tolist()
    rows = []
    for i, dt in enumerate(dates):
        close = base_price + i * step
        prev_close = base_price + (i - 1) * step if i > 0 else base_price
        rows.append(
            {
                "symbol": symbol,
                "trade_date": dt,
                "open": round(close - 0.5, 4),
                "high": round(close + 1.0, 4),
                "low": round(close - 1.0, 4),
                "close": round(close, 4),
                "prev_close": round(prev_close, 4),
                "volume": 100000.0,
                "turnover": 100000.0 * close,
            }
        )
    return pd.DataFrame(rows)


def _make_synthetic_nifty500(n_sessions: int = 100, bullish: bool = True) -> pd.DataFrame:
    dates = pd.bdate_range(end="2026-12-01", periods=n_sessions).strftime("%Y-%m-%d").tolist()
    rows = []
    for i, dt in enumerate(dates):
        close = 20000.0 + i * 25.0 if bullish else 22000.0 - i * 25.0
        rows.append(
            {
                "index_symbol": "NIFTY 500",
                "trade_date": dt,
                "open": close - 10.0,
                "high": close + 20.0,
                "low": close - 20.0,
                "close": close,
                "prev_close": close - 25.0 if bullish else close + 25.0,
            }
        )
    return pd.DataFrame(rows)


class TestPriceStructureContextUnit(unittest.TestCase):
    def test_manual_exact_formulas_and_causality(self):
        df = _make_synthetic_ohlcv(n_sessions=140, base_price=100.0, step=0.0)
        # Constant close=100, high=101, low=99 -> TR=2.0 every bar, ATR14=2.0
        # Inject confirmed swing low (k=3) at index -8 (low=90.0), and an unconfirmed dip at index -2 (low=85.0)
        # Causal k=3 must pick index -8 (bars -7, -6, -5 exist on right) and MUST ignore unconfirmed bar -2!
        df.loc[df.index[-8], "low"] = 90.0
        df.loc[df.index[-2], "low"] = 85.0

        # Inject 20D resistance high inside t-20..-1 at index -10 (high=112.0),
        # AND make latest session t (index -1) shoot up to close=115.0, high=115.5, low=114.5.
        # 20D Resistance MUST still report 112.0 from index -10 (never look-ahead / latest bar -1),
        # while close=115.0 puts CMP > +2.0 ATR above EMA20.
        df.loc[df.index[-10], "high"] = 112.0
        df.loc[df.index[-1], "high"] = 115.5
        df.loc[df.index[-1], "low"] = 114.5
        df.loc[df.index[-1], "close"] = 115.0

        regime = compute_nifty500_regime_context(_make_synthetic_nifty500(100, bullish=True))
        self.assertEqual(regime["status"], "BULL_CONSTRUCTIVE")

        ctx = compute_price_structure_context(df, regime)
        self.assertEqual(ctx["dataQuality"]["status"], "VALID")
        self.assertEqual(ctx["cmp"], 115.0)

        # Manual verification of EMA20, DMA50, ATR14 on this series:
        closes = df["close"].astype(float)
        highs = df["high"].astype(float)
        lows = df["low"].astype(float)
        prev_c = closes.shift(1)
        expected_ema20 = round(float(closes.ewm(span=20, adjust=False).mean().iloc[-1]), 2)
        expected_dma50 = round(float(closes.rolling(50).mean().iloc[-1]), 2)
        tr = np.maximum(highs - lows, np.maximum((highs - prev_c).abs(), (lows - prev_c).abs()))
        expected_atr14 = round(float(tr.rolling(14).mean().iloc[-1]), 2)

        self.assertEqual(ctx["ema20Extension"]["ema20"], expected_ema20)
        self.assertEqual(ctx["dma50Extension"]["dma50"], expected_dma50)
        self.assertEqual(ctx["atr14VolatilityBand"]["atr14"], expected_atr14)

        # Verify causal swing low ignored unconfirmed -2 bar (low=85) and selected -8 bar (low=90)
        self.assertEqual(ctx["swingLowReference"]["price"], 90.0)
        self.assertEqual(ctx["swingLowReference"]["date"], df.loc[df.index[-8], "trade_date"])
        self.assertEqual(ctx["swingLowReference"]["sessionsAgo"], 7)

        # Verify 20D resistance used t-20..t-1 high (112.0), not today's bar high (115.5)
        self.assertEqual(ctx["resistance20D"]["price"], 112.0)
        self.assertEqual(ctx["resistance20D"]["date"], df.loc[df.index[-10], "trade_date"])

        # Extension over EMA20 (> +2.0 ATR) triggers EXTENDED - CAUTION
        self.assertGreater(ctx["ema20Extension"]["atrExtension"], ATR_EXTENSION_CAUTION)
        self.assertEqual(ctx["ema20Extension"]["statusLabel"], "EXTENDED – CAUTION")

        # Volatility band equals CMP +/- 2.0 * ATR14
        raw_atr14 = float(tr.rolling(14).mean().iloc[-1])
        self.assertEqual(ctx["atr14VolatilityBand"]["lowerReference"], round(115.0 - 2.0 * raw_atr14, 2))
        self.assertEqual(ctx["atr14VolatilityBand"]["upperReference"], round(115.0 + 2.0 * raw_atr14, 2))
        self.assertEqual(ctx["atr14VolatilityBand"]["label"], "VOLATILITY REFERENCE BAND – NOT A STOP-LOSS")

    def test_insufficient_history_safeguard(self):
        df = _make_synthetic_ohlcv(n_sessions=MIN_HISTORY_SESSIONS - 10)
        regime = compute_nifty500_regime_context(_make_synthetic_nifty500(100, bullish=True))
        ctx = compute_price_structure_context(df, regime)
        self.assertEqual(ctx["dataQuality"]["status"], "INSUFFICIENT_HISTORY")
        self.assertIn("INSUFFICIENT HISTORY", ctx["dataQuality"]["label"])
        self.assertIsNone(ctx["ema20Extension"])
        self.assertIsNone(ctx["dma50Extension"])
        self.assertIsNone(ctx["swingLowReference"])
        self.assertIsNone(ctx["resistance20D"])
        self.assertIsNone(ctx["atr14VolatilityBand"])
        self.assertEqual(ctx["priceLadderLevels"], [])

    def test_corporate_action_window_vs_stale_prior_anomaly(self):
        regime = compute_nifty500_regime_context(_make_synthetic_nifty500(100, bullish=False))
        self.assertEqual(regime["status"], "CORRECTION_CHOP")

        # Case 1: Recent unadjusted split inside trailing 60 sessions -> suppressed
        df_recent = _make_synthetic_ohlcv(n_sessions=140, base_price=500.0, step=0.0)
        split_idx = len(df_recent) - 10
        df_recent.loc[split_idx:, ["open", "high", "low", "close"]] = df_recent.loc[split_idx:, ["open", "high", "low", "close"]] * 0.5
        ctx_recent = compute_price_structure_context(df_recent, regime)
        self.assertEqual(ctx_recent["dataQuality"]["status"], "CORPORATE_ACTION_WARNING")
        self.assertEqual(len(ctx_recent["dataQuality"]["windowAnomalies"]), 1)
        self.assertIsNone(ctx_recent["ema20Extension"])
        self.assertIsNone(ctx_recent["atr14VolatilityBand"])

        # Case 2: Older split 100 sessions ago (outside trailing 60 sessions) -> valid with note, not blacklisted
        df_old = _make_synthetic_ohlcv(n_sessions=160, base_price=500.0, step=0.0)
        old_split_idx = 40  # 120 bars before latest
        df_old.loc[old_split_idx:, ["open", "high", "low", "close"]] = df_old.loc[old_split_idx:, ["open", "high", "low", "close"]] * 0.5
        ctx_old = compute_price_structure_context(df_old, regime)
        self.assertEqual(ctx_old["dataQuality"]["status"], "VALID")
        self.assertEqual(ctx_old["dataQuality"]["priorAnomaliesCount"], 1)
        self.assertEqual(len(ctx_old["dataQuality"]["warnings"]), 1)
        self.assertIsNotNone(ctx_old["ema20Extension"])

    def test_missing_or_invalid_data_explicit_none_never_zero(self):
        regime_empty = compute_nifty500_regime_context(pd.DataFrame())
        self.assertEqual(regime_empty["status"], "UNAVAILABLE")
        self.assertIsNone(regime_empty["close"])
        self.assertIsNone(regime_empty["dma50"])

        regime_short = compute_nifty500_regime_context(_make_synthetic_nifty500(40, bullish=True))
        self.assertEqual(regime_short["status"], "INSUFFICIENT_HISTORY")
        self.assertIsNone(regime_short["dma50"])

        ctx_empty = compute_price_structure_context(pd.DataFrame(), regime_empty)
        self.assertEqual(ctx_empty["dataQuality"]["status"], "UNAVAILABLE")
        self.assertIsNone(ctx_empty["cmp"])
        self.assertIsNone(ctx_empty["ema20Extension"])


class TestPriceStructureRealDataAndRegression(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        store = HistoricalStore()
        cls.stocks_df = store.load_stocks()
        cls.indices_df = store.load_indices()
        cls.universe_df = Nifty500Universe().load_universe()
        cls.published_dir = ROOT_DIR / "data" / "published"

    def test_real_nse_eod_representative_cases(self):
        # 1. Dynamic structural invariants on the latest stored EOD session (resilient across daily price action)
        latest_dt = str(self.stocks_df["trade_date"].max())
        regime_latest = compute_nifty500_regime_context(self.indices_df, as_of_date=latest_dt)
        self.assertIn(regime_latest["status"], ("BULL_CONSTRUCTIVE", "CORRECTION_CHOP"))
        self.assertEqual(regime_latest["eodDate"], latest_dt)

        div_latest = compute_price_structure_context(
            self.stocks_df[self.stocks_df["symbol"] == "DIVISLAB"],
            regime_latest,
            as_of_date=latest_dt,
        )
        self.assertEqual(div_latest["dataQuality"]["status"], "VALID")
        self.assertIsNotNone(div_latest["ema20Extension"])
        self.assertIsNotNone(div_latest["dma50Extension"])
        self.assertIsNotNone(div_latest["atr14VolatilityBand"])
        self.assertIsNotNone(div_latest["resistance20D"])

        # 2. Pinned immutable historical NSE snapshot (2026-12-04) verifying condition-specific edge cases
        # without breaking when live market prices or session counts advance on subsequent trading days.
        pinned_dt = "2026-12-04"
        regime = compute_nifty500_regime_context(self.indices_df, as_of_date=pinned_dt)
        self.assertIn(regime["status"], ("BULL_CONSTRUCTIVE", "CORRECTION_CHOP"))
        self.assertEqual(regime["eodDate"], pinned_dt)

        def get_ctx(sym: str, as_of: str = pinned_dt):
            sdf = self.stocks_df[self.stocks_df["symbol"] == sym]
            self.assertFalse(sdf.empty, f"Expected symbol {sym} in historical store")
            return compute_price_structure_context(sdf, regime, as_of_date=as_of)

        # Leader stock -> VALID, above DMA50
        laurus = get_ctx("LAURUSLABS")
        self.assertEqual(laurus["dataQuality"]["status"], "VALID")
        self.assertIsNotNone(laurus["ema20Extension"])
        self.assertIsNotNone(laurus["dma50Extension"])
        self.assertIsNotNone(laurus["atr14VolatilityBand"])
        self.assertIsNotNone(laurus["resistance20D"])

        # Extended stock (> +2.0 ATR on 2026-12-04)
        glen = get_ctx("GLENMARK")
        self.assertEqual(glen["dataQuality"]["status"], "VALID")
        self.assertGreater(glen["ema20Extension"]["atrExtension"], 2.0)
        self.assertEqual(glen["ema20Extension"]["statusLabel"], "EXTENDED – CAUTION")

        # Insufficient history stock (< 126 sessions on 2026-12-04, VAML had 119 sessions)
        vaml = get_ctx("VAML")
        self.assertEqual(vaml["dataQuality"]["status"], "INSUFFICIENT_HISTORY")
        self.assertLess(vaml["dataQuality"]["sessionsAvailable"], MIN_HISTORY_SESSIONS)
        self.assertIsNone(vaml["ema20Extension"])

        # Recent corporate-action discontinuity stock (TECHM unadjusted discontinuity in Nov 2026)
        techm = get_ctx("TECHM")
        self.assertEqual(techm["dataQuality"]["status"], "CORPORATE_ACTION_WARNING")
        self.assertTrue(len(techm["dataQuality"]["windowAnomalies"]) >= 1)
        self.assertIsNone(techm["atr14VolatilityBand"])

        # Older historical discontinuity > 60 sessions prior (VEDL in Apr 2026) stays VALID
        vedl = get_ctx("VEDL")
        self.assertEqual(vedl["dataQuality"]["status"], "VALID")
        self.assertGreaterEqual(vedl["dataQuality"]["priorAnomaliesCount"], 1)

    def test_existing_momentum_engine_regression_invariance_and_json_publisher(self):
        # Verify production scoring on stored EOD data matches untouched data/published rankings identically
        prod_swing = json.loads((self.published_dir / "swing_rankings.json").read_text(encoding="utf-8"))
        prod_pos = json.loads((self.published_dir / "positional_rankings.json").read_text(encoding="utf-8"))
        latest_date = prod_swing["meta"]["eodDate"]

        sw_df = compute_snapshot_features(self.stocks_df, self.indices_df, self.universe_df, latest_date, SWING_PROFILE)
        po_df = compute_snapshot_features(self.stocks_df, self.indices_df, self.universe_df, latest_date, POSITIONAL_PROFILE)

        for prof_name, calc_df, prod_feed in (("swing", sw_df, prod_swing), ("positional", po_df, prod_pos)):
            calc_records = {r["symbol"]: r for r in calc_df.to_dict("records")}
            prod_records = {r["symbol"]: r for r in prod_feed["records"]}
            self.assertEqual(set(calc_records.keys()), set(prod_records.keys()))
            for sym, p_rec in prod_records.items():
                c_rec = calc_records[sym]
                # json_publisher publishes momentumScore rounded to 1 decimal place
                self.assertEqual(round(float(c_rec["momentumScore"]), 1), round(float(p_rec["momentumScore"]), 1))
                self.assertEqual(int(c_rec["rank"]), int(p_rec["rank"]))
                self.assertEqual(c_rec["eligibilityStatus"], p_rec["eligibilityStatus"])

        # Build lightweight enriched DataFrames for representative subset to verify publish_all_json end-to-end
        sample_syms = {"LAURUSLABS", "GLENMARK", "TECHM", "VAML", "VEDL"}
        sample_stocks_df = self.stocks_df[self.stocks_df["symbol"].isin(sample_syms)].copy()
        scoring_results = {
            "latest_date": latest_date,
            "trade_dates": sorted(sample_stocks_df["trade_date"].unique().tolist()),
            "profiles": {},
            "history_trajectories": {"swing": {}, "positional": {}},
        }
        for prof_name, raw_df, prod_feed in (("swing", sw_df, prod_swing), ("positional", po_df, prod_pos)):
            prod_map = {r["symbol"]: r for r in prod_feed["records"]}
            rows = []
            for r in raw_df[raw_df["symbol"].isin(sample_syms)].to_dict("records"):
                p = prod_map[r["symbol"]]
                r["previousRank"] = p.get("previousRank")
                r["rankChange"] = p.get("rankChange")
                r["scoreChange"] = p.get("scoreChange")
                r["rsChange"] = p.get("rsChange")
                r["prevClassification"] = p.get("prevClassification")
                r["lifecycleStage"] = p.get("lifecycleStage")
                r["trendStatus"] = derive_trend_status(r)
                r["classification"] = classify_momentum_score(float(r["momentumScore"]))
                rows.append(r)
                scoring_results["history_trajectories"][prof_name][r["symbol"]] = [{"date": latest_date, "rank": int(r["rank"])}]
            scoring_results["profiles"][prof_name] = {
                "config": PROFILES[prof_name],
                "prev_date": latest_date,
                "df": pd.DataFrame(rows),
            }

        # Verify publish_all_json writes optional priceStructureContext to a temp directory
        # without altering top-level scoring/ranks or touching data/published/
        with tempfile.TemporaryDirectory() as td:
            tmp_pub = Path(td)
            publish_all_json(
                scoring_results=scoring_results,
                stocks_df=sample_stocks_df,
                indices_df=self.indices_df,
                published_dir=tmp_pub,
                include_price_structure=True,
            )
            tmp_swing = json.loads((tmp_pub / "swing_rankings.json").read_text(encoding="utf-8"))
            self.assertEqual(len(tmp_swing["records"]), len(sample_syms))
            laurus_rec = [r for r in tmp_swing["records"] if r["symbol"] == "LAURUSLABS"][0]
            prod_laurus = [r for r in prod_swing["records"] if r["symbol"] == "LAURUSLABS"][0]
            self.assertEqual(laurus_rec["momentumScore"], prod_laurus["momentumScore"])
            self.assertEqual(laurus_rec["rank"], prod_laurus["rank"])

            laurus_detail = json.loads((tmp_pub / "stock_details" / "LAURUSLABS.json").read_text(encoding="utf-8"))
            self.assertIn("priceStructureContext", laurus_detail)
            self.assertEqual(laurus_detail["priceStructureContext"]["eodDate"], latest_date)
            self.assertEqual(laurus_detail["symbol"], "LAURUSLABS")

        # Verify include_price_structure=False preserves legacy Stock Detail schema without priceStructureContext
        with tempfile.TemporaryDirectory() as td_off:
            tmp_off = Path(td_off)
            publish_all_json(
                scoring_results=scoring_results,
                stocks_df=sample_stocks_df,
                indices_df=self.indices_df,
                published_dir=tmp_off,
                include_price_structure=False,
            )
            laurus_legacy = json.loads((tmp_off / "stock_details" / "LAURUSLABS.json").read_text(encoding="utf-8"))
            self.assertNotIn("priceStructureContext", laurus_legacy)


if __name__ == "__main__":
    unittest.main()
