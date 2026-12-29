import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SUPPORTED_PAIRS} from '../src/crypto-portfolio-v4.mjs';
import {study,regimes,outcomes,drill,auditHalt} from '../scripts/crypto-study-v2.mjs';
import {projectTrial,classifyAge,issues,heartbeat,record} from '../scripts/crypto-health-v2.mjs';
import {render} from '../scripts/render-crypto-units-v2.mjs';
import {createMonitor} from '../src/crypto-dashboard-v1.mjs';
import {evaluate} from '../src/crypto-intraday-v1.mjs';

const start=Date.parse('2025-01-01')/1000;
const series=(n=365)=>Array.from({length:n},(_,i)=>{
  const close=100+i*.4;
  return {date:new Date((start+i*86400)*1000).toISOString().slice(0,10),open:close,high:close+.1,low:close-.1,close,volumeBaseUnits:4};
});
const all=a=>Object.fromEntries(SUPPORTED_PAIRS.map(p=>[p,a]));
test('research isolates the last 90 days, folds never see the future and comparisons include costs',()=>{
  const a=series(),s=study(all(a),'SYNTHETIC');
  assert.equal(s.holdout.days,90);
  assert.ok(s.folds.every(x=>x.days===90));assert.equal(s.folds.length,2);
  assert.ok(s.folds.at(-1).through<s.holdout.from);
  const [x,y]=s.full.cases;
  assert.ok(x.btc>y.btc&&x.cash===0&&x.risk.closed>0);
  a.at(-1).close=2;a.at(-1).low=1;
  const after=study(all(a),'SYNTHETIC');
  assert.deepEqual(s.folds,after.folds);
  assert.notEqual(s.holdout.cases[0].btc,after.holdout.cases[0].btc);
  assert.throws(()=>study(all(series(269))));
});
test('regime uses lagged BTC and shock observations stay descriptive',()=>{
  const b=series();b[30].close=77;b[31].close=999;b[31].low=50;
  const g=regimes(b,31,[{equity:9900}]);
  assert.equal(g.Bear.days,1);assert.equal(g.Bear.shockDays,1);
  assert.equal(outcomes([]).win,null);assert.equal(outcomes([{netProfit:3}]).factor,null);
  const m=outcomes([{netProfit:3},{netProfit:-2}]);assert.equal(m.win,50);assert.equal(m.factor,1.5);
});
test('independent halt audit rejects a false reset and missed peak breach',()=>{
  assert.ok(drill().every(x=>x.halted&&x.exits===7&&x.endingCash<9500));
  const r={startingCapital:10000,daily:[{equity:9400,emergency:false}],state:{emergency:false},events:[]};
  assert.throws(()=>auditHalt(r));
  r.daily.unshift({equity:9000,emergency:true,openCount:0,gross:0});
  r.daily[1].equity=10000;
  assert.throws(()=>auditHalt(r));
});
test('age allows scheduled lag, suppresses stale and future marks',()=>{
  const ms=start*1000;
  assert.equal(classifyAge(start,ms+899999),'CURRENT');
  assert.equal(classifyAge(start,ms+900000),'POLL_DUE');
  assert.deepEqual(projectTrial({end:start},ms+1200000).accounts,[]);
  assert.throws(()=>classifyAge(start,ms-1));
});
test('both paper arms reserve stop risk and retain decisions',()=>{
  const t=start+90*86400;
  const quarters=all(Array.from({length:100},(_,i)=>({time:t+i*900,open:140,high:140,low:140,close:140,volumeBaseUnits:2,count:4})));
  const reports=evaluate(all(series(90)),quarters);
  const end=t+90000;
  const s=projectTrial({start:t,end,reports,quarters},end*1000);
  assert.equal(s.accounts.length,2);
  for(const a of s.accounts){
    assert.equal(a.screens.length,7);assert.equal(a.open,7);
    assert.ok(a.reserved>0&&a.available<100&&a.available>=0);
    assert.ok(a.events.some(e=>e.type==='ENTRY'));
  }
});
test('off timer, failed job, stale data and emergency create local alerts',()=>{
  const flags=issues({status:'HEALTHY'},{status:'STALE',accounts:[{emergency:true}]},(u,k)=>k==='Result'?'failed':'inactive');
  for(const f of ['INTRADAY_TIMER_OFF','DAILY_JOB_FAILED','INTRADAY_STALE','EMERGENCY_HALT'])assert.ok(flags.includes(f));
  const r={status:'HEALTHY',health:{flags},trial:{accounts:[]},checkedAt:'2025-01-01'};
  const poll=createMonitor(()=>r);assert.equal(poll().messages.length,1);
  assert.equal(poll().messages.length,1);r.health.flags=[];
  assert.equal(poll().messages[0].kind,'RECOVERED');
});
test('monitor receipt survives restart, reports gaps and refuses corruption',t=>{
  const folder=realpathSync(mkdtempSync(join(tmpdir(),'p9-ops-')));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  record(folder,[],1000);record(folder,['INTRADAY_JOB_FAILED'],2000);
  record(folder,[],3000);assert.equal(heartbeat(folder,4000).history.length,3);
  assert.throws(()=>heartbeat(folder,500000));
  record(folder,[],500000);assert.equal(heartbeat(folder,500001).history[1].flags[0],'WATCHDOG_GAP');
  writeFileSync(join(folder,'health.json'),'{}');assert.throws(()=>record(folder,[],600000));
});
test('boot timers persist, execution is unprivileged with separate write paths',()=>{
  const p=['code','node','trial','daily','data','monitor'].map(x=>'/home/botadmin/'+x);
  for(const k of ['risk','health']){
    assert.match(render(k+'.timer',p),/Persistent=true/);
    const s=render(k+'.service',p);
    assert.match(s,/User=botadmin/);
    assert.ok(s.includes('ReadWritePaths='+(k==='risk'?p[2]:p[5])+'\n'));
    assert.doesNotMatch(s,/--seed-snapshot|--live/);
  }
  assert.throws(()=>render('risk.service',[...p.slice(0,-1),'/home/botadmin/../root']));
});
