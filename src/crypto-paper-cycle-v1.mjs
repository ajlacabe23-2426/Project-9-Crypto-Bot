/** One-shot prospective paper research cycle, no scheduler or brokerage routes. */
import {mkdirSync,lstatSync,readFileSync,openSync,writeFileSync,closeSync,fsyncSync,renameSync,unlinkSync,rmdirSync,realpathSync} from 'node:fs';
import {acquireCycleLock,releaseCycleLock} from './crypto-managed-lock-v1.mjs';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {randomUUID} from 'node:crypto';
import {refreshPublicDaily} from './crypto-public-daily-v1.mjs';
import {runPaperArchive} from '../scripts/advance-crypto-paper-v1.mjs';
import {MODELS} from './crypto-portfolio-v4.mjs';

const DAY=86400000, pairs='BTC/USD,ETH/USD,SOL/USD,XRP/USD,LINK/USD,LTC/USD,ADA/USD';
const safety={researchOnly:true,realOrdersCreated:0,brokerConnected:false,executionAllowed:false,productionGate:'NO_GO'};
function need(ok,msg){if(!ok)throw Error(msg);}
function stat(p){try{return lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function privateDir(p){const s=lstatSync(p);need(s.isDirectory()&&(s.mode&0o077)===0,'Require private real directory');}
function readJson(p,max=2_000_000){const s=lstatSync(p);need(s.isFile()&&(s.mode&0o077)===0&&s.size<=max,'Unsafe cycle file');return JSON.parse(readFileSync(p,'utf8'));}
function day(d){need(d instanceof Date&&Number.isFinite(d.getTime()),'Invalid clock');return d.toISOString().slice(0,10);}
function dateTime(d){const n=Date.parse(d+'T00:00:00Z');need(typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===d,'Invalid UTC date');return n;}
function syncDir(p){const fd=openSync(p,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
function save(p,v){const tmp=p+'.'+randomUUID()+'.tmp';try{
  const fd=openSync(tmp,'wx',0o600);try{writeFileSync(fd,JSON.stringify(v,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(tmp,p);syncDir(resolve(p,'..'));
}finally{if(stat(tmp))unlinkSync(tmp);}}
function isWithin(a,b){const r=relative(a,b);return r===''||(!r.startsWith('..'+ '/')&&r!=='..'&&!isAbsolute(r));}
const validCost=x=>typeof x==='number'&&Number.isInteger(x)&&x>=0&&x<=100;
const safeResult=r=>r?.productionGate==='NO_GO'&&r.realOrdersCreated===0&&r.brokerConnected===false&&r.executionAllowed===false&&r.researchOnly===true;
function checkConfig(c){
  need(c?.schema==='project9-paper-cycle-v1'&&safeResult(c)&&typeof c.snapshotDirectory==='string'&&isAbsolute(c.snapshotDirectory)&&MODELS.includes(c.model)&&validCost(c.feeBps)&&validCost(c.slippageBps)&&c.pairs===pairs,'Invalid frozen cycle config');
  dateTime(c.evaluationFrom);
}
/** First invocation freezes today's UTC evaluation start. Never backfill a missed prospective day. */
export async function runPaperCycle({directory,snapshotDirectory,evaluationFrom,model,feeBps,slippageBps,confirmPermitted=false,now=()=>new Date(),fetchImpl,pause}={}){
  need(confirmPermitted===true&&typeof directory==='string'&&directory.length&&typeof snapshotDirectory==='string'&&snapshotDirectory.length,'Require permission and distinct private data/state directories');
  const today=day(now()), latestCompleted=new Date(dateTime(today)-DAY).toISOString().slice(0,10);
  const root=resolve(directory),data=resolve(snapshotDirectory);
  need(!isWithin(root,data)&&!isWithin(data,root),'Cycle and snapshot roots must be separate');
  try{mkdirSync(root,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  privateDir(root);privateDir(data);
  need(!isWithin(realpathSync(root),realpathSync(data))&&!isWithin(realpathSync(data),realpathSync(root)),'Cycle and snapshot roots must be separate');
  const lock=join(root,'.lock');acquireCycleLock(lock);
  const configPath=join(root,'config.json'),healthPath=join(root,'health.json'),paperDir=join(root,'paper');
  let configured=false,phase='CONFIG';
  try{
    let cfg;
    if(stat(configPath)){
      cfg=readJson(configPath);checkConfig(cfg);
      need(cfg.snapshotDirectory===data&&(evaluationFrom===undefined||evaluationFrom===cfg.evaluationFrom)&&(model===undefined||model===cfg.model)&&(feeBps===undefined||feeBps===cfg.feeBps)&&(slippageBps===undefined||slippageBps===cfg.slippageBps),'Frozen cycle settings changed');
    }else{
      need(!stat(paperDir)&&!stat(healthPath),'Missing frozen config for existing state');
      cfg={schema:'project9-paper-cycle-v1',snapshotDirectory:data,evaluationFrom,model,feeBps:feeBps??25,slippageBps:slippageBps??25,pairs,...safety};
      checkConfig(cfg);need(cfg.evaluationFrom===today,'New prospective experiment must start on current UTC day');
      save(configPath,cfg);
    }
    configured=true;
    phase='INGESTION';
    const ing=await refreshPublicDaily({directory:data,confirmPermitted:true,now,fetchImpl,pause});
    need(safeResult(ing)&&ing.through===latestCompleted&&day(now())===today,'Incomplete or stale acquisition; refuse paper cycle');
    const report={schema:'project9-paper-cycle-health-v1',checkedAt:now().toISOString(),evaluationFrom:cfg.evaluationFrom,model:cfg.model,feeBps:cfg.feeBps,slippageBps:cfg.slippageBps,ingestion:ing,...safety};
    if(ing.through<cfg.evaluationFrom){
      need(!stat(paperDir),'Unexpected paper state before start');
      const out={...report,status:'WAITING_FOR_FIRST_COMPLETED_DAY',paper:null};save(healthPath,out);return out;
    }
    phase='PAPER';
    const ledgerPath=join(paperDir,'paper.json');
    if(stat(paperDir))privateDir(paperDir);
    const prior=stat(ledgerPath)?readJson(ledgerPath,64*1024*1024):null;
    if(prior){
      need(prior.productionGate==='NO_GO'&&prior.realOrdersCreated===0&&prior.executionAllowed===false&&prior.schema==='project9-paper-checkpoint-v1','Invalid paper checkpoint');
      const elapsed=dateTime(ing.through)-dateTime(prior.report?.config?.evaluationThrough);
      need(elapsed===0||elapsed===DAY,'Missed or stale prospective day; operator review required');
    }else need(ing.through===cfg.evaluationFrom,'Missed first prospective day; operator review required');
    need(day(now())===today,'UTC rollover; retry cycle');
    const paper=runPaperArchive(['--archive-dir',ing.snapshot,'--state-dir',paperDir,'--pairs',pairs,'--from',ing.from,'--evaluation-from',cfg.evaluationFrom,'--through',ing.through,'--completed-through',ing.through,'--model',cfg.model,'--fee-bps',String(cfg.feeBps),'--slippage-bps',String(cfg.slippageBps),'--confirm-permitted']);
    need(safeResult(paper)&&paper.through===ing.through,'Paper safety contract failed');
    const out={...report,status:paper.status==='ALREADY_APPLIED'?'ALREADY_APPLIED':'PAPER_ADVANCED',paper};phase='HEALTH';save(healthPath,out);return out;
  }catch(e){if(configured)save(healthPath,{schema:'project9-paper-cycle-health-v1',status:'FAILED',phase,checkedAt:now().toISOString(),reason:e.message,...safety});throw e;}
  finally{releaseCycleLock(lock);}
}
