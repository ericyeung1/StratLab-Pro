"""Provider-agnostic MarketDataProvider interface, Parquet cache, Moomoo/Yahoo/CSV adapters."""
from __future__ import annotations

from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any, Literal
import hashlib
import os
import socket
import pandas as pd

AdjustmentType = Literal["forward", "backward", "unadjusted"]


class MarketDataProvider(ABC):
    @abstractmethod
    def get_daily_bars(
        self, symbol: str, start: str, end: str, adjustment: AdjustmentType = "forward"
    ) -> pd.DataFrame: ...

    @abstractmethod
    def get_intraday_bars(
        self, symbol: str, interval: str, start: str, end: str, adjustment: AdjustmentType = "forward"
    ) -> pd.DataFrame: ...

    @abstractmethod
    def get_latest_quote(self, symbol: str) -> dict[str, Any]: ...

    @abstractmethod
    def get_corporate_actions(self, symbol: str) -> list[dict[str, Any]]: ...

    @abstractmethod
    def get_adjustment_factors(self, symbol: str) -> pd.DataFrame: ...

    @abstractmethod
    def get_available_history(self, symbol: str) -> dict[str, Any]: ...


class ParquetMarketCache:
    """Stores raw and adjusted historical OHLCV bars separately as Parquet files under data/."""

    def __init__(self, data_dir: str = "./data") -> None:
        self.base = Path(data_dir) / "parquet"
        self.base.mkdir(parents=True, exist_ok=True)

    def path_for(self, symbol: str, timeframe: str, adjustment: AdjustmentType) -> Path:
        safe_sym = "".join(c for c in symbol.upper() if c.isalnum() or c in "._-")
        sub = self.base / adjustment / timeframe
        sub.mkdir(parents=True, exist_ok=True)
        return sub / f"{safe_sym}.parquet"

    def save(self, symbol: str, timeframe: str, adjustment: AdjustmentType, df: pd.DataFrame) -> Path:
        self.validate_ohlcv(df)
        target = self.path_for(symbol, timeframe, adjustment)
        df.sort_index().to_parquet(target, engine="pyarrow", compression="snappy")
        return target

    def load(self, symbol: str, timeframe: str, adjustment: AdjustmentType) -> pd.DataFrame | None:
        target = self.path_for(symbol, timeframe, adjustment)
        if not target.exists():
            return None
        return pd.read_parquet(target, engine="pyarrow")

    @staticmethod
    def validate_ohlcv(df: pd.DataFrame) -> dict[str, int]:
        if df.empty:
            return {"duplicates": 0, "invalid_ohlc": 0, "negative_volume": 0}
        dups = int(df.index.duplicated().sum())
        max_oc = df[["Open", "Close"]].max(axis=1)
        min_oc = df[["Open", "Close"]].min(axis=1)
        invalid_ohlc = int(((df["High"] < max_oc - 1e-6) | (df["Low"] > min_oc + 1e-6)).sum())
        neg_vol = int((df["Volume"] < 0).sum())
        if invalid_ohlc > 0 or neg_vol > 0:
            raise ValueError(f"OHLCV validation failed: invalid_ohlc={invalid_ohlc}, neg_vol={neg_vol}")
        return {"duplicates": dups, "invalid_ohlc": invalid_ohlc, "negative_volume": neg_vol}


class MoomooProvider(MarketDataProvider):
    """Moomoo OAuth 2.1 + PKCE (preferred) and OpenD local gateway (fallback) provider."""

    def __init__(self, cache: ParquetMarketCache) -> None:
        self.cache = cache
        self.opend_host = os.getenv("MOOMOO_OPEND_HOST", "127.0.0.1")
        self.opend_port = int(os.getenv("MOOMOO_OPEND_PORT", "11111"))
        self._access_token: str | None = None  # Memory only, never written to DB or logs

    def is_opend_reachable(self) -> bool:
        try:
            with socket.create_connection((self.opend_host, self.opend_port), timeout=0.5):
                return True
        except OSError:
            return False

    def get_daily_bars(
        self, symbol: str, start: str, end: str, adjustment: AdjustmentType = "forward"
    ) -> pd.DataFrame:
        cached = self.cache.load(symbol, "1d", adjustment)
        if cached is not None and not cached.empty:
            return cached.loc[start:end]
        raise RuntimeError(
            "Moomoo live historical fetch requires active OAuth 2.1 PKCE token or running OpenD gateway; "
            "connect via /moomoo/connect or use YahooProvider/CSVProvider fallback."
        )

    def get_intraday_bars(
        self, symbol: str, interval: str, start: str, end: str, adjustment: AdjustmentType = "forward"
    ) -> pd.DataFrame:
        cached = self.cache.load(symbol, interval, adjustment)
        if cached is not None:
            return cached.loc[start:end]
        return pd.DataFrame(columns=["Open", "High", "Low", "Close", "Volume"])

    def get_latest_quote(self, symbol: str) -> dict[str, Any]:
        return {"symbol": symbol.upper(), "source": "moomoo", "opend_reachable": self.is_opend_reachable()}

    def get_corporate_actions(self, symbol: str) -> list[dict[str, Any]]:
        return []

    def get_adjustment_factors(self, symbol: str) -> pd.DataFrame:
        return pd.DataFrame(columns=["date", "forward_factor", "backward_factor"])

    def get_available_history(self, symbol: str) -> dict[str, Any]:
        return {
            "symbol": symbol.upper(),
            "daily_max_years": 20,
            "intraday_60m_or_below_max_years": 8,
            "intervals": ["1d", "240m", "120m", "60m", "30m", "15m", "10m", "5m", "3m", "1m"],
        }


class YahooProvider(MarketDataProvider):
    """Optional yfinance fallback provider for local prototyping."""

    def __init__(self, cache: ParquetMarketCache) -> None:
        self.cache = cache

    def get_daily_bars(
        self, symbol: str, start: str, end: str, adjustment: AdjustmentType = "forward"
    ) -> pd.DataFrame:
        import yfinance as yf

        auto_adjust = adjustment != "unadjusted"
        df = yf.download(symbol, start=start, end=end, interval="1d", auto_adjust=auto_adjust, progress=False)
        if df.empty:
            return df
        df = df[["Open", "High", "Low", "Close", "Volume"]].dropna()
        self.cache.save(symbol, "1d", adjustment, df)
        return df

    def get_intraday_bars(
        self, symbol: str, interval: str, start: str, end: str, adjustment: AdjustmentType = "forward"
    ) -> pd.DataFrame:
        return pd.DataFrame(columns=["Open", "High", "Low", "Close", "Volume"])

    def get_latest_quote(self, symbol: str) -> dict[str, Any]:
        return {"symbol": symbol.upper(), "source": "yahoo"}

    def get_corporate_actions(self, symbol: str) -> list[dict[str, Any]]:
        return []

    def get_adjustment_factors(self, symbol: str) -> pd.DataFrame:
        return pd.DataFrame(columns=["date", "forward_factor", "backward_factor"])

    def get_available_history(self, symbol: str) -> dict[str, Any]:
        return {"symbol": symbol.upper(), "source": "yahoo", "intervals": ["1d", "1h", "15m", "5m"]}


class CSVProvider(MarketDataProvider):
    """Imports external historical OHLCV CSV files into the local Parquet cache."""

    def __init__(self, cache: ParquetMarketCache) -> None:
        self.cache = cache

    def import_csv(
        self, symbol: str, csv_path: str, timeframe: str = "1d", adjustment: AdjustmentType = "forward"
    ) -> pd.DataFrame:
        df = pd.read_csv(csv_path, parse_dates=[0], index_col=0)
        df.columns = [c.strip().capitalize() for c in df.columns]
        df = df[["Open", "High", "Low", "Close", "Volume"]].sort_index()
        self.cache.save(symbol, timeframe, adjustment, df)
        return df

    def get_daily_bars(
        self, symbol: str, start: str, end: str, adjustment: AdjustmentType = "forward"
    ) -> pd.DataFrame:
        df = self.cache.load(symbol, "1d", adjustment)
        return df.loc[start:end] if df is not None else pd.DataFrame()

    def get_intraday_bars(
        self, symbol: str, interval: str, start: str, end: str, adjustment: AdjustmentType = "forward"
    ) -> pd.DataFrame:
        df = self.cache.load(symbol, interval, adjustment)
        return df.loc[start:end] if df is not None else pd.DataFrame()

    def get_latest_quote(self, symbol: str) -> dict[str, Any]:
        return {"symbol": symbol.upper(), "source": "csv"}

    def get_corporate_actions(self, symbol: str) -> list[dict[str, Any]]:
        return []

    def get_adjustment_factors(self, symbol: str) -> pd.DataFrame:
        return pd.DataFrame()

    def get_available_history(self, symbol: str) -> dict[str, Any]:
        return {"symbol": symbol.upper(), "source": "csv"}


def compute_dataset_fingerprint(df: pd.DataFrame) -> str:
    payload = f"{len(df)}:{df.index.min()}:{df.index.max()}:{float(df['Close'].sum()):.4f}"
    return hashlib.sha256(payload.encode()).hexdigest()[:12]
