/** Offline, paired execution-risk experiment. No choice of a winning arm. */
import {POLICY,STOP_SHOCK_BPS,replayTimingStudy,replayBufferedTimingStudy} from './crypto-risk-v1.mjs';
import {timingScore,trialWindow} from './crypto-timing-study-v1.mjs';
import {safety,digest,requireValue as check} from './crypto-intraday-v1.mjs';
import {SUPPORTED_PAIRS as pairs} from './crypto-portfolio-v4.mjs';
import {modeledReturns} from './research-return-contract.mjs';

const sum=a=>a.reduce((x,y)=>x+y,0);
const iso=t=>new Date(t*1000).toISOString();
const complete=x=>Object.keys(x).sort().join()===pairs.join();
const near=(a,b)=>check(Number.isFinite(a)&&Math.abs(a-b)<1e-6,'Buffer accounting mismatch');
const cases=Object.freeze({base:[25,25,false],fee80:[80,25,false],low:[25,25,true]});
const arms=['DAILY','DAILY_BUFFER','GUARDED','GUARDED_BUFFER'];
const start=Date.parse('2026-12-31')/1000;

export function bufferScore(r,buffered){
  const s=timingScore(r);
  const entries=r.events.filter(e=>e.type==='ENTRY'),batches=new Map(),byDate=new Map();
  check(buffered?r.stopShockBps===STOP_SHOCK_BPS:r.stopShockBps===undefined,'Unexpected reserve policy');
  for(const e of entries){
    if(!buffered){
      check(!Object.hasOwn(e,'bufferedLoss'),'Reserve leaked into control');
      continue;
    }
    near(e.bufferedStop,e.initialStop*(1-STOP_SHOCK_BPS/10000));
    const v=modeledReturns(e.open,e.bufferedStop,r.costs);
    near(e.bufferedLoss,-e.units*v.netPLPerUnit);
    check(e.bufferedLoss>=e.plannedLoss-1e-8&&e.bufferedLoss<=e.riskBudget+1e-8,
      'Buffered loss exceeds risk budget');
    const batch=batches.get(e.intervalStart)??{room:e.room,loss:0};
    near(batch.room,e.room);
    batch.loss+=e.bufferedLoss;
    batches.set(e.intervalStart,batch);
  }
  for(const v of batches.values())check(v.loss<=v.room+1e-8,'Buffered aggregate admission exceeds room');
  for(const t of r.trades){
    // If execution is at or above the original reserved price, modeled charges
    // and units must keep the original entry loss budget intact.
    if(buffered&&t.exitPrice>=t.bufferedStop)check(t.overrun<=1e-8,'Within-shock loss exceeds budget');
    byDate.set(t.entryDate,(byDate.get(t.entryDate)??0)+t.netProfit);
  }
  return {...s,buffered,entries:entries.length,entryOutlay:sum(entries.map(e=>e.outlay)),
    budgetUsedMax:entries.length?Math.max(...entries.map(e=>e.plannedLoss/e.riskBudget)):null,
    reserveUsedMax:buffered&&entries.length?Math.max(...entries.map(e=>e.bufferedLoss/e.riskBudget)):null,
    closedWithoutBestDay:s.closedNet-Math.max(0,...byDate.values())};
}

export function stopBufferStudy(seed,bars,sourceKind){
  check(complete(seed)&&complete(bars)&&pairs.every(p=>seed[p].length===90)&&
    ['SYNTHETIC','ARCHIVE_UNVERIFIED'].includes(sourceKind),'Invalid study input');
  const n=bars[pairs[0]].length;
  check(n>0&&n<=90*96,'Invalid forward length');
  const first=bars[pairs[0]][0].time;
  if(sourceKind==='ARCHIVE_UNVERIFIED')check(first===start,'Only the frozen forward start is allowed');
  let inputSha256;
  const results={};
  for(const [name,[feeBps,slippageBps,stressLow]] of Object.entries(cases)){
    const rows={};
    for(const key of arms){
      const buffered=key.endsWith('_BUFFER'),arm=key.replace('_BUFFER','');
      const fn=buffered?replayBufferedTimingStudy:replayTimingStudy;
      const r=fn(seed,bars,15,{sourceKind,feeBps,slippageBps,stressLow},arm);
      inputSha256??=r.inputSha256;
      check(r.inputSha256===inputSha256&&r.throughExclusive===iso(first+n*900),'Unpaired study');
      rows[key]=bufferScore(r,buffered);
    }
    results[name]=rows;
  }
  const completeDays=Math.floor(n/96),alerts=[];
  if(completeDays<90)alerts.push('INCOMPLETE');
  if(results.base.GUARDED_BUFFER.closed<30)alerts.push('SPARSE');
  for(const [k,v] of Object.entries(results)){
    const a=v.GUARDED_BUFFER,c=v.GUARDED,d=v.DAILY_BUFFER;
    if(a.overruns)alerts.push(k+':OVERRUN');
    if(a.halted)alerts.push(k+':HALT');
    if(a.net<=0||a.closedWithoutBestDay<=0)alerts.push(k+':NET_OR_CONCENTRATION');
    if(a.drawdown>c.drawdown+1e-8||a.drawdown>d.drawdown+1e-8)alerts.push(k+':DRAWDOWN');
    if(a.net<=d.net)alerts.push(k+':NO_BUFFERED_DAILY_EDGE');
  }
  const report={...safety,schema:'project9-stop-buffer-study-v1',sourceKind,stopShockBps:STOP_SHOCK_BPS,
    start:iso(first),throughExclusive:iso(first+n*900),minutes:15,completeDays,policy:POLICY,
    inputSha256,cases:results,alerts,automaticSelection:false};
  return {...report,studyDigest:digest(report)};
}

export function stopBufferForward(state){
  const w=trialWindow(state);
  if(!w.forward)return {...safety,status:'WAITING_FOR_FORWARD',asOf:iso(state.end),start:iso(start),completeDays:0};
  const r=stopBufferStudy(w.seed,w.bars,'ARCHIVE_UNVERIFIED');
  return {...r,status:r.completeDays===90?'PAPER_WINDOW_COMPLETE':'COLLECTING',asOf:iso(state.end)};
}
