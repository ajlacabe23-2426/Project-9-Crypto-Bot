import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {SUPPORTED_PAIRS as pairs} from '../src/crypto-portfolio-v4.mjs';
import {replayRisk,replayEntryStudy,replayIntervals,replayEarlyIntervals,
  replayOpportunityPair,POLICY} from '../src/crypto-risk-v1.mjs';
import {compareOpportunities,opportunityStudy} from '../src/crypto-opportunity-v1.mjs';
import {dailyDecisions,intervalDecisions} from '../src/crypto-entry-decisions-v1.mjs';
import {evaluate,safety,digest} from '../src/crypto-intraday-v1.mjs';
import {compact,intervalReview} from '../scripts/crypto-opportunity-audit-v1.mjs';

const panel=b=>Object.fromEntries(pairs.map(p=>[p,structuredClone(b)]));
const single=b=>({'BTC/USD':b});
const opts=(b,extra={})=>({evaluationFrom:b[90].date,completedThrough:b.at(-1).date,sourceKind:'SYNTHETIC',...extra});
const candle=x=>({open:x,close:x,low:x-1,high:x+1,volumeBaseUnits:100});
function sample(n=96){
  const b=Array.from({length:n},(_,i)=>({date:new Date(Date.UTC(2025,0,6+i)).toISOString().slice(0,10),
    ...candle(i>=90?105:100)}));
  b[75].high=110;
  return b;
}
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7);
test('10-day research retains the mean, strict inequality and prior highs only',()=>{
  const b=sample(91),run=()=>replayOpportunityPair(single(b),opts(b));
  b[90].high=140;
  const {control,early}=run();
  assert.equal(early.policy,POLICY);
  assert.deepEqual(control,replayRisk(single(b),opts(b)));
  assert.equal(control.state.pending.length,0);
  assert.equal(early.state.pending.length,1);
  assert.equal(early.trades.length,0);
  b[80].high=105;
  assert.equal(run().early.state.pending.length,0);
  b[80].high=101;
  b[79].high=105;
  assert.equal(run().early.state.pending.length,1);
  for(let i=41;i<70;i++)Object.assign(b[i],candle(130));
  assert.equal(run().early.state.pending.length,0);
  assert.equal(run().screens[0].checks.above50DayAverage,false);
  assert.throws(()=>replayEntryStudy(single(b),opts(b),'EARLY'));
  assert.throws(()=>replayRisk(single(b),opts(b,{rule:'EARLY'})));
  assert.throws(()=>replayOpportunityPair(single(b),opts(b,{trade:1})));
});
test('new setups move from pending to open to closed, net of modeled costs',()=>{
  const b=sample(),run=(n,extra)=>compareOpportunities(single(b.slice(0,n)),opts(b.slice(0,n),extra));
  const queued=run(91),open=run(92),flat=run(96);
  assert.equal(queued.earlierOnly.pending,1);
  assert.equal(open.earlierOnly.open,1);
  assert.equal(open.earlierOnly.closed,0);
  near(open.delta,open.marked);
  assert.equal(flat.earlierOnly.losses,1);
  assert.equal(flat.earlierOnly.trades[0].entryDate,b[91].date);
  assert.equal(flat.earlierOnly.trades[0].exitDate,b[95].date);
  assert.ok(flat.delta<0);
  near(flat.delta,flat.earlierOnly.net);
  assert.ok(run(96,{feeBps:80}).delta<flat.delta);
  near(run(96,{feeBps:0,slippageBps:0}).delta,0);
  Object.assign(b[95],candle(114));
  const win=run(96);
  assert.ok(win.earlierOnly.net>0);
  near(win.earlierOnly.withoutBest,0);
  near(win.deltaWithoutBestEarly,0);
  assert.deepEqual(run(92),open);
});
test('the original opportunity can be displaced, rejected or lost through adverse execution',()=>{
  const b=sample(98);
  Object.assign(b[91],candle(113));
  for(let i=92;i<b.length;i++)Object.assign(b[i],candle(115));
  const r=compareOpportunities(single(b),opts(b));
  assert.equal(r.displaced.closed,1);
  assert.equal(r.earlierOnly.closed,1);
  near(r.delta,r.earlierOnly.net+r.otherAdded.net-r.displaced.net+r.matched+r.marked);
  Object.assign(b[91],{open:1,close:1,high:1,low:1});
  const rejected=compareOpportunities(single(b),opts(b));
  assert.equal(rejected.early.rejected.INVALID_STOP,1);
  assert.equal(rejected.earlierOnly.rejected,1);
  assert.equal(rejected.earlierOnly.closed,0);
  const drop=sample();
  drop[91].low=1;
  const stress=compareOpportunities(panel(drop),opts(drop,{stressLow:true}));
  assert.equal(stress.early.overBudget,7);
  assert.equal(stress.early.haltDate,drop[91].date);
  assert.equal(stress.control.overBudget,0);
  assert.equal(stress.early.open+stress.early.pending,0);
});
test('original, early and forward-study settings stay separate in both interval replays',()=>{
  const b=sample(),seed=panel(b.slice(0,90)),start=Date.parse(b[90].date)/1000;
  const q=Array.from({length:100},(_,i)=>({time:start+900*i,...candle(105)}));
  const read=n=>{
    const quarters=panel(q.slice(0,n)),end=start+900*n;
    const state={seed,start,end,quarters,reports:evaluate(seed,quarters)},before=digest(state);
    const r=intervalReview(state,end*1000);
    assert.equal(digest(state),before);
    assert.deepEqual(intervalReview(state,end*1000+1200000).accounts,[]);
    assert.throws(()=>intervalReview(state,end*1000-1));
    return r.accounts;
  };
  for(const x of read(95)){
    assert.deepEqual(x.decisions,[]);
    assert.equal(x.early.pending,0);
  }
  for(const x of read(96)){
    assert.equal(x.decisions.length,7);
    assert.equal(x.control.pending,0);
    assert.equal(x.early.pending,7);
    assert.ok(x.decisions.every(d=>d.action==='HIGH20'&&d.passes10&&d.vsMean>0&&d.vsHigh<0));
  }
  Object.assign(q[45],candle(115));
  assert.ok(read(96).every(x=>x.decisions.every(d=>d.faded&&d.action==='HIGH20'&&d.passes10)));
  Object.assign(q[45],candle(105));
  q[45].high=115;
  assert.ok(read(96).every(x=>x.decisions.every(d=>!d.faded)));
  Object.assign(q[45],candle(105));
  const mixed=read(97);
  assert.equal(mixed[0].early.open,7);
  assert.equal(mixed[1].early.pending,7);
  const after=read(100);
  assert.ok(after.every(a=>a.early.open===7&&a.control.open===0));
  assert.deepEqual(after[0].decisions,mixed[0].decisions);
  const o={sourceKind:'SYNTHETIC'};
  assert.throws(()=>replayIntervals(seed,panel(q),15,{...o,rule:'EARLY'}));
  assert.throws(()=>replayEarlyIntervals(seed,panel(q),15,{...o,executionAllowed:true}));
});
test('recorded decisions distinguish holdings, locks, limits, pending and actual fills',()=>{
  const b=sample(),seed=panel(b.slice(0,90)),start=Date.parse(b[90].date)/1000;
  const q=Array.from({length:193},(_,i)=>({time:start+900*i,...candle(115)}));
  const run=n=>{
    const quarters=panel(q.slice(0,n));
    const r=replayIntervals(seed,quarters,15,{sourceKind:'SYNTHETIC'});
    return intervalDecisions(r,{seed,quarters,start})[0];
  };
  assert.equal(run(96).action,'QUEUED');
  assert.equal(run(97).action,'FILLED');
  assert.equal(run(192).action,'HELD');
  Object.assign(q[96],{open:1,high:1,low:1,close:1});
  assert.equal(run(97).action,'INVALID_STOP');
  const date=b[90].date;
  const r={completedThrough:date,daily:[{date}],trades:[],state:{pending:[],positions:[]},events:[
    {type:'SCREEN',pair:pairs[0],date,checks:{above50DayAverage:true,brokePrior20DayHigh:true}},
    {type:'REJECT',pair:pairs[0],date:b[91].date,reason:'CAPACITY'}]};
  const status=()=>intervalDecisions(r,{start})[0].action;
  assert.equal(status(),'CAPACITY');
  r.events[1].reason='LOCK';assert.equal(status(),'LOCK');
  r.events=[];r.daily[0].cooling=true;assert.equal(status(),'COOLDOWN');
  r.daily[0].emergency=true;assert.equal(status(),'HALTED');
});
test('daily evidence reconciles the queue and treats ties as failures',()=>{
  const b=sample(91),input=panel(b),p={through:b[90].date,positions:[],pending:[]};
  input[pairs[0]][75].high=105;
  assert.equal(dailyDecisions(input,p)[0].action,'HIGH20');
  input[pairs[0]][75].high=104;
  assert.throws(()=>dailyDecisions(input,p),/disagrees/);
  p.pending=[{pair:pairs[0],signalDate:p.through}];
  assert.equal(dailyDecisions(input,p)[0].action,'QUEUED');
  assert.ok(dailyDecisions(input,{...p,halted:true}).every(x=>x.action==='HALTED'));
});
test('fixed archive windows reset, reconcile and exclude future observations',()=>{
  const b=sample(722),input=panel(b);
  const run=()=>opportunityStudy(input,'SYNTHETIC');
  const a=run();
  for(const [k,v] of Object.entries(safety))assert.equal(a[k],v);
  assert.equal(a.automaticSelection,false);
  assert.equal(a.independentHoldout,false);
  assert.equal(a.annual.days,362);
  assert.equal(a.continuous.days,632);
  assert.equal(a.windows.length,7);
  assert.equal(a.windows[0].from,b[92].date);
  assert.equal(a.windows.at(-1).through,b.at(-1).date);
  assert.ok(a.windows.every(w=>w.days===90&&Object.keys(w.cases).length===5));
  assert.equal(digest(run()),digest(a));
  const text=compact({...a,studyDigest:digest(a)});
  assert.ok(text.includes('SYNTHETIC')&&text.includes('NO_GO')&&!/NaN|undefined/.test(text));
  Object.assign(input[pairs[0]].at(-1),candle(120));
  const changed=run();
  assert.deepEqual(a.windows.slice(0,-1),changed.windows.slice(0,-1));
  assert.equal(changed.windows.at(-1).cases.base.early.pending,1);
  delete input[pairs[0]];
  assert.throws(run);
});
test('command rejects missing permission, unrecognized flags and private path disclosure',()=>{
  for(const args of [[],['--live'],['--trade','1'],['--snapshot','/private-mock'],['--confirm-permitted','--snapshot','/private-mock']]){
    const p=spawnSync(process.execPath,['scripts/crypto-opportunity-audit-v1.mjs',...args],{encoding:'utf8'});
    assert.equal(p.status,1);
    assert.equal(p.stdout,'');
    assert.doesNotMatch(p.stderr,/private-mock|\.mjs/);
  }
});
