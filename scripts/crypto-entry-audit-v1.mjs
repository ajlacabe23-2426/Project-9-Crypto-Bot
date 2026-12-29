// Read-only. No fitting, persistence, account connection or dispatch.
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {SUPPORTED_PAIRS as pairs} from '../src/crypto-portfolio-v4.mjs';
import {modeledReturns} from '../src/research-return-contract.mjs';
import {replayEntryStudy} from '../src/crypto-risk-v1.mjs';
import {digest,safety,requireValue as check} from '../src/crypto-intraday-v1.mjs';
import {readRiskSnapshot} from './compare-crypto-risk-v1.mjs';
import {verifiedTrial} from './watch-crypto-intraday-v1.mjs';
import {auditHalt} from './crypto-study-v2.mjs';

const rules=['CONTROL','TREND','VOLUME'];
const scenarios={base:[25,25],fee40:[40,25],fee80:[80,25],double:[50,50],low:[25,25,true]};
const panel=fn=>Object.fromEntries(pairs.map(p=>[p,fn(p)]));
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const startDate='2026-12-30',start=Date.parse(startDate)/1000;
const iso=t=>new Date(t*1000).toISOString().slice(0,10);
const target=90;

export function attribution(r){
  const fees=[],slip=[],gross=[],byExit={},byMarket={};
  let flipped=0,losses=0,overruns=0;
  for(const t of r.trades){
    const m=modeledReturns(t.open,t.exitPrice,r.costs);
    const f=t.units*(m.entryFee+m.exitFee);
    const s=t.units*((m.entryReference-t.open)+(t.exitPrice-m.exitReference));
    const g=t.units*(t.exitPrice-t.open);
    check(Math.abs(g-f-s-t.netProfit)<1e-7,'Trade attribution mismatch');
    fees.push(f);slip.push(s);gross.push(g);
    if(t.netProfit<0){losses++;if(g>=0)flipped++;}
    if(t.overrun>1e-8)overruns++;
    for(const [bag,key] of [[byExit,t.reason],[byMarket,t.pair]]){
      const a=bag[key]??={closed:0,losses:0,net:0};
      a.closed++;a.net+=t.netProfit;
      if(t.netProfit<0)a.losses++;
    }
  }
  const sorted=r.trades.toSorted((a,b)=>a.netProfit-b.netProfit);
  const net=sum(sorted.map(x=>x.netProfit));
  const top=sorted.at(-1)?.netProfit??0;
  const marked=r.state.positions.reduce((v,p)=>v-p.outlay,r.daily.at(-1).gross);
  check(Math.abs(net+marked-(r.metrics.endingCapital-r.startingCapital))<1e-6,'Account mismatch');
  return {gross:sum(gross),fees:sum(fees),slippage:sum(slip),net,marked,losses,flipped,overruns,
    withoutBestWin:net-Math.max(0,top),byExit,byMarket,
    worst:sorted.filter(t=>t.netProfit<0).slice(0,3).map(
      ({pair,entryDate,exitDate,reason,netProfit,plannedLoss})=>({pair,entryDate,exitDate,reason,netProfit,plannedLoss}))};
}

function run(data,sourceKind,rule,scenario,detail){
  const [feeBps,slippageBps,stressLow=false]=scenarios[scenario];
  const clock=data[pairs[0]];
  const r=replayEntryStudy(data,{sourceKind,evaluationFrom:clock[90].date,
    completedThrough:clock.at(-1).date,feeBps,slippageBps,stressLow},rule);
  check(Object.entries(safety).every(([k,v])=>r[k]===v),'Paper guards');
  const m=r.metrics;
  return {rule,scenario,ret:m.totalReturnPct,dd:m.dailyMaxDrawdownPct,closed:m.closedTrades,
    win:m.winRatePct,pf:m.dollarProfitFactor,worst:Math.min(0,...r.trades.map(t=>t.netProfit)),
    halted:auditHalt(r),filtered:r.events.filter(e=>e.type==='FILTERED').length,
    pending:r.state.pending.length,open:r.state.positions.length,
    ...(detail?{attribution:attribution(r)}:{})};
}
function block(data,sourceKind,detail){
  const clock=data[pairs[0]];
  const rows=rules.flatMap(rule=>Object.keys(scenarios).map(name=>run(data,sourceKind,rule,name,detail)));
  return {from:clock[90].date,through:clock.at(-1).date,days:clock.length-90,rows};
}

export function historical(input,sourceKind){
  const n=input[pairs[0]].length;
  check(n>=270&&Object.keys(input).sort().join()===pairs.join(),'Need all markets and two test windows');
  const full=block(input,sourceKind,true),windows=[];
  for(let a=90+(n-90)%90;a<n;a+=90){
    windows.push(block(panel(p=>input[p].slice(a-90,a+90)),sourceKind,false));
  }
  for(const r of full.rows){
    const sample=windows.map(w=>w.rows.find(x=>x.rule===r.rule&&x.scenario===r.scenario));
    r.positive=sample.filter(x=>x.ret>0).length;
    r.beatsControl=sample.filter((x,i)=>x.ret>windows[i].rows.find(
      y=>y.rule==='CONTROL'&&y.scenario===r.scenario).ret+1e-10).length;
    r.latest=sample.at(-1).ret;
  }
  return {...safety,sourceKind,inputDigest:digest(input),scenarios,full,windows,seenHistory:true};
}

// Only verified completed UTC days, cut off after 90 forward observations.
// Reconstruct from the existing quarter-hour archive, no competing ledger writer.
export function review(rows){
  const at=(rule,scenario)=>rows.find(x=>x.rule===rule&&x.scenario===scenario);
  const control=at('CONTROL','fee80');
  return rules.slice(1).map(rule=>{
    const r=at(rule,'fee80'),adverse=at(rule,'low');
    const failures=[];
    if(r.closed<30)failures.push('SPARSE');
    if(!(r.ret>0&&r.ret>control.ret))failures.push('RETURN');
    if(!(r.dd<=control.dd))failures.push('DRAWDOWN');
    if(!(adverse.ret>0))failures.push('ADVERSE');
    if(Object.keys(scenarios).some(s=>at(rule,s).halted))failures.push('HALT');
    return {rule,failures,status:failures.length?'INSUFFICIENT':'PAPER_RESEARCH_ONLY'};
  });
}
export function prospective(state,now){
  check(state.start===start-2*86400&&state.end<=now&&state.end>state.start&&
    (state.end-state.start)%900===0,'Unexpected checkpoint dates');
  const days=Math.max(0,Math.min(target,Math.floor((state.end-start)/86400)));
  const base={...safety,startDate,days,target,through:days?iso(start+(days-1)*86400):null,
    lagQuarters:Math.floor((now-state.end)/900),sourceKind:'ARCHIVE_UNVERIFIED'};
  const data=panel(p=>{
    const q=state.quarters[p],seed=state.seed[p];
    check(q.length*900===state.end-state.start&&seed.length===90&&
      seed.at(-1).date===iso(state.start-86400),'Missing observations');
    const bars=seed.slice(2);
    for(let i=0;i<Math.min(days+2,Math.floor(q.length/96));i++){
      const a=q.slice(i*96,(i+1)*96),t=state.start+i*86400;
      check(a.every((x,j)=>x.time===t+j*900),'Broken quarter sequence');
      bars.push({date:iso(t),open:a[0].open,high:Math.max(...a.map(x=>x.high)),
        low:Math.min(...a.map(x=>x.low)),close:a.at(-1).close,
        volumeBaseUnits:sum(a.map(x=>x.volumeBaseUnits))});
    }
    return bars;
  });
  if(days===0)return {...base,status:'WAITING_FOR_FIRST_DAY'};
  const trial=block(data,base.sourceKind,true);
  check(trial.from===startDate&&trial.through===base.through,'Forward calendar mismatch');
  return {...base,status:days<target?'COLLECTING':'REVIEW_ONLY',inputDigest:digest(data),trial,review:days===target?review(trial.rows):null};
}

export function audit({snapshot,trial,confirmPermitted=false}){
  check(confirmPermitted===true&&Boolean(snapshot)!==Boolean(trial),'Select one permitted source');
  if(trial){
    const state=verifiedTrial(trial),now=Date.now()/1000;
    return {checkpointEnd:state.end,...prospective(state,now)};
  }
  const {input,manifestSha256}=readRiskSnapshot({snapshot,confirmPermitted});
  const a=historical(input,'ARCHIVE_UNVERIFIED');
  check(digest(a)===digest(historical(input,'ARCHIVE_UNVERIFIED')),'Reproduction failed');
  return {manifestSha256,repeat:true,...a};
}
const rounded=x=>typeof x==='number'?+x.toFixed(2):x;
function printCompact(a){
  const {full,trial,windows,...meta}=a;
  console.log(JSON.stringify({...meta,windows:windows?.length}));
  const b=full??trial;
  if(!b)return;
  console.log(b.from,b.through,b.days,'return dd closed win factor worst halt filtered positive beat latest');
  for(const x of b.rows)console.log(x.rule,x.scenario,...[x.ret,x.dd,x.closed,x.win,x.pf,x.worst,x.halted,
    x.filtered,x.positive,x.beatsControl,x.latest].map(rounded));
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assertPatchedNodeRuntime();
    const {values:v}=parseArgs({options:{snapshot:{type:'string'},trial:{type:'string'},
      'confirm-permitted':{type:'boolean'},compact:{type:'boolean'}}});
    const result=audit({...v,confirmPermitted:v['confirm-permitted']});
    if(v.compact)printCompact(result);else console.log(JSON.stringify(result));
  }catch(e){console.error('Entry audit refused',e.code??e.message);process.exitCode=1;}
}
