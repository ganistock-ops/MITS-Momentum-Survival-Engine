"""
MITS 360° - Smart Entry Guidance (Phase 1 Research & Calibration)
Isolated Chronological Walk-Forward & Out-of-Sample Validation Suite.

STRICT BOUNDARIES:
- Reads only existing repository NSE EOD historical Parquet & universe files.
- Never modifies any production scoring, pipeline, JSON, or UI files.
- Zero look-ahead bias: all signals computed using data <= date[t]; entries
  executed realistically at open[t+1] with 25 bps round-trip cost and gap-aware stops.
"""

import json
import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import numpy as np
import pandas as pd

ROOT_DIR = Path(__file__).resolve().parent.parent
STOCKS_PARQUET = ROOT_DIR / "data" / "historical" / "stocks_ohlcv.parquet"
INDICES_PARQUET = ROOT_DIR / "data" / "historical" / "indices_ohlcv.parquet"
UNIVERSE_CSV = ROOT_DIR / "data" / "universe" / "nifty500_universe_latest.csv"

ROUND_TRIP_COST = 0.0025  # 25 bps conservative NSE delivery/swing friction
HORIZON_DAYS = 25         # 5-week swing evaluation horizon
COOLDOWN_DAYS = 5         # Avoid double-counting overlapping consecutive-day signals


def load_data() -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    stocks = pd.read_parquet(STOCKS_PARQUET)
    indices = pd.read_parquet(INDICES_PARQUET)
    univ = pd.read_csv(UNIVERSE_CSV)
    stocks["symbol"] = stocks["symbol"].astype(str).str.strip().str.upper()
    stocks["trade_date"] = pd.to_datetime(stocks["trade_date"]).dt.strftime("%Y-%m-%d")
    stocks = stocks.sort_values(["symbol", "trade_date"]).reset_index(drop=True)
    indices["index_symbol"] = indices["index_symbol"].astype(str).str.strip().str.upper()
    indices["trade_date"] = pd.to_datetime(indices["trade_date"]).dt.strftime("%Y-%m-%d")
    return stocks, indices, univ


def audit_data_quality(stocks: pd.DataFrame, indices: pd.DataFrame, univ: pd.DataFrame) -> Dict[str, Any]:
    dates = sorted(stocks["trade_date"].unique().tolist())
    sym_counts = stocks.groupby("symbol")["trade_date"].count()
    short_syms = sym_counts[sym_counts < 126].to_dict()
    very_short = sym_counts[sym_counts < 63].to_dict()

    # Check OHLC inconsistencies or gaps
    bad_ohlc = int(((stocks["high"] < stocks["low"]) | (stocks["close"] <= 0) | (stocks["open"] <= 0)).sum())
    zero_vol = int((stocks["volume"] <= 0).sum())
    null_deliv = int(stocks["delivery_pct"].isna().sum()) if "delivery_pct" in stocks.columns else len(stocks)

    # Overnight gaps >= 5%
    stocks_sorted = stocks.sort_values(["symbol", "trade_date"]).copy()
    prev_c = stocks_sorted.groupby("symbol")["close"].shift(1)
    gaps = (stocks_sorted["open"] / prev_c - 1.0).abs()
    gap_5pct_rate = float((gaps >= 0.05).mean() * 100.0)
    gap_10pct_rate = float((gaps >= 0.10).mean() * 100.0)

    n500 = indices[indices["index_symbol"] == "NIFTY 500"].sort_values("trade_date")
    n500_ret = float((n500["close"].iloc[-1] / n500["close"].iloc[0] - 1.0) * 100.0)

    return {
        "total_stock_rows": int(len(stocks)),
        "unique_symbols_in_parquet": int(stocks["symbol"].nunique()),
        "active_universe_symbols": int(len(univ)),
        "removed_history_symbols_preserved": sorted(list(set(stocks["symbol"].unique()) - set(univ["symbol"].astype(str).str.upper()))),
        "total_trading_dates": int(len(dates)),
        "start_date": dates[0],
        "end_date": dates[-1],
        "min_sessions_per_symbol": int(sym_counts.min()),
        "median_sessions_per_symbol": float(sym_counts.median()),
        "short_history_lt_126d": short_syms,
        "very_short_lt_63d": very_short,
        "bad_ohlc_rows": bad_ohlc,
        "zero_volume_rows": zero_vol,
        "null_delivery_rows": null_deliv,
        "overnight_gap_ge_5pct_rate_pct": round(gap_5pct_rate, 3),
        "overnight_gap_ge_10pct_rate_pct": round(gap_10pct_rate, 3),
        "nifty500_period_return_pct": round(n500_ret, 2),
    }


def precompute_panel(stocks: pd.DataFrame, indices: pd.DataFrame) -> pd.DataFrame:
    """
    Computes strictly causal (<= t) technical features for every (symbol, trade_date),
    plus a causal cross-sectional momentum rank proxy (3M+6M return & RS vs NIFTY 500)
    so we can segment strong leaders vs mid vs weak momentum without look-ahead bias.
    """
    n500 = indices[indices["index_symbol"] == "NIFTY 500"].sort_values("trade_date").drop_duplicates("trade_date")
    n500 = n500[["trade_date", "close"]].rename(columns={"close": "n500_close"}).copy()
    n500["n500_dma50"] = n500["n500_close"].rolling(50).mean()
    n500["n500_slope20"] = n500["n500_dma50"] - n500["n500_dma50"].shift(20)
    n500["regime"] = np.where(
        (n500["n500_close"] > n500["n500_dma50"]) & (n500["n500_slope20"] > 0),
        "BULL_CONSTRUCTIVE",
        "CORRECTION_CHOP",
    )

    frames = []
    for sym, grp in stocks.groupby("symbol", sort=False):
        g = grp.sort_values("trade_date").reset_index(drop=True).copy()
        c = g["close"].astype(float)
        h = g["high"].astype(float)
        l = g["low"].astype(float)
        o = g["open"].astype(float)
        v = g["volume"].astype(float)

        g["session_num"] = np.arange(1, len(g) + 1)
        g["ema20"] = c.ewm(span=20, adjust=False).mean()
        g["dma50"] = c.rolling(50).mean()
        g["dma200"] = c.rolling(200).mean()

        prev_c = c.shift(1)
        tr = np.maximum(h - l, np.maximum((h - prev_c).abs(), (l - prev_c).abs()))
        g["atr14"] = tr.rolling(14).mean()
        g["atr_pct"] = (g["atr14"] / c) * 100.0

        g["avg_vol20"] = v.rolling(20).mean()
        g["rel_vol"] = v / g["avg_vol20"].replace(0, np.nan)
        g["turnover_cr"] = (c * v) / 1e7
        g["avg_turn20_cr"] = g["turnover_cr"].rolling(20).mean()

        # Causal resistance highs (strictly prior bars t-W .. t-1)
        g["res20"] = h.shift(1).rolling(20).max()
        g["res40"] = h.shift(1).rolling(40).max()
        g["range10_atr"] = (h.rolling(10).max() - l.rolling(10).min()) / g["atr14"].replace(0, np.nan)

        # Confirmed Swing Low with k=3 (confirmed at t when bar t is 3 bars after pivot low i = t-3)
        # No look-ahead: pivot at i is only known at i+3!
        is_pivot_low = (
            (l.shift(3) <= l.shift(4)) & (l.shift(3) <= l.shift(5)) & (l.shift(3) <= l.shift(6)) &
            (l.shift(3) <= l.shift(2)) & (l.shift(3) <= l.shift(1)) & (l.shift(3) <= l)
        )
        confirmed_sw_low = pd.Series(np.where(is_pivot_low, l.shift(3), np.nan), index=g.index).ffill()
        g["swing_low_k3"] = confirmed_sw_low
        g["roll_low20"] = l.rolling(20).min()

        # Candle quality & extension
        rng = (h - l).replace(0, np.nan)
        g["close_pos"] = (c - l) / rng
        g["ext_atr"] = (c - g["ema20"]) / g["atr14"].replace(0, np.nan)
        g["ret1m"] = (c / c.shift(21) - 1.0) * 100.0
        g["ret3m"] = (c / c.shift(63) - 1.0) * 100.0
        g["ret6m"] = (c / c.shift(126) - 1.0) * 100.0
        g["prev_close_1"] = c.shift(1)
        g["prev_res20"] = g["res20"].shift(1)

        # Forward arrays shifted for fast vectorized/indexed simulation
        g["next_open"] = o.shift(-1)
        frames.append(g)

    panel = pd.concat(frames, ignore_index=True)
    panel = panel.merge(n500[["trade_date", "n500_close", "regime"]], on="trade_date", how="left")

    # Causal RS vs NIFTY 500 (3M) and cross-sectional momentum percentile on each trade_date
    panel["n500_ret3m"] = panel.groupby("symbol")["n500_close"].transform(lambda s: (s / s.shift(63) - 1.0) * 100.0)
    panel["rs3m"] = panel["ret3m"] - panel["n500_ret3m"]
    comp_raw = panel["ret3m"].fillna(0) * 0.5 + panel["rs3m"].fillna(0) * 0.5
    panel["mom_pct"] = comp_raw.groupby(panel["trade_date"]).rank(pct=True) * 100.0
    panel.loc[panel["ret3m"].isna(), "mom_pct"] = np.nan
    return panel


def simulate_signals(
    sym_groups: Dict[str, pd.DataFrame],
    signal_mask_fn,
    stop_fn,
    target1_mult: float = 2.0,
    target2_mult: float = 3.0,
    min_rr: float = 0.0,
    allowed_dates: Optional[set] = None,
    horizon: int = HORIZON_DAYS,
    res_col_for_fb: Optional[str] = None,
) -> pd.DataFrame:
    """
    Chronological trade simulator with strict next-open execution, gap-through-stop,
    conservative stop-first bar ordering, 25 bps transaction cost, and 5-day cooldown.
    """
    trades: List[Dict[str, Any]] = []

    for sym, g in sym_groups.items():
        mask = signal_mask_fn(g)
        idxs = np.where(mask.values)[0]
        last_entry_idx = -999

        opens = g["open"].values
        highs = g["high"].values
        lows = g["low"].values
        closes = g["close"].values
        dates = g["trade_date"].values
        atrs = g["atr14"].values
        mom_pcts = g["mom_pct"].values
        atr_pcts = g["atr_pct"].values
        regimes = g["regime"].values
        n_rows = len(g)

        for idx in idxs:
            if idx - last_entry_idx <= COOLDOWN_DAYS:
                continue
            if idx + 2 >= n_rows:
                continue
            dt = dates[idx]
            if allowed_dates is not None and dt not in allowed_dates:
                continue

            entry_idx = idx + 1
            entry_px = float(opens[entry_idx])
            atr_val = float(atrs[idx])
            if not np.isfinite(entry_px) or entry_px <= 0 or not np.isfinite(atr_val) or atr_val <= 0:
                continue

            stop_px = float(stop_fn(g, idx, entry_px))
            if not np.isfinite(stop_px) or stop_px <= 0:
                continue

            # Gap-invalidated before entry: next day opens at or below stop!
            if entry_px <= stop_px:
                trades.append({
                    "symbol": sym, "signal_date": dt, "entry_date": dates[entry_idx],
                    "gap_invalidated": True, "outcome": "GAP_INVALIDATED",
                    "mom_pct": mom_pcts[idx], "atr_pct": atr_pcts[idx], "regime": regimes[idx],
                    "r_achieved": 0.0, "ret_pct": 0.0, "mae_pct": 0.0, "mfe_pct": 0.0,
                    "t1_hit": False, "t2_hit": False, "stop_hit": False, "false_breakout": False,
                    "overnight_gap_pct": (entry_px / float(closes[idx]) - 1.0) * 100.0,
                })
                last_entry_idx = idx
                continue

            risk = entry_px - stop_px
            if risk <= 0:
                continue
            t1_px = entry_px + target1_mult * risk
            t2_px = entry_px + target2_mult * risk

            # Optional R:R filter vs trailing 60D high if min_rr > 0
            if min_rr > 0:
                pass  # evaluated by caller when comparing R:R gate

            last_entry_idx = idx
            end_idx = min(n_rows - 1, entry_idx + horizon - 1)

            stop_hit = False
            t1_hit = False
            t2_hit = False
            exit_px = float(closes[end_idx])
            exit_reason = "HORIZON_CLOSE"
            false_bo = False
            res_lvl = float(g[res_col_for_fb].iloc[idx]) if res_col_for_fb else np.nan

            max_hi = entry_px
            min_lo = entry_px

            for k in range(entry_idx, end_idx + 1):
                bo, bh, bl, bc = float(opens[k]), float(highs[k]), float(lows[k]), float(closes[k])
                if bh > max_hi:
                    max_hi = bh
                if bl < min_lo:
                    min_lo = bl

                if res_col_for_fb and (k - entry_idx) < 5 and np.isfinite(res_lvl):
                    if bc < (res_lvl - 0.5 * atr_val):
                        false_bo = True

                # 1. Realistic Gap-through-stop on bar open
                if bo <= stop_px:
                    stop_hit = True
                    exit_px = bo
                    exit_reason = "STOP_GAP_OPEN"
                    break
                # 2. Conservative stop-first rule if both low <= stop and high >= target on same EOD bar
                if bl <= stop_px:
                    stop_hit = True
                    exit_px = stop_px
                    exit_reason = "STOP_HIT"
                    break
                if bh >= t1_px and not t1_hit:
                    t1_hit = True
                if bh >= t2_px:
                    t2_hit = True
                    exit_px = t2_px
                    exit_reason = "T2_HIT"
                    break

            gross_ret = (exit_px / entry_px - 1.0)
            net_ret = (gross_ret - ROUND_TRIP_COST) * 100.0
            r_mult = (exit_px - entry_px - entry_px * ROUND_TRIP_COST) / risk
            mfe_pct = (max_hi / entry_px - 1.0) * 100.0
            mae_pct = (min_lo / entry_px - 1.0) * 100.0

            # Also compute "Exit at T1" R:R if user exits full/partial at T1
            t1_exit_r = ((t1_px - entry_px - entry_px * ROUND_TRIP_COST) / risk) if t1_hit else r_mult

            trades.append({
                "symbol": sym,
                "signal_date": dt,
                "entry_date": dates[entry_idx],
                "gap_invalidated": False,
                "outcome": exit_reason,
                "mom_pct": mom_pcts[idx],
                "atr_pct": atr_pcts[idx],
                "regime": regimes[idx],
                "entry_px": entry_px,
                "stop_px": stop_px,
                "risk_pct": (risk / entry_px) * 100.0,
                "r_achieved": r_mult,
                "t1_hybrid_r": 0.5 * t1_exit_r + 0.5 * r_mult,
                "ret_pct": net_ret,
                "mae_pct": mae_pct,
                "mfe_pct": mfe_pct,
                "t1_hit": t1_hit,
                "t2_hit": t2_hit,
                "stop_hit": stop_hit,
                "false_breakout": false_bo,
                "overnight_gap_pct": (entry_px / float(closes[idx]) - 1.0) * 100.0,
            })

    return pd.DataFrame(trades)


def summarize_trades(df: pd.DataFrame, label: str) -> Dict[str, Any]:
    if df.empty:
        return {"label": label, "signals": 0}
    valid = df[~df["gap_invalidated"]]
    if valid.empty:
        return {"label": label, "signals": int(len(df)), "gap_invalidated": int(len(df))}
    return {
        "label": label,
        "signals": int(len(df)),
        "executed": int(len(valid)),
        "gap_invalidated_pct": round(float(df["gap_invalidated"].mean() * 100.0), 1),
        "t1_hit_pct": round(float(valid["t1_hit"].mean() * 100.0), 1),
        "t2_hit_pct": round(float(valid["t2_hit"].mean() * 100.0), 1),
        "stop_hit_pct": round(float(valid["stop_hit"].mean() * 100.0), 1),
        "false_bo_pct": round(float(valid["false_breakout"].mean() * 100.0), 1),
        "avg_mfe_pct": round(float(valid["mfe_pct"].mean()), 2),
        "avg_mae_pct": round(float(valid["mae_pct"].mean()), 2),
        "avg_ret_pct": round(float(valid["ret_pct"].mean()), 2),
        "avg_r": round(float(valid["r_achieved"].mean()), 2),
        "hybrid_r": round(float(valid["t1_hybrid_r"].mean()), 2),
        "avg_risk_pct": round(float(valid["risk_pct"].mean()), 2),
        "avg_gap_pct": round(float(valid["overnight_gap_pct"].mean()), 2),
    }


def main() -> None:
    stocks, indices, univ = load_data()
    audit = audit_data_quality(stocks, indices, univ)
    panel = precompute_panel(stocks, indices)

    all_dates = sorted(panel["trade_date"].unique().tolist())
    # Warmup first 65 days for 50DMA/3M RS/pivots; split remaining ~202 days strictly 50/50 IS vs OOS
    active_dates = all_dates[65:-2]  # leave room for t+1 open
    mid = len(active_dates) // 2
    is_dates = set(active_dates[:mid])
    oos_dates = set(active_dates[mid:])

    sym_groups = {sym: grp.reset_index(drop=True) for sym, grp in panel.groupby("symbol", sort=False)}

    # Base quality filters (causal)
    def eligible_leader(g):
        return (g["session_num"] >= 65) & (g["avg_turn20_cr"] >= 5.0) & (g["mom_pct"] >= 70.0) & (g["close"] > g["dma50"])

    def stop_struct_ema(g, i, entry):
        sw = g["swing_low_k3"].iloc[i]
        e20 = g["ema20"].iloc[i]
        atr = g["atr14"].iloc[i]
        base = np.nanmin([sw, e20]) if np.isfinite(sw) else e20
        return min(base - 0.5 * atr, entry - 1.2 * atr)

    def stop_swing_only(g, i, entry):
        sw = g["swing_low_k3"].iloc[i]
        atr = g["atr14"].iloc[i]
        base = sw if np.isfinite(sw) else g["roll_low20"].iloc[i]
        return min(base - 0.5 * atr, entry - 1.0 * atr)

    def stop_atr15(g, i, entry):
        return entry - 1.5 * g["atr14"].iloc[i]

    def stop_atr20(g, i, entry):
        return entry - 2.0 * g["atr14"].iloc[i]

    def stop_fixed5(g, i, entry):
        return entry * 0.95

    # --- 1. IN-SAMPLE CALIBRATION: PULLBACK VARIANTS ---
    pb_configs = [
        ("PB1: EMA20 Zone (-0.5..+0.5 ATR) + Leader", lambda g: eligible_leader(g) & (g["ema20"] > g["dma50"]) & (g["ext_atr"] >= -0.5) & (g["ext_atr"] <= 0.5)),
        ("PB2: EMA20 Tight (-0.25..+0.35 ATR) + Bull Candle", lambda g: eligible_leader(g) & (g["ema20"] > g["dma50"]) & (g["ext_atr"] >= -0.25) & (g["ext_atr"] <= 0.35) & (g["close"] > g["open"])),
        ("PB3: EMA20 Zone + Rebound (Close > Prev Close)", lambda g: eligible_leader(g) & (g["ema20"] > g["dma50"]) & (g["ext_atr"] >= -0.5) & (g["ext_atr"] <= 0.6) & (g["close"] > g["prev_close_1"])),
        ("PB4: DMA50 Pullback (-0.5..+0.6 ATR from DMA50)", lambda g: (g["session_num"] >= 65) & (g["avg_turn20_cr"] >= 5.0) & (g["mom_pct"] >= 65.0) & (((g["close"] - g["dma50"]) / g["atr14"]) >= -0.5) & (((g["close"] - g["dma50"]) / g["atr14"]) <= 0.6)),
        ("PB_CTRL_EXT: Extended Leader (> +2.0 ATR above EMA20)", lambda g: eligible_leader(g) & (g["ext_atr"] > 2.0)),
        ("PB_CTRL_WEAK: Weak Stock (<40th pct) at EMA20", lambda g: (g["session_num"] >= 65) & (g["avg_turn20_cr"] >= 5.0) & (g["mom_pct"] < 40.0) & (g["ext_atr"] >= -0.5) & (g["ext_atr"] <= 0.5)),
    ]
    pb_is = [summarize_trades(simulate_signals(sym_groups, fn, stop_struct_ema, 2.0, 3.0, allowed_dates=is_dates), lbl) for lbl, fn in pb_configs]

    # --- 2. IN-SAMPLE CALIBRATION: BREAKOUT VARIANTS ---
    bo_configs = [
        ("BO1: 20D Close > Res20 (No Vol Filter)", lambda g: eligible_leader(g) & (g["close"] > g["res20"]) & (g["prev_close_1"] <= g["prev_res20"]), "res20"),
        ("BO2: 20D Close > Res20 + RelVol >= 1.1x", lambda g: eligible_leader(g) & (g["close"] > g["res20"]) & (g["prev_close_1"] <= g["prev_res20"]) & (g["rel_vol"] >= 1.1), "res20"),
        ("BO3: 20D Close > Res20 + RelVol >= 1.3x + Top35% Bar", lambda g: eligible_leader(g) & (g["close"] > g["res20"]) & (g["prev_close_1"] <= g["prev_res20"]) & (g["rel_vol"] >= 1.3) & (g["close_pos"] >= 0.65), "res20"),
        ("BO4: 20D Close > Res20 + RelVol >= 1.5x + Top35% + <=0.75 ATR", lambda g: eligible_leader(g) & (g["close"] > g["res20"]) & (g["prev_close_1"] <= g["prev_res20"]) & (g["rel_vol"] >= 1.5) & (g["close_pos"] >= 0.65) & ((g["close"] - g["res20"]) <= 0.75 * g["atr14"]), "res20"),
        ("BO5: 40D Close > Res40 + RelVol >= 1.3x + <=0.75 ATR", lambda g: eligible_leader(g) & (g["close"] > g["res40"]) & (g["prev_close_1"] <= g["res40"].shift(1)) & (g["rel_vol"] >= 1.3) & ((g["close"] - g["res40"]) <= 0.75 * g["atr14"]), "res40"),
        ("BO_CTRL_EXT: 20D Breakout Over-Extended (> +1.0 ATR past Res20)", lambda g: eligible_leader(g) & (g["close"] > g["res20"]) & (g["prev_close_1"] <= g["prev_res20"]) & ((g["close"] - g["res20"]) > 1.0 * g["atr14"]), "res20"),
    ]
    bo_is = [summarize_trades(simulate_signals(sym_groups, fn, stop_struct_ema, 2.0, 3.0, allowed_dates=is_dates, res_col_for_fb=rc), lbl) for lbl, fn, rc in bo_configs]

    # --- 3. STOP-LOSS & TARGET CALIBRATION (IN-SAMPLE on PB3 + BO3) ---
    pb_sel = pb_configs[2][1]
    bo_sel = bo_configs[2][1]
    stop_tests = [
        ("Stop: min(SwingLow, EMA20) - 0.5 ATR", stop_struct_ema),
        ("Stop: SwingLow(k=3) - 0.5 ATR", stop_swing_only),
        ("Stop: 1.5 x ATR14", stop_atr15),
        ("Stop: 2.0 x ATR14", stop_atr20),
        ("Stop: Fixed -5%", stop_fixed5),
    ]
    stop_is_pb = [summarize_trades(simulate_signals(sym_groups, pb_sel, sfn, 2.0, 3.0, allowed_dates=is_dates), lbl) for lbl, sfn in stop_tests]

    target_tests = [
        ("Targets: 1.5R / 2.5R", 1.5, 2.5),
        ("Targets: 2.0R / 3.0R", 2.0, 3.0),
        ("Targets: 2.5R / 4.0R", 2.5, 4.0),
    ]
    tgt_is_pb = [summarize_trades(simulate_signals(sym_groups, pb_sel, stop_atr20, t1, t2, allowed_dates=is_dates), lbl) for lbl, t1, t2 in target_tests]
    tgt_is_bo = [summarize_trades(simulate_signals(sym_groups, bo_sel, stop_atr20, t1, t2, allowed_dates=is_dates, res_col_for_fb="res20"), lbl) for lbl, t1, t2 in target_tests]

    # --- 4. OUT-OF-SAMPLE VALIDATION (STRICTLY UNTOUCHED OOS WINDOW) ---
    oos_pb_raw = simulate_signals(sym_groups, pb_sel, stop_atr20, 2.0, 3.0, allowed_dates=oos_dates)
    oos_bo_raw = simulate_signals(sym_groups, bo_sel, stop_atr20, 2.0, 3.0, allowed_dates=oos_dates, res_col_for_fb="res20")
    oos_ext_raw = simulate_signals(sym_groups, pb_configs[4][1], stop_atr20, 2.0, 3.0, allowed_dates=oos_dates)
    oos_weak_raw = simulate_signals(sym_groups, pb_configs[5][1], stop_atr20, 2.0, 3.0, allowed_dates=oos_dates)

    oos_summary = [
        summarize_trades(oos_pb_raw, "OOS Pullback Entry (PB3 + 2.0 ATR Stop + 2R/3R)"),
        summarize_trades(oos_bo_raw, "OOS Breakout Entry (BO3 + 2.0 ATR Stop + 2R/3R)"),
        summarize_trades(oos_ext_raw, "OOS Control: Extended Leader (> +2.0 ATR)"),
        summarize_trades(oos_weak_raw, "OOS Control: Weak Momentum (<40th pct)"),
    ]

    # Regime & Volatility splits on OOS Pullback + Breakout combined
    oos_comb = pd.concat([oos_pb_raw.assign(kind="PULLBACK"), oos_bo_raw.assign(kind="BREAKOUT")], ignore_index=True)
    regime_splits = [
        summarize_trades(oos_comb[oos_comb["regime"] == "BULL_CONSTRUCTIVE"], "OOS Bull/Constructive Regime"),
        summarize_trades(oos_comb[oos_comb["regime"] == "CORRECTION_CHOP"], "OOS Correction/Chop Regime"),
        summarize_trades(oos_comb[oos_comb["atr_pct"] < 3.0], "OOS Low/Mod Volatility (ATR% < 3.0%)"),
        summarize_trades(oos_comb[oos_comb["atr_pct"] >= 3.0], "OOS High Volatility (ATR% >= 3.0%)"),
        summarize_trades(oos_comb[oos_comb["mom_pct"] >= 85.0], "OOS Top Elite Tier (>=85th pct)"),
        summarize_trades(oos_comb[(oos_comb["mom_pct"] >= 70.0) & (oos_comb["mom_pct"] < 85.0)], "OOS Strong Tier (70-85th pct)"),
    ]

    # --- 5. ENTRY STATUS CROSS-SECTIONAL FREQUENCY & 20-DAY FORWARD OUTCOMES (OOS) ---
    oos_panel = panel[panel["trade_date"].isin(oos_dates)].copy()
    # Add 20-day forward open->close return strictly using future rows per symbol
    fwd_frames = []
    for sym, g in sym_groups.items():
        gg = g.copy()
        gg["fwd20_ret_pct"] = (gg["close"].shift(-21) / gg["open"].shift(-1) - 1.0 - ROUND_TRIP_COST) * 100.0
        fwd_frames.append(gg[["symbol", "trade_date", "fwd20_ret_pct"]])
    fwd_df = pd.concat(fwd_frames, ignore_index=True)
    oos_panel = oos_panel.merge(fwd_df, on=["symbol", "trade_date"], how="left")

    def classify_status(df: pd.DataFrame) -> pd.Series:
        st = pd.Series("EXTENDED / AVOID ENTRY", index=df.index)
        insuff = df["session_num"] < 126
        liq_ok = df["avg_turn20_cr"] >= 5.0
        leader = (df["mom_pct"] >= 70.0) & (df["close"] > df["dma50"]) & liq_ok
        buy_pb = leader & (df["ema20"] > df["dma50"]) & (df["ext_atr"] >= -0.5) & (df["ext_atr"] <= 0.6) & (df["close"] > df["prev_close_1"])
        buy_bo = leader & (df["close"] > df["res20"]) & (g["prev_close_1"] <= g["prev_res20"] if False else (df["prev_close_1"] <= df["prev_res20"])) & (df["rel_vol"] >= 1.3) & (df["close_pos"] >= 0.65)
        bo_wait = leader & (~buy_bo) & (df["range10_atr"] <= 3.5) & ((df["res20"] - df["close"]) > 0) & ((df["res20"] - df["close"]) <= 1.25 * df["atr14"])
        wait_pb = leader & (~buy_pb) & (~buy_bo) & (~bo_wait) & (df["ext_atr"] > 0.6) & (df["ext_atr"] <= 2.5)
        st[wait_pb] = "WAIT FOR PULLBACK"
        st[bo_wait] = "BREAKOUT AWAITED"
        st[buy_pb | buy_bo] = "BUY ZONE ACTIVE"
        st[insuff] = "INSUFFICIENT HISTORY"
        return st

    oos_panel["entry_status"] = classify_status(oos_panel)
    status_stats = []
    for st_name, grp in oos_panel.groupby("entry_status"):
        v_fwd = grp["fwd20_ret_pct"].dropna()
        status_stats.append({
            "status": st_name,
            "observations": int(len(grp)),
            "share_pct": round(float(len(grp) / len(oos_panel) * 100.0), 1),
            "avg_fwd20_net_ret_pct": round(float(v_fwd.mean()), 2) if len(v_fwd) else None,
            "win_rate_20d_pct": round(float((v_fwd > 0).mean() * 100.0), 1) if len(v_fwd) else None,
        })

    # --- 6. SPECIFIC STOCK CASE STUDIES (LATEST SNAPSHOT 2026-12-01 + HISTORY CHECK) ---
    latest_dt = all_dates[-1]
    latest_snap = panel[panel["trade_date"] == latest_dt].copy()
    latest_snap["entry_status"] = classify_status(latest_snap)
    # Pick concrete representative symbols across required archetypes
    rep_picks = {}
    leaders = latest_snap[(latest_snap["mom_pct"] >= 85) & (latest_snap["avg_turn20_cr"] >= 5)].sort_values("mom_pct", ascending=False)
    rep_picks["strong_leader"] = leaders.head(2)[["symbol", "close", "ema20", "dma50", "atr_pct", "ext_atr", "rel_vol", "mom_pct", "entry_status"]].to_dict("records")
    rep_picks["healthy_pullback"] = latest_snap[latest_snap["entry_status"] == "BUY ZONE ACTIVE"].sort_values("mom_pct", ascending=False).head(3)[["symbol", "close", "ema20", "dma50", "atr_pct", "ext_atr", "rel_vol", "mom_pct", "entry_status"]].to_dict("records")
    rep_picks["breakout_awaited"] = latest_snap[latest_snap["entry_status"] == "BREAKOUT AWAITED"].sort_values("mom_pct", ascending=False).head(3)[["symbol", "close", "res20", "atr_pct", "range10_atr", "rel_vol", "mom_pct", "entry_status"]].to_dict("records")
    rep_picks["excessively_extended"] = latest_snap[(latest_snap["mom_pct"] >= 70) & (latest_snap["ext_atr"] > 2.0)].sort_values("ext_atr", ascending=False).head(3)[["symbol", "close", "ema20", "atr_pct", "ext_atr", "mom_pct", "entry_status"]].to_dict("records")
    rep_picks["weak_momentum"] = latest_snap[latest_snap["mom_pct"] < 25].head(2)[["symbol", "close", "ema20", "dma50", "atr_pct", "mom_pct", "entry_status"]].to_dict("records")
    rep_picks["high_volatility"] = latest_snap[latest_snap["atr_pct"] >= 4.5].sort_values("atr_pct", ascending=False).head(3)[["symbol", "close", "atr_pct", "ext_atr", "mom_pct", "entry_status"]].to_dict("records")
    rep_picks["recently_listed"] = latest_snap[latest_snap["session_num"] < 126][["symbol", "session_num", "close", "atr_pct", "entry_status"]].to_dict("records")

    # Find concrete successful & failed breakout examples from OOS
    succ_bo = oos_bo_raw[oos_bo_raw["t2_hit"]].sort_values("ret_pct", ascending=False).head(2)[["symbol", "signal_date", "entry_date", "entry_px", "stop_px", "ret_pct", "mfe_pct"]].to_dict("records")
    fail_bo = oos_bo_raw[oos_bo_raw["false_breakout"] & oos_bo_raw["stop_hit"]].sort_values("ret_pct").head(2)[["symbol", "signal_date", "entry_date", "entry_px", "stop_px", "ret_pct", "mae_pct"]].to_dict("records")
    rep_picks["successful_breakouts_oos"] = succ_bo
    rep_picks["failed_breakouts_oos"] = fail_bo

    output = {
        "audit": audit,
        "splits": {
            "warmup_days": 65,
            "is_start": active_dates[0], "is_end": active_dates[mid - 1], "is_days": len(is_dates),
            "oos_start": active_dates[mid], "oos_end": active_dates[-1], "oos_days": len(oos_dates),
        },
        "in_sample_pullback": pb_is,
        "in_sample_breakout": bo_is,
        "in_sample_stops_on_pb3": stop_is_pb,
        "in_sample_targets_pb3": tgt_is_pb,
        "in_sample_targets_bo3": tgt_is_bo,
        "oos_validation": oos_summary,
        "oos_regime_and_category": regime_splits,
        "oos_entry_status_distribution": status_stats,
        "case_studies": rep_picks,
    }
    print(json.dumps(output, indent=2, default=str))


if __name__ == "__main__":
    main()
