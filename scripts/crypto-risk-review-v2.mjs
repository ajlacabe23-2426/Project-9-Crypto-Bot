/** Offline, frozen seven-market comparison. Inputs are read, never advanced. */
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {compareSnapshot,readRiskSnapshot} from './compare-crypto-risk-v1.mjs';
import {annualReview,period} from '../src/crypto-risk-review-v2.mjs';
import {crashStudy,resample} from '../src/crypto-risk-paths-v2.mjs';
import {digest,requireValue as check} from '../src/crypto-intraday-v1.mjs';

export function verifySix(report,legacy){
  check(legacy.productionGate==='NO_GO'&&legacy.executionAllowed===false&&
    legacy.realOrdersCreated===0&&legacy.brokerConnected===false&&legacy.researchOnly===true&&
    legacy.manifestSha256===report.manifestSha256&&legacy.evaluationFrom===report.full.from&&
    legacy.completedThrough===report.full.through,'Wrong reference comparison');
  for(const bps of [25,50])for(const model of ['baseline','protected','stress']){
    const a=legacy.cases[bps][model];
    const rows=report.full.rows.filter(x=>x.model===model&&x.bps===bps);
    check(rows.length===1,'Missing or duplicate reference case');
    const [b]=rows;
    check(a.endingCapital===b.end&&a.totalReturnPct===b.returnPct&&
      Math.abs(a.dailyMaxDrawdownPct-b.drawdownPct)<1e-9&&a.closedTrades===b.closed&&
      a.worstTrade===(b.worstTrade?.net??0)&&a.overruns===b.overBudget&&
      a.breaches===(b.breaches??0)&&a.cooldowns===(b.cooldowns??0)&&
      a.emergency===Boolean(b.haltDate)&&a.open===b.open,'Reference disagreement at '+bps+' '+model);
  }
}

export function runReview({snapshot,confirmPermitted=false,bootstrap=false}){
  check(typeof snapshot==='string'&&snapshot.length>0&&confirmPermitted===true&&typeof bootstrap==='boolean',
    'Explicit permission and one local snapshot required');
  const args={snapshot,confirmPermitted};
  const {input,manifestSha256}=readRiskSnapshot(args);
  const legacy=compareSnapshot({...args,from:period.from,through:period.through});
  const review=()=>({manifestSha256,...annualReview(input,'ARCHIVE_UNVERIFIED')});
  const result=review();
  verifySix(result,legacy);
  const reviewSha256=digest(result);
  check(digest(review())===reviewSha256,'Failed repeat comparison');
  const simulation=bootstrap?resample(input):null;
  check(readRiskSnapshot(args).manifestSha256===manifestSha256,'Snapshot changed during study');
  return {...result,reviewSha256,repeat:true,sixMatched:true,syntheticCrashes:crashStudy(),simulation};
}

function compact(r){
  console.log('Paper only |',r.productionGate,'|',r.sourceKind,'|',r.full.from,'to',r.full.through);
  console.log('Manifest',r.manifestSha256);
  console.log('Annual and quarterly repeat matched. Six V1 cases matched.',r.reviewSha256);
  console.log('bps model end return% closeDD% trades worstTrade worstDay peakDrop overPlan overBudget haltDate');
  const fmt=x=>typeof x==='number'?x.toFixed(2):'-';
  for(const x of r.full.rows)console.log(x.bps,x.model,fmt(x.end),fmt(x.returnPct),fmt(x.drawdownPct),
    x.closed,fmt(x.worstTrade?.net),fmt(x.worstDay?.net),fmt(x.largestDrop?.dollars),x.overPlan??'-',
    x.overBudget??'-',x.haltDate??'-');
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assertPatchedNodeRuntime();
    const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{
      snapshot:{type:'string'},'confirm-permitted':{type:'boolean'},compact:{type:'boolean'},
      bootstrap:{type:'boolean'},'crash-only':{type:'boolean'}}});
    if(v['crash-only']){
      check(Object.keys(v).length===1,'Crash study takes no archive options');
      console.log(JSON.stringify(crashStudy()));
    }else{
      check(!(v.bootstrap&&v.compact),'Use full output for path distributions');
      const r=runReview({snapshot:v.snapshot,confirmPermitted:v['confirm-permitted'],bootstrap:v.bootstrap});
      if(v.compact)compact(r);else console.log(JSON.stringify(r));
    }
  }catch(e){console.error('Paper review refused',e.code??e.message);process.exitCode=1;}
}
