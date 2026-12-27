import {parseArgs} from 'node:util';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {refreshPublicDaily} from '../src/crypto-public-daily-v1.mjs';
try {
  assertPatchedNodeRuntime();
  const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{'snapshot-dir':{type:'string'},'confirm-permitted':{type:'boolean'}}});
  console.log(JSON.stringify(await refreshPublicDaily({directory:v['snapshot-dir'],confirmPermitted:v['confirm-permitted']}),null,2));
} catch(e){console.error('Public daily refresh refused:',e.message);process.exitCode=1;}
