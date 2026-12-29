import test from 'node:test';
import assert from 'node:assert/strict';
import {SUPPORTED_PAIRS as pairs} from '../src/crypto-portfolio-v4.mjs';
import {replayRisk,replayEntryStudy} from '../src/crypto-risk-v1.mjs';
import {historical,attribution,prospective,audit,review} from '../scripts/crypto-entry-audit-v1.mjs';
const day=86400;
const iso=t=>new Date(t*1000).toISOString().slice(0,10);
const rows=(n,base=Date.parse('2025-01-01')/1000)=>Array.from({length:n},(_,i)=>{
  const price=100+i*.2;
  return {date:iso(base+i*day),open:price,close:price,low:price-.1,high:price+.1,volumeBaseUnits:20};
});
const all=x=>Object.fromEntries(pairs.map(p=>[p,structuredClone(x)]));
const opts=a=>({evaluationFrom:a[90].date,completedThrough:a.at(-1).date,sourceKind:'SYNTHETIC'});
const run=(a,rule)=>replayEntryStudy(all(a),opts(a),rule);
test('control is the same engine and paper options cannot select a study',()=>{
  const a=rows(120),{entryStudy,...r}=run(a,'CONTROL');
  assert.deepEqual(r,replayRisk(all(a),opts(a)));
  assert.equal(entryStudy,'CONTROL');
  assert.throws(()=>replayRisk(all(a),{...opts(a),rule:'TREND'}));
  assert.throws(()=>run(a,'anything'));
  assert.throws(()=>audit({snapshot:'missing'}));
  assert.throws(()=>audit({snapshot:'x',trial:'y',confirmPermitted:true}));
});
test('the trend check compares exactly 50 closes to the 50 ending ten days earlier',()=>{
  const a=rows(92);
  assert.equal(run(a,'TREND').state.positions.length,7);
  for(let i=31;i<=40;i++)Object.assign(a[i],{high:500,close:500});
  // Keep the current 50 unchanged. The old average is now higher.
  assert.equal(run(a,'CONTROL').state.positions.length,7);
  const r=run(a,'TREND');
  assert.equal(r.state.positions.length,0);
  assert.equal(r.events.filter(x=>x.type==='FILTERED'&&x.date===a[90].date).length,7);
});
test('volume needs strictly above prior mean and can only enter next open',()=>{
  const a=rows(92);
  assert.equal(run(a,'VOLUME').state.positions.length,0);
  a[90].volumeBaseUnits=21;
  const r=run(a,'VOLUME');
  assert.ok(r.state.positions.every(t=>t.entryDate===a[91].date&&t.signalDate===a[90].date));
  assert.equal(r.state.positions.length,7);
  for(let i=70;i<90;i++)a[i].volumeBaseUnits=0;
  assert.equal(run(a,'VOLUME').state.positions.length,0);
});
test('trades reconcile to modeled fees and slippage with open marks and cost reversals',()=>{
  const a=rows(101),r=run(a,'CONTROL'),x=attribution(r);
  assert.ok(x.fees>0&&x.slippage>0&&x.gross>0&&x.flipped===7&&x.losses===7);
  assert.ok(Math.abs(x.gross-x.fees-x.slippage-x.net)<1e-8);
  assert.ok(r.state.positions.length>0&&x.marked!==0);
  assert.ok(Math.abs(x.net+x.marked-r.metrics.endingCapital+10000)<1e-8);
  r.trades[0].netProfit+=.01;
  assert.throws(()=>attribution(r),/mismatch/);
});
test('independent test windows, no future influence or mutable input',()=>{
  const x=all(rows(272)),before=structuredClone(x);
  const a=historical(x,'SYNTHETIC');
  assert.deepEqual(x,before);
  assert.deepEqual(a,historical(x,'SYNTHETIC'));
  assert.equal(a.windows.length,2);
  assert.ok(a.windows[0].through<a.windows[1].from);
  assert.equal(a.full.rows.length,15);
  assert.equal(a.full.rows[0].ret,100*(replayRisk(x,opts(x[pairs[0]])).metrics.endingCapital/10000-1));
  assert.ok(a.full.rows[0].ret>a.full.rows[2].ret);
  assert.equal(a.productionGate,'NO_GO');
  for(const a of Object.values(x))Object.assign(a.at(-1),{close:5,low:4,volumeBaseUnits:100});
  const b=historical(x,'SYNTHETIC');
  assert.deepEqual(a.windows[0],b.windows[0]);
  assert.notDeepEqual(a.windows[1],b.windows[1]);
  delete x['BTC/USD'];
  assert.throws(()=>historical(x,'SYNTHETIC'));
});
function checkpoint(n){
  const start=Date.parse('2026-12-28')/1000;
  const q=Array.from({length:n},(_,i)=>({time:start+i*900,open:125,high:126,low:124,close:125,volumeBaseUnits:2}));
  return {start,end:start+n*900,seed:all(rows(90,start-90*day)),quarters:all(q)};
}
test('forward replay ignores partial days, waits for its own first close and rejects clock errors',()=>{
  const w=checkpoint(287);
  assert.equal(prospective(w,w.end).status,'WAITING_FOR_FIRST_DAY');
  const a=checkpoint(289),s=prospective(a,a.end);
  assert.equal(s.through,'2026-12-30');
  assert.equal(s.days,1);
  assert.ok(s.trial.rows.every(r=>r.closed===0&&r.open===0));
  a.quarters['BTC/USD'].at(-1).close=2;
  assert.deepEqual(prospective(a,a.end),s);
  assert.throws(()=>prospective(a,a.end-1));
  a.quarters['BTC/USD'][77].time+=900;
  assert.throws(()=>prospective(a,a.end));
});
test('forward period is frozen at 90 UTC days with no automatic promotion',()=>{
  const a=checkpoint(93*96),r=prospective(a,a.end);
  assert.equal(r.through,'2027-03-29');
  assert.equal(r.status,'REVIEW_ONLY');
  assert.ok(r.review.every(x=>x.failures.includes('SPARSE')));
  assert.equal(r.executionAllowed,false);
  a.quarters['ADA/USD'].at(-1).high=999;
  assert.deepEqual(prospective(a,a.end),r);
});
test('the final evidence screen never promotes a strategy and includes all stress cases',()=>{
  const rows=['CONTROL','TREND','VOLUME'].flatMap(rule=>['base','fee40','fee80','double','low'].map(
    scenario=>({rule,scenario,closed:30,ret:rule==='CONTROL'?1:2,dd:3,halted:false})));
  assert.ok(review(rows).every(x=>x.status==='PAPER_RESEARCH_ONLY'));
  rows.find(x=>x.rule==='TREND'&&x.scenario==='double').halted=true;
  Object.assign(rows.find(x=>x.rule==='VOLUME'&&x.scenario==='fee80'),{closed:29,ret:1,dd:4});
  rows.find(x=>x.rule==='VOLUME'&&x.scenario==='low').ret=0;
  assert.deepEqual(review(rows).map(x=>x.failures),[['HALT'],['SPARSE','RETURN','DRAWDOWN','ADVERSE']]);
});
