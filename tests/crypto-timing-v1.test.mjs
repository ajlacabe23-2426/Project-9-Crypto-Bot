import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {replayIntervals,replayEntryStudy,replayTimingStudy,POLICY} from '../src/crypto-risk-v1.mjs';
import {SUPPORTED_PAIRS as pairs} from '../src/crypto-portfolio-v4.mjs';
import {digest,safety} from '../src/crypto-intraday-v1.mjs';
import {timingScore,timingStudy,trialWindow,reviewTiming} from '../src/crypto-timing-study-v1.mjs';
import {archiveWindows,compact} from '../scripts/crypto-timing-review-v1.mjs';

const start=Date.parse('2026-12-28')/1000,day=86400;
const iso=t=>new Date(t*1000).toISOString().slice(0,10);
const bar=p=>({open:p,low:p-.1,high:p+.1,close:p,volumeBaseUnits:10});
const history=()=>Array.from({length:90},(_,i)=>({...bar(i<80?95:100),high:i<80?96:101,
  low:i<80?94:99,date:iso(start+(i-90)*day)}));
const tape=(n,minutes=15)=>Array.from({length:n},(_,i)=>({...bar(i<2?100:101.4),time:start+i*minutes*60}));
function crossed(n,minutes=15){
  const a=tape(n,minutes);
  a[0].high=103;
  return a;
}
const one=b=>({'BTC/USD':b});
const panel=b=>Object.fromEntries(pairs.map(p=>[p,structuredClone(b)]));
const opts={sourceKind:'SYNTHETIC'};
const run=(a,arm='GUARDED',minutes=15,extra={})=>
  replayTimingStudy(one(history()),one(a),minutes,{...opts,...extra},arm);
const events=(r,type)=>r.events.filter(e=>e.type===type);
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-7);
test('a price high can trigger while its close fails, with a complete collector interval before entry',()=>{
  const a=crossed(4);
  const first=run(a.slice(0,1)),order=first.state.pending[0];
  assert.equal(order.observedAt,start+900);
  assert.equal(order.due,start+1800);
  assert.equal(order.level,101);
  assert.equal(first.current.date,iso(start));
  assert.equal(first.completedThrough,null);
  assert.equal(run(a.slice(0,2)).state.positions.length,0);
  const r=run(a);
  assert.equal(events(r,'ENTRY')[0].intervalStart,start+1800);
  assert.equal(r.state.positions[0].open,101.4);
  assert.ok(events(r,'ENTRY')[0].plannedLoss<=50);
  assert.equal(events(run(a,'DAILY'),'SIGNAL').length,0);
  assert.equal(events(run(a,'H4'),'SIGNAL').length,0);
  a[0].high=101;
  assert.equal(run(a.slice(0,1)).state.pending.length,0);
});
test('no later high, end price or future bar leaks into a prior signal or fill',()=>{
  const a=crossed(96);
  const saved=run(a.slice(0,3));
  Object.assign(a[95],bar(750));
  const later=run(a);
  assert.deepEqual(later.events.filter(e=>e.intervalStart<start+2700),saved.events);
  a[0].close=102.5;
  a[1].high=700;
  a[2].close=200;a[2].high=202;
  const changed=run(a);
  assert.deepEqual(events(changed,'ENTRY'),events(saved,'ENTRY'));
  assert.deepEqual(events(changed,'SIGNAL'),events(saved,'SIGNAL'));
  assert.equal(changed.trades[0].reason,'GAP');
  assert.equal(changed.trades[0].initialStop,saved.state.positions[0].initialStop);
});
test('faded and overextended prices are rejected once, with strict admission and no retrospective fills',()=>{
  for(const [open,reason] of [[101,'FADED'],[109,'EXTENDED']]){
    const q=crossed(96);
    Object.assign(q[2],bar(open));
    const r=run(q);
    assert.equal(events(r,'REJECT')[0].reason,reason);
    assert.equal(events(r,'SIGNAL').length,1);
    assert.equal(events(r,'ENTRY').length,0);
  }
  const q=crossed(4);
  q[2].volumeBaseUnits=0;
  assert.throws(()=>run(q),/opening print/);
});
test('H4 and delayed daily comparators use exact UTC boundaries on native 15m and hourly bars',()=>{
  for(const m of [15,60]){
    const perDay=1440/m,n=240/m,q=crossed(perDay+2,m);
    assert.equal(events(run(q.slice(0,n-1),'H4',m),'SIGNAL').length,0);
    for(const [arm,k] of [['H4',n+1],['DAILY',perDay],['LAG',perDay+1],['TOUCH',2]]){
      const r=run(q,arm,m);
      assert.equal(events(r,'ENTRY')[0].intervalStart,start+k*m*60);
      assert.equal(r.minutes,m);
      assert.equal(r.policy,POLICY);
    }
  }
});
test('slope and BTC checks are separable and never use the same day to confirm',()=>{
  const base=panel(history()),q=panel(crossed(4));
  const entered=arm=>events(replayTimingStudy(base,q,15,opts,arm),'ENTRY').map(e=>e.pair);
  Object.assign(base['BTC/USD'][89],bar(80));
  assert.ok(entered('TREND_TOUCH').includes('ETH/USD'));
  assert.deepEqual(entered('BTC_TOUCH'),[]);
  assert.deepEqual(entered('GUARDED'),[]);
  base['BTC/USD']=history();
  base['ETH/USD']=history().map(x=>({...x,...bar(100),high:101,low:99}));
  assert.ok(entered('BTC_TOUCH').includes('ETH/USD'));
  assert.ok(!entered('TREND_TOUCH').includes('ETH/USD'));
  assert.ok(!entered('GUARDED').includes('ETH/USD'));
});
test('joint sizing, stressed exits, pending cancellation and emergency latching',()=>{
  const q=panel(crossed(9));
  q['XRP/USD'][0].high=100.2;
  for(const p of pairs)Object.assign(q[p][3],bar(1));
  const r=replayTimingStudy(panel(history()),q,15,opts,'GUARDED');
  const entries=events(r,'ENTRY');
  assert.equal(entries.length,6);
  assert.ok(entries.every(x=>x.plannedLoss<=50&&x.outlay<=1000));
  assert.ok(entries.reduce((s,x)=>s+x.outlay,0)<=3000+1e-8);
  assert.ok(entries.reduce((s,x)=>s+x.plannedLoss,0)<=100+1e-8);
  assert.equal(events(r,'REJECT')[0].reason,'LOCK');
  assert.equal(r.state.pending.length,0);
  assert.equal(r.state.positions.length,0);
  assert.equal(timingScore(r).halted,true);
  assert.equal(timingScore(r).overruns,6);
  const a=crossed(4);a[2].low=30;
  assert.ok(timingScore(run(a)).net>timingScore(run(a,'GUARDED',15,{stressLow:true})).net);
});
test('seven arms align with the original 15m replay, fees and marked P/L reconcile, sparse data never clears review',()=>{
  const b=panel(history()),q=panel(crossed(110)),before=digest({b,q});
  const s=timingStudy(b,q,15,'SYNTHETIC'),r=replayIntervals(b,q,15,opts);
  assert.equal(s.inputSha256,r.inputSha256);
  assert.equal(s.completeDays,1);
  assert.equal(Object.keys(s.cases).length,5);
  assert.equal(Object.keys(s.cases.base).length,7);
  near(s.cases.base.DAILY.net,r.current.equity-10000);
  for(const [k,v] of Object.entries(safety))assert.equal(s[k],v);
  assert.equal(s.automaticSelection,false);
  assert.ok(s.failures.includes('SPARSE'));
  assert.ok(s.cases.fee80.GUARDED.marked<s.cases.base.GUARDED.marked);
  for(const row of Object.values(s.cases))for(const v of Object.values(row))near(v.net,v.closedNet+v.marked);
  assert.deepEqual(timingStudy(b,q,15,'SYNTHETIC'),s);
  assert.equal(before,digest({b,q}));
  assert.doesNotMatch(compact({...s,windows:[s],mode:'TEST'}),/NaN|undefined/);
  const bad=structuredClone(s.cases);
  bad.double.GUARDED.halted=true;
  bad.low.GUARDED.overruns=1;
  bad.fee40.GUARDED.drawdown=50;
  assert.ok(['HALT','OVERRUN','DRAWDOWN','CONCENTRATION'].every(x=>reviewTiming(bad).includes(x)));
});
test('rolling evidence starts after pilot, covers partial days and freezes at 90 days',()=>{
  const seed=panel(history()),full=tape(94*96);
  const slice=n=>trialWindow({seed,start,end:start+n*900,quarters:panel(full.slice(0,n))});
  assert.equal(slice(288).forward,false);
  const day1=slice(289);
  assert.equal(day1.forward,true);
  assert.equal(day1.bars['BTC/USD'].length,1);
  assert.equal(day1.seed['BTC/USD'].at(-1).date,'2026-12-30');
  assert.equal(day1.bars['BTC/USD'][0].time,start+3*day);
  const a=slice(93*96);
  assert.equal(a.bars['BTC/USD'].length,90*96);
  assert.equal(digest(a),digest(slice(94*96)));
});
test('archive pairing checks coverage, daily extremes, counts, resolution and reset boundaries',()=>{
  const cut=Date.parse('2026-10-01')/1000;
  const build=(n,step)=>panel(Array.from({length:n},(_,i)=>[cut-(n-i)*step,100,101,99,100,1,step/3600]));
  const raw={daily:build(270,day),bars:build(180*24,3600),minutes:60};
  const [a,b]=archiveWindows(raw);
  assert.equal(a.bars['BTC/USD'].at(-1).time+3600,b.bars['BTC/USD'][0].time);
  assert.equal(a.seed['BTC/USD'].length,90);
  assert.equal(b.seed['BTC/USD'].at(-1).date,iso(a.bars['BTC/USD'].at(-1).time));
  assert.throws(()=>archiveWindows({...raw,minutes:15}));
  raw.bars['BTC/USD'][0][6]++;
  assert.throws(()=>archiveWindows(raw));
  raw.bars['BTC/USD'][0][6]--;
  raw.bars['ADA/USD'][45][2]++;
  assert.throws(()=>archiveWindows(raw));
});
test('operational and offline commands reject overrides, missing data, unapproved sources and live flags',()=>{
  const s=one(history()),q=one(crossed(4));
  assert.throws(()=>replayIntervals(s,q,15,{...opts,arm:'GUARDED'}));
  assert.throws(()=>replayEntryStudy({},opts,'GUARDED'));
  assert.throws(()=>replayTimingStudy(s,q,15,opts,'LIVE'));
  assert.throws(()=>replayTimingStudy(s,q,15,{...opts,policy:{}},'TOUCH'));
  assert.throws(()=>replayTimingStudy(s,q,15,{...opts,sourceKind:'LIVE'},'TOUCH'));
  assert.throws(()=>timingStudy(s,q,15,'SYNTHETIC'));
  for(const args of [['--live'],['--trial','/fake-private'],['--archive-stdin','--confirm-permitted'],
    ['--trial','/fake-private','--archive-stdin','--confirm-permitted'],['--confirm-permitted','--trial','/fake-private']]){
    const r=spawnSync(process.execPath,['scripts/crypto-timing-review-v1.mjs',...args],{encoding:'utf8',input:'{}'});
    assert.equal(r.status,1);
    assert.equal(r.stdout,'');
    assert.doesNotMatch(r.stderr,/fake-private|\.mjs/);
  }
});
