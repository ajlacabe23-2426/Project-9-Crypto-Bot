#!/usr/bin/env python3
"""Offline Project 10 signal research only; no order or broker functionality."""
import argparse, csv, hashlib, json, math, statistics
from datetime import date
from pathlib import Path

SYMBOLS = ("SPY", "QQQ", "IWM", "DIA")
WINDOWS = (("development", "2017-01-01", "2020-12-31"),
           ("validation", "2021-01-01", "2023-12-31"),
           ("holdout", "2024-01-01", "2026-12-31"),
           ("full", "2017-01-01", "2026-12-31"))
COSTS = {"base": (6, .02), "stress": (18, .05)}
STRATEGIES = ("regime_long_short", "regime_long_cash", "spy_buy_hold", "etf_buy_hold")

def load(path):
    data = {s: {} for s in SYMBOLS}
    with open(path, newline="") as f:
        for row in csv.DictReader(f):
            s = row["symbol"].upper()
            if s not in data:
                continue
            d = date.fromisoformat(row["date"])
            op, cl = float(row["open"]), float(row["close"])
            if d in data[s] or not all(math.isfinite(x) and x > 0 for x in (op, cl)):
                raise ValueError(f"Duplicate or invalid prices: {s} {d}")
            data[s][d] = (op, cl)
    dates = sorted(data["SPY"])
    if len(dates) < 201 or any(set(data[s]) != set(dates) for s in SYMBOLS):
        raise ValueError("Need >=201 aligned daily observations for all four symbols; no forward filling.")
    if max((b-a).days for a,b in zip(dates,dates[1:])) > 7:
        raise ValueError("Unexpected calendar gap >7 days. Verify source and exchange calendar.")
    if any(d.weekday() >= 5 for d in dates):
        raise ValueError("Weekend bars detected")
    return dates, {s:[data[s][d] for d in dates] for s in SYMBOLS}

def target(bars, i, strategy):
    # i is today's open; only closes through i-1 are permitted.
    if strategy == "spy_buy_hold":
        return (1.,0.,0.,0.)
    if strategy == "etf_buy_hold":
        return (.20,)*4
    if i < 200:
        return (0.,)*4
    past = [x[1] for x in bars["SPY"][i-200:i]]
    ratio = past[-1] / statistics.fmean(past)
    regime = 1 if ratio > 1.01 else -1 if ratio < .99 else 0
    weights=[]
    for s in SYMBOLS:
        momentum = bars[s][i-1][1] / bars[s][i-127][1] - 1
        w = .20 if regime == 1 and momentum > 0 else 0.
        if strategy == "regime_long_short" and regime == -1 and momentum < 0:
            w = -.10
        weights.append(w)
    return tuple(weights)

def run(dates, bars, start, end, strategy, bps, borrow):
    first = next((i for i,d in enumerate(dates) if d >= date.fromisoformat(start)),len(dates))
    last = next((i for i,d in enumerate(dates) if d > date.fromisoformat(end)),len(dates))-1
    if first < 200 or last <= first:
        raise ValueError(f"Insufficient warmup or data for {start} — {end}")
    initial=100000.
    cash=initial
    qty=[0.]*4
    prior=None
    prev_equity=initial
    equity_curve=[initial]
    returns=[]
    notional=fees=borrow_paid=0.
    orders=transitions=0
    active_trade_days=0
    gross_exposures=[]
    for i in range(first,last+1):
        op=[bars[s][i][0] for s in SYMBOLS]
        cl=[bars[s][i][1] for s in SYMBOLS]
        if i > first:
            # Carry short exposure across calendar days, including weekends.
            charge=sum(max(0,-q*bars[s][i-1][1]) for q,s in zip(qty,SYMBOLS))*borrow*(dates[i]-dates[i-1]).days/365
            cash-=charge
            borrow_paid+=charge
        eq_open=cash+sum(q*p for q,p in zip(qty,op))
        if eq_open <= 0:
            raise ValueError("Insolvent portfolio")
        weights=target(bars,i,strategy)
        if weights != prior:
            transitions+=1
            traded=False
            # Hold between signal changes; adjust exposures on target change.
            new=[eq_open*w/p for w,p in zip(weights,op)]
            for k in range(4):
                delta=new[k]-qty[k]
                value=abs(delta*op[k])
                if value > 1e-8:
                    cost=value*bps/10000
                    cash-=delta*op[k]+cost
                    notional+=value
                    fees+=cost
                    orders+=1
                    traded=True
            active_trade_days+=int(traded)
            qty=new
            prior=weights
        eq_close=cash+sum(q*p for q,p in zip(qty,cl))
        if eq_close <= 0:
            raise ValueError("Insolvent portfolio")
        # Liquidate on last close only to include estimated end-of-window friction.
        gross_exposures.append(sum(abs(q*p) for q,p in zip(qty,cl))/eq_close)
        if i==last:
            value=sum(abs(q*p) for q,p in zip(qty,cl))
            cost=value*bps/10000
            fees+=cost
            notional+=value
            orders+=sum(abs(q)>1e-8 for q in qty)
            eq_close-=cost
        returns.append(eq_close/prev_equity-1)
        equity_curve.append(eq_close)
        prev_equity=eq_close
    peak=initial
    drawdown=0.
    for e in equity_curve:
        peak=max(peak,e)
        drawdown=max(drawdown,1-e/peak)
    years=(dates[last]-dates[first]).days/365.2425
    sd=statistics.stdev(returns)
    avg_equity=statistics.fmean(equity_curve)
    return {
        "start": str(dates[first]),"end":str(dates[last]),"sessions":len(returns),
        "total_return":eq_close/initial-1,"cagr":(eq_close/initial)**(1/years)-1,
        "max_drawdown":drawdown,"sharpe_zero_cash_rate":statistics.fmean(returns)/sd*math.sqrt(252) if sd else None,
        "annualized_volatility":sd*math.sqrt(252),"order_count":orders,
        "trade_days_excluding_final_liquidation":active_trade_days,
        "target_state_changes":transitions,"annualized_turnover":notional/avg_equity/years,
        "transaction_cost":fees,"borrow_cost":borrow_paid,"mean_gross_exposure":statistics.fmean(gross_exposures),
        "max_gross_exposure":max(gross_exposures),
    }

def evaluate(path):
    dates,bars=load(path)
    # Refuse incomplete primary research windows, rather than silently shortening them.
    if dates[0] > date(2016,1,7) or dates[-1] < date(2026,12,30):
        raise ValueError("Expected coverage from early Jan 2016 through end Dec 2026; inspect data source.")
    out={"data_sha256":hashlib.sha256(Path(path).read_bytes()).hexdigest(),
         "symbols":list(SYMBOLS), "model":"P10 preregistered v0.1",
         "limitations":["CSV must contain consistently split/dividend-adjusted OHLC",
                        "calendar completeness and data provenance must be verified separately",
                        "no hard caps/kill switch, actual borrow availability, quote-level fills, taxation or cash interest",
                        "synthetic adjusted units, not executable actual share counts"],
         "results":{}}
    for name,start,end in WINDOWS:
        out["results"][name]={}
        for scenario,(bps,borrow) in COSTS.items():
            m={s:run(dates,bars,start,end,s,bps,borrow) for s in STRATEGIES}
            out["results"][name][scenario]=m
    return out

def main():
    p=argparse.ArgumentParser()
    p.add_argument("csv",help="Daily OHLC CSV: symbol,date,open,close (adjusted prices)")
    p.add_argument("--output",default="results.json")
    args=p.parse_args()
    result=evaluate(args.csv)
    Path(args.output).write_text(json.dumps(result,indent=2)+"\n")
    for window,scenarios in result["results"].items():
        print(f"\n{window.upper()}")
        for cost,models in scenarios.items():
            for name,m in models.items():
                print(f"{cost:6} {name:20} CAGR={m['cagr']:.2%} MDD={m['max_drawdown']:.2%} trades={m['order_count']}")
if __name__=="__main__":
    main()
