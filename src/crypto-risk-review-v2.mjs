/** Read-only daily evidence. All accounts start flat. No policy search or execution. */
import {SUPPORTED_PAIRS as pairs,replayPaperPortfolioV1} from './crypto-portfolio-v4.mjs';
import {POLICY,CONSERVATIVE_STUDY,replayRisk,replayConservativeStudy} from './crypto-risk-v1.mjs';
import {modeledReturns} from './research-return-contract.mjs';
import {safety,digest,requireValue as check} from './crypto-intraday-v1.mjs';

const sum=xs=>xs.reduce((a,x)=>a+x,0);
const near=(a,b)=>check(Number.isFinite(a)&&Math.abs(a-b)<1e-6,'Unreconciled paper result');
const day=86400000;
export const period=Object.freeze({first:'2025-01-06',from:'2026-01-01',through:'2026-12-28',rows:722});
export const costs=Object.freeze([25,50]);
const intervals=['2026-01-01','2026-04-01','2026-07-01','2026-10-01','2026-12-29'];

// Walk the close marks independently. A dollar peak-to-trough decline can
// span many sessions and need not end on the worst percentage drawdown day.
export function auditResult(r){
  check(Object.entries(safety).every(([k,v])=>r[k]===v),'Missing paper safeguards');
  const m=r.metrics,policy=r.policy,state=r.state??r.paperState;
  check(m.startingCapital===10000&&r.daily.length>0,'Unexpected comparison balance');
  let prev=m.startingCapital,peak=prev,peakDate=null,maxPct=0,largestDrop=null;
  let worstDay=null,daysDown250=0,haltDate=null,closedNet=0,worstTrade=null;
  let overPlan=0,overBudget=0,tradesDown250=0;
  for(const [i,d] of r.daily.entries()){
    check(d.cash>=0&&d.equity>0&&(!i||Date.parse(d.date)-Date.parse(r.daily[i-1].date)===day),
      'Invalid daily ledger');
    near(d.cash+(d.gross??d.liquidationValue),d.equity);
    const change=d.equity-prev;
    if(change<(worstDay?.net??0))worstDay={date:d.date,net:change};
    if(change<=-250)daysDown250++;
    if(d.equity>peak){peak=d.equity;peakDate=d.date;}
    const drop=peak-d.equity;
    if(drop>(largestDrop?.dollars??0))largestDrop={peakDate,troughDate:d.date,dollars:drop};
    maxPct=Math.max(maxPct,100*(1-d.equity/peak));
    const stopped=policy?d.emergency:d.halted;
    if(policy){
      near(d.peak,peak);
      if(d.equity<=peak*(1-policy.emergency))check(stopped,'Missing emergency stop');
      if(stopped)check(!d.openCount&&d.gross===0,'Exposure after emergency');
    }
    check(!haltDate||stopped,'Halt was reset');
    if(stopped)haltDate??=d.date;
    prev=d.equity;
  }
  const index=r.events.findIndex(e=>policy?e.type==='BREACH'&&e.hits.includes('EMERGENCY'):e.type==='HALT');
  check(Boolean(haltDate)===(index>=0)&&Boolean(haltDate)===(policy?state.emergency:r.controls.halted),
    'Halt mismatch');
  if(haltDate){
    check(r.events[index].date===haltDate&&!r.events.slice(index+1).some(e=>['SIGNAL','ENTRY'].includes(e.type))
      &&!state.pending.length&&(!policy||!state.positions.length),'Re-entry after halt');
  }
  for(const t of r.trades){
    const prices=modeledReturns(t.open??t.entryOpen,t.exitPrice??t.exitClose,r.costs??r.config);
    near(t.units*prices.entryCashOutlay,t.outlay);
    near(t.units*prices.exitCashProceeds,t.proceeds);
    near(t.proceeds-t.outlay,t.netProfit);
    closedNet+=t.netProfit;
    if(t.netProfit<=-250)tradesDown250++;
    if(t.netProfit<(worstTrade?.net??0))worstTrade={pair:t.pair,entry:t.entryDate,exit:t.exitDate,
      reason:t.reason??'TIME',net:t.netProfit};
    if(policy){
      check(t.plannedLoss>0&&t.plannedLoss<=t.riskBudget+1e-8,'Invalid planned risk');
      near(t.overrun,Math.max(0,-t.netProfit-t.riskBudget));
      if(-t.netProfit>t.plannedLoss+1e-8)overPlan++;
      if(t.overrun>1e-8)overBudget++;
    }
  }
  const last=r.daily.at(-1);
  const openNet=(last.gross??last.liquidationValue)-sum(state.positions.map(p=>p.outlay));
  near(prev,m.endingCapital);
  near(state.cash,last.cash);
  near(m.endingCapital-m.startingCapital,closedNet+openNet);
  near(maxPct,m.dailyMaxDrawdownPct);
  check(m.closedTrades===r.trades.length,'Missing trades');
  const breaches=r.events.filter(e=>e.type==='BREACH');
  return {end:prev,returnPct:m.totalReturnPct,drawdownPct:maxPct,closed:m.closedTrades,
    winPct:m.winRatePct,profitFactor:m.dollarProfitFactor,closedNet,openNet,open:state.positions.length,
    pending:state.pending.length,worstTrade,worstDay,largestDrop,tradesDown250,daysDown250,
    overPlan:policy?overPlan:null,overBudget:policy?overBudget:null,
    breaches:policy?breaches.length:null,
    limits:policy?Object.fromEntries(['DAY','WEEK','EMERGENCY'].map(k=>[k,breaches.filter(e=>e.hits.includes(k)).length])):null,
    cooldowns:policy?r.events.filter(e=>e.type==='COOLDOWN').length:null,haltDate};
}

export function comparePeriod(input,from,sourceKind){
  check(['SYNTHETIC','ARCHIVE_UNVERIFIED'].includes(sourceKind)&&
    Object.keys(input).sort().join()===pairs.join(),'Expected seven paper markets');
  const btc=input['BTC/USD'],start=btc.findIndex(x=>x.date===from),through=btc.at(-1).date;
  check(start>=90,'Missing start or warmup');
  const rows=[],benchmarks=[];
  for(const bps of costs){
    const opts={sourceKind,evaluationFrom:from,completedThrough:through,feeBps:bps,slippageBps:bps};
    const low={...opts,stressLow:true};
    const add=(model,r)=>rows.push({bps,model,...auditResult(r)});
    add('baseline',replayPaperPortfolioV1(input,{...opts,model:'BREAKOUT'}));
    add('protected',replayRisk(input,opts));
    add('stress',replayRisk(input,low));
    add('conservative',replayConservativeStudy(input,opts));
    add('conservativeStress',replayConservativeStudy(input,low));
    benchmarks.push({bps,cashPct:0,btcPct:modeledReturns(btc[start].open,btc.at(-1).close,opts).cashOutlayReturnPct});
  }
  return {from,through,days:btc.length-start,benchmarks,rows};
}

export function annualReview(input,sourceKind){
  const btc=input['BTC/USD'];
  check(btc?.length===period.rows&&btc[0].date===period.first&&btc.at(-1).date===period.through,
    'Require the frozen December 28 snapshot');
  const full=comparePeriod(input,period.from,sourceKind);
  // Prefixes only. No holdings, halts, or cash are carried into another fold.
  const quarters=intervals.slice(0,-1).map((from,i)=>{
    const start=btc.findIndex(b=>b.date===from);
    const end=i===3?btc.length:btc.findIndex(b=>b.date===intervals[i+1]);
    const block=Object.fromEntries(pairs.map(p=>[p,input[p].slice(start-90,end)]));
    return comparePeriod(block,from,sourceKind);
  });
  check(full.days===362&&sum(quarters.map(q=>q.days))===full.days,'Quarter coverage mismatch');
  return {schema:'project9-risk-review-v2',...safety,sourceKind,inputDigest:digest(input),
    startingCapital:10000,policy:POLICY,conservative:CONSERVATIVE_STUDY,full,quarters,
    independentHoldout:false,automaticSelection:false};
}
