/** Read-only paper diagnostics. No provider requests, credentials or state updates. */
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {digest,safety,requireValue as check} from '../src/crypto-intraday-v1.mjs';
import {SUPPORTED_PAIRS as pairs} from '../src/crypto-portfolio-v4.mjs';
import {opportunityStudy} from '../src/crypto-opportunity-v1.mjs';
import {replayEarlyIntervals} from '../src/crypto-risk-v1.mjs';
import {dailyDecisions} from '../src/crypto-entry-decisions-v1.mjs';
import {readDashboard} from '../src/crypto-dashboard-v1.mjs';
import {readRiskSnapshot} from './compare-crypto-risk-v1.mjs';
import {verifiedTrial} from './watch-crypto-intraday-v1.mjs';
import {projectTrial} from './crypto-health-v2.mjs';
import {auditHalt} from './crypto-study-v2.mjs';

function score(r){
  check(Object.entries(safety).every(([k,v])=>r[k]===v),'Paper guards');
  const mark=r.current??r.daily.at(-1);
  return {net:mark.equity-r.startingCapital,closed:r.trades.length,open:r.state.positions.length,
    pending:r.state.pending.length,halted:auditHalt(r),overruns:r.trades.filter(t=>t.overrun>1e-8).length};
}
export function intervalReview(state,now){
  const t=projectTrial(state,now);
  const accounts=t.accounts.map(({minutes,decisions,lastDailyScreen,throughExclusive})=>{
    const r=state.reports[minutes].normal;
    const early=replayEarlyIntervals(state.seed,state.quarters,minutes,
      {sourceKind:r.sourceKind,...r.costs,stressLow:false});
    check(early.inputSha256===r.inputSha256&&early.throughExclusive===throughExclusive,'Interval mismatch');
    return {minutes,throughExclusive,lastDailyScreen,decisions,control:score(r),early:score(early)};
  });
  return {status:t.status,asOf:t.asOf,accounts};
}

function dailyReview(directory,snapshotDirectory,now){
  const d=readDashboard({directory,snapshotDirectory},new Date(now));
  if(!d.portfolio||d.model!=='BREAKOUT')return {status:d.status,model:d.model,decisions:[]};
  const through=d.portfolio.through;
  const {input,end}=readRiskSnapshot({snapshot:join(snapshotDirectory,'daily-'+through),confirmPermitted:true});
  check(end===through,'Daily boundary mismatch');
  return {status:d.status,through,model:d.model,decisions:dailyDecisions(input,d.portfolio)};
}
export function opportunityAudit({snapshot,manifest,trial,directory,snapshotDirectory,confirmPermitted},now=Date.now()){
  check(confirmPermitted===true&&typeof snapshot==='string'&&snapshot.length&&
    (directory===undefined)===(snapshotDirectory===undefined)&&
    [directory,snapshotDirectory,trial].every(x=>x===undefined||typeof x==='string'&&x.length>0),'Missing inputs');
  const {input,manifestSha256}=readRiskSnapshot({snapshot,confirmPermitted});
  if(manifest!==undefined)check(manifest===manifestSha256,'Unexpected archive');
  const history=opportunityStudy(input,'ARCHIVE_UNVERIFIED');
  const report={...history,manifestSha256,studyDigest:digest(history)};
  // A busy writer or unavailable account must never look like a zero balance.
  if(directory){
    try{report.daily=dailyReview(directory,snapshotDirectory,now);}
    catch{report.daily={status:'REVIEW',decisions:[]};}
  }
  if(trial){
    try{report.trial=intervalReview(verifiedTrial(trial),now);}
    catch{report.trial={status:'REVIEW',accounts:[]};}
  }
  return report;
}
const fmt=n=>Number.isFinite(n)?n.toFixed(2):'-';
const paired=(a,b)=>a+'/'+b;
const total=x=>fmt(x.net)+(x.haltDate?'H':'');
const tally=x=>[x.closed,x.open,x.pending].join('/')+' '+fmt(x.net)+(x.halted?'H':'');
const pass=d=>d?.passes10==null?'-':d.passes10?'YES':'NO';
export function compact(r){
  const out=[],line=(...xs)=>out.push(xs.join(' '));
  line('PAPER ONLY',r.productionGate,r.sourceKind,'| 20d current vs 10d research | H=halt');
  const {daily:d,trial:t}=r;
  if(d)line('Daily',d.status,d.model??'-',d.through??'-');
  if(t){
    line('Collector',t.status,t.asOf??'-','| Interval accounts since start: closed/open/pending, marked net USD');
    for(const a of t.accounts)line(a.minutes+'m',a.throughExclusive,'20d',tally(a.control),'10d',tally(a.early));
  }
  const find=m=>t?.accounts.find(a=>a.minutes===m);
  const a=find(15),b=find(60);
  const date=a?.lastDailyScreen??b?.lastDailyScreen??d?.through;
  if(date){
    line('Latest UTC close',date,'| % vs levels from screened interval market (or Daily if marked D)');
    line('Pair daily 15m 60m | source vsMean50% vsHigh20% vsHigh10% pass10+mean');
    for(const [i,pair] of pairs.entries()){
      const row=x=>x?.lastDailyScreen===date?x.decisions[i]:undefined;
      const day=d?.through===date?d.decisions[i]:undefined;
      const x=row(a),y=row(b),s=[x,y,day].find(v=>v?.close!=null);
      line(pair,day?.action??'-',x?.action??'-',y?.action??'-','|',s?s===day?'D':'I':'-',
        fmt(s?.vsMean),fmt(s?.vsHigh),fmt(s?.vsTen),pass(s));
    }
    line('MEAN50 / HIGH20 / BOTH = failed rule(s). HELD = in position. Dash = unavailable.');
    const seen=[...(a?.decisions??[]),...(b?.decisions??[])].filter(x=>x.faded!=null);
    if(seen.length)line('Above 20d high at a 15m close but faded by daily close (screened only):',
      [...new Set(seen.filter(x=>x.faded).map(x=>x.pair))].join(',')||'none');
  }
  line('Protected daily replay',r.annual.from,'to',r.annual.through,'| fee/slip bps per side, low = adverse stop');
  line('case net20 net10 delta DD%20/10 closed20/10 overruns20/10 | extra W/L net noBest displacedNet');
  for(const [k,v] of Object.entries(r.annual.cases)){
    const {control:c,early:e,earlierOnly:m}=v;
    line(k==='low'?k:r.scenarios[k].join('/'),total(c),total(e),fmt(v.delta),
      paired(fmt(c.drawdownPct),fmt(e.drawdownPct)),paired(c.closed,e.closed),paired(c.overBudget,e.overBudget),
      '|',m.closed,paired(m.wins,m.losses),fmt(m.net),fmt(m.withoutBest),fmt(v.displaced.net));
  }
  const base=r.annual.cases.base;
  const {eligible,failedMean,failedHighOnly,passed}=base.screens;
  line('Base screens',eligible,'failed mean',failedMean,'above mean but failed high',failedHighOnly,'passed',passed);
  line('Base 10d-only setups',base.earlierOnly.setups,'open',base.earlierOnly.open,'pending',base.earlierOnly.pending,
    'rejected',base.earlierOnly.rejected,'unavailable',base.earlierOnly.unavailable,'| portfolio delta ex best 10d win',fmt(base.deltaWithoutBestEarly));
  line('632 days: net20/net10 USD | 10d positive & beat 20d counts over seven reset 90d windows | last delta');
  for(const [k,v] of Object.entries(r.continuous.cases)){
    const series=r.windows.map(w=>w.cases[k]);
    line(k,paired(total(v.control),total(v.early)),series.filter(x=>x.early.net>0).length,
      series.filter(x=>x.delta>1e-8).length,fmt(series.at(-1).delta));
  }
  line('Previously seen history. No automatic changes. Study',r.studyDigest.slice(0,16));
  return out.join('\n');
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assertPatchedNodeRuntime();
    const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{
      snapshot:{type:'string'},manifest:{type:'string'},trial:{type:'string'},directory:{type:'string'},
      'snapshot-directory':{type:'string'},'confirm-permitted':{type:'boolean'},compact:{type:'boolean'}}});
    const report=opportunityAudit({snapshot:v.snapshot,manifest:v.manifest,trial:v.trial,directory:v.directory,
      snapshotDirectory:v['snapshot-directory'],confirmPermitted:v['confirm-permitted']});
    console.log(v.compact?compact(report):JSON.stringify(report));
    if((report.trial&&report.trial.accounts.length!==2)||(report.daily&&!report.daily.decisions.length)){
      console.error('Partial review. Unavailable accounts excluded. Retry after the collector finishes.');
      process.exitCode=2;
    }
  }catch{console.error('Paper review refused. Check runtime, arguments and archive integrity.');process.exitCode=1;}
}
