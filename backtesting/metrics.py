"""
MITS 360° - Backtest Performance Calculation Engine (Step 8 Exact Formulas).
Computes CAGR, Max Drawdown, Sharpe Ratio, Closed-Trade Win Rate, Calmar,
Volatility, Average Drawdown, Recovery Period, Monthly/Yearly Returns, and Attribution.
"""

from typing import Any, Dict, List, Optional
import numpy as np
import pandas as pd


def _round_or_none(val: Optional[float], decimals: int = 2) -> Optional[float]:
    if val is None or (isinstance(val, float) and (np.isnan(val) or np.isinf(val))):
        return None
    return round(float(val), decimals)


def compute_performance_metrics(
    sim_result: Dict[str, Any],
    initial_capital: float,
    risk_free_rate_annual: float = 0.06,
) -> Dict[str, Any]:
    eq_list = sim_result.get("equityCurve", [])
    closed_trades = sim_result.get("closedTrades", [])
    trade_ledger = sim_result.get("tradeLedger", [])
    stock_attr = sim_result.get("stockAttribution", [])

    if len(eq_list) < 2:
        raise ValueError("Insufficient equity curve observations (< 2 dates) to compute backtest metrics.")

    df = pd.DataFrame(eq_list)
    df["dt"] = pd.to_datetime(df["date"])
    calendar_days = int((df["dt"].iloc[-1] - df["dt"].iloc[0]).days)
    if calendar_days <= 0:
        raise ValueError("Elapsed calendar days must be positive.")

    p_start = float(df["portfolioValue"].iloc[0])
    p_end = float(df["portfolioValue"].iloc[-1])
    total_return_pct = (p_end / p_start - 1.0) * 100.0
    cagr_pct = ((p_end / p_start) ** (365.0 / float(calendar_days)) - 1.0) * 100.0

    # Daily portfolio returns
    daily_rets = df["portfolioValue"].pct_change().dropna().values
    ann_vol_pct = float(np.std(daily_rets, ddof=1) * np.sqrt(252.0) * 100.0) if len(daily_rets) >= 2 else None

    rf_daily = (1.0 + float(risk_free_rate_annual)) ** (1.0 / 252.0) - 1.0
    sharpe_ratio = None
    if len(daily_rets) >= 2:
        std_d = float(np.std(daily_rets, ddof=1))
        if std_d > 1e-12:
            mean_excess = float(np.mean(daily_rets - rf_daily))
            sharpe_ratio = (mean_excess / std_d) * float(np.sqrt(252.0))

    # Drawdown & Recovery series
    peaks = df["portfolioValue"].cummax()
    dd_series = (df["portfolioValue"] / peaks - 1.0) * 100.0
    max_dd_pct = float(dd_series.min())
    avg_dd_pct = float(dd_series.mean())

    drawdown_curve = [
        {"date": str(df["date"].iloc[i]), "drawdownPct": round(float(dd_series.iloc[i]), 2)}
        for i in range(len(df))
    ]

    # Recovery period (max sessions from peak until returning to >= peak)
    max_recovery_sessions = 0
    cur_uw = 0
    currently_underwater = False
    for i in range(len(df)):
        if dd_series.iloc[i] < -1e-9:
            cur_uw += 1
            if cur_uw > max_recovery_sessions:
                max_recovery_sessions = cur_uw
        else:
            cur_uw = 0
    currently_underwater = bool(dd_series.iloc[-1] < -1e-9)

    calmar_ratio = (cagr_pct / abs(max_dd_pct)) if max_dd_pct < -1e-9 else None

    # Benchmark CAGR, Total Return, Max DD
    bench_cagr_pct = None
    bench_total_ret_pct = None
    bench_max_dd_pct = None
    if df["benchmarkRaw"].notna().sum() >= 2:
        b_valid = df.dropna(subset=["benchmarkRaw"])
        b_start = float(b_valid["benchmarkRaw"].iloc[0])
        b_end = float(b_valid["benchmarkRaw"].iloc[-1])
        b_days = int((b_valid["dt"].iloc[-1] - b_valid["dt"].iloc[0]).days)
        if b_start > 0 and b_days > 0:
            bench_total_ret_pct = (b_end / b_start - 1.0) * 100.0
            bench_cagr_pct = ((b_end / b_start) ** (365.0 / float(b_days)) - 1.0) * 100.0
            b_peaks = b_valid["benchmarkRaw"].cummax()
            bench_max_dd_pct = float(((b_valid["benchmarkRaw"] / b_peaks - 1.0) * 100.0).min())

    # Closed-Trade Win Rate
    total_closed = len(closed_trades)
    winning_closed = sum(1 for t in closed_trades if float(t["netPnl"]) > 0.0)
    losing_closed = sum(1 for t in closed_trades if float(t["netPnl"]) <= 0.0)
    win_rate_pct = (winning_closed / total_closed * 100.0) if total_closed > 0 else None

    # Turnover & Holdings stats
    avg_equity = float(df["portfolioValue"].mean())
    total_turnover = float(sim_result.get("totalTurnoverNotional", 0.0))
    # One-way turnover = 0.5 * total traded notional / avg equity
    one_way_turnover_pct = (0.5 * total_turnover / avg_equity * 100.0) if avg_equity > 0 else 0.0
    total_tx_costs = float(sim_result.get("totalTransactionCosts", 0.0))
    avg_holdings = float(df["holdingsCount"].mean())
    avg_cash_pct = float(df["cashPct"].mean())

    best_stock = stock_attr[0] if stock_attr else None
    worst_stock = stock_attr[-1] if stock_attr else None

    # Monthly & Yearly return tables from EOD portfolio equity
    df["ym"] = df["dt"].dt.strftime("%Y-%m")
    df["yr"] = df["dt"].dt.strftime("%Y")
    monthly_returns: List[Dict[str, Any]] = []
    prev_m_end = p_start
    for ym, grp in df.groupby("ym", sort=True):
        m_end = float(grp["portfolioValue"].iloc[-1])
        m_ret = (m_end / prev_m_end - 1.0) * 100.0 if prev_m_end > 0 else 0.0
        b_ret = None
        if grp["benchmarkRaw"].notna().any():
            # Align prior benchmark if available
            b_vals = grp["benchmarkRaw"].dropna()
            if len(b_vals) >= 1:
                idx0 = grp.index[0]
                b_prev = float(df.loc[idx0 - 1, "benchmarkRaw"]) if idx0 > 0 and pd.notna(df.loc[idx0 - 1, "benchmarkRaw"]) else float(b_vals.iloc[0])
                b_end_v = float(b_vals.iloc[-1])
                if b_prev > 0:
                    b_ret = round((b_end_v / b_prev - 1.0) * 100.0, 2)
        monthly_returns.append(
            {
                "month": ym,
                "portfolioReturnPct": round(m_ret, 2),
                "benchmarkReturnPct": b_ret,
                "endingValue": round(m_end, 2),
            }
        )
        prev_m_end = m_end

    yearly_returns: List[Dict[str, Any]] = []
    prev_y_end = p_start
    for yr, grp in df.groupby("yr", sort=True):
        y_end = float(grp["portfolioValue"].iloc[-1])
        y_ret = (y_end / prev_y_end - 1.0) * 100.0 if prev_y_end > 0 else 0.0
        b_y_ret = None
        if grp["benchmarkRaw"].notna().any():
            b_vals = grp["benchmarkRaw"].dropna()
            idx0 = grp.index[0]
            b_prev = float(df.loc[idx0 - 1, "benchmarkRaw"]) if idx0 > 0 and pd.notna(df.loc[idx0 - 1, "benchmarkRaw"]) else float(b_vals.iloc[0])
            b_end_v = float(b_vals.iloc[-1])
            if b_prev > 0:
                b_y_ret = round((b_end_v / b_prev - 1.0) * 100.0, 2)
        yearly_returns.append(
            {
                "year": yr,
                "portfolioReturnPct": round(y_ret, 2),
                "benchmarkReturnPct": b_y_ret,
                "endingValue": round(y_end, 2),
            }
        )
        prev_y_end = y_end

    return {
        "cagrPct": _round_or_none(cagr_pct, 2),
        "totalReturnPct": _round_or_none(total_return_pct, 2),
        "maxDrawdownPct": _round_or_none(max_dd_pct, 2),
        "averageDrawdownPct": _round_or_none(avg_dd_pct, 2),
        "sharpeRatio": _round_or_none(sharpe_ratio, 2),
        "riskFreeRateAnnualPct": round(float(risk_free_rate_annual) * 100.0, 2),
        "annualizedVolatilityPct": _round_or_none(ann_vol_pct, 2),
        "calmarRatio": _round_or_none(calmar_ratio, 2),
        "recoveryPeriodSessions": int(max_recovery_sessions),
        "currentlyUnderwater": currently_underwater,
        "winRatePct": _round_or_none(win_rate_pct, 2),
        "winningClosedTrades": int(winning_closed),
        "losingClosedTrades": int(losing_closed),
        "totalClosedTrades": int(total_closed),
        "benchmarkCagrPct": _round_or_none(bench_cagr_pct, 2),
        "benchmarkTotalReturnPct": _round_or_none(bench_total_ret_pct, 2),
        "benchmarkMaxDrawdownPct": _round_or_none(bench_max_dd_pct, 2),
        "excessCagrPct": _round_or_none(cagr_pct - bench_cagr_pct, 2) if bench_cagr_pct is not None else None,
        "numberOfTrades": int(len(trade_ledger)),
        "portfolioTurnoverOneWayPct": _round_or_none(one_way_turnover_pct, 2),
        "totalTurnoverNotionalRs": round(total_turnover, 2),
        "totalTransactionCostsRs": round(total_tx_costs, 2),
        "avgHoldings": _round_or_none(avg_holdings, 1),
        "avgCashAllocationPct": _round_or_none(avg_cash_pct, 2),
        "startingCapitalRs": round(p_start, 2),
        "endingPortfolioValueRs": round(p_end, 2),
        "calendarDays": calendar_days,
        "tradingSessionsSimulated": int(len(df)),
        "bestPerformingStock": best_stock,
        "worstPerformingStock": worst_stock,
        "drawdownCurve": drawdown_curve,
        "monthlyReturns": monthly_returns,
        "yearlyReturns": yearly_returns,
    }
