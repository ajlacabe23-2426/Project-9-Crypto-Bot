/** Isolated public daily OHLC source and append-only local research snapshots. */
import {createHash,randomUUID} from 'node:crypto';
import {acquireCycleLock,releaseCycleLock} from './crypto-managed-lock-v1.mjs';
import {mkdirSync,lstatSync,readdirSync,readFileSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync,rmdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseKrakenDailyCsv} from './crypto-backtest-v2.mjs';

const PAIRS=Object.freeze({XBTUSD:'XXBTZUSD',ETHUSD:'XETHZUSD',SOLUSD:'SOLUSD',XRPUSD:'XXRPZUSD',LINKUSD:'LINKUSD',LTCUSD:'XLTCZUSD',ADAUSD:'ADAUSD'});
const DAY=86400, MAX=2_000_000, SCHEMA='project9-public-daily-snapshot-v1';
const sha=x=>createHash('sha256').update(x).digest('hex');
const date=t=>new Date(t*1000).toISOString().slice(0,10);
const dayOf=d=>{if(!(d instanceof Date)||!Number.isFinite(d.getTime()))throw Error('Invalid clock');return Math.floor(d.getTime()/1000/DAY)*DAY;};
const filename=p=>p+'_1440.csv';
const safe={researchOnly:true,realOrdersCreated:0,brokerConnected:false,executionAllowed:false,productionGate:'NO_GO'};
function requireOk(ok,msg){if(!ok)throw Error(msg);}
function decimal(s){
  requireOk(typeof s==='string'&&s.length<=80&&/^\d+(?:\.\d+)?$/.test(s)&&Number.isFinite(Number(s)),'Invalid decimal');
  const [i,f='']=s.split('.'), a=i.replace(/^0+(?=\d)/,''),b=f.replace(/0+$/,'');
  requireOk(Number(s)!==0||!/[1-9]/.test(s),'Decimal underflow');return b?a+'.'+b:a;
}
function encode(rows){return rows.map(r=>r.join(',')).join('\n')+'\n';}
function validateCsv(csv,from,through){
  requireOk(Buffer.byteLength(csv)<=MAX,'CSV exceeds bound');
  parseKrakenDailyCsv(csv,{from,through});
}
export function parsePublicDaily(payload,pair,today){
  requireOk(Object.hasOwn(PAIRS,pair)&&Number.isSafeInteger(today)&&today%DAY===0,'Invalid pair or day');
  requireOk(payload&&Array.isArray(payload.error)&&payload.error.length===0&&payload.result&&typeof payload.result==='object','Kraken refused response');
  const keys=Object.keys(payload.result).filter(k=>k!=='last');
  requireOk(keys.length===1&&keys[0]===PAIRS[pair],'Unexpected response pair');
  const rows=payload.result[keys[0]];
  requireOk(Array.isArray(rows)&&rows.length===721,'Incomplete public history window');
  requireOk(payload.result.last===today-DAY,'Stale or invalid completed cursor');
  const normalized=rows.map((r,i)=>{
    requireOk(Array.isArray(r)&&r.length===8&&r[0]===today-(720-i)*DAY&&Number.isSafeInteger(r[7])&&r[7]>=0,'Invalid or missing candle');
    const [o,h,l,c,vwap,vol]=r.slice(1,7).map(decimal);
    requireOk([o,h,l,c].every(x=>Number(x)>0)&&Number(h)>=Math.max(Number(o),Number(c))&&Number(l)<=Math.min(Number(o),Number(c))&&Number(vwap)>=0,'Invalid OHLC');
    return [r[0],o,h,l,c,vol,r[7]];
  });
  const csv=encode(normalized.slice(0,-1));
  validateCsv(csv,date(today-720*DAY),date(today-DAY));
  return csv;
}
async function boundedResponse(response){
  requireOk(response?.ok&&response.body?.getReader,'Public request refused');
  const reader=response.body.getReader(), chunks=[];let size=0;
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;
      requireOk(size<=MAX,'Public response exceeds bound');chunks.push(Buffer.from(value));}
  }finally{await reader.cancel();reader.releaseLock();}
  return Buffer.concat(chunks);
}
function privateDir(path){const s=lstatSync(path);requireOk(s.isDirectory()&&(s.mode&0o077)===0,'Require private real directory');}
function readPrivate(path){const s=lstatSync(path);requireOk(s.isFile()&&(s.mode&0o077)===0&&s.size<=MAX,'Unsafe snapshot file');return readFileSync(path,'utf8');}
function syncDir(path){const fd=openSync(path,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
function durableWrite(path,data){const fd=openSync(path,'wx',0o600);try{writeFileSync(fd,data);fsyncSync(fd);}finally{closeSync(fd);}}
function readPrevious(dir,through){
  privateDir(dir);const raw=readPrivate(join(dir,'manifest.json')),m=JSON.parse(raw);
  requireOk(m.schema===SCHEMA&&m.through===through&&m.productionGate==='NO_GO'&&m.realOrdersCreated===0&&m.executionAllowed===false&&m.brokerConnected===false&&m.researchOnly===true&&m.source==='KRAKEN_PUBLIC_OHLC'&&m.files&&Object.keys(m.files).length===7,'Invalid snapshot manifest');
  const files={};
  for(const p of Object.keys(PAIRS)){
    const csv=readPrivate(join(dir,filename(p)));requireOk(sha(csv)===m.files[p]?.sha256,'Snapshot hash mismatch: '+p);
    validateCsv(csv,m.from,m.through);
    requireOk(csv.trimEnd().split('\n').length===m.rows,'Snapshot row count mismatch');
    files[p]=csv;
  }
  return {m,files,hash:sha(raw)};
}
export function mergeDailyCsv(oldCsv,newCsv){
  const old=oldCsv.trimEnd().split('\n'), fresh=newCsv.trimEnd().split('\n');
  const stamp=x=>Number(x.split(',')[0]), end=stamp(old.at(-1)),start=stamp(old[0]);
  requireOk(stamp(fresh.at(-1))>=end&&stamp(fresh[0])<=end,'Missing overlap or stale response');
  const oldByDate=new Map(old.map(x=>[stamp(x),x]));
  for(const row of fresh){const t=stamp(row);
    if(t>=start&&t<=end)requireOk(oldByDate.get(t)===row,'Historical public candle revised: '+date(t));
  }
  return old.concat(fresh.filter(x=>stamp(x)>end)).join('\n')+'\n';
}
/** One manually invoked batch; no scheduler, orders, or observer changes. */
export async function refreshPublicDaily({directory,confirmPermitted=false,fetchImpl=globalThis.fetch,now=()=>new Date(),pause=()=>new Promise(r=>setTimeout(r,1000))}={}){
  requireOk(confirmPermitted===true&&typeof directory==='string'&&directory.length>0,'Require permission and private snapshot directory');
  const root=resolve(directory), today=dayOf(now()),through=date(today-DAY);
  try{mkdirSync(root,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  privateDir(root);const lock=join(root,'.lock');acquireCycleLock(lock);
  let stage;
  try{
    const names=readdirSync(root);requireOk(names.every(n=>n==='.lock'||/^daily-\d{4}-\d{2}-\d{2}$/.test(n)),'Unexpected or interrupted snapshot contents; inspect manually');
    const latest=names.filter(n=>n.startsWith('daily-')).sort().at(-1);
    requireOk(!latest||latest.slice(6)<=through,'Local snapshot is newer than public clock');
    const previous=latest?readPrevious(join(root,latest),latest.slice(6)):null;
    const from=previous?.m.from??date(today-720*DAY),files={},provenance={};
    for(const [i,p] of Object.keys(PAIRS).entries()){
      if(i)await pause();
      const url=new URL('https://api.kraken.com/0/public/OHLC');
      url.searchParams.set('pair',p);url.searchParams.set('interval','1440');
      const resp=await fetchImpl(url,{method:'GET',headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15000)});
      const raw=await boundedResponse(resp);
      requireOk(dayOf(now())===today,'UTC rollover; retry batch');
      const fresh=parsePublicDaily(JSON.parse(raw.toString('utf8')),p,today);
      const csv=previous?mergeDailyCsv(previous.files[p],fresh):fresh;
      validateCsv(csv,from,through);files[p]=csv;
      provenance[p]={sha256:sha(csv),responseSha256:sha(raw),responsePairKey:PAIRS[p]};
    }
    const snapshot=join(root,'daily-'+through);
    if(previous&&previous.m.through===through){
      requireOk(Object.keys(PAIRS).every(p=>files[p]===previous.files[p]),'Same-day data changed');
      return {status:'ALREADY_APPLIED',snapshot,from,through,rows:previous.m.rows,...safe};
    }
    const rows=files.XBTUSD.trimEnd().split('\n').length;
    const m={schema:SCHEMA,source:'KRAKEN_PUBLIC_OHLC',usagePermission:'OPERATOR_DECLARED',from,through,rows,
      retrievedAt:now().toISOString(),previousManifestSha256:previous?.hash??null,files:provenance,...safe};
    requireOk(dayOf(new Date(m.retrievedAt))===today,'UTC rollover; retry batch');
    stage=join(root,'.stage-'+randomUUID());mkdirSync(stage,{mode:0o700});
    for(const p of Object.keys(PAIRS))durableWrite(join(stage,filename(p)),files[p]);
    durableWrite(join(stage,'manifest.json'),JSON.stringify(m,null,2)+'\n');syncDir(stage);
    renameSync(stage,snapshot);stage=undefined;syncDir(root);
    return {status:previous?'ADVANCED':'INITIALIZED',snapshot,from,through,rows,...safe};
  }finally{if(stage)rmSync(stage,{recursive:true,force:true});releaseCycleLock(lock);}
}
