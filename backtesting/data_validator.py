"""
MITS 360° - Backtest Engine Data Readiness & Historical Validation Module.
Validates NSE EOD OHLCV data, trading calendar, benchmark availability (TRI vs Price),
unadjusted corporate-action discontinuities, and survivorship bias status.
"""

from typing import Any, Dict, List, Optional, Tuple
import pandas as pd

CORP_ACTION_LOW_RATIO = 0.65
CORP_ACTION_HIGH_RATIO = 1.55
MIN_PIT_ELIGIBLE_SESSIONS = 126
FULL_12M_LOOKBACK_SESSIONS = 253


def resolve_benchmark_series(
    indices_df: pd.DataFrame,
    benchmark_name: str,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Tuple[pd.Series, Dict[str, Any]]:
    """
    Resolves requested benchmark series (NIFTY 500 TRI / NIFTY 50 TRI).
    Uses actual TRI values if present in indices_df; otherwise falls back explicitly
    to the matching Price Index clearly tagged as NON_TRI_APPROXIMATION per Phase B approval.
    """
    if indices_df is None or indices_df.empty:
        return pd.Series(dtype=float), {
            "requestedBenchmark": benchmark_name,
            "actualSymbolUsed": None,
            "isTri": False,
            "benchmarkStatus": "UNAVAILABLE",
            "warning": "Benchmark index dataset is empty.",
        }

    available = set(indices_df["index_symbol"].astype(str).unique().tolist())
    upper_req = benchmark_name.strip().upper()
    is_n50 = "NIFTY 50 TRI" in upper_req or upper_req == "NIFTY 50"

    tri_sym = "NIFTY 50 TRI" if is_n50 else "NIFTY 500 TRI"
    price_sym = "NIFTY 50" if is_n50 else "NIFTY 500"

    if tri_sym in available:
        used_sym = tri_sym
        is_tri = True
        status = "ACTUAL_TRI"
        warning = None
    elif price_sym in available:
        used_sym = price_sym
        is_tri = False
        status = "NON_TRI_APPROXIMATION"
        warning = (
            f"NON-TRI APPROXIMATION: Official {tri_sym} historical series is unavailable in "
            f"indices_ohlcv.parquet; using {price_sym} Price Return Index (excludes dividends) "
            "until TRI data is supplied."
        )
    else:
        return pd.Series(dtype=float), {
            "requestedBenchmark": benchmark_name,
            "actualSymbolUsed": None,
            "isTri": False,
            "benchmarkStatus": "UNAVAILABLE",
            "warning": f"Neither {tri_sym} nor {price_sym} found in index store.",
        }

    sub = indices_df[indices_df["index_symbol"] == used_sym].copy()
    sub = sub.sort_values("trade_date").drop_duplicates(subset=["trade_date"], keep="last")
    if start_date:
        sub = sub[sub["trade_date"] >= start_date]
    if end_date:
        sub = sub[sub["trade_date"] <= end_date]

    ser = pd.Series(sub["close"].astype(float).values, index=sub["trade_date"].astype(str).values, dtype=float)
    ser = ser[ser > 0]
    return ser, {
        "requestedBenchmark": benchmark_name,
        "actualSymbolUsed": used_sym,
        "isTri": is_tri,
        "benchmarkStatus": status,
        "warning": warning,
    }


def detect_corporate_action_table(stocks_df: pd.DataFrame) -> pd.DataFrame:
    """Scans sorted stock history for unadjusted overnight discontinuities (open / prev_close <= 0.65 or >= 1.55)."""
    if stocks_df is None or stocks_df.empty:
        return pd.DataFrame(columns=["symbol", "trade_date", "prev_close_calc", "open", "ratio"])

    df = stocks_df.sort_values(["symbol", "trade_date"]).copy()
    df["prev_close_calc"] = df.groupby("symbol")["close"].shift(1)
    valid = df[(df["prev_close_calc"] > 0) & (df["open"] > 0)].copy()
    valid["ratio"] = valid["open"] / valid["prev_close_calc"]
    anom = valid[(valid["ratio"] <= CORP_ACTION_LOW_RATIO) | (valid["ratio"] >= CORP_ACTION_HIGH_RATIO)]
    return anom[["symbol", "trade_date", "prev_close_calc", "open", "ratio"]].reset_index(drop=True)


def validate_historical_data(
    stocks_df: pd.DataFrame,
    indices_df: pd.DataFrame,
    universe_df: pd.DataFrame,
    benchmark_name: str = "NIFTY 500 TRI",
    requested_start_date: Optional[str] = None,
    requested_end_date: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Audits stored NSE EOD Parquet data for completeness, invalid OHLC, duplicates,
    unadjusted corporate actions, point-in-time horizon readiness, and survivorship bias.
    """
    if stocks_df is None or stocks_df.empty:
        return {
            "status": "FAILED",
            "isSufficient": False,
            "error": "Historical stocks_ohlcv.parquet is empty.",
        }

    all_dates = sorted(stocks_df["trade_date"].astype(str).unique().tolist())
    if len(all_dates) <= MIN_PIT_ELIGIBLE_SESSIONS:
        return {
            "status": "INSUFFICIENT_HISTORICAL_DATA",
            "isSufficient": False,
            "error": (
                f"Only {len(all_dates)} historical EOD sessions exist; more than "
                f"{MIN_PIT_ELIGIBLE_SESSIONS} sessions are required to reach point-in-time eligibility "
                "and execute a forward next-session trade."
            ),
            "availableStartDate": all_dates[0] if all_dates else None,
            "availableEndDate": all_dates[-1] if all_dates else None,
            "totalSessions": len(all_dates),
        }

    earliest_pit_eligible_date = all_dates[MIN_PIT_ELIGIBLE_SESSIONS - 1]
    full_12m_date = all_dates[FULL_12M_LOOKBACK_SESSIONS - 1] if len(all_dates) >= FULL_12M_LOOKBACK_SESSIONS else None

    effective_start = requested_start_date or earliest_pit_eligible_date
    effective_end = requested_end_date or all_dates[-1]

    if effective_start < earliest_pit_eligible_date:
        effective_start = earliest_pit_eligible_date
    if effective_end > all_dates[-1]:
        effective_end = all_dates[-1]

    sim_dates = [d for d in all_dates if effective_start <= d <= effective_end]
    if len(sim_dates) < 5:
        return {
            "status": "INSUFFICIENT_HISTORICAL_DATA",
            "isSufficient": False,
            "error": (
                f"Effective simulation range {effective_start} to {effective_end} contains only "
                f"{len(sim_dates)} trading days (earliest point-in-time eligible date is {earliest_pit_eligible_date})."
            ),
            "availableStartDate": all_dates[0],
            "availableEndDate": all_dates[-1],
            "earliestPitEligibleDate": earliest_pit_eligible_date,
            "totalSessions": len(all_dates),
        }

    # Check weekday gaps (holidays are expected, report count cleanly without synthesizing bars)
    bday_range = pd.bdate_range(start=all_dates[0], end=all_dates[-1]).strftime("%Y-%m-%d").tolist()
    missing_weekdays = sorted(set(bday_range) - set(all_dates))

    ohlc_nulls = {c: int(stocks_df[c].isna().sum()) for c in ("open", "high", "low", "close", "volume") if c in stocks_df.columns}
    dup_count = int(stocks_df.duplicated(subset=["symbol", "trade_date"]).sum())
    zero_neg_count = int(
        ((stocks_df["open"] <= 0) | (stocks_df["high"] <= 0) | (stocks_df["low"] <= 0) | (stocks_df["close"] <= 0)).sum()
    )

    sym_counts = stocks_df.groupby("symbol")["trade_date"].nunique()
    insufficient_syms = sorted(sym_counts[sym_counts < MIN_PIT_ELIGIBLE_SESSIONS].index.tolist())

    anom_df = detect_corporate_action_table(stocks_df)
    anom_records: List[Dict[str, Any]] = [
        {
            "symbol": str(r["symbol"]),
            "date": str(r["trade_date"]),
            "prevClose": round(float(r["prev_close_calc"]), 2),
            "open": round(float(r["open"]), 2),
            "ratio": round(float(r["ratio"]), 4),
        }
        for _, r in anom_df.iterrows()
    ]

    bench_ser, bench_info = resolve_benchmark_series(
        indices_df,
        benchmark_name=benchmark_name,
        start_date=sim_dates[0],
        end_date=sim_dates[-1],
    )
    if bench_ser.empty:
        return {
            "status": "FAILED",
            "isSufficient": False,
            "error": bench_info.get("warning") or "Benchmark historical series unavailable.",
            "benchmarkInfo": bench_info,
        }

    warnings: List[str] = [
        (
            "SURVIVORSHIP BIAS WARNING: Backtest uses the current NSE 500 EQ universe approximation "
            f"({len(universe_df)} symbols); historical point-in-time NIFTY 500 constituent additions/deletions "
            "are not stored in the repository."
        )
    ]
    if bench_info.get("warning"):
        warnings.append(bench_info["warning"])
    if full_12m_date is None or sim_dates[0] < full_12m_date:
        warnings.append(
            f"HORIZON WARMUP DISCLOSURE: Point-in-time eligibility (>= 126 sessions) unlocks on {earliest_pit_eligible_date}; "
            f"full 12M (252-day) returns populate from {full_12m_date or 'N/A'}. Earlier dates re-weight across available horizons "
            "(1M/3M/6M/9M) using V1.0 _weighted_module_score without fabricating missing returns."
        )
    if anom_records:
        warnings.append(
            f"CORPORATE-ACTION ADJUSTMENT NOTICE: Detected {len(anom_records)} unadjusted overnight discontinuities "
            "(<=0.65x or >=1.55x) in raw Bhavcopy prices without split/dividend adjustment tables. "
            "Causal trailing-60-session quarantine excludes active split symbols from new selection."
        )

    return {
        "status": "VALID",
        "isSufficient": True,
        "availableStartDate": all_dates[0],
        "availableEndDate": all_dates[-1],
        "earliestPitEligibleDate": earliest_pit_eligible_date,
        "full12mLookbackDate": full_12m_date,
        "effectiveStartDate": sim_dates[0],
        "effectiveEndDate": sim_dates[-1],
        "totalStoredSessions": len(all_dates),
        "simulationSessions": len(sim_dates),
        "totalSymbols": int(stocks_df["symbol"].nunique()),
        "universeSymbols": int(len(universe_df)),
        "missingWeekdaysOrHolidaysCount": len(missing_weekdays),
        "ohlcNullCounts": ohlc_nulls,
        "duplicateRows": dup_count,
        "invalidZeroOrNegativePrices": zero_neg_count,
        "symbolsBelow126Sessions": insufficient_syms,
        "corporateActionAnomaliesCount": len(anom_records),
        "corporateActionAnomalies": anom_records,
        "benchmarkInfo": bench_info,
        "survivorshipBiasFree": False,
        "warnings": warnings,
    }
