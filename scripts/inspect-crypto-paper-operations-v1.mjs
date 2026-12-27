import {parseArgs} from 'node:util';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {inspectPaperOperations,renderOperationsHtml} from '../src/crypto-paper-operations-v1.mjs';
try{
  assertPatchedNodeRuntime();
  const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{'cycle-dir':{type:'string'},'snapshot-dir':{type:'string'},html:{type:'boolean'}}});
  if(!v['cycle-dir']||!v['snapshot-dir'])throw Error('Explicit cycle and snapshot roots required');
  const report=inspectPaperOperations({directory:v['cycle-dir'],snapshotDirectory:v['snapshot-dir']});
  console.log(v.html?renderOperationsHtml(report):JSON.stringify(report,null,2));
  if(['REVIEW_REQUIRED','LOCKED_OR_INTERRUPTED'].includes(report.status))process.exitCode=2;
}catch(e){console.error('Inspection refused:',e.message);process.exitCode=1;}
