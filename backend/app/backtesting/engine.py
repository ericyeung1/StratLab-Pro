"""Backtesting.py event-driven engine with a clean adapter interface for future VectorBT sweeps."""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any
import hashlib
import json
import numpy as np
import pandas as pd
import yaml


@dataclass
class BacktestRunSummary:
    reproducibility_hash: str
    total_return_pct: float
    cagr_pct: float
    sharpe_ratio: float
    max_drawdown_pct: float
    win_rate_pct: float
    profit_factor: float
    total_trades: int
    low_trade_count_warning: bool
    trades: list[dict[str, Any]]


class BacktestEngineAdapter(ABC):
    """Clean interface allowing Backtesting.py now and VectorBT for large parameter/portfolio sweeps."""

    @abstractmethod
    def run_single(
        self,
        df: pd.DataFrame,
        strategy_spec: dict[str, Any],
        initial_capital: float = 25000.0,
        commission_per_share: float = 0.005,
        slippage_bps: float = 5.0,
        same_bar_resolution: str = "stop_first",
        seed: int = 42,
    ) -> BacktestRunSummary: ...


def compute_indicators_df(df: pd.DataFrame) -> pd.DataFrame:
    out = df.copy()
    close = out["Close"]
    out["ema9"] = close.ewm(span=9, adjust=False).mean()
    out["ema21"] = close.ewm(span=21, adjust=False).mean()
    delta = close.diff()
    gain = delta.clip(lower=0).rolling(14).mean()
    loss = (-delta.clip(upper=0)).rolling(14).mean()
    rs = gain / loss.replace(0, np.nan)
    out["rsi14"] = 100 - (100 / (1 + rs))
    min_r = out["rsi14"].rolling(14).min()
    max_r = out["rsi14"].rolling(14).max()
    stoch_raw = ((out["rsi14"] - min_r) / (max_r - min_r).replace(0, np.nan)) * 100
    out["stoch_k"] = stoch_raw.rolling(3).mean()
    ema12 = close.ewm(span=12, adjust=False).mean()
    ema26 = close.ewm(span=26, adjust=False).mean()
    macd = ema12 - ema26
    signal = macd.ewm(span=9, adjust=False).mean()
    out["macd_hist"] = macd - signal
    return out


class BacktestingPyAdapter(BacktestEngineAdapter):
    """Event-driven swing engine using Backtesting.py (trade_on_close=False -> next-bar-open fills)."""

    def run_single(
        self,
        df: pd.DataFrame,
        strategy_spec: dict[str, Any],
        initial_capital: float = 25000.0,
        commission_per_share: float = 0.005,
        slippage_bps: float = 5.0,
        same_bar_resolution: str = "stop_first",
        seed: int = 42,
    ) -> BacktestRunSummary:
        from backtesting import Backtest, Strategy

        enriched = compute_indicators_df(df)
        risk = strategy_spec.get("risk", {})
        stop_pct = float(risk.get("stop_loss_pct", 10.0)) / 100.0
        max_pos_frac = min(0.95, float(risk.get("max_position_pct_equity", 20.0)) / 100.0)
        time_stop = 15
        for rule in strategy_spec.get("exit", {}).get("any_of", []):
            if isinstance(rule, dict) and "time_stop_days" in rule:
                time_stop = int(rule["time_stop_days"])

        class DeclarativeSwingStrategy(Strategy):
            def init(self) -> None:
                self.ema9 = self.I(lambda x: x, enriched["ema9"].to_numpy())
                self.stoch_k = self.I(lambda x: x, enriched["stoch_k"].to_numpy())
                self.macd_hist = self.I(lambda x: x, enriched["macd_hist"].to_numpy())
                self.entry_bar = -1

            def next(self) -> None:
                if len(self.data) < 35:
                    return
                price = float(self.data.Close[-1])
                k_prev, k_now = self.stoch_k[-2], self.stoch_k[-1]
                h_prev, h_now = self.macd_hist[-2], self.macd_hist[-1]
                if np.isnan(k_prev) or np.isnan(k_now) or np.isnan(h_now):
                    return

                if not self.position:
                    if k_prev <= 20 and k_now > 20 and price > self.ema9[-1] and h_now > h_prev:
                        self.buy(size=max_pos_frac, sl=price * (1.0 - stop_pct))
                        self.entry_bar = len(self.data)
                else:
                    bars_held = len(self.data) - self.entry_bar
                    profit_pct = self.position.pl_pct * 100.0
                    if (
                        (k_now > 90 and profit_pct >= 10.0)
                        or (h_prev >= 0 and h_now < 0)
                        or bars_held >= time_stop
                    ):
                        self.position.close()

        avg_price = max(1.0, float(df["Close"].mean()))
        eff_comm = (commission_per_share / avg_price) + (slippage_bps / 10000.0)
        bt = Backtest(
            df[["Open", "High", "Low", "Close", "Volume"]],
            DeclarativeSwingStrategy,
            cash=initial_capital,
            commission=eff_comm,
            trade_on_close=False,  # Next-bar-open fills (zero lookahead)
            exclusive_orders=True,
        )
        stats = bt.run()
        trades_df = stats["_trades"]
        trades = trades_df.to_dict(orient="records") if trades_df is not None and not trades_df.empty else []

        repro = hashlib.sha256(
            json.dumps(
                {
                    "spec": strategy_spec,
                    "capital": initial_capital,
                    "comm": commission_per_share,
                    "slip": slippage_bps,
                    "same_bar": same_bar_resolution,
                    "seed": seed,
                },
                sort_keys=True,
            ).encode()
        ).hexdigest()[:12]

        n_trades = int(stats.get("# Trades", 0))
        return BacktestRunSummary(
            reproducibility_hash=repro,
            total_return_pct=round(float(stats.get("Return [%]", 0.0)), 2),
            cagr_pct=round(float(stats.get("Return (Ann.) [%]", 0.0)), 2),
            sharpe_ratio=round(float(stats.get("Sharpe Ratio", 0.0) or 0.0), 2),
            max_drawdown_pct=round(abs(float(stats.get("Max. Drawdown [%]", 0.0))), 2),
            win_rate_pct=round(float(stats.get("Win Rate [%]", 0.0) or 0.0), 2),
            profit_factor=round(float(stats.get("Profit Factor", 0.0) or 0.0), 2),
            total_trades=n_trades,
            low_trade_count_warning=n_trades < 30,
            trades=trades,
        )


def parse_strategy_yaml(raw_yaml: str) -> dict[str, Any]:
    spec = yaml.safe_load(raw_yaml)
    if not isinstance(spec, dict) or "strategy_id" not in spec or "entry" not in spec or "exit" not in spec:
        raise ValueError("Invalid strategy YAML: must define strategy_id, entry, exit, and risk.")
    return spec
