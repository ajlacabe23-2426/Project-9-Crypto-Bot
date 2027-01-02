"""Deterministic, paper-only research risk overlay. No orders or broker code."""
from dataclasses import dataclass
from datetime import date
from math import isfinite
from typing import Optional, Sequence

@dataclass(frozen=True)
class RiskPolicy:
    max_daily_loss: float = .01
    max_drawdown: float = .05
    max_long_position: float = .15
    max_short_position: float = .075
    max_long_gross: float = .60
    max_short_gross: float = .30
    max_positions: int = 4
    volatility_risk_per_position: float = .005
    volatility_multiple: float = 2.5

    def __post_init__(self):
        vals=(self.max_daily_loss,self.max_drawdown,self.max_long_position,
              self.max_short_position,self.max_long_gross,self.max_short_gross,
              self.volatility_risk_per_position)
        if not all(isfinite(x) and 0<x<=1 for x in vals):
            raise ValueError("Risk fractions must be finite, positive and <=1")
        if self.max_positions<1 or self.volatility_multiple<=0:
            raise ValueError("Invalid limits")

@dataclass
class RiskState:
    """Persist this state in production; backtest owns it in memory."""
    high_water: float
    session: Optional[date] = None
    session_start: float = 0.
    daily_halt: bool = False
    pending_flatten: bool = False
    drawdown_latched: bool = False

    def __post_init__(self):
        if not isfinite(self.high_water) or self.high_water<=0:
            raise ValueError("Invalid sleeve equity")

    def observe(self, session: date, equity: float, previous_close_equity: float,
                policy: RiskPolicy) -> str:
        if self.session and session < self.session:
            raise ValueError("Session moved backwards")
        if self.session != session:
            self.session=session
            self.session_start=previous_close_equity
            # A breach at the previous close executes a flatten at this open;
            # keep this session halted until the next session.
            self.daily_halt=self.pending_flatten
        if not all(isfinite(v) and v>0 for v in (equity,self.session_start)):
            self.drawdown_latched=True
            self.pending_flatten=True
            return "invalid_equity"
        self.high_water=max(self.high_water,equity)
        if 1-equity/self.high_water >= policy.max_drawdown-1e-12:
            self.drawdown_latched=True
        if 1-equity/self.session_start >= policy.max_daily_loss-1e-12:
            self.daily_halt=True
        if self.drawdown_latched or self.daily_halt:
            self.pending_flatten=True
        return "drawdown" if self.drawdown_latched else "daily_loss" if self.daily_halt else "ok"

    def record_flatten(self):
        """Only call once positions are actually confirmed flat."""
        self.pending_flatten=False

def size_targets(raw: Sequence[float], daily_vol: Sequence[float],
                 policy: RiskPolicy) -> tuple:
    """Cap long/short exposure and scale to a 2.5-sigma *proxy*, not a stop guarantee."""
    if len(raw)!=len(daily_vol):
        raise ValueError("Size inputs disagree")
    desired=[]
    for w,vol in zip(raw,daily_vol):
        if not isfinite(w) or not isfinite(vol) or vol<=0:
            desired.append(0.)
            continue
        cap=policy.max_long_position if w>0 else policy.max_short_position
        risk_cap=policy.volatility_risk_per_position/(policy.volatility_multiple*vol)
        desired.append((1 if w>0 else -1)*min(abs(w),cap,risk_cap) if w else 0.)
    # Stable selection by magnitude with input order for ties.
    chosen=set(sorted(range(len(desired)),key=lambda i:(-abs(desired[i]),i))[:policy.max_positions])
    desired=[w if i in chosen else 0. for i,w in enumerate(desired)]
    long=sum(max(w,0) for w in desired)
    short=sum(max(-w,0) for w in desired)
    return tuple(w*min(1.,policy.max_long_gross/long) if w>0 and long else
                 w*min(1.,policy.max_short_gross/short) if w<0 and short else w for w in desired)

def execution_gate(*, paper: bool, market_open: bool, completed_data: bool,
                   reconciled: bool, coordinator_ready: bool, sleeve_budget: Optional[float],
                   strategy_validated: bool) -> tuple:
    """Future execution prerequisite checker; this kit has no execution implementation."""
    checks={"not_paper":paper,"market_closed":market_open,"stale_or_partial_data":completed_data,
            "unreconciled_orders_or_positions":reconciled,"shared_account_uncoordinated":coordinator_ready,
            "missing_sleeve_budget":sleeve_budget is not None and isfinite(sleeve_budget) and sleeve_budget>0,
            "unvalidated_strategy":strategy_validated}
    return tuple(k for k,ok in checks.items() if not ok)
