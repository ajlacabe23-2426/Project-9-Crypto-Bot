/** Read-only report of a separate paper sizing study. */
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {verifiedTrial} from './watch-crypto-intraday-v1.mjs';
import {classifyAge} from './crypto-health-v2.mjs';
import {stopBufferForward} from '../src/crypto-stop-buffer-v1.mjs';

export function compactBuffer(r){
  const lines=['PAPER ONLY | NO_GO | '+r.status+' | Collector '+r.freshness+' '+r.asOf,
    'Forward '+r.start+' | '+r.completeDays+'/90 complete days'];
  if(!r.cases)return lines.join('\n');
  lines.push('2% price reserve below stop | same entry/exit rules | '+r.studyDigest.slice(0,12));
  const fmt=v=>v===null?'-':v.toFixed(2);
  for(const [k,rows] of Object.entries(r.cases)){
    lines.push(k+' arm closed/open netUSD DD% overruns planned/reserveBudget%');
    for(const [name,v] of Object.entries(rows)){
      lines.push([name,v.closed+'/'+v.open,fmt(v.net)+(v.halted?'H':''),fmt(v.drawdown),v.overruns,
        fmt(v.budgetUsedMax===null?null:100*v.budgetUsedMax)+'/'+fmt(v.reserveUsedMax===null?null:100*v.reserveUsedMax)].join(' '));
    }
  }
  lines.push('Review '+(r.alerts.join(' ')||'paper comparison only'));
  return lines.join('\n');
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assertPatchedNodeRuntime();
    const {values}=parseArgs({strict:true,allowPositionals:false,options:{
      trial:{type:'string'},'confirm-permitted':{type:'boolean'},compact:{type:'boolean'}}});
    if(!values.trial||values['confirm-permitted']!==true)throw Error('Permission required');
    const state=verifiedTrial(values.trial),freshness=classifyAge(state.end,Date.now());
    if(freshness==='STALE')throw Error('Stale checkpoint');
    const report={...stopBufferForward(state),freshness};
    console.log(values.compact?compactBuffer(report):JSON.stringify(report));
  }catch{
    console.error('No buffer result. Verify runtime, permission and current private checkpoint.');
    process.exitCode=1;
  }
}
