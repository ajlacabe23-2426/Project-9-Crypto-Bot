#!/usr/bin/env python3
"""Frozen signal + separate equity capital protection overlay; no broker use."""
import argparse,csv,json,math,statistics,hashlib
from datetime import date
from pathlib import Path
from validate import SYMBOLS,WINDOWS,COSTS,load,target
from risk import RiskPolicy,RiskState,size_targets

POLICY=RiskPolicy()

def trailing_vol(series,i):
    # 20 completed-session log returns (21 prior closes). Excludes today's bar.
    closes=[x[1] for x in series[i-21:i]]
    if len(closes)<21: return 0.
    return statistics.stdev(math.log(b/a) for a,b in zip(closes,closes[1:]))

def run_protected(dates,bars,start,end,strategy,bps,borrow,policy=POLICY):
    first=next((i for i,d in enumerate(dates) if d>=date.fromisoformat(start)),len(dates))
    last=next((i for i,d in enumerate(dates) if d>date.fromisoformat(end)),len(dates))-1
    if first<200 or last<=first: raise ValueError("Incomplete window or warmup")
    initial=100000.
    state=RiskState(initial)
    cash=initial
    qty=[0.]*len(SYMBOLS)
    past_signal=None
    prev_equity=initial
    curve=[initial]
    rets=[]
    fees=carry=turnover=0.
    orders=halt_days=flatten_count=0
    max_gross=max_short_gross=0.
    for i in range(first,last+1):
        op=[bars[s][i][0] for s in SYMBOLS]
        cl=[bars[s][i][1] for s in SYMBOLS]
        if i>first:
            cost=sum(max(0,-q*bars[s][i-1][1]) for q,s in zip(qty,SYMBOLS))*borrow*(dates[i]-dates[i-1]).days/365
            cash-=cost; carry+=cost
        eq=cash+sum(q*p for q,p in zip(qty,op))
        reason=state.observe(dates[i],eq,prev_equity,policy)
        if eq<=0: raise ValueError("Insolvency before modeled open")
        raw=target(bars,i,strategy)
        vol=[trailing_vol(bars[s],i) for s in SYMBOLS]
        desired=size_targets(raw,vol,policy)
        if state.drawdown_latched or state.daily_halt or state.pending_flatten:
            desired=(0.,)*len(SYMBOLS)
            halt_days+=1
        current=[q*p/eq for q,p in zip(qty,op)]
        # Rebalance on signal state change, mandatory flatten or drift exceeding
        # current risk caps; risk-reducing changes only on ordinary unchanged days.
        if past_signal!=raw or state.daily_halt or state.drawdown_latched or state.pending_flatten:
            if (state.daily_halt or state.drawdown_latched or state.pending_flatten) and any(abs(q)>1e-8 for q in qty):
                flatten_count+=1
            new=desired
        else:
            new=tuple((1 if w>=0 else -1)*min(abs(w),abs(d)) if w*d>0 else 0.
                      for w,d in zip(current,desired))
        # Reserve estimated fee before sizing to avoid over-allocation from costs.
        # Fixed point converges because the maximum friction is small.
        eq_after=eq
        for _ in range(8):
            proposed=[eq_after*w/p for w,p in zip(new,op)]
            estimate=sum(abs((q2-q)*p) for q,q2,p in zip(qty,proposed,op))*bps/10000
            eq_after=eq-estimate
        proposed=[eq_after*w/p for w,p in zip(new,op)]
        for j,(q,q2,p) in enumerate(zip(qty,proposed,op)):
            delta=q2-q
            value=abs(delta*p)
            if value>1e-7:
                cost=value*bps/10000
                cash-=delta*p+cost
                fees+=cost;turnover+=value;orders+=1
                qty[j]=q2
        if all(abs(q)<1e-8 for q in qty) and state.pending_flatten:
            state.record_flatten()
        # A daily halt blocks new exposure until the next trading session. The
        # reset permits reentry only if fresh signals/sizing remain valid.
        past_signal=None if state.daily_halt else raw
        eq_close=cash+sum(q*p for q,p in zip(qty,cl))
        if eq_close<=0: raise ValueError("Insolvency during modeled holding period")
        # Mark at close; a close breach can only flatten at next available open.
        state.observe(dates[i],eq_close,prev_equity,policy)
        # A flat portfolio has no outstanding liquidation. Do not re-arm
        # pending flatten merely because the same halted session is observed.
        if all(abs(q)<1e-8 for q in qty) and state.pending_flatten:
            state.record_flatten()
        gross=sum(abs(q*p) for q,p in zip(qty,cl))/eq_close
        short=sum(max(0,-q*p) for q,p in zip(qty,cl))/eq_close
        max_gross=max(max_gross,gross);max_short_gross=max(max_short_gross,short)
        if i==last:
            value=sum(abs(q*p) for q,p in zip(qty,cl))
            cost=value*bps/10000
            eq_close-=cost;fees+=cost;turnover+=value;orders+=sum(abs(q)>1e-8 for q in qty)
        rets.append(eq_close/prev_equity-1);curve.append(eq_close);prev_equity=eq_close
    peak=initial;dd=0.
    for e in curve: peak=max(peak,e);dd=max(dd,1-e/peak)
    years=(dates[last]-dates[first]).days/365.2425
    sd=statistics.stdev(rets)
    return {"start":str(dates[first]),"end":str(dates[last]),"sessions":len(rets),
            "total_return":curve[-1]/initial-1,"cagr":(curve[-1]/initial)**(1/years)-1,
            "max_close_drawdown":dd,"sharpe_zero_cash_rate":statistics.fmean(rets)/sd*math.sqrt(252) if sd else None,
            "orders":orders,"fees":fees,"borrow_cost":carry,"annualized_turnover":turnover/statistics.fmean(curve)/years,
            "halted_open_sessions":halt_days,"risk_flatten_events":flatten_count,
            "drawdown_latched":state.drawdown_latched,"max_observed_gross_close":max_gross,
            "max_observed_short_gross_close":max_short_gross}

def main():
    p=argparse.ArgumentParser()
    p.add_argument("csv")
    p.add_argument("--output",default="protected_results.json")
    args=p.parse_args()
    dates,bars=load(args.csv)
    if dates[0]>date(2016,1,7) or dates[-1]<date(2026,12,30):
        raise ValueError("Expected 2016–2026 coverage")
    result={"data_sha256":hashlib.sha256(Path(args.csv).read_bytes()).hexdigest(),
            "risk_policy":vars(POLICY),"strategy_version":"P10 v0.1 + protection v0.1; independent candidate",
            "limitations":["open/close marks only; risk thresholds can be exceeded on gaps or intraday",
                           "close breaches flatten next open; no real stops, fills, hard borrow or broker margin",
                           "daily loss measured on sleeve, not shared brokerage account",
                           "changes in volatility may reduce sizes at opens; no automatic live execution"],
            "results":{}}
    for name,start,end in WINDOWS:
        result["results"][name]={}
        for cost,(bps,borrow) in COSTS.items():
            models={s:run_protected(dates,bars,start,end,s,bps,borrow) for s in ("regime_long_short","regime_long_cash")}
            result["results"][name][cost]=models
            for s,m in models.items():
                print(f"{name:12} {cost:6} {s:20} CAGR={m['cagr']:.2%} MDD={m['max_close_drawdown']:.2%} HALTS={m['halted_open_sessions']}")
    Path(args.output).write_text(json.dumps(result,indent=2)+"\n")
if __name__=="__main__": main()
