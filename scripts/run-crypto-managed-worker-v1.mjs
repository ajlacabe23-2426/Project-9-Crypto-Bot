import {parseArgs} from 'node:util';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {enableManagedLockMarkers} from '../src/crypto-managed-lock-v1.mjs';
import {runPaperCycle} from '../src/crypto-paper-cycle-v1.mjs';
try{
  assertPatchedNodeRuntime();
  const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{'cycle-dir':{type:'string'},'snapshot-dir':{type:'string'},'confirm-permitted':{type:'boolean'}}});
  if(!v['cycle-dir']||!v['snapshot-dir']||v['confirm-permitted']!==true)throw Error('Explicit roots and permission required');
  enableManagedLockMarkers();
  const result=await runPaperCycle({directory:v['cycle-dir'],snapshotDirectory:v['snapshot-dir'],confirmPermitted:true});
  console.log(JSON.stringify(result));
}catch(e){console.error('Managed cycle refused:',e.message);process.exitCode=1;}
