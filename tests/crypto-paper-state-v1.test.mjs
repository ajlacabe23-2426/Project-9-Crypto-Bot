import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync,chmodSync,lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {advancePaperCheckpoint} from '../src/crypto-paper-state-v1.mjs';
import {replayPaperPortfolioV1,backtestPortfolioV4,MODELS} from '../src/crypto-portfolio-v4.mjs';

const bars=Array.from({length:115},(_,i)=>{
  const c=i<90?100:100+i-89;
  return {date:new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10),open:c,high:c,low:c,close:c,volumeBaseUnits:1e5};
});
const args=(i,model='BREAKOUT',series=bars)=>({input:{'BTC/USD':series.slice(0,i+1),'ETH/USD':series.slice(0,i+1)},
  options:{sourceKind:'SYNTHETIC',model,evaluationFrom:bars[90].date,evaluationThrough:bars[i].date,completedThrough:bars[i].date}});
const withDir=fn=>{const d=mkdtempSync(join(tmpdir(),'p9-paper-'));try{fn(d);}finally{rmSync(d,{recursive:true,force:true});}};
const advance=(d,i,model='BREAKOUT',series=bars)=>advancePaperCheckpoint({directory:d,...args(i,model,series)});
const read=d=>readFileSync(join(d,'paper.json'),'utf8');
test('signal becomes durable pending intent; next close replay recognizes next-open hypothetical fills',()=>withDir(d=>{
  const a=advance(d,90);assert.equal(a.status,'INITIALIZED');assert.equal(a.report.paperState.pending.length,2);
  assert.equal(a.report.paperState.positions.length,0);assert.equal(a.report.paperState.cash,10000);
  const b=advance(d,91);assert.equal(b.status,'ADVANCED');assert.equal(b.report.paperState.positions.length,2);
  assert.equal(b.report.events.filter(e=>e.type==='ENTRY').length,2);assert.equal(b.report.trades.length,0);
  const c=advance(d,95);assert.equal(c.report.trades.length,2);assert.equal(c.report.paperState.positions.length,0);
  assert.equal(c.report.paperState.pending.length,2);assert.ok(Math.abs(c.report.controls.reconciliationError)<1e-7);
  assert.equal(c.report.productionGate,'NO_GO');
}));
test('duplicate completed session is no-op; byte-identical checkpoint and no duplicate fills',()=>withDir(d=>{
  advance(d,91);const first=read(d);assert.equal(advance(d,91).status,'ALREADY_APPLIED');
  assert.equal(read(d),first);assert.equal(lstatSync(join(d,'paper.json')).mode&0o777,0o600);
}));
test('incremental restart and batch replay produce exactly equal checkpoint',()=>withDir(d=>withDir(e=>{
  for(let i=90;i<=105;i++)advance(d,i);
  advance(e,105);assert.equal(read(d),read(e));
})));
test('revised historical prefix and frozen model changes refuse without touching checkpoint',()=>withDir(d=>{
  advance(d,92);const first=read(d);
  const revised=bars.map((b,i)=>i===10?{...b,volumeBaseUnits:2}:b);
  assert.throws(()=>advance(d,93,'BREAKOUT',revised),/prefix changed/);
  assert.throws(()=>advance(d,93,'MOMENTUM'),/configuration changed/);
  assert.throws(()=>advance(d,91),/Stale/);assert.equal(read(d),first);
}));
test('tampered checkpoint fails closed, no silent rebuild',()=>withDir(d=>{
  advance(d,91);const raw=JSON.parse(read(d));raw.report.paperState.cash+=100;
  writeFileSync(join(d,'paper.json'),JSON.stringify(raw));const first=read(d);
  assert.throws(()=>advance(d,92),/prefix changed/);assert.equal(read(d),first);
}));
test('orphan lock and nonprivate directory refuse',()=>withDir(d=>{
  mkdirSync(join(d,'.lock'));assert.throws(()=>advance(d,90),/locked/);
  rmSync(join(d,'.lock'),{recursive:true});chmodSync(d,0o755);assert.throws(()=>advance(d,90),/private/);
}));
test('future extension does not alter completed history for all models; finite V4 tail still censored',()=>{
  for(const model of MODELS){
    const a=args(92,model),b=args(110,model);
    const p=replayPaperPortfolioV1(a.input,a.options),q=replayPaperPortfolioV1(b.input,b.options);
    assert.deepEqual(p.events,q.events.filter(e=>e.date<=bars[92].date));
    assert.deepEqual(p.daily,q.daily.filter(e=>e.date<=bars[92].date));
    const finite=backtestPortfolioV4(a.input,a.options);assert.equal(finite.daily.at(-1).positionCount,0);
  }
});
test('paper halt latches after adverse open and survives checkpoint advance',()=>withDir(d=>{
  const crash=bars.map((b,i)=>i>=92?{...b,open:40,high:40,low:40,close:40}:b);
  advance(d,91,'BREAKOUT',crash);const a=advance(d,92,'BREAKOUT',crash);assert.ok(a.report.controls.halted);
  const b=advance(d,105,'BREAKOUT',crash);assert.ok(b.report.controls.halted);
  assert.equal(b.report.events.filter(e=>e.type==='ENTRY').length,2);assert.equal(b.report.trades.length,2);
}));
test('separate CLI processes persist, reject stale input and refuse live flag',()=>withDir(d=>withDir(state=>{
  for(const filename of ['XBTUSD_1440.csv','ETHUSD_1440.csv'])writeFileSync(join(d,filename),bars.map(b=>[Date.parse(b.date)/1000,b.open,b.high,b.low,b.close,b.volumeBaseUnits,1].join(',')).join('\n'));
  const invoke=(i,extra=[])=>spawnSync(process.execPath,['scripts/advance-crypto-paper-v1.mjs','--archive-dir',d,'--state-dir',state,'--pairs','BTC/USD,ETH/USD','--from',bars[0].date,'--evaluation-from',bars[90].date,'--through',bars[i].date,'--completed-through',bars[i].date,'--model','BREAKOUT','--confirm-permitted',...extra],{encoding:'utf8'});
  const a=invoke(90),b=invoke(91),c=invoke(91);assert.equal(a.status,0,a.stderr);assert.equal(b.status,0,b.stderr);assert.equal(c.status,0,c.stderr);
  assert.equal(JSON.parse(a.stdout).pending,2);assert.equal(JSON.parse(b.stdout).simulatedEntries,2);assert.equal(JSON.parse(c.stdout).status,'ALREADY_APPLIED');
  const first=read(state);assert.notEqual(invoke(90).status,0);assert.notEqual(invoke(92,['--live']).status,0);assert.equal(read(state),first);
})));
