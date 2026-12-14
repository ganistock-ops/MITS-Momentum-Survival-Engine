"""
MITS 360° - Momentum Survival Engine
Phase 2 Comprehensive Test Suite (Compatible with both `unittest` and `pytest`).
"""

import io
import json
import sys
import tempfile
import unittest
import zipfile
from datetime import date
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pandas as pd

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from engine.json_publisher import sanitize_json
from engine.pipeline import run_pipeline
from ingestion.bhavcopy_downloader import BhavcopyDownloader
from ingestion.historical_store import HistoricalStore
from ingestion.index_downloader import IndexDownloader
from ingestion.nse_universe import Nifty500Universe
from scoring.eligibility import evaluate_eligibility
from scoring.lifecycle import classify_lifecycle
from scoring.momentum_modules import _percentile_normalize, compute_snapshot_features
from scoring.profiles import POSITIONAL_PROFILE, SWING_PROFILE, classify_momentum_score
from scripts.validate_published_json import validate_published_outputs


def _make_sample_udiff_zip(csv_body: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("BhavCopy_NSE_CM_0_0_0_20261127_F_0000.csv", csv_body)
    return buf.getvalue()


class TestMomentumSurvivalEngine(unittest.TestCase):
    def test_udiff_bhavcopy_parsing_and_filtering(self):
        csv_body = (
            "TradDt,TckrSymb,SctySrs,OpnPric,HghPric,LwPric,ClsPric,PrvsClsgPric,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd\n"
            "2026-11-27,INFY,EQ,1850,1880,1840,1875,1845,5000000,9375000000,120000\n"
            "2026-11-27,INFY,EQ,1850,1880,1840,1875,1845,5000000,9375000000,120000\n"
            "2026-11-27,BIRET,RR,280,285,279,284,280,10000,2840000,100\n"
            "2026-11-27,NON500,EQ,100,105,99,102,100,5000,510000,50\n"
            "2026-11-27,TCS,EQ,-10,100,90,95,95,1000,95000,10\n"
        )
        zip_bytes = _make_sample_udiff_zip(csv_body)
        dl = BhavcopyDownloader()
        extracted = dl.validate_and_extract_zip(zip_bytes)
        records, actual_dt, raw_cnt = dl.parse_udiff_csv(extracted, allowed_symbols={"INFY", "TCS", "BIRET"})

        self.assertEqual(raw_cnt, 5)
        self.assertEqual(actual_dt, "2026-11-27")
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["symbol"], "INFY")
        self.assertEqual(records[0]["close"], 1875.0)

    def test_nifty500_universe_filtering_eq_only_dedup(self):
        raw_df = pd.DataFrame(
            [
                {"Symbol": "INFY", "Company Name": "Infosys Ltd", "Industry": "IT", "Series": "EQ"},
                {"Symbol": "infy ", "Company Name": "Infosys Ltd", "Industry": "IT", "Series": "EQ"},
                {"Symbol": "BIRET", "Company Name": "Brookfield REIT", "Industry": "Realty", "Series": "RR"},
                {"Symbol": "TCS", "Company Name": "TCS Ltd", "Industry": "IT", "Series": "EQ"},
            ]
        )
        cleaned = Nifty500Universe()._normalize_raw_nifty500(raw_df)
        self.assertEqual(cleaned["symbol"].tolist(), ["INFY", "TCS"])

    def test_historical_append_duplicate_detection_and_preservation(self):
        with tempfile.TemporaryDirectory() as td:
            tmp_path = Path(td)
            store = HistoricalStore(
                stocks_parquet=tmp_path / "stocks.parquet",
                indices_parquet=tmp_path / "indices.parquet",
                daily_stocks_dir=tmp_path / "daily_s",
                daily_indices_dir=tmp_path / "daily_i",
            )
            day1 = [{"symbol": "INFY", "trade_date": "2026-11-26", "open": 100, "high": 105, "low": 99, "close": 104, "prev_close": 100, "volume": 1000, "turnover": 104000}]
            day2 = [
                {"symbol": "INFY", "trade_date": "2026-11-26", "open": 100, "high": 105, "low": 99, "close": 104, "prev_close": 100, "volume": 1000, "turnover": 104000},
                {"symbol": "INFY", "trade_date": "2026-11-27", "open": 104, "high": 108, "low": 103, "close": 107, "prev_close": 104, "volume": 1200, "turnover": 128400},
            ]
            r1 = store.append_stock_records(day1)
            r2 = store.append_stock_records(day2)
            df = store.load_stocks()
            self.assertEqual(r1["added_new"], 1)
            self.assertEqual(r2["added_new"], 1)
            self.assertEqual(len(df), 2)
            self.assertEqual(df["trade_date"].tolist(), ["2026-11-26", "2026-11-27"])

    def test_holiday_or_missing_eod_aborts_without_fake_data(self):
        # Weekend or NSE holiday must return NO_NEW_EOD_AVAILABLE and preserve existing latest EOD date
        expected_latest = HistoricalStore().get_latest_stock_date()
        with patch.object(Nifty500Universe, "refresh_from_nse", return_value=False), \
             patch.object(BhavcopyDownloader, "download_eod", return_value=None), \
             patch.object(IndexDownloader, "download_eod", return_value=None):
            res = run_pipeline(mode="daily", target_date=date(2026, 11, 29))
            self.assertEqual(res["status"], "NO_NEW_EOD_AVAILABLE")
            self.assertEqual(res["latest_historical_date"], expected_latest)
            self.assertEqual(HistoricalStore().get_latest_stock_date(), expected_latest)

    def test_percentile_normalization_preserves_nan_and_handles_outliers(self):
        s = pd.Series([10.0, 20.0, 30.0, 10000.0, np.nan])
        norm = _percentile_normalize(s, higher_is_better=True)
        self.assertTrue(pd.isna(norm.iloc[4]))
        self.assertGreater(norm.iloc[3], norm.iloc[2])
        self.assertGreater(norm.iloc[2], norm.iloc[1])
        self.assertGreater(norm.iloc[1], norm.iloc[0])

    def test_eligibility_separate_from_score(self):
        self.assertEqual(evaluate_eligibility(200, True, 25.0, 0)["status"], "Eligible")
        self.assertEqual(evaluate_eligibility(90, True, 25.0, 0)["status"], "Watch")
        self.assertEqual(evaluate_eligibility(200, False, 25.0, 0)["status"], "Disqualified")
        self.assertEqual(evaluate_eligibility(200, True, 1.2, 0)["status"], "Disqualified")

    def test_momentum_classification_and_lifecycle(self):
        self.assertEqual(classify_momentum_score(88.0), "Elite Momentum")
        self.assertEqual(classify_momentum_score(78.0), "Strong Momentum")
        self.assertEqual(classify_momentum_score(69.0), "Emerging Momentum")
        self.assertEqual(classify_momentum_score(55.0), "Weakening / Watch")
        self.assertEqual(classify_momentum_score(42.0), "Weak Momentum")

        accel_row = {"cmp": 120, "ema20": 115, "dma50": 108, "dma200": 95, "momentumScore": 80, "rsNifty": 112, "r1m": 9, "r3m": 18, "daysAbove50DmaPct": 85, "upDownVolumeRatio": 1.4}
        self.assertEqual(classify_lifecycle(accel_row, rank_change=14, score_change=4.0), "ACCELERATING")

        brk_row = {"cmp": 85, "ema20": 92, "dma50": 98, "dma200": 102, "momentumScore": 44, "rsNifty": 88, "r1m": -8, "r3m": -12, "daysAbove50DmaPct": 20, "upDownVolumeRatio": 0.65}
        self.assertEqual(classify_lifecycle(brk_row, rank_change=-30, score_change=-7.0), "BREAKDOWN")

    def test_real_nse_historical_scoring_and_published_json(self):
        store = HistoricalStore()
        univ = Nifty500Universe().load_universe()
        stocks_df = store.load_stocks()
        indices_df = store.load_indices()
        latest = store.get_latest_stock_date()

        self.assertFalse(stocks_df.empty)
        self.assertGreaterEqual(len(univ), 490)

        sw = compute_snapshot_features(stocks_df, indices_df, univ, latest, SWING_PROFILE)
        po = compute_snapshot_features(stocks_df, indices_df, univ, latest, POSITIONAL_PROFILE)
        self.assertEqual(len(sw), len(po))
        self.assertTrue(sw["momentumScore"].between(0, 100).all())
        self.assertNotEqual(sw.head(10)["symbol"].tolist(), po.head(10)["symbol"].tolist())

        summary = validate_published_outputs()
        self.assertGreaterEqual(summary["eligibleCount"], 450)
        self.assertGreaterEqual(summary["stockDetailsCount"], summary["eligibleCount"])

    def test_sanitize_json_removes_nan(self):
        raw = {"a": float("nan"), "b": np.float64(12.5), "c": [np.nan, np.int64(3)]}
        clean = sanitize_json(raw)
        self.assertEqual(clean, {"a": None, "b": 12.5, "c": [None, 3]})

    def test_github_workflow_and_wordpress_integration(self):
        wf_path = ROOT_DIR / ".github" / "workflows" / "daily_eod_pipeline.yml"
        self.assertTrue(wf_path.exists())
        wf_txt = wf_path.read_text(encoding="utf-8")
        self.assertIn("cron: '0 13 * * 1-5'", wf_txt)
        self.assertIn("workflow_dispatch:", wf_txt)
        self.assertIn("run_pipeline.py", wf_txt)
        self.assertIn("validate_published_json.py", wf_txt)
        self.assertIn("deploy-pages", wf_txt)
        self.assertIn("verify-pages-endpoints", wf_txt)

        pages_wf = ROOT_DIR / ".github" / "workflows" / "deploy_pages.yml"
        self.assertTrue(pages_wf.exists())

        raw_zip = ROOT_DIR / "data" / "raw" / "nse" / "2026" / "2026-11-27.zip"
        self.assertTrue(raw_zip.exists())
        raw_manifest = ROOT_DIR / "data" / "raw" / "nse" / "raw_download_manifest.json"
        self.assertTrue(raw_manifest.exists())

        univ_json = ROOT_DIR / "data" / "universe" / "nifty500.json"
        self.assertTrue(univ_json.exists())

        wp_path = ROOT_DIR / "wordpress" / "mits-momentum-survival.html"
        self.assertTrue(wp_path.exists())
        wp_txt = wp_path.read_text(encoding="utf-8")
        self.assertNotIn("MITS_DEMO_FIXTURES", wp_txt)
        self.assertNotIn("Enable Demo Mode", wp_txt)
        self.assertIn("Latest EOD data unavailable", wp_txt)
        self.assertIn("https://ganistock-ops.github.io/MITS-Momentum-Survival-Engine/data/published", wp_txt)
        self.assertIn("manifest.json", wp_txt)

    def test_weekend_holiday_and_latest_available_date_resolution(self):
        from datetime import timedelta
        from engine.pipeline import _find_latest_trading_bhavcopy, run_pipeline

        # 1. Weekend non-trading day must short-circuit cleanly without network download or mutating store/universe
        expected_latest = HistoricalStore().get_latest_stock_date()
        with patch.object(Nifty500Universe, "refresh_from_nse") as mock_ref, \
             patch.object(BhavcopyDownloader, "download_eod") as mock_bhav:
            for dt in (date(2026, 12, 12), date(2026, 12, 13)):  # Saturday, Sunday
                res = run_pipeline(mode="daily", target_date=dt, latest_available=False)
                self.assertEqual(res["status"], "NO_NEW_EOD_AVAILABLE")
                self.assertEqual(res["reason"], "WEEKEND_NON_TRADING_DAY")
                self.assertEqual(res["latest_historical_date"], expected_latest)
            mock_ref.assert_not_called()
            mock_bhav.assert_not_called()

        # 2. Friday-to-Monday & extended NSE holiday gap with --latest-available
        class _FakeBhav:
            def __init__(self, avail_dates):
                self.avail = set(avail_dates)
            def download_eod(self, d, allowed_symbols=None, save_raw_zip=True):
                if d.weekday() < 5 and d in self.avail:
                    return {"trade_date": d.strftime("%Y-%m-%d"), "records": [{"symbol": "INFY"}]}
                return None

        class _FakeIdx:
            def __init__(self, avail_dates):
                self.avail = set(avail_dates)
            def download_eod(self, d):
                if d.weekday() < 5 and d in self.avail:
                    return [{"index_symbol": "NIFTY 500", "trade_date": d.strftime("%Y-%m-%d"), "close": 23000.0}]
                return None

        # Extended long weekend: Thu Dec 24 & Fri Dec 25 & Mon Dec 28 holiday -> Mon Dec 28 finds Wed Dec 23
        wed = date(2026, 12, 23)
        b_res, i_res = _find_latest_trading_bhavcopy(
            _FakeBhav({wed}),
            _FakeIdx({wed}),
            start_date=date(2026, 12, 28),
            allowed_symbols={"INFY"},
        )
        self.assertIsNotNone(b_res)
        self.assertEqual(b_res["trade_date"], "2026-12-23")
        self.assertIsNotNone(i_res)

        # Normal Tue->Fri & Fri->Mon resolution when latest session IS available on Monday Dec 14
        mon = date(2026, 12, 14)
        b_mon, i_mon = _find_latest_trading_bhavcopy(
            _FakeBhav({date(2026, 12, 11), mon}),
            _FakeIdx({date(2026, 12, 11), mon}),
            start_date=mon,
            allowed_symbols={"INFY"},
        )
        self.assertEqual(b_mon["trade_date"], "2026-12-14")

        # Delayed Index CSV when Bhavcopy is already published -> refuses older fallback
        b_delay, i_delay = _find_latest_trading_bhavcopy(
            _FakeBhav({date(2026, 12, 11), mon}),
            _FakeIdx({date(2026, 12, 11)}),
            start_date=mon,
            allowed_symbols={"INFY"},
        )
        self.assertIsNone(b_delay)
        self.assertIsNone(i_delay)

    def test_partial_index_delay_aborts_atomically_and_recovers_idempotently(self):
        from engine.pipeline import run_pipeline

        expected_latest = HistoricalStore().get_latest_stock_date()
        # Simulate Dec 08 incident: Bhavcopy published while Index CSV is delayed (None or missing NIFTY 500)
        fake_bhav = {
            "trade_date": "2026-12-14",
            "original_filename": "BhavCopy_NSE_CM_0_0_0_20261214_F_0000.csv.zip",
            "source_url": "https://example.invalid",
            "total_raw": 1,
            "equity_records": 1,
            "missing_symbols": [],
            "missing_symbols_count": 0,
            "checksum": "abc",
            "records": [{"symbol": "INFY", "trade_date": "2026-12-14", "open": 100, "high": 102, "low": 99, "close": 101, "volume": 1000}],
        }
        with patch.object(Nifty500Universe, "refresh_from_nse") as mock_ref, \
             patch.object(BhavcopyDownloader, "download_eod", return_value=dict(fake_bhav)), \
             patch.object(BhavcopyDownloader, "preserve_raw_zip") as mock_zip, \
             patch.object(IndexDownloader, "download_eod", return_value=None), \
             patch.object(HistoricalStore, "append_stock_records") as mock_app:
            res = run_pipeline(mode="daily", target_date=date(2026, 12, 14), latest_available=False)
            self.assertEqual(res["status"], "NO_NEW_EOD_AVAILABLE")
            self.assertEqual(res["reason"], "INDEX_EOD_UNAVAILABLE")
            self.assertEqual(res["latest_historical_date"], expected_latest)
            mock_ref.assert_not_called()
            mock_zip.assert_not_called()
            mock_app.assert_not_called()

    def test_bhavcopy_traddt_mismatch_rejected(self):
        # Downloaded ZIP labeled for target_date but containing older TradDt must be rejected
        csv_body = (
            "TradDt,TckrSymb,SctySrs,OpnPric,HghPric,LwPric,ClsPric,PrvsClsgPric,TtlTradgVol,TtlTrfVal,TtlNbOfTxsExctd\n"
            "2026-12-11,INFY,EQ,1850,1880,1840,1875,1845,5000000,9375000000,120000\n"
        )
        zip_bytes = _make_sample_udiff_zip(csv_body)
        dl = BhavcopyDownloader()
        with patch.object(dl, "download_with_retry", return_value=zip_bytes), \
             patch.object(dl, "fetch_delivery_data", return_value=None):
            res = dl.download_eod(date(2026, 12, 14), allowed_symbols={"INFY"}, save_raw_zip=False)
            self.assertIsNone(res)


if __name__ == "__main__":
    unittest.main()
