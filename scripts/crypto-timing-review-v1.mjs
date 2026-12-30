/** Research only. Read one verified checkpoint or a bounded offline ZIP reader stream. */
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {safety,requireValue as check} from '../src/crypto-intraday-v1.mjs';
import {SUPPORTED_PAIRS as pairs} from '../src/crypto-portfolio-v4.mjs';
import {trialWindow,timingStudy} from '../src/crypto-timing-study-v1.mjs';
import {timingRules} from '../src/crypto-timing-rules-v1.mjs';
import {verifiedTrial} from './watch-crypto-intraday-v1.mjs';
import {classifyAge} from './crypto-health-v2.mjs';

const day=86400,cut=Date.parse('2026-10-01')/1000,start=cut-180*day;
const panel=f=>Object.fromEntries(pairs.map(p=>[p,f(p)]));
const iso=t=>new Date(t*1000).toISOString();
function series(rows,first,step){
  check(Array.isArray(rows)&&rows.length===(cut-first)/step,'Wrong size');
  return rows.map((row,i)=>{
    check(Array.isArray(row)&&row.length===7,'Malformed bar');
    const [time,open,high,low,close,volumeBaseUnits,count]=row;
    check(time===first+step*i&&[open,high,low,close,volumeBaseUnits].every(x=>Number.isFinite(x)&&x>0)&&
      Number.isSafeInteger(count)&&count>0&&low<=Math.min(open,close)&&high>=Math.max(open,close),'Bad bar');
    return {time,open,high,low,close,volumeBaseUnits,count};
  });
}
export function archiveWindows({minutes,daily,bars}){
  check([15,60].includes(minutes)&&[daily,bars].every(x=>Object.keys(x).sort().join()===pairs.join()),
    'Unknown panel');
  const perDay=1440/minutes;
  const history=panel(p=>series(daily[p],start-90*day,day));
  const tape=panel(p=>series(bars[p],start,minutes*60));
  for(const p of pairs)for(let i=0;i<180;i++){
    const part=tape[p].slice(i*perDay,(i+1)*perDay),d=history[p][90+i];
    check(part[0].open===d.open&&part.at(-1).close===d.close&&
      Math.max(...part.map(b=>b.high))===d.high&&Math.min(...part.map(b=>b.low))===d.low&&
      part.reduce((a,b)=>a+b.count,0)===d.count,'Daily archive disagrees with intraday observations');
  }
  return [0,90].map(offset=>({minutes,
    seed:panel(p=>history[p].slice(offset,offset+90).map(b=>({...b,date:iso(b.time).slice(0,10)}))),
    bars:panel(p=>tape[p].slice(offset*perDay,(offset+90)*perDay))}));
}
export function historyReview(raw){
  const windows=archiveWindows(raw);
  return {...safety,mode:'PREVIOUSLY_SEEN_DATES',independentHoldout:false,windows:windows.map(w=>
    timingStudy(w.seed,w.bars,w.minutes,'ARCHIVE_UNVERIFIED'))};
}
export function trialReview(directory,now=Date.now()){
  const state=verifiedTrial(directory);
  const freshness=classifyAge(state.end,now);
  check(freshness!=='STALE','Stale checkpoint');
  const {forward,seed,bars}=trialWindow(state);
  const r=timingStudy(seed,bars,15,'ARCHIVE_UNVERIFIED');
  if(!forward){
    const normal=state.reports[15].normal,v=r.cases.base.DAILY;
    check(r.inputSha256===normal.inputSha256&&normal.trades.length===v.closed&&
      normal.state.positions.length===v.open&&normal.state.pending.length===v.pending&&
      Math.abs((normal.current??normal.daily.at(-1)).equity-10000-v.net)<1e-6,'Control mismatch');
  }
  const mode=!forward?'PILOT_ONLY':r.completeDays<90?'COLLECTING':'PAPER_REVIEW_ONLY';
  return {...safety,mode,freshness,asOf:iso(state.end),windows:[r]};
}

const fmt=x=>Number.isFinite(x)?x.toFixed(2):'-';
const money=v=>fmt(v.net)+(v.halted?'H':'');
export function compact(report){
  const lines=['PAPER ONLY | '+report.productionGate+' | '+report.mode+' | '+report.windows[0].sourceKind];
  if(report.asOf)lines.push('Collector '+report.freshness+' '+report.asOf+' | Separate 90d sample starts 2026-12-31 UTC');
  for(const w of report.windows){
    const c=w.cases,g=c.base.GUARDED;
    lines.push(w.start.slice(0,10)+' to '+w.throughExclusive.slice(0,16)+' UTC excl. | '+w.minutes+'m | '+w.completeDays+
      ' full days | '+w.studyDigest.slice(0,12));
    lines.push('Arm C/O/P netUSD exBestClosed DD% fee40 fee80 double low overBase/low H=halt');
    for(const arm of timingRules){
      const v=c.base[arm];
      lines.push([arm,[v.closed,v.open,v.pending].join('/'),money(v),fmt(v.closedWithoutBest),fmt(v.drawdown),
        ...['fee40','fee80','double','low'].map(k=>money(c[k][arm])),v.overruns+'/'+c.low[arm].overruns].join(' '));
    }
    lines.push('GUARDED signals '+g.signals+' filtered '+g.filtered+' rejected '+g.rejected+' (faded '+g.failures.FADED+
      ', extended '+g.failures.EXTENDED+') wins '+g.wins+' worst '+fmt(g.worstLoss));
    lines.push('Review '+(w.failures.join(' ')||'paper checks only')+' | Last fill '+
      (g.lastEntry?g.lastEntry.pair+' '+g.lastEntry.at:'none'));
  }
  return lines.join('\n');
}

async function boundedInput(){
  const chunks=[];
  let size=0;
  for await(const piece of process.stdin){
    size+=piece.length;
    check(size<=32*1024*1024,'Stream too large');
    chunks.push(piece);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assertPatchedNodeRuntime();
    const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{
      trial:{type:'string'},'archive-stdin':{type:'boolean'},'confirm-permitted':{type:'boolean'},compact:{type:'boolean'}}});
    check(v['confirm-permitted']&&((v.trial===undefined&&v['archive-stdin'])||
      (v.trial?.length&&!v['archive-stdin'])),'Select one source with permission');
    const report=v.trial?trialReview(v.trial):historyReview(await boundedInput());
    console.log(v.compact?compact(report):JSON.stringify(report));
  }catch{
    console.error('No timing result. Verify runtime, options, private source, freshness and complete matching history.');
    process.exitCode=1;
  }
}
