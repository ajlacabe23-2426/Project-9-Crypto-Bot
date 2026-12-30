/** Comparable, fixed paper replays on the same observed intraday bars. */
import {POLICY,replayTimingStudy} from './crypto-risk-v1.mjs';
import {timingRules} from './crypto-timing-rules-v1.mjs';
import {safety,digest,requireValue as check} from './crypto-intraday-v1.mjs';
import {SUPPORTED_PAIRS as pairs} from './crypto-portfolio-v4.mjs';
import {modeledReturns} from './research-return-contract.mjs';

const scenarios={base:[25,25],fee40:[40,25],fee80:[80,25],double:[50,50],low:[25,25,true]};
const sum=a=>a.reduce((x,y)=>x+y,0);
const near=(a,b)=>check(Number.isFinite(a)&&Math.abs(a-b)<1e-6,'Paper marks disagree');
const iso=t=>new Date(t*1000).toISOString();
const panel=f=>Object.fromEntries(pairs.map(p=>[p,f(p)]));
const complete=x=>Object.keys(x).sort().join()===pairs.join();

export function timingScore(r){
  check(r.policy===POLICY&&r.startingCapital===10000&&Object.entries(safety).every(([k,v])=>r[k]===v),
    'Unexpected policy or paper status');
  const marks=r.current?[...r.daily,r.current]:r.daily;
  const last=marks.at(-1),s=r.state;
  const actions=type=>r.events.filter(e=>e.type===type);
  const entries=actions('ENTRY'),rejections=actions('REJECT'),signals=actions('SIGNAL');
  check(entries.length===r.trades.length+s.positions.length&&
    signals.length===entries.length+rejections.length+s.pending.length,'Entry counts disagree');
  for(const e of entries){
    check(e.plannedLoss>0&&e.plannedLoss<=POLICY.trade*e.equity+1e-8&&
      e.outlay<=POLICY.asset*e.equity+1e-8,'Admission out of policy');
    if(r.timingStudy!=='DAILY')check(e.intervalStart-e.signalTime===r.minutes*60,'Wrong entry latency');
  }
  const halt=r.events.findIndex(e=>e.type==='BREACH'&&e.hits.includes('EMERGENCY'));
  check((halt>=0)===s.emergency&&(!s.emergency||(!s.positions.length&&!s.pending.length&&
    !r.events.slice(halt+1).some(e=>['ENTRY','SIGNAL'].includes(e.type)))),'Invalid halt');
  for(const m of marks){
    near(m.cash+m.gross,m.equity);
    check(m.cash>=0&&m.equity>0&&(!m.emergency||m.openCount===0),'Invalid close mark');
  }
  const profits=r.trades.map(t=>{
    const m=modeledReturns(t.open,t.exitPrice,r.costs);
    near(t.outlay,t.units*m.entryCashOutlay);
    near(t.netProfit,t.units*m.netPLPerUnit);
    near(t.overrun,Math.max(0,-t.netProfit-t.riskBudget));
    return t.netProfit;
  });
  const closedNet=sum(profits),marked=last.gross-sum(s.positions.map(t=>t.outlay));
  const net=last.equity-r.startingCapital;
  near(net,closedNet+marked);
  const failures=Object.fromEntries(['LOCK','CAPACITY','FADED','EXTENDED','INVALID_STOP']
    .map(reason=>[reason,rejections.filter(e=>e.reason===reason).length]));
  check(sum(Object.values(failures))===rejections.length,'Unknown rejection');
  const best=Math.max(0,...profits);
  return {arm:r.timingStudy,through:r.throughExclusive,signals:signals.length,filtered:actions('FILTERED').length,
    rejected:rejections.length,failures,closed:r.trades.length,open:s.positions.length,pending:s.pending.length,
    wins:profits.filter(x=>x>0).length,net,closedNet,marked,closedWithoutBest:closedNet-best,
    worstLoss:Math.min(0,...profits),drawdown:r.intervalDrawdownPct,
    overruns:r.trades.filter(t=>t.overrun>1e-8).length,breaches:actions('BREACH').length,halted:s.emergency,
    lastEntry:entries.length?{pair:entries.at(-1).pair,at:iso(entries.at(-1).intervalStart)}:null};
}

// Predeclared candidate only. Never select a winner by scanning the other arms.
export function reviewTiming(cases){
  const failures=new Set();
  if(cases.base.GUARDED.closed<30)failures.add('SPARSE');
  for(const rows of Object.values(cases)){
    const a=rows.GUARDED;
    if(a.halted)failures.add('HALT');
    if(a.overruns)failures.add('OVERRUN');
    if(a.net<=0||a.closedNet<=0)failures.add('NET');
    if(a.closedWithoutBest<=0)failures.add('CONCENTRATION');
    if(a.net<=Math.max(rows.DAILY.net,rows.LAG.net))failures.add('NO_EDGE');
    if(a.drawdown>rows.DAILY.drawdown+1e-8)failures.add('DRAWDOWN');
  }
  return [...failures];
}

export function timingStudy(seed,bars,minutes,sourceKind){
  check(complete(seed)&&complete(bars)&&pairs.every(p=>seed[p].length===90)&&
    ['ARCHIVE_UNVERIFIED','SYNTHETIC'].includes(sourceKind)&&[15,60].includes(minutes),'Unexpected study inputs');
  const n=bars[pairs[0]].length;
  check(n>0&&n<=90*1440/minutes,'Study window exceeds 90 days');
  const start=bars[pairs[0]][0].time;
  const cases={};
  let hash;
  for(const [name,[feeBps,slippageBps,stressLow=false]] of Object.entries(scenarios)){
    const rows={};
    for(const arm of timingRules){
      const r=replayTimingStudy(seed,bars,minutes,{sourceKind,feeBps,slippageBps,stressLow},arm);
      hash??=r.inputSha256;
      check(hash===r.inputSha256&&r.throughExclusive===iso(start+minutes*60*n),'Unpaired tape');
      rows[arm]=timingScore(r);
    }
    cases[name]=rows;
  }
  const report={schema:'project9-timing-study-v1',...safety,sourceKind,minutes,
    start:iso(start),throughExclusive:iso(start+n*minutes*60),inputSha256:hash,
    completeDays:Math.floor(n*minutes/1440),scenarios,policy:POLICY,cases,
    candidate:'GUARDED',failures:reviewTiming(cases),automaticSelection:false};
  return {...report,studyDigest:digest(report)};
}

const day=86400;
const pilotStart=Date.parse('2026-12-28')/1000;
const forwardStart=Date.parse('2026-12-31')/1000;
export function trialWindow(state){
  const {start,end,seed,quarters}=state;
  check(start===pilotStart&&end>start&&(end-start)%900===0&&complete(seed)&&complete(quarters)&&
    pairs.every(p=>seed[p].length===90&&quarters[p].length*900===end-start),'Unexpected trial dates or markets');
  // Use an isolated cash start. Never let the first three observed days contribute forward trades.
  const forward=end>forwardStart,offset=forward?3*96:0;
  const history=panel(p=>{
    const b=seed[p].slice();
    for(let k=0;k<offset;k+=96){
      const q=quarters[p].slice(k,k+96);
      b.push({date:iso(q[0].time).slice(0,10),open:q[0].open,close:q.at(-1).close,
        high:Math.max(...q.map(x=>x.high)),low:Math.min(...q.map(x=>x.low)),
        volumeBaseUnits:sum(q.map(x=>x.volumeBaseUnits))});
    }
    return b.slice(-90);
  });
  return {forward,seed:history,bars:panel(p=>quarters[p].slice(offset,offset+90*96))};
}
