"""
MITS 360° - Smart Entry Guidance (Phase 1 Supplemental Diagnostic)
Checks IS vs OOS NIFTY 500 market regimes, unadjusted split/bonus anomalies,
and alternative regime-gated / tighter-R:R parameter sensitivity in OOS.
"""

import json
import numpy as np
import pandas as pd
from research.smart_entry_calibration import (
    load_data, precompute_panel, simulate_signals, summarize_trades
)


def main():
    stocks, indices, univ = load_data()
    panel = precompute_panel(stocks, indices)
    all_dates = sorted(panel["trade_date"].unique().tolist())
    active_dates = all_dates[65:-2]
    mid = len(active_dates) // 2
    is_dates = set(active_dates[:mid])
    oos_dates = set(active_dates[mid:])

    n500 = indices[indices["index_symbol"] == "NIFTY 500"].sort_values("trade_date")
    is_n500 = n500[n500["trade_date"].isin(is_dates)]
    oos_n500 = n500[n500["trade_date"].isin(oos_dates)]
    print("IS NIFTY 500 return %:", round((is_n500["close"].iloc[-1] / is_n500["close"].iloc[0] - 1) * 100, 2))
    print("OOS NIFTY 500 return %:", round((oos_n500["close"].iloc[-1] / oos_n500["close"].iloc[0] - 1) * 100, 2))

    # Detect probable unadjusted corporate splits/bonuses (single-day open/prev_close < 0.65)
    s_sorted = stocks.sort_values(["symbol", "trade_date"]).copy()
    s_sorted["prev_c"] = s_sorted.groupby("symbol")["close"].shift(1)
    s_sorted["overnight_ratio"] = s_sorted["open"] / s_sorted["prev_c"]
    split_suspects = s_sorted[s_sorted["overnight_ratio"] <= 0.65][["symbol", "trade_date", "prev_c", "open", "close", "overnight_ratio"]]
    print("Probable unadjusted splits/bonuses (open <= 0.65 * prev_close):")
    print(split_suspects.to_dict("records"))

    # Exclude symbols with probable unadjusted splits to see clean OOS signal behavior
    split_syms = set(split_suspects["symbol"].unique())
    clean_panel = panel[~panel["symbol"].isin(split_syms)].copy()
    sym_groups = {sym: grp.reset_index(drop=True) for sym, grp in clean_panel.groupby("symbol", sort=False)}

    def leader_bull(g):
        return (g["session_num"] >= 126) & (g["avg_turn20_cr"] >= 5.0) & (g["mom_pct"] >= 80.0) & (g["close"] > g["dma50"]) & (g["dma50"] > g["dma200"])

    def pb_clean(g):
        return leader_bull(g) & (g["ema20"] > g["dma50"]) & (g["ext_atr"] >= -0.5) & (g["ext_atr"] <= 0.6) & (g["close"] > g["prev_close_1"])

    def pb_regime_bull(g):
        return pb_clean(g) & (g["regime"] == "BULL_CONSTRUCTIVE")

    def bo_clean(g):
        return leader_bull(g) & (g["close"] > g["res20"]) & (g["prev_close_1"] <= g["prev_res20"]) & (g["rel_vol"] >= 1.3) & (g["close_pos"] >= 0.65) & ((g["close"] - g["res20"]) <= 0.75 * g["atr14"])

    def bo_regime_bull(g):
        return bo_clean(g) & (g["regime"] == "BULL_CONSTRUCTIVE")

    def stop_atr15(g, i, entry):
        return entry - 1.5 * g["atr14"].iloc[i]

    def stop_atr20(g, i, entry):
        return entry - 2.0 * g["atr14"].iloc[i]

    results = [
        summarize_trades(simulate_signals(sym_groups, pb_clean, stop_atr20, 1.5, 2.5, allowed_dates=oos_dates), "OOS Clean PB (1.5R/2.5R, All Regimes)"),
        summarize_trades(simulate_signals(sym_groups, pb_regime_bull, stop_atr20, 1.5, 2.5, allowed_dates=oos_dates), "OOS Clean PB (1.5R/2.5R, Bull Regime Only)"),
        summarize_trades(simulate_signals(sym_groups, pb_regime_bull, stop_atr15, 1.5, 2.5, allowed_dates=oos_dates), "OOS Clean PB (1.5 ATR Stop, 1.5R/2.5R, Bull Regime)"),
        summarize_trades(simulate_signals(sym_groups, bo_clean, stop_atr20, 1.5, 2.5, allowed_dates=oos_dates, res_col_for_fb="res20"), "OOS Clean BO (1.5R/2.5R, All Regimes)"),
        summarize_trades(simulate_signals(sym_groups, bo_regime_bull, stop_atr20, 1.5, 2.5, allowed_dates=oos_dates, res_col_for_fb="res20"), "OOS Clean BO (1.5R/2.5R, Bull Regime Only)"),
    ]
    print("Clean OOS Sensitivity:")
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
