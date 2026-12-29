/** Locked daily rules. No fitting or selection on the test windows. */
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {readRiskSnapshot} from './compare-crypto-risk-v1.mjs';
import {replayPaperPortfolioV1,SUPPORTED_PAIRS} from '../src/crypto-portfolio-v4.mjs';
import {replayRisk,replayIntervals} from '../src/crypto-risk-v1.mjs';
import {digest,safety} from '../src/crypto-intraday-v1.mjs';
import {modeledReturns} from '../src/research-return-contract.mjs';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';

export function outcomes(trades){
  const net=trades.map(x=>x.netProfit);
  if(net.some(x=>!Number.isFinite(x)))throw Error('Invalid profit');
  const gains=net.reduce((s,x)=>s+Math.max(x,0),0);
  const losses=net.reduce((s,x)=>s+Math.max(-x,0),0);
  return {closed:net.length,win:net.length?100*net.filter(x=>x>0).length/net.length:null,
    factor:losses?gains/losses:null,worst:net.length?Math.min(...net):null};
}
function summarize(r){
  const m=r.metrics;
  return {...outcomes(r.trades),end:m.endingCapital,ret:m.totalReturnPct,dd:m.dailyMaxDrawdownPct,
    halted:r.state?.emergency??r.controls.halted,open:(r.state??r.paperState).positions.length,
    overruns:r.state?r.trades.filter(t=>t.overrun>1e-8).length:null};
}
const panels=fn=>Object.fromEntries(SUPPORTED_PAIRS.map(p=>[p,fn(p)]));
// Group daily returns using only the BTC closes available before each day.
export function regimes(btc,start,marks){
  const out={};
  let prev=10000;
  for(const [i,d] of marks.entries()){
    const j=start+i;
    const move=btc[j-1].close/btc[j-31].close-1;
    const group=move>=.10?'Bull':move<=-.10?'Bear':'Sideways';
    const a=out[group]??={days:0,model:0,btc:0,worst:0,shockDays:0};
    const change=100*(d.equity/prev-1);
    a.days++;a.model+=change;a.worst=Math.min(a.worst,change);
    a.btc+=100*(btc[j].close/btc[j-1].close-1);
    if(btc[j].low<=btc[j-1].close*.9)a.shockDays++;
    prev=d.equity;
  }
  for(const r of Object.values(out)){r.model/=r.days;r.btc/=r.days;}
  return out;
}
export function study(input,sourceKind='ARCHIVE_UNVERIFIED'){
  const btc=input['BTC/USD'],n=btc.length;
  if(n<270)throw Error('Need at least two windows and warmup');
  function period(a,b,full=false){
    const data=panels(p=>input[p].slice(a-90,b));
    const from=btc[a].date,through=btc[b-1].date;
    const cases=[];
    let groups;
    for(const bps of [25,50]){
      const opts={sourceKind,evaluationFrom:from,completedThrough:through,feeBps:bps,slippageBps:bps};
      const old=replayPaperPortfolioV1(data,{...opts,model:'BREAKOUT'});
      const model=replayRisk(data,opts);
      const adverse=replayRisk(data,{...opts,stressLow:true});
      const hold=modeledReturns(btc[a].open,btc[b-1].close,opts).cashOutlayReturnPct;
      if(full&&bps===25)groups=regimes(btc,a,model.daily);
      cases.push({bps,original:summarize(old),risk:summarize(model),stress:summarize(adverse),btc:hold,cash:0});
    }
    return {from,through,days:b-a,cases,...(groups?{groups}:{})};
  }
  const folds=[];
  const end=n-90;
  // Only full folds. Any short prefix stays in the continuous run.
  for(let a=90+(end-90)%90;a<end;a+=90)folds.push(period(a,a+90));
  return {...safety,sourceKind,full:period(90,n,true),folds,holdout:period(end,n)};
}

// Independent invariant check across the entire history. The engine cannot
// silently clear a peak halt or add exposure after it.
export function auditHalt(r){
  let peak=r.startingCapital,latched=false;
  for(const d of [...r.daily,...(r.current?[r.current]:[])]){
    peak=Math.max(peak,d.equity);
    if(!Number.isFinite(d.equity)||d.equity<=0||d.equity<=peak*.95&&!d.emergency||
      latched&&!d.emergency||d.emergency&&(d.openCount!==0||d.gross!==0))throw Error('Bad halt mark');
    latched ||= d.emergency;
  }
  const breach=r.events.findIndex(e=>e.type==='BREACH'&&e.hits.includes('EMERGENCY'));
  if(latched!==r.state.emergency||latched!==(breach>=0)||latched&&
    (r.state.positions.length||r.state.pending.length||r.events.slice(breach+1).some(e=>['ENTRY','SIGNAL'].includes(e.type))))
    throw Error('Halt invariant failed');
  return latched;
}
export function drill(){
  const start=Date.parse('2025-03-01')/1000;
  const warm=panels(()=>Array.from({length:90},(_,i)=>({
    date:new Date((start+(i-90)*86400)*1000).toISOString().slice(0,10),
    open:100,close:100,low:99,high:101,volumeBaseUnits:1})));
  const bars=panels(()=>Array.from({length:12*96},(_,i)=>{
    const price=i>=100&&i<104?45:110;
    return {time:start+i*900,open:price,high:price,low:price,close:price,volumeBaseUnits:2};
  }));
  return [15,60].map(minutes=>{
    const r=replayIntervals(warm,bars,minutes,{sourceKind:'SYNTHETIC'});
    if(!auditHalt(r)||!r.trades.length||!r.trades.every(t=>t.reason==='GAP'&&t.overrun>0)||
      r.realOrdersCreated||r.executionAllowed)throw Error('Crash drill failed');
    return {minutes,halted:true,exits:r.trades.length,endingCash:r.state.cash};
  });
}
export function runStudy(snapshot){
  const {input,manifestSha256}=readRiskSnapshot({snapshot,confirmPermitted:true});
  const report=study(input);
  return {...report,manifestSha256,syntheticDrill:drill()};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  assertPatchedNodeRuntime();
  const {values:v}=parseArgs({options:{snapshot:{type:'string'},'confirm-permitted':{type:'boolean'}}});
  if(!v['confirm-permitted']||!v.snapshot)throw Error('Explicit snapshot permission required');
  const r=runStudy(v.snapshot);
  if(digest(r)!==digest(runStudy(v.snapshot)))throw Error('Replay mismatch');
  console.log(JSON.stringify({repeat:true,digest:digest(r),...r}));
}
