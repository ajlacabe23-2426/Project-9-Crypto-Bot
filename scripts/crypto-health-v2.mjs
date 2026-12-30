/** No broker or network. Reads verified checkpoints and fixed systemd unit properties. */
import {parseArgs} from 'node:util';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {lstatSync,readFileSync,renameSync,writeFileSync,realpathSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {readDashboard} from '../src/crypto-dashboard-v1.mjs';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {verifiedTrial} from './watch-crypto-intraday-v1.mjs';
import {outcomes,runStudy} from './crypto-study-v2.mjs';
import {modeledReturns} from '../src/research-return-contract.mjs';
import {intervalDecisions} from '../src/crypto-entry-decisions-v1.mjs';
import {summarize} from '../src/crypto-intraday-v1.mjs';

export function classifyAge(end,ms){
  const age=ms/1000-end;
  if(!Number.isFinite(age)||age<0)throw Error('Clock error');
  return age<900?'CURRENT':age<1200?'POLL_DUE':'STALE';
}
export function projectTrial(state,ms){
  const status=classifyAge(state.end,ms);
  const base={status,asOf:new Date(state.end*1000).toISOString(),accounts:[]};
  if(status==='STALE')return base;
  const snapshot=summarize(state,'VERIFIED',ms);
  for(const [k,a] of Object.entries(state.reports)){
    if(!a)continue;
    const r=a.normal,mark=r.current??r.daily.at(-1);
    const n=(Date.parse(r.throughExclusive)/1000-state.start)/900;
    const positions=r.state.positions.map(x=>{
      const price=state.quarters[x.pair][n-1].close;
      const value=p=>x.units*modeledReturns(x.open,p,r.costs).exitCashProceeds;
      return {pair:x.pair,stop:x.stop,price,planned:x.plannedLoss,reserved:Math.max(0,value(price)-value(x.stop))};
    });
    const reserve=positions.reduce((s,x)=>s+x.reserved,0);
    const limits=[['Day',mark.dayBase,r.policy.day],['Week',mark.weekBase,r.policy.week],['Peak',r.state.peak,r.policy.emergency]]
      .map(([name,ref,rate])=>({name,cap:ref*rate,used:Math.max(0,ref-mark.equity)}));
    const headroom=Math.max(0,Math.min(...limits.map(x=>x.cap-x.used))-reserve);
    const blocked=mark.dayLock||mark.weekLock||mark.cooling||r.state.emergency;
    const screens=r.events.filter(x=>x.type==='SCREEN'&&x.date===r.completedThrough)
      .map(({pair,checks,lastCompletedClose,average50,prior20DayHigh})=>({pair,checks,lastCompletedClose,average50,prior20DayHigh}));
    const events=r.events.filter(e=>e.type!=='SCREEN').slice(-100).reverse()
      .map(({type,pair,reason,hits,intervalStart,netProfit,overrun,plannedLoss,stop})=>({
        type,pair,reason:reason??hits?.join(' + '),at:new Date(intervalStart*1000).toISOString(),netProfit,overrun,plannedLoss,stop}));
    base.accounts.push({...snapshot.accounts[k],minutes:+k,...outcomes(r.trades),positions,events,screens,limits,
      decisions:intervalDecisions(r,state),
      reserved:reserve,exposure:100*mark.gross/mark.equity,perTrade:mark.equity*r.policy.trade,
      available:blocked?0:headroom,blocked,stressOverruns:a.stress.trades.filter(t=>t.overrun>1e-8).length});
  }
  return base;
}
function system(unit,key){
  return execFileSync('/usr/bin/systemctl',['show',unit,'-p',key,'--value'],{encoding:'utf8',timeout:3000}).trim();
}
export function issues(daily,trial,query=system){
  const flags=[];
  for(const [name,unit] of [['DAILY','project9-prospective-paper'],['INTRADAY','project9-risk-v2']]){
    try{
      if(query(unit+'.timer','ActiveState')!=='active')flags.push(name+'_TIMER_OFF');
      if(query(unit+'.service','Result')!=='success')flags.push(name+'_JOB_FAILED');
    }catch{flags.push(name+'_UNKNOWN');}
  }
  if(!['HEALTHY','AWAITING_SCHEDULED_WINDOW','WAITING_FOR_FIRST_COMPLETED_DAY'].includes(daily.status))flags.push('DAILY_REVIEW');
  if(daily.portfolio?.halted)flags.push('DAILY_HALT');
  if(!['CURRENT','POLL_DUE'].includes(trial.status))flags.push('INTRADAY_'+trial.status);
  if(trial.accounts.some(a=>a.emergency))flags.push('EMERGENCY_HALT');
  if(trial.accounts.some(a=>a.stressHalted))flags.push('STRESS_HALT');
  return flags;
}
export function examine(roots,now=new Date()){
  const daily=readDashboard(roots,now);
  let trial;
  try{trial=projectTrial(verifiedTrial(roots.trial),now.getTime());}
  catch{trial={status:'REVIEW',accounts:[]};}
  return {daily,trial};
}

function secure(path,dir){
  const s=lstatSync(path);
  if(realpathSync(path)!==path||s.uid!==process.getuid()||s.mode&0o077||
    !(dir?s.isDirectory():s.isFile()&&s.nlink===1&&s.size<65536))throw Error('Unsafe health path');
}
export function heartbeat(folder,ms){
  secure(folder,true);
  const file=join(folder,'health.json');
  secure(file,false);
  const x=JSON.parse(readFileSync(file,'utf8'));
  if(!Number.isSafeInteger(x.at)||ms<x.at||ms-x.at>420000||!Array.isArray(x.history)||
    x.history.length>50||![x,...x.history].every(v=>Number.isSafeInteger(v.at)&&v.at<=x.at&&
    Array.isArray(v.flags)&&v.flags.every(f=>typeof f==='string'&&/^[A-Z_]{1,42}$/.test(f))))throw Error('Invalid heartbeat');
  return x;
}
export function record(folder,flags,at){
  secure(folder,true);
  let history=[];
  try{
    const prev=heartbeat(folder,at);
    history=prev.history;
  }catch(e){
    if(e.code!=='ENOENT'){
      // Preserve the last valid history after downtime, never trust malformed state.
      const file=join(folder,'health.json');
      secure(file,false);
      const previous=JSON.parse(readFileSync(file,'utf8')).at;
      if(!Number.isSafeInteger(previous)||previous>=at)throw e;
      history=heartbeat(folder,previous).history;
      history.unshift({at,flags:['WATCHDOG_GAP']});
    }
  }
  if(JSON.stringify(history[0]?.flags)!==JSON.stringify(flags))history.unshift({at,flags});
  const tmp=join(folder,'.health-'+randomUUID());
  writeFileSync(tmp,JSON.stringify({at,flags,history:history.slice(0,50)}),{flag:'wx',mode:0o600,flush:true});
  renameSync(tmp,join(folder,'health.json'));
}
export function makeReader(roots){
  let key,research;
  return ()=>{
    const now=new Date();
    const {daily,trial}=examine(roots,now);
    let health;
    try{health=heartbeat(roots.health,now.getTime());}
    catch{health={at:null,flags:['WATCHDOG_UNAVAILABLE'],history:[]};}
    if(daily.portfolio){
      daily.portfolio.stats=outcomes(daily.portfolio.trades);
      if(key!==daily.snapshotThrough){
        try{research=runStudy(join(roots.snapshotDirectory,'daily-'+daily.snapshotThrough));key=daily.snapshotThrough;}
        catch{research=null;key=undefined;}
      }
    }
    const flags=[...new Set([...health.flags,...issues(daily,trial)])];
    if(daily.portfolio&&!research)flags.push('STUDY_UNAVAILABLE');
    return {...daily,trial,health:{...health,flags},research:daily.portfolio?research:null};
  };
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assertPatchedNodeRuntime();
    const {values:v}=parseArgs({options:{directory:{type:'string'},snapshotDirectory:{type:'string'},
      trial:{type:'string'},health:{type:'string'},check:{type:'boolean'}}});
    if(!v.directory||!v.snapshotDirectory||!v.trial||!v.health)throw Error();
    const {daily,trial}=examine(v);
    const flags=issues(daily,trial);
    const result={daily:daily.status,trial:trial.status,flags};
    if(!v.check)record(v.health,flags,Date.now());
    console.log(flags.length?'P9_ALERT':'P9_OK',JSON.stringify(result));
    if(flags.length)process.exitCode=2;
  }catch{console.error('P9_ALERT HEALTH_CHECK_FAILED');process.exitCode=1;}
}
