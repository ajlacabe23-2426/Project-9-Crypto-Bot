/** Local offline paper checkpoint. Recompute exact history; never dispatch orders. */
import {mkdirSync,lstatSync,readFileSync,writeFileSync,openSync,closeSync,fsyncSync,renameSync,unlinkSync,rmdirSync} from 'node:fs';
import {acquireCycleLock,releaseCycleLock} from './crypto-managed-lock-v1.mjs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {replayPaperPortfolioV1} from './crypto-portfolio-v4.mjs';

const stringify=x=>JSON.stringify(x);
const canonical=x=>stringify(x); // normalized reports have fixed property order.
const MAX_BYTES=64*1024*1024;
const cfgKeys=['sourceKind','model','topN','minTrailingDollarVolume','annualVolatilityTarget','evaluationFrom','startingCapital','perAssetAllocation','maxPortfolioExposure','maxDrawdownPct','holdingBars','feeBps','slippageBps'];
const stableCfg=r=>Object.fromEntries(cfgKeys.map(k=>[k,r.config[k]]));
const same=(a,b)=>canonical(a)===canonical(b);
function maybeStat(p){try{return lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function syncDirectory(dir){const fd=openSync(dir,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
function reportState(input,options){return replayPaperPortfolioV1(input,options);}
export function advancePaperCheckpoint({directory,input,options}){
  if(typeof directory!=='string'||!directory||!options?.evaluationFrom||options.completedThrough!==options.evaluationThrough)
    throw Error('Require explicit private checkpoint directory and completed boundary');
  const dir=resolve(directory);
  try{mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  const ds=lstatSync(dir);
  if(!ds.isDirectory()||(ds.mode&0o077)!==0)throw Error('Checkpoint directory must be a private real directory');
  const lock=join(dir,'.lock'),statePath=join(dir,'paper.json');
  // Never steal an orphan lock; owner must verify no writer before recovery.
  try{acquireCycleLock(lock);}catch(e){if(e.code==='EEXIST')throw Error('Checkpoint locked; verify writer/recovery manually');throw e;}
  let tmp;
  try{
    const candidate=reportState(input,options);
    const st=maybeStat(statePath);
    let previous;
    if(st){
      if(!st.isFile()||(st.mode&0o077)!==0||st.size>MAX_BYTES)throw Error('Unsafe checkpoint file');
      previous=JSON.parse(readFileSync(statePath,'utf8'));
      if(previous.schema!=='project9-paper-checkpoint-v1'||previous.productionGate!=='NO_GO'||previous.realOrdersCreated!==0||previous.executionAllowed!==false||!previous.report)
        throw Error('Invalid checkpoint envelope');
      const prior=previous.report.config?.evaluationThrough;
      if(typeof prior!=='string'||prior>candidate.config.evaluationThrough)throw Error('Stale completed-through date');
      if(!same(stableCfg(previous.report),stableCfg(candidate))||!same(previous.report.config.universe,candidate.config.universe))
        throw Error('Frozen paper configuration changed');
      const prefix=Object.fromEntries(candidate.config.universe.map(p=>[p,input[p].filter(b=>b.date<=prior)]));
      const verified=reportState(prefix,{...options,completedThrough:prior,evaluationThrough:prior});
      if(!same(previous.report,verified))throw Error('Checkpoint or historical prefix changed; refuse recovery');
      if(prior===candidate.config.evaluationThrough)return {status:'ALREADY_APPLIED',report:verified};
    }
    const envelope={schema:'project9-paper-checkpoint-v1',report:candidate,productionGate:'NO_GO',realOrdersCreated:0,executionAllowed:false};
    const serialized=stringify(envelope)+'\n';
    if(Buffer.byteLength(serialized)>MAX_BYTES)throw Error('Checkpoint exceeds bound');
    tmp=join(dir,'.paper-'+randomUUID()+'.tmp');
    const fd=openSync(tmp,'wx',0o600);
    try{writeFileSync(fd,serialized,'utf8');fsyncSync(fd);}finally{closeSync(fd);}
    renameSync(tmp,statePath);tmp=undefined;syncDirectory(dir);
    return {status:previous?'ADVANCED':'INITIALIZED',report:candidate};
  }finally{
    if(tmp){try{unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}
    releaseCycleLock(lock);
  }
}
