"""Pytest unit tests for Python strategy parser, OHLCV validator, and Parquet cache."""
from pathlib import Path
import pandas as pd
import pytest

from app.providers.market_data import ParquetMarketCache
from app.backtesting.engine import parse_strategy_yaml


def test_parquet_cache_roundtrip_and_validation(tmp_path: Path) -> None:
    cache = ParquetMarketCache(str(tmp_path))
    idx = pd.date_range("2025-01-02", periods=5, freq="B")
    df = pd.DataFrame(
        {
            "Open": [10.0, 10.5, 11.0, 10.8, 11.2],
            "High": [10.8, 11.2, 11.4, 11.3, 11.8],
            "Low": [9.8, 10.2, 10.7, 10.5, 11.0],
            "Close": [10.5, 11.0, 10.9, 11.1, 11.6],
            "Volume": [100000, 120000, 95000, 110000, 130000],
        },
        index=idx,
    )
    saved_path = cache.save("SOXL", "1d", "forward", df)
    assert saved_path.exists()
    loaded = cache.load("SOXL", "1d", "forward")
    assert loaded is not None
    assert len(loaded) == 5


def test_ohlcv_validator_rejects_inverted_high_low(tmp_path: Path) -> None:
    cache = ParquetMarketCache(str(tmp_path))
    idx = pd.date_range("2025-01-02", periods=1, freq="B")
    bad_df = pd.DataFrame(
        {"Open": [10.0], "High": [9.0], "Low": [11.0], "Close": [10.0], "Volume": [1000]},
        index=idx,
    )
    with pytest.raises(ValueError, match="OHLCV validation failed"):
        cache.validate_ohlcv(bad_df)


def test_parse_strategy_yaml_validates_required_blocks() -> None:
    raw = """
strategy_id: soxl_test_v1
name: SOXL Test
universe: [SOXL]
entry:
  require_all:
    - stoch_k_crosses_above: 20
exit:
  any_of:
    - time_stop_days: 15
risk:
  stop_loss_pct: 10
"""
    spec = parse_strategy_yaml(raw)
    assert spec["strategy_id"] == "soxl_test_v1"
    with pytest.raises(ValueError):
        parse_strategy_yaml("name: MissingFields")
