"""FastAPI entrypoint for local Windows execution (http://localhost:8000)."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any
from fastapi import Depends, FastAPI, HTTPException, Header
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from argon2 import PasswordHasher

from app.models import Base, JournalTrade, Settings, Strategy, StrategyVersion, Symbol, User
from app.providers.market_data import MoomooProvider, ParquetMarketCache
from app.backtesting.engine import parse_strategy_yaml

DATA_DIR = Path(os.getenv("DATA_DIR", "./data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{(DATA_DIR / 'swing_lab.db').as_posix()}")

engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
Base.metadata.create_all(bind=engine)

ph = PasswordHasher()
cache = ParquetMarketCache(str(DATA_DIR))
moomoo_provider = MoomooProvider(cache)

app = FastAPI(
    title="ApexSwing Lab API",
    version="1.0.0",
    description="Private, local-first Swing Trading Strategy Lab REST API (Live Trading Disabled).",
)

# Restrict CORS strictly to local frontend dev ports (never wildcard with auth)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


class AuthPayload(BaseModel):
    username: str = Field(..., min_length=3, max_length=40)
    password: str = Field(..., min_length=8, max_length=128)


class SymbolCreate(BaseModel):
    symbol: str = Field(..., min_length=1, max_length=10)
    name: str | None = None
    asset_class: str = "Equity"
    leverage_factor: float = 1.0


class StrategyCreate(BaseModel):
    spec_yaml: str
    change_notes: str = "Initial draft"


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "live_trading_enabled": False}


@app.post("/auth/register", status_code=201)
def register(payload: AuthPayload, db: Session = Depends(get_db)) -> dict[str, Any]:
    existing = db.scalar(select(User).where(User.username == payload.username))
    if existing:
        raise HTTPException(status_code=409, detail="Username already exists.")
    user = User(username=payload.username, password_hash=ph.hash(payload.password), role="admin")
    db.add(user)
    db.commit()
    db.refresh(user)
    return {"id": user.id, "username": user.username, "role": user.role}


@app.post("/auth/login")
def login(payload: AuthPayload, db: Session = Depends(get_db)) -> dict[str, Any]:
    user = db.scalar(select(User).where(User.username == payload.username))
    if not user:
        raise HTTPException(status_code=401, detail="Invalid credentials.")
    try:
        ph.verify(user.password_hash, payload.password)
    except Exception as exc:
        raise HTTPException(status_code=401, detail="Invalid credentials.") from exc
    return {"user": {"id": user.id, "username": user.username, "role": user.role}}


@app.get("/symbols")
def list_symbols(db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.scalars(select(Symbol).where(Symbol.is_deleted == False)).all()
    return {"symbols": [{"symbol": s.symbol, "name": s.name, "asset_class": s.asset_class} for s in rows]}


@app.post("/symbols", status_code=201)
def add_symbol(payload: SymbolCreate, db: Session = Depends(get_db)) -> dict[str, Any]:
    sym = payload.symbol.upper()
    row = Symbol(
        symbol=sym,
        name=payload.name or f"{sym} US Equity",
        asset_class=payload.asset_class,
        leverage_factor=payload.leverage_factor,
    )
    db.merge(row)
    db.commit()
    return {"symbol": sym}


@app.get("/strategies")
def list_strategies(db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.scalars(select(Strategy).where(Strategy.is_archived == False)).all()
    return {
        "strategies": [
            {
                "id": s.id,
                "strategy_key": s.strategy_key,
                "name": s.name,
                "status": s.status,
                "universe": s.universe,
                "current_version": s.current_version,
            }
            for s in rows
        ]
    }


@app.post("/strategies", status_code=201)
def create_strategy(payload: StrategyCreate, db: Session = Depends(get_db)) -> dict[str, Any]:
    try:
        spec = parse_strategy_yaml(payload.spec_yaml)
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from err

    st = Strategy(
        strategy_key=spec["strategy_id"],
        name=spec["name"],
        thesis=spec.get("thesis", ""),
        status="Draft",
        universe=spec.get("universe", []),
        timeframe=spec.get("timeframe", "1d"),
        current_version=1,
    )
    db.add(st)
    db.flush()
    ver = StrategyVersion(
        strategy_id=st.id,
        version_number=1,
        spec_yaml=payload.spec_yaml,
        spec_json=spec,
        change_notes=payload.change_notes,
    )
    db.add(ver)
    db.commit()
    return {"id": st.id, "status": st.status}


@app.get("/moomoo/status")
def moomoo_status() -> dict[str, Any]:
    return {
        "auth_mode": os.getenv("MOOMOO_AUTH_MODE", "oauth_pkce"),
        "opend_host": moomoo_provider.opend_host,
        "opend_port": moomoo_provider.opend_port,
        "opend_reachable": moomoo_provider.is_opend_reachable(),
        "live_trading_disabled": True,
    }


@app.get("/journal/trades")
def list_journal(db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.scalars(select(JournalTrade).where(JournalTrade.is_deleted == False)).all()
    return {
        "trades": [
            {"id": t.id, "symbol": t.symbol, "realized_pnl": t.realized_pnl, "r_multiple": t.r_multiple}
            for t in rows
        ]
    }


@app.get("/settings")
def get_settings(db: Session = Depends(get_db), authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _ = authorization
    row = db.get(Settings, 1)
    return {
        "live_trading_enabled": False,
        "default_initial_capital": row.default_initial_capital if row else 25000.0,
        "ai_providers": {
            "gemini": bool(os.getenv("GEMINI_API_KEY")),
            "grok": bool(os.getenv("XAI_API_KEY")),
            "openrouter": bool(os.getenv("OPENROUTER_API_KEY")),
        },
    }
