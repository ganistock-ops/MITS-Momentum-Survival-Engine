"""
MITS 360° - Momentum Survival Engine (Backtest Lab Phase 2)
Independent Historical EOD Python Backtesting Package.
"""

from backtesting.data_validator import validate_historical_data
from backtesting.metrics import compute_performance_metrics
from backtesting.portfolio_engine import BacktestConfig, run_simulation
from backtesting.runner import execute_backtest, generate_preset_backtests

__all__ = [
    "BacktestConfig",
    "compute_performance_metrics",
    "execute_backtest",
    "generate_preset_backtests",
    "run_simulation",
    "validate_historical_data",
]
