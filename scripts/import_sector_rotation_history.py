"""
MITS 360° - Momentum Survival Engine
Read-Only Historical Data Importer from Compatible NSE EOD Archive (MITS-Sector Rotation).

Strictly READ-ONLY against the source project. Copies and normalizes:
1. Official NIFTY 500 constituent list (NIFTY 500 ONLY, EQ series, deduplicated).
2. Official Stock-to-Sector mapping & sector definitions.
3. Historical Equity OHLCV (stocks_ohlcv.parquet + any unmerged daily_bhavcopy_*.csv).
4. Historical Benchmark & Sector Index OHLCV (indices_ohlcv.parquet + any unmerged daily_indices_*.csv).
"""

import glob
import json
import os
import shutil
from pathlib import Path
import pandas as pd

TARGET_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE_ROOT = TARGET_ROOT.parent / "MITS-Sector Rotation"


def import_compatible_history(source_root: Path = DEFAULT_SOURCE_ROOT) -> dict:
    if not source_root.exists():
        raise FileNotFoundError(f"Compatible source directory not found: {source_root}")

    src_data = source_root / "data"
    dst_data = TARGET_ROOT / "data"

    hist_dir = dst_data / "historical"
    univ_dir = dst_data / "universe"
    sec_dir = dst_data / "sector_mapping"
    daily_stocks_dir = hist_dir / "daily_stocks"
    daily_indices_dir = hist_dir / "daily_indices"
    for d in [hist_dir, univ_dir, sec_dir, daily_stocks_dir, daily_indices_dir]:
        d.mkdir(parents=True, exist_ok=True)

    # 1. Import NIFTY 500 Universe (NIFTY 500 ONLY, deduplicated, EQ series preferred)
    src_univ_csv = src_data / "universe" / "nifty500_universe_latest.csv"
    df_u = pd.read_csv(src_univ_csv)
    df_u["symbol"] = df_u["symbol"].astype(str).str.strip().str.upper()
    if "series" in df_u.columns:
        df_u["series"] = df_u["series"].astype(str).str.strip().str.upper()
        df_u = df_u[df_u["series"].isin(["EQ", "BE", "NAN", ""]) | df_u["series"].isna()]
    df_u = df_u[df_u["symbol"].str.len() > 0].drop_duplicates(subset=["symbol"], keep="first").reset_index(drop=True)
    df_u.to_csv(univ_dir / "nifty500_universe_latest.csv", index=False)

    src_univ_json = src_data / "universe" / "nifty500_universe_latest.json"
    if src_univ_json.exists():
        shutil.copy2(src_univ_json, univ_dir / "nifty500_universe_latest.json")

    nifty500_syms = set(df_u["symbol"].tolist())

    # 2. Import Sector Mapping & Definitions
    for fname in ["stock_sector_mapping.csv", "stock_sector_mapping.json", "sector_definitions.json"]:
        src_f = src_data / "sector_mapping" / fname
        if src_f.exists():
            shutil.copy2(src_f, sec_dir / fname)

    # 3. Import Equity Historical OHLCV & merge any extra daily_bhavcopy_*.csv
    df_s = pd.read_parquet(src_data / "cache" / "stocks_ohlcv.parquet")
    df_s["symbol"] = df_s["symbol"].astype(str).str.strip().str.upper()
    df_s["trade_date"] = pd.to_datetime(df_s["trade_date"]).dt.strftime("%Y-%m-%d")

    extra_stock_frames = [df_s]
    existing_s_dates = set(df_s["trade_date"].unique())
    for csv_path in sorted(glob.glob(str(src_data / "processed" / "stocks" / "daily_bhavcopy_*.csv"))):
        try:
            d_df = pd.read_csv(csv_path)
            if "trade_date" in d_df.columns and not d_df.empty:
                d_df["trade_date"] = pd.to_datetime(d_df["trade_date"]).dt.strftime("%Y-%m-%d")
                d_df["symbol"] = d_df["symbol"].astype(str).str.strip().str.upper()
                if "series" in d_df.columns:
                    d_df = d_df[d_df["series"].astype(str).str.strip().str.upper() == "EQ"]
                d_df = d_df[d_df["symbol"].isin(nifty500_syms)]
                new_dates = set(d_df["trade_date"].unique()) - existing_s_dates
                if new_dates:
                    extra_stock_frames.append(d_df[d_df["trade_date"].isin(new_dates)])
                    existing_s_dates.update(new_dates)
        except Exception:
            continue

    combined_s = pd.concat(extra_stock_frames, ignore_index=True)
    # Keep NIFTY 500 constituents (preserving historical records for all universe members)
    combined_s = combined_s[combined_s["symbol"].isin(nifty500_syms)].copy()
    keep_cols = ["symbol", "trade_date", "open", "high", "low", "close", "prev_close", "volume", "turnover", "num_trades", "delivery_qty", "delivery_pct"]
    for c in keep_cols:
        if c not in combined_s.columns:
            combined_s[c] = None
    combined_s = combined_s[keep_cols]
    combined_s = combined_s[(combined_s["close"] > 0) & (combined_s["open"] > 0) & (combined_s["high"] > 0) & (combined_s["low"] > 0)]
    combined_s = combined_s.drop_duplicates(subset=["symbol", "trade_date"], keep="last").sort_values(["trade_date", "symbol"]).reset_index(drop=True)
    combined_s.to_parquet(hist_dir / "stocks_ohlcv.parquet", index=False, compression="snappy")

    # 4. Import Indices Historical OHLCV & merge any extra daily_indices_*.csv
    df_i = pd.read_parquet(src_data / "cache" / "indices_ohlcv.parquet")
    df_i["index_symbol"] = df_i["index_symbol"].astype(str).str.strip().str.upper()
    df_i["trade_date"] = pd.to_datetime(df_i["trade_date"]).dt.strftime("%Y-%m-%d")

    extra_idx_frames = [df_i]
    existing_i_dates = set(df_i["trade_date"].unique())
    for csv_path in sorted(glob.glob(str(src_data / "processed" / "sectors" / "daily_indices_*.csv"))):
        try:
            i_df = pd.read_csv(csv_path)
            if "trade_date" in i_df.columns and not i_df.empty:
                i_df["trade_date"] = pd.to_datetime(i_df["trade_date"]).dt.strftime("%Y-%m-%d")
                i_df["index_symbol"] = i_df["index_symbol"].astype(str).str.strip().str.upper()
                new_dates = set(i_df["trade_date"].unique()) - existing_i_dates
                if new_dates:
                    extra_idx_frames.append(i_df[i_df["trade_date"].isin(new_dates)])
                    existing_i_dates.update(new_dates)
        except Exception:
            continue

    combined_i = pd.concat(extra_idx_frames, ignore_index=True)
    combined_i = combined_i.drop_duplicates(subset=["index_symbol", "trade_date"], keep="last").sort_values(["trade_date", "index_symbol"]).reset_index(drop=True)
    combined_i.to_parquet(hist_dir / "indices_ohlcv.parquet", index=False, compression="snappy")

    summary = {
        "universe_symbols": int(df_u["symbol"].nunique()),
        "stocks_rows": int(len(combined_s)),
        "stocks_unique_symbols": int(combined_s["symbol"].nunique()),
        "stocks_unique_dates": int(combined_s["trade_date"].nunique()),
        "stocks_min_date": str(combined_s["trade_date"].min()),
        "stocks_max_date": str(combined_s["trade_date"].max()),
        "indices_rows": int(len(combined_i)),
        "indices_unique_dates": int(combined_i["trade_date"].nunique()),
        "indices_max_date": str(combined_i["trade_date"].max()),
    }
    with open(hist_dir / "import_manifest.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
    return summary


if __name__ == "__main__":
    res = import_compatible_history()
    print(json.dumps(res, indent=2))
