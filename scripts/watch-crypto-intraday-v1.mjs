/** Single owner, dedicated private root. No scheduler or external writes. */
import {openSync,closeSync,fsyncSync,lstatSync,readFileSync,readdirSync,realpathSync,
  writeFileSync,mkdirSync,rmdirSync,renameSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {randomUUID} from 'node:crypto';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {readRiskSnapshot} from './compare-crypto-risk-v1.mjs';
import {boundary,collect,digest,evaluate,summarize,safety,requireValue as need} from '../src/crypto-intraday-v1.mjs';

import {auditHalt} from './crypto-study-v2.mjs';

function audit(reports){
  for(const arm of Object.values(reports))if(arm)for(const r of Object.values(arm))auditHalt(r);
}
export function verifiedTrial(directory){
  const dir=resolve(directory);
  need(realpathSync(dir)===dir,'Noncanonical folder');
  owned(dir,true);
  const clean=()=>readdirSync(dir).join('|')==='intraday.json';
  need(clean(),'Busy or interrupted checkpoint');
  const state=inspect(join(dir,'intraday.json'));
  need(clean(),'Changed during inspection');
  return state;
}

const LIMIT=64000000,SCHEMA='project9-private-intraday-1';
function owned(path,dir){
  const s=lstatSync(path);
  need(s.uid===process.getuid()&&(s.mode&0o077)===0&&
    (dir?s.isDirectory():s.isFile()&&s.nlink===1&&s.size<=LIMIT),'Unsafe owner, mode, size or path');
}
function inspect(path){
  owned(path,false);
  const {state,checksum}=JSON.parse(readFileSync(path,'utf8'));
  need(state?.schema===SCHEMA&&digest(state)===checksum&&
    Object.entries(safety).every(([k,v])=>state[k]===v),'Damaged or unsafe checkpoint');
  need(Number.isSafeInteger(state.start)&&state.start%86400===0&&
    Math.floor(Date.parse(state.startedAt)/86400000)*86400===state.start&&
    state.start<state.end&&boundary(Date.parse(state.lastFetch))===state.end&&
    Object.values(state.quarters).every(x=>x.length*900===state.end-state.start&&x[0].time===state.start),
    'Invalid recorded boundaries');
  need(digest(evaluate(state.seed,state.quarters))===digest(state.reports),'Ledger does not replay');
  audit(state.reports);
  return state;
}
function save(dir,path,state){
  const raw=JSON.stringify({state,checksum:digest(state)});
  need(Buffer.byteLength(raw)<=LIMIT,'Checkpoint limit');
  const tmp=join(dir,'.stage-'+randomUUID());
  const fd=openSync(tmp,'wx',0o600);
  try{writeFileSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(tmp,path);
  const d=openSync(dir,'r');
  try{fsyncSync(d);}finally{closeSync(d);}
}
export async function watch({directory,seedSnapshot,checkOnly=false,confirmPermitted=false},
  {clock=Date.now,fetchPair,pause}={}){
  const dir=resolve(directory);
  need(realpathSync(dir)===dir,'Canonical private path required');
  owned(dir,true);
  const lock=join(dir,'.lock'),path=join(dir,'intraday.json');
  const listing=()=>readdirSync(dir).sort().join('|');
  if(checkOnly){
    need(!seedSnapshot&&listing()==='intraday.json','Busy, missing or interrupted state');
    return summarize(inspect(path),'VERIFIED',clock());
  }
  need(confirmPermitted===true,'Public data permission required');
  mkdirSync(lock,{mode:0o700});
  try{
    const now=clock(),end=boundary(now),stamp=new Date(now).toISOString();
    let prior,start,seed,manifestSha256,startedAt;
    if(seedSnapshot){
      need(listing()==='.lock','Refusing reinitialization');
      const daily=readRiskSnapshot({snapshot:seedSnapshot,confirmPermitted});
      start=Date.parse(daily.end+'T00:00:00Z')/1000+86400;
      need(start===Math.floor(now/86400000)*86400&&end>start,'Need yesterday seed and a closed quarter');
      startedAt=stamp;
      seed=Object.fromEntries(Object.entries(daily.input).map(([p,rows])=>[p,rows.slice(-90)]));
      manifestSha256=daily.manifestSha256;
    }else{
      need(listing()==='.lock|intraday.json','Missing or interrupted trial');
      prior=inspect(path);
      need(end>=prior.end,'Clock regression');
      if(end===prior.end)return summarize(prior,'ALREADY_APPLIED',now);
      ({start,seed,manifestSha256,startedAt}=prior);
    }
    const quarters=await collect(start,end,prior?.quarters,fetchPair,pause);
    need(boundary(clock())===end,'Crossed candle boundary, retry');
    const reports=evaluate(seed,quarters);
    audit(reports);
    const state={schema:SCHEMA,startedAt,lastFetch:stamp,start,end,manifestSha256,seed,
      quarters,reports,...safety};
    save(dir,path,state);
    return summarize(state,prior?'ADVANCED':'INITIALIZED',clock());
  }finally{rmdirSync(lock);}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assertPatchedNodeRuntime();
    const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{
      directory:{type:'string'},'seed-snapshot':{type:'string'},'check-only':{type:'boolean'},
      'confirm-permitted':{type:'boolean'}}});
    const status=await watch({directory:v.directory,seedSnapshot:v['seed-snapshot'],
      checkOnly:v['check-only'],confirmPermitted:v['confirm-permitted']});
    console.log(JSON.stringify(status));
    if(status.missedIntervals>0)process.exitCode=2;
  }catch(e){
    console.error('PAPER_ONLY REVIEW_REQUIRED',e.code??(e instanceof SyntaxError?'Malformed input':e.message));
    process.exitCode=1;
  }
}
