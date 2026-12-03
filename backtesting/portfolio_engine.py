"""
MITS 360° - Backtest Portfolio Simulation Engine (Zero Lookahead Bias).
Reconstructs point-in-time V1.0 Momentum signals on rebalance signal dates `t`
and executes trades strictly on the next available NSE trading session `t+1`.
"""

from dataclasses import dataclass
import math
import re
from typing import Any, Dict, List, Optional, Tuple
import numpy as np
import pandas as pd

from backtesting.data_validator import CORP_ACTION_HIGH_RATIO, CORP_ACTION_LOW_RATIO, resolve_benchmark_series
from scoring.momentum_modules import compute_snapshot_features
from scoring.profiles import POSITIONAL_PROFILE, SWING_PROFILE


@dataclass(frozen=True)
class BacktestConfig:
    strategy: str = "MITS V1.0 Composite Momentum"
    profile: str = "swing"
    portfolio_size: str = "20 Equal-Weighted Stocks"
    rebalance: str = "Weekly (Friday EOD)"
    benchmark: str = "NIFTY 500 TRI"
    cost_bps: float = 15.0
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    initial_capital: float = 10_000_000.0  # Rs 1 Crore model capital for clean integer NSE EQ sizing
    risk_free_rate_annual: float = 0.06  # 6.0% p.a. documented risk-free rate assumption


def parse_portfolio_spec(portfolio_size_str: str) -> Tuple[int, str]:
    m = re.search(r"(\d+)", str(portfolio_size_str or ""))
    n_stocks = int(m.group(1)) if m else 20
    n_stocks = max(1, min(100, n_stocks))
    mode = "volatility" if "volatility" in str(portfolio_size_str or "").lower() else "equal"
    return n_stocks, mode


def select_rebalance_signal_dates(sim_dates: List[str], rebalance_label: str) -> List[str]:
    """
    Identifies historical signal EOD dates strictly inside `sim_dates` that also
    possess a subsequent `t+1` trading session inside `sim_dates` for execution.
    """
    if len(sim_dates) < 2:
        return []

    is_monthly = "monthly" in str(rebalance_label or "").lower()
    ts = pd.to_datetime(sim_dates)
    signals: List[str] = []

    # Candidate signal dates must satisfy idx < len(sim_dates) - 1 so t+1 exists
    for idx in range(len(sim_dates) - 1):
        cur_dt = ts[idx]
        nxt_dt = ts[idx + 1]
        if is_monthly:
            if (cur_dt.year, cur_dt.month) != (nxt_dt.year, nxt_dt.month):
                signals.append(sim_dates[idx])
        else:
            cur_iso = cur_dt.isocalendar()
            nxt_iso = nxt_dt.isocalendar()
            if (cur_iso.year, cur_iso.week) != (nxt_iso.year, nxt_iso.week):
                signals.append(sim_dates[idx])

    return signals


def _causal_ca_excluded_symbols(
    stocks_df: pd.DataFrame,
    as_of_date: str,
    lookback_sessions: int = 60,
) -> Tuple[set, List[Dict[str, Any]]]:
    """
    Finds symbols with unadjusted corporate-action steps in their trailing 60 sessions
    ending on or before `as_of_date` (purely causal, zero future leakage).
    """
    sub = stocks_df[stocks_df["trade_date"] <= as_of_date].sort_values(["symbol", "trade_date"])
    recent = sub.groupby("symbol", sort=False).tail(lookback_sessions).copy()
    recent["prev_c"] = recent.groupby("symbol")["close"].shift(1)
    valid = recent[(recent["prev_c"] > 0) & (recent["open"] > 0)].copy()
    valid["ratio"] = valid["open"] / valid["prev_c"]
    hits = valid[(valid["ratio"] <= CORP_ACTION_LOW_RATIO) | (valid["ratio"] >= CORP_ACTION_HIGH_RATIO)]
    excluded = set(hits["symbol"].astype(str).unique().tolist())
    events = [
        {
            "symbol": str(r["symbol"]),
            "signalDate": as_of_date,
            "anomalyDate": str(r["trade_date"]),
            "ratio": round(float(r["ratio"]), 4),
        }
        for _, r in hits.iterrows()
    ]
    return excluded, events


def run_simulation(
    config: BacktestConfig,
    stocks_df: pd.DataFrame,
    indices_df: pd.DataFrame,
    universe_df: pd.DataFrame,
    validation_report: Dict[str, Any],
    pit_cache: Optional[Dict[Tuple[str, str], pd.DataFrame]] = None,
) -> Dict[str, Any]:
    """Executes the causal EOD point-in-time portfolio backtest simulation."""
    if str(config.strategy).strip() != "MITS V1.0 Composite Momentum":
        raise ValueError(
            f"Unsupported strategy '{config.strategy}'. Only 'MITS V1.0 Composite Momentum' is approved."
        )

    prof_key = "positional" if str(config.profile).strip().lower() == "positional" else "swing"
    prof_cfg = POSITIONAL_PROFILE if prof_key == "positional" else SWING_PROFILE
    n_target, weight_mode = parse_portfolio_spec(config.portfolio_size)
    cost_rate = max(0.0, float(config.cost_bps)) / 10000.0

    all_dates = sorted(stocks_df["trade_date"].astype(str).unique().tolist())
    eff_start = validation_report["effectiveStartDate"]
    eff_end = validation_report["effectiveEndDate"]
    sim_dates = [d for d in all_dates if eff_start <= d <= eff_end]

    signal_dates = select_rebalance_signal_dates(sim_dates, config.rebalance)
    if not signal_dates:
        raise ValueError(
            f"No complete rebalance signal + next-session execution pairs exist within {eff_start} to {eff_end} "
            f"for schedule '{config.rebalance}'."
        )

    date_to_idx = {d: i for i, d in enumerate(sim_dates)}
    exec_to_signal: Dict[str, str] = {}
    for sig_dt in signal_dates:
        sig_idx = date_to_idx[sig_dt]
        exec_dt = sim_dates[sig_idx + 1]
        assert exec_dt > sig_dt, f"Lookahead violation detected: exec_dt {exec_dt} <= sig_dt {sig_dt}"
        exec_to_signal[exec_dt] = sig_dt

    # Pre-index OHLC prices strictly keyed by (trade_date -> {symbol: (open, close)})
    day_prices: Dict[str, Dict[str, Tuple[Optional[float], Optional[float]]]] = {}
    sim_slice = stocks_df[stocks_df["trade_date"].isin(sim_dates)]
    for dt, grp in sim_slice.groupby("trade_date"):
        day_prices[str(dt)] = {
            str(r["symbol"]): (
                float(r["open"]) if pd.notna(r["open"]) and float(r["open"]) > 0 else None,
                float(r["close"]) if pd.notna(r["close"]) and float(r["close"]) > 0 else None,
            )
            for _, r in grp.iterrows()
        }

    # Precompute causal anomaly map over sim_dates for held-position discontinuity tracking
    sorted_full = stocks_df.sort_values(["symbol", "trade_date"]).copy()
    sorted_full["prev_c"] = sorted_full.groupby("symbol")["close"].shift(1)
    sorted_full["oc_ratio"] = sorted_full["open"] / sorted_full["prev_c"]
    daily_anoms: Dict[Tuple[str, str], float] = {}
    anom_rows = sorted_full[
        (sorted_full["prev_c"] > 0)
        & (sorted_full["open"] > 0)
        & ((sorted_full["oc_ratio"] <= CORP_ACTION_LOW_RATIO) | (sorted_full["oc_ratio"] >= CORP_ACTION_HIGH_RATIO))
    ]
    for _, ar in anom_rows.iterrows():
        daily_anoms[(str(ar["trade_date"]), str(ar["symbol"]))] = round(float(ar["oc_ratio"]), 4)

    bench_ser, bench_info = resolve_benchmark_series(
        indices_df,
        benchmark_name=config.benchmark,
        start_date=sim_dates[0],
        end_date=sim_dates[-1],
    )

    cash = float(config.initial_capital)
    holdings: Dict[str, int] = {}
    last_known_close: Dict[str, float] = {}
    active_episodes: Dict[str, Dict[str, Any]] = {}
    closed_trades: List[Dict[str, Any]] = []
    trade_ledger: List[Dict[str, Any]] = []
    equity_curve: List[Dict[str, Any]] = []

    excluded_ca_events: List[Dict[str, Any]] = []
    held_discontinuities: List[Dict[str, Any]] = []
    suspended_events: List[Dict[str, Any]] = []
    open_fallback_to_close_count = 0
    total_turnover_notional = 0.0
    total_transaction_costs = 0.0
    rebalance_logs: List[Dict[str, Any]] = []

    # Track per-symbol contribution across entire backtest
    symbol_pnl_tracker: Dict[str, Dict[str, Any]] = {}

    def _ensure_sym_tracker(sym: str, sector: str = ""):
        if sym not in symbol_pnl_tracker:
            symbol_pnl_tracker[sym] = {
                "symbol": sym,
                "sector": sector,
                "buyNotional": 0.0,
                "sellNotional": 0.0,
                "txCost": 0.0,
                "realizedPnl": 0.0,
                "unrealizedPnl": 0.0,
            }

    # Precompute point-in-time snapshots strictly at signal_dates (using <= sig_dt only)
    pit_snapshots: Dict[str, pd.DataFrame] = {}
    for sig_dt in signal_dates:
        cache_key = (prof_key, sig_dt)
        if pit_cache is not None and cache_key in pit_cache:
            pit_snapshots[sig_dt] = pit_cache[cache_key]
        else:
            snap = compute_snapshot_features(stocks_df, indices_df, universe_df, sig_dt, prof_cfg)
            pit_snapshots[sig_dt] = snap
            if pit_cache is not None:
                pit_cache[cache_key] = snap

    for dt in sim_dates:
        quotes = day_prices.get(dt, {})

        # Update last_known_close ONLY for symbols that actually traded on dt?
        # Watch ordering: if dt is an exec_dt, execution happens at OPEN using signal from t-1!
        # So prior to close on dt, only open quotes on dt (plus prior close <= t-1) exist!
        if dt in exec_to_signal:
            sig_dt = exec_to_signal[dt]
            snap_df = pit_snapshots[sig_dt]
            ca_excl_syms, ca_events = _causal_ca_excluded_symbols(stocks_df, sig_dt, lookback_sessions=60)
            excluded_ca_events.extend(ca_events)

            elig_df = snap_df[
                (snap_df["eligibilityStatus"] == "Eligible") & (~snap_df["symbol"].isin(ca_excl_syms))
            ].copy()
            elig_df = elig_df.sort_values(by=["momentumScore", "symbol"], ascending=[False, True]).reset_index(drop=True)
            selected_df = elig_df.head(n_target)

            # Determine execution prices on dt (next available session's Open, or Close fallback)
            def get_exec_price(sym: str) -> Tuple[Optional[float], bool]:
                op, cl = quotes.get(sym, (None, None))
                if op is not None and op > 0:
                    return op, False
                if cl is not None and cl > 0:
                    return cl, True
                return None, False

            # Mark existing portfolio at execution prices to determine total pre-rebalance equity
            held_exec_prices: Dict[str, float] = {}
            held_equity = 0.0
            for sym, qty in holdings.items():
                px, used_fallback = get_exec_price(sym)
                if px is not None:
                    held_exec_prices[sym] = px
                    held_equity += qty * px
                    if used_fallback:
                        open_fallback_to_close_count += 1
                else:
                    # Stock missing/suspended on exec_dt -> cannot fabricate sell price, carry at last known close
                    carry_px = last_known_close.get(sym, 0.0)
                    held_equity += qty * carry_px
                    suspended_events.append({"date": dt, "symbol": sym, "action": "CARRY_UNTRADABLE"})

            total_pre_equity = cash + held_equity

            # Build target allocation weights
            target_weights: Dict[str, float] = {}
            target_meta: Dict[str, Dict[str, Any]] = {}
            sel_count = len(selected_df)
            if sel_count > 0:
                if weight_mode == "volatility":
                    inv_vols: List[Tuple[str, float]] = []
                    for _, row in selected_df.iterrows():
                        sym = str(row["symbol"])
                        atr_p = float(row["atrPct"]) if pd.notna(row.get("atrPct")) and float(row["atrPct"]) > 0 else 2.5
                        inv_vols.append((sym, 1.0 / max(0.25, atr_p)))
                    sum_iv = sum(v for _, v in inv_vols)
                    invested_frac = min(1.0, sel_count / float(n_target))
                    for sym, iv in inv_vols:
                        target_weights[sym] = (iv / sum_iv) * invested_frac if sum_iv > 0 else (invested_frac / sel_count)
                else:
                    per_w = 1.0 / float(n_target)
                    for _, row in selected_df.iterrows():
                        target_weights[str(row["symbol"])] = per_w

                for _, row in selected_df.iterrows():
                    sym = str(row["symbol"])
                    target_meta[sym] = {
                        "score": round(float(row["momentumScore"]), 2),
                        "sector": str(row.get("sector", "")),
                    }

            # Compute desired share counts
            desired_shares: Dict[str, int] = {}
            for sym, w in target_weights.items():
                px, used_fallback = get_exec_price(sym)
                if px is None or px <= 0:
                    suspended_events.append({"date": dt, "symbol": sym, "action": "SKIP_BUY_NO_QUOTE"})
                    continue
                if used_fallback:
                    open_fallback_to_close_count += 1
                held_exec_prices[sym] = px
                tgt_notional = total_pre_equity * w
                desired_shares[sym] = int(math.floor(tgt_notional / px))

            # Preserve untradable held shares (never sell at fake price)
            for sym, qty in holdings.items():
                if sym not in held_exec_prices and qty > 0:
                    desired_shares[sym] = qty

            # Step 1: Execute all SELLS / trims first
            reb_sells = 0
            reb_buys = 0
            reb_turnover = 0.0
            reb_cost = 0.0

            for sym in sorted(list(holdings.keys())):
                cur_qty = holdings.get(sym, 0)
                tgt_qty = desired_shares.get(sym, 0)
                if cur_qty > tgt_qty and sym in held_exec_prices:
                    sell_qty = cur_qty - tgt_qty
                    px = held_exec_prices[sym]
                    gross_amt = sell_qty * px
                    tx_cost = gross_amt * cost_rate
                    net_proceeds = gross_amt - tx_cost
                    cash += net_proceeds
                    total_turnover_notional += gross_amt
                    total_transaction_costs += tx_cost
                    reb_turnover += gross_amt
                    reb_cost += tx_cost
                    reb_sells += 1

                    _ensure_sym_tracker(sym)
                    symbol_pnl_tracker[sym]["sellNotional"] += gross_amt
                    symbol_pnl_tracker[sym]["txCost"] += tx_cost

                    ep = active_episodes.get(sym)
                    avg_entry = (ep["buyCostNet"] / ep["buyQty"]) if ep and ep["buyQty"] > 0 else px
                    realized_slice = net_proceeds - (sell_qty * avg_entry)
                    symbol_pnl_tracker[sym]["realizedPnl"] += realized_slice
                    if ep is not None:
                        ep["sellQty"] += sell_qty
                        ep["sellProceedsNet"] += net_proceeds
                        ep["txCost"] += tx_cost

                    action = "EXIT" if tgt_qty == 0 else "REBALANCE_TRIM"
                    trade_ledger.append(
                        {
                            "signalDate": sig_dt,
                            "execDate": dt,
                            "symbol": sym,
                            "side": "SELL",
                            "reason": action,
                            "shares": sell_qty,
                            "price": round(px, 2),
                            "notional": round(gross_amt, 2),
                            "txCost": round(tx_cost, 2),
                            "netAmount": round(net_proceeds, 2),
                            "scoreAtSignal": None,
                        }
                    )

                    if tgt_qty == 0:
                        holdings.pop(sym, None)
                        if ep is not None:
                            closed_pnl = ep["sellProceedsNet"] - ep["buyCostNet"]
                            closed_ret_pct = (closed_pnl / ep["buyCostNet"] * 100.0) if ep["buyCostNet"] > 0 else 0.0
                            hold_days = (pd.to_datetime(dt) - pd.to_datetime(ep["entryDate"])).days
                            closed_trades.append(
                                {
                                    "symbol": sym,
                                    "entryDate": ep["entryDate"],
                                    "exitDate": dt,
                                    "holdingCalendarDays": int(hold_days),
                                    "sharesTraded": int(ep["buyQty"]),
                                    "avgEntryPrice": round(ep["buyCostGross"] / ep["buyQty"], 2) if ep["buyQty"] > 0 else 0.0,
                                    "avgExitPrice": round(px, 2),
                                    "txCost": round(ep["txCost"], 2),
                                    "netPnl": round(closed_pnl, 2),
                                    "returnPct": round(closed_ret_pct, 2),
                                }
                            )
                            active_episodes.pop(sym, None)
                    else:
                        holdings[sym] = tgt_qty

            # Step 2: Execute all BUYS / adds cleanly within available cash (inclusive of tx cost)
            for sym in sorted(desired_shares.keys()):
                cur_qty = holdings.get(sym, 0)
                tgt_qty = desired_shares[sym]
                if tgt_qty > cur_qty and sym in held_exec_prices:
                    want_qty = tgt_qty - cur_qty
                    px = held_exec_prices[sym]
                    max_affordable = int(math.floor(cash / (px * (1.0 + cost_rate)))) if px > 0 else 0
                    buy_qty = min(want_qty, max_affordable)
                    if buy_qty <= 0:
                        continue
                    gross_amt = buy_qty * px
                    tx_cost = gross_amt * cost_rate
                    total_outlay = gross_amt + tx_cost
                    if total_outlay > cash + 1e-6:
                        continue
                    cash -= total_outlay
                    holdings[sym] = cur_qty + buy_qty
                    total_turnover_notional += gross_amt
                    total_transaction_costs += tx_cost
                    reb_turnover += gross_amt
                    reb_cost += tx_cost
                    reb_buys += 1

                    sec = target_meta.get(sym, {}).get("sector", "")
                    _ensure_sym_tracker(sym, sec)
                    symbol_pnl_tracker[sym]["buyNotional"] += gross_amt
                    symbol_pnl_tracker[sym]["txCost"] += tx_cost

                    if sym not in active_episodes:
                        active_episodes[sym] = {
                            "entryDate": dt,
                            "buyQty": 0,
                            "buyCostGross": 0.0,
                            "buyCostNet": 0.0,
                            "sellQty": 0,
                            "sellProceedsNet": 0.0,
                            "txCost": 0.0,
                        }
                    active_episodes[sym]["buyQty"] += buy_qty
                    active_episodes[sym]["buyCostGross"] += gross_amt
                    active_episodes[sym]["buyCostNet"] += total_outlay
                    active_episodes[sym]["txCost"] += tx_cost

                    action = "ENTRY" if cur_qty == 0 else "REBALANCE_ADD"
                    trade_ledger.append(
                        {
                            "signalDate": sig_dt,
                            "execDate": dt,
                            "symbol": sym,
                            "side": "BUY",
                            "reason": action,
                            "shares": buy_qty,
                            "price": round(px, 2),
                            "notional": round(gross_amt, 2),
                            "txCost": round(tx_cost, 2),
                            "netAmount": round(total_outlay, 2),
                            "scoreAtSignal": target_meta.get(sym, {}).get("score"),
                        }
                    )

            rebalance_logs.append(
                {
                    "signalDate": sig_dt,
                    "execDate": dt,
                    "eligiblePoolCount": int(len(elig_df)),
                    "selectedCount": sel_count,
                    "buys": reb_buys,
                    "sells": reb_sells,
                    "turnoverRs": round(reb_turnover, 2),
                    "txCostRs": round(reb_cost, 2),
                }
            )

        # End-of-day mark-to-market using dt Close
        for sym, (_, cl) in quotes.items():
            if cl is not None and cl > 0:
                last_known_close[sym] = cl

        for sym, qty in holdings.items():
            if qty > 0 and (dt, sym) in daily_anoms:
                held_discontinuities.append({"date": dt, "symbol": sym, "ratio": daily_anoms[(dt, sym)]})

        holdings_val = 0.0
        for sym, qty in holdings.items():
            if qty <= 0:
                continue
            _, cl = quotes.get(sym, (None, None))
            mark_px = cl if (cl is not None and cl > 0) else last_known_close.get(sym, 0.0)
            holdings_val += qty * mark_px

        port_val = cash + holdings_val
        cash_pct = (cash / port_val * 100.0) if port_val > 0 else 100.0
        b_raw = float(bench_ser.loc[dt]) if dt in bench_ser.index else None

        equity_curve.append(
            {
                "date": dt,
                "portfolioValue": round(port_val, 2),
                "cash": round(cash, 2),
                "holdingsValue": round(holdings_val, 2),
                "holdingsCount": sum(1 for q in holdings.values() if q > 0),
                "cashPct": round(cash_pct, 2),
                "benchmarkRaw": round(b_raw, 2) if b_raw is not None else None,
            }
        )

    # Normalize Portfolio & Benchmark curves cleanly to 100.0 on first date (or forward-fill benchmark raw only across matching dates if needed)
    if equity_curve:
        p0 = equity_curve[0]["portfolioValue"]
        b0 = next((pt["benchmarkRaw"] for pt in equity_curve if pt["benchmarkRaw"] is not None), None)
        last_b = b0
        for pt in equity_curve:
            if pt["benchmarkRaw"] is None and last_b is not None:
                pt["benchmarkRaw"] = last_b
            else:
                last_b = pt["benchmarkRaw"]
            pt["portfolioIndex"] = round((pt["portfolioValue"] / p0) * 100.0, 2) if p0 > 0 else 100.0
            pt["benchmarkIndex"] = round((pt["benchmarkRaw"] / b0) * 100.0, 2) if (b0 and pt["benchmarkRaw"]) else None

    # Build current open holdings snapshot + update symbol unrealized PnL
    current_holdings: List[Dict[str, Any]] = []
    final_port_val = equity_curve[-1]["portfolioValue"] if equity_curve else config.initial_capital
    for sym in sorted(holdings.keys()):
        qty = holdings[sym]
        if qty <= 0:
            continue
        cur_px = last_known_close.get(sym, 0.0)
        mkt_val = qty * cur_px
        ep = active_episodes.get(sym, {})
        buy_qty = ep.get("buyQty", qty)
        avg_cost = (ep.get("buyCostNet", mkt_val) / buy_qty) if buy_qty > 0 else cur_px
        unreal_pnl = mkt_val - (qty * avg_cost)
        ret_pct = ((cur_px / avg_cost) - 1.0) * 100.0 if avg_cost > 0 else 0.0

        if sym in symbol_pnl_tracker:
            symbol_pnl_tracker[sym]["unrealizedPnl"] = unreal_pnl

        current_holdings.append(
            {
                "symbol": sym,
                "shares": int(qty),
                "avgCostPrice": round(avg_cost, 2),
                "latestClosePrice": round(cur_px, 2),
                "marketValue": round(mkt_val, 2),
                "weightPct": round((mkt_val / final_port_val) * 100.0, 2) if final_port_val > 0 else 0.0,
                "unrealizedPnl": round(unreal_pnl, 2),
                "unrealizedReturnPct": round(ret_pct, 2),
                "entryDate": ep.get("entryDate"),
            }
        )

    # Stock-level total attribution across closed + open positions
    stock_attribution: List[Dict[str, Any]] = []
    for sym, tr in symbol_pnl_tracker.items():
        # Net total PnL across entire period = sellNotional + remainingMarketValue - buyNotional - txCost
        rem_qty = holdings.get(sym, 0)
        rem_val = rem_qty * last_known_close.get(sym, 0.0)
        net_total_pnl = tr["sellNotional"] + rem_val - tr["buyNotional"] - tr["txCost"]
        ret_on_bought = (net_total_pnl / (tr["buyNotional"] + tr["txCost"]) * 100.0) if tr["buyNotional"] > 0 else 0.0
        stock_attribution.append(
            {
                "symbol": sym,
                "netPnl": round(net_total_pnl, 2),
                "returnPct": round(ret_on_bought, 2),
                "buyNotional": round(tr["buyNotional"], 2),
                "sellNotional": round(tr["sellNotional"], 2),
                "txCost": round(tr["txCost"], 2),
            }
        )
    stock_attribution.sort(key=lambda x: x["returnPct"], reverse=True)

    return {
        "equityCurve": equity_curve,
        "tradeLedger": trade_ledger,
        "closedTrades": closed_trades,
        "currentHoldings": current_holdings,
        "rebalanceLogs": rebalance_logs,
        "stockAttribution": stock_attribution,
        "totalTurnoverNotional": round(total_turnover_notional, 2),
        "totalTransactionCosts": round(total_transaction_costs, 2),
        "executionStats": {
            "rebalanceCount": len(rebalance_logs),
            "signalDatesCount": len(signal_dates),
            "firstSignalDate": signal_dates[0],
            "lastSignalDate": signal_dates[-1],
            "firstExecDate": sim_dates[date_to_idx[signal_dates[0]] + 1],
            "lastExecDate": sim_dates[date_to_idx[signal_dates[-1]] + 1],
            "executionAssumption": (
                "Next trading session Open price (t+1); fallback to next session Close if Open is unavailable"
            ),
            "openFallbackToCloseCount": open_fallback_to_close_count,
            "excludedCorporateActionsCount": len(excluded_ca_events),
            "excludedCorporateActions": excluded_ca_events[:100],
            "heldDiscontinuitiesCount": len(held_discontinuities),
            "heldDiscontinuities": held_discontinuities,
            "suspendedEventsCount": len(suspended_events),
            "benchmarkInfo": bench_info,
            "lookaheadBiasVerified": True,
        },
    }
