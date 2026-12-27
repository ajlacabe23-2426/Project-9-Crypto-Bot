import {parseArgs} from 'node:util';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {runPaperCycle} from '../src/crypto-paper-cycle-v1.mjs';
try{
  assertPatchedNodeRuntime();
  const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{'cycle-dir':{type:'string'},'snapshot-dir':{type:'string'},'evaluation-from':{type:'string'},model:{type:'string'},'fee-bps':{type:'string'},'slippage-bps':{type:'string'},'confirm-permitted':{type:'boolean'}}});
  function cost(s){if(s===undefined)return undefined;if(!/^\d+$/.test(s))throw Error('Invalid cost');return Number(s);}
  console.log(JSON.stringify(await runPaperCycle({directory:v['cycle-dir'],snapshotDirectory:v['snapshot-dir'],evaluationFrom:v['evaluation-from'],model:v.model,feeBps:cost(v['fee-bps']),slippageBps:cost(v['slippage-bps']),confirmPermitted:v['confirm-permitted']}),null,2));
}catch(e){console.error('Paper cycle refused:',e.message);process.exitCode=1;}
