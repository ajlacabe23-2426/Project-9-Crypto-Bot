import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,realpathSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {replayRisk} from '../src/crypto-risk-v1.mjs';
import {SUPPORTED_PAIRS} from '../src/crypto-portfolio-v4.mjs';
import {compareSnapshot} from '../scripts/compare-crypto-risk-v1.mjs';

const date=i=>new Date(Date.UTC(2024,0,1+i)).toISOString().slice(0,10);
const candle=(i,open,high,low,close)=>({date:date(i),open,high,low,close,volumeBaseUnits:1e4});
function series(n=98,width=1){
  return Array.from({length:n},(_,i)=>i<90?candle(i,100,100+width,100-width,100):
    i===90?candle(i,100,110,99,110):candle(i,110,111,109,110));
}
const input=(b,count)=>Object.fromEntries(SUPPORTED_PAIRS.slice(0,count).map(p=>[p,structuredClone(b)]));
const opts=n=>({sourceKind:'SYNTHETIC',evaluationFrom:date(90),completedThrough:date(n-1)});
const run=(b,count=1,more={})=>replayRisk(input(b,count),{...opts(b.length),...more});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' != '+b);
const entries=r=>r.events.filter(e=>e.type==='ENTRY');

test('signal is pending until the next open and absent without a breakout',()=>{
  const b=series(91),r=run(b);
  assert.equal(r.state.pending.length,1);assert.equal(entries(r).length,0);
  b[90]=candle(90,100,101,99,100);
  assert.deepEqual(run(b).events,[]);
});
test('net stop cost includes fees and slippage, holding period stays bounded',()=>{
  const b=series(),r=run(b),x=entries(r)[0];
  near(x.plannedLoss,50);assert.equal(x.entryDate,date(91));
  assert.equal(r.trades[0].exitDate,date(95));assert.equal(r.trades[0].reason,'TIME');
  b[91].low=90;
  const z=run(b);near(z.trades[0].netProfit,-50);near(z.metrics.endingCapital,9950);
  assert.equal(z.trades[0].reason,'STOP');
  assert.ok(entries(run(b,1,{feeBps:50,slippageBps:50}))[0].outlay<x.outlay);
});
test('volatile assets get smaller positions, narrow ranges respect asset limit',()=>{
  const size=w=>entries(run(series(92,w)))[0].outlay;
  near(size(.1),1000);assert.ok(size(4)<size(1));
});
test('simultaneous entries share daily risk and gross capacity without order bias',()=>{
  for(const width of [.01,1,3]){
    const b=series(92,width);
    if(width===.01)b[90]=candle(90,100,100.1,99.99,100.1);
    const r=run(b,7),xs=entries(r);
    assert.equal(xs.length,7);
    assert.ok(xs.reduce((s,x)=>s+x.plannedLoss,0)<=100+1e-8);
    assert.ok(xs.reduce((s,x)=>s+x.outlay,0)<=3000+1e-8);
    if(width===.01){
      near(xs.reduce((s,x)=>s+x.outlay,0),3000);
      assert.equal(r.trades.length,7);
      near(r.state.cash,10000+r.trades.reduce((s,t)=>s+t.netProfit,0));
    }
    for(const x of xs)near(x.outlay,xs[0].outlay);
    const m=input(b,7);
    assert.deepEqual(replayRisk(Object.fromEntries(Object.entries(m).reverse()),opts(92)),r);
  }
});
test('open positions reserve risk before next batch',()=>{
  const m=input(series(93),4);
  for(const p of Object.keys(m).slice(1)){
    m[p][90]=candle(90,100,101,99,100);
    m[p][91]=candle(91,100,110,99,110);
  }
  const next=entries(replayRisk(m,opts(93))).slice(1);
  assert.equal(next.length,3);assert.ok(next[0].room<65);
  assert.ok(next.reduce((a,x)=>a+x.plannedLoss,0)<=next[0].room+1e-8);
});
test('trail is monotone and first active next day, never taken from the same high',()=>{
  const b=series(93);b[91]=candle(91,110,140,109,130);b[92]=candle(92,130,131,110,120);
  const r=run(b),t=r.trades[0];
  assert.equal(t.reason,'TRAIL');assert.equal(t.exitDate,date(92));
  assert.ok(t.exitPrice>t.initialStop&&t.exitPrice<130);
  assert.ok(t.netProfit>0);
});
test('gap through stop uses worse open and reports budget overrun',()=>{
  const b=series(93);b[92]=candle(92,85,112,80,109);
  const r=run(b),t=r.trades[0];
  assert.equal(t.reason,'GAP');near(t.exitPrice,85);assert.ok(t.overrun>0);
  assert.equal(r.daily.at(-1).dayLock,true);assert.equal(r.state.weekLock,false);
});
test('crash liquidates surviving asset, voids waiting entries and permanently latches',()=>{
  const m=input(series(103),3),[a,b,c]=Object.keys(m);
  m[a][92]=candle(92,1,2,.5,1);
  m[c][90]=candle(90,100,101,99,100);m[c][91]=candle(91,100,110,99,110);
  m[b][100]=candle(100,110,150,109,150);
  const r=replayRisk(m,opts(103));
  assert.equal(r.state.emergency,true);assert.equal(r.state.positions.length,0);
  assert.ok(r.trades.some(t=>t.reason==='EMERGENCY'&&t.pair===b));
  assert.ok(r.events.some(e=>e.type==='REJECT'&&e.pair===c));
  assert.equal(entries(r).length,2);assert.equal(r.state.weekLock,false);
});
test('weekly pause lasts through Sunday and clears at Monday UTC',()=>{
  const b=series(100);b[92]=candle(92,60,110,59,100);
  const r=run(b);
  assert.ok(r.daily.find(x=>x.date===date(97)).weekLock);
  assert.equal(r.daily.find(x=>x.date===date(98)).weekLock,false);
  assert.equal(r.state.emergency,false);
});
test('three losses impose three full subsequent sessions, independent of daily reset',()=>{
  const b=series(96);b[91].low=90;
  const r=run(b,3);
  assert.equal(r.trades.length,3);assert.equal(r.events.filter(e=>e.type==='COOLDOWN').length,1);
  assert.deepEqual(r.daily.map(d=>d.cooling),[false,true,true,true,true,false]);
  assert.equal(r.daily[2].dayLock,false);
});
test('stress low scenario exposes overshoot hidden by ideal stop pricing',()=>{
  const b=series(93);b[91].low=2;
  const base=run(b),stress=run(b,1,{stressLow:true});
  near(base.trades[0].netProfit,-50);assert.ok(stress.trades[0].overrun>500);
  assert.equal(stress.state.emergency,true);
});
test('stops do not use future bars and reruns are identical',()=>{
  const b=series(97),r=run(b,3);
  assert.deepEqual(r,run(b,3));
  for(let n=91;n<97;n++){
    const earlier=run(b.slice(0,n),3);
    assert.deepEqual(earlier.daily,r.daily.slice(0,n-90));
    assert.deepEqual(earlier.events,r.events.filter(e=>e.date<date(n)));
  }
});
test('unsafe data, hidden overrides and invalid calendars fail closed',()=>{
  for(const more of [{sourceKind:'LIVE'},{feeBps:Infinity},{slippageBps:-1},{trade:1},
    {executionAllowed:true},{startingCapital:NaN},{evaluationFrom:date(89)},{completedThrough:date(99)}])
    assert.throws(()=>run(series(),1,more));
  const b=series();b[91].high=NaN;assert.throws(()=>run(b));
  const m=input(series(),2);m['BTC/USD'].shift();assert.throws(()=>replayRisk(m,opts(98)));
});
test('seven-asset snapshot, split boundaries, hashes, no writer or live option',t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'risk-v1-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const b=series(),files={},write=(f,s)=>writeFileSync(join(root,f),s,{mode:0o600});
  const csv=b.map(x=>[Date.parse(x.date)/1000,x.open,x.high,x.low,x.close,10000,1].join(',')).join('\n')+'\n';
  for(const pair of SUPPORTED_PAIRS){
    const ticker=pair.replace('BTC','XBT').replace('/','');
    write(ticker+'_1440.csv',csv);
    files[ticker]={sha256:createHash('sha256').update(csv).digest('hex')};
  }
  const m={schema:'project9-public-daily-snapshot-v1',source:'KRAKEN_PUBLIC_OHLC',usagePermission:'OPERATOR_DECLARED',
    through:date(97),from:date(0),rows:98,files,productionGate:'NO_GO',brokerConnected:false,
    realOrdersCreated:0,researchOnly:true,executionAllowed:false};
  write('manifest.json',JSON.stringify(m));
  const args={snapshot:root,from:date(90),through:date(92),confirmPermitted:true};
  const r=compareSnapshot(args);assert.equal(r.cases[25].protected.open,7);
  assert.equal(r.cases[25].protected.closedTrades,0);
  assert.equal(r.cases[50].protected.closedTrades,0);
  assert.deepEqual(r,compareSnapshot(args));
  assert.throws(()=>compareSnapshot({...args,confirmPermitted:false}));
  const cli=['scripts/compare-crypto-risk-v1.mjs','--snapshot',root,'--from',date(90),'--confirm-permitted'];
  const p=spawnSync(process.execPath,cli,{encoding:'utf8'});
  assert.equal(p.status,0,p.stderr);assert.equal(JSON.parse(p.stdout).productionGate,'NO_GO');
  assert.equal(spawnSync(process.execPath,[...cli,'--live']).status,1);
  write('ADAUSD_1440.csv',csv+' ');assert.throws(()=>compareSnapshot(args),/hash/);
  chmodSync(join(root,'manifest.json'),0o644);assert.throws(()=>compareSnapshot(args),/Unsafe/);
});

test('appreciation over the gross cap blocks additions without corrupting the ledger',()=>{
  const m=input(series(93,.01),4),pairs=Object.keys(m);
  for(const p of pairs.slice(0,3)){
    m[p][90]=candle(90,100,100.1,99.99,100.1);
    m[p][91]=candle(91,110,112,110,112);
    m[p][92]=candle(92,120,120,120,120);
  }
  m[pairs[3]][90]=candle(90,100,101,99,100);
  m[pairs[3]][91]=candle(91,100,110,99,110);
  const r=replayRisk(m,opts(93));
  assert.equal(entries(r).length,3);
  assert.ok(r.events.some(e=>e.type==='REJECT'&&e.reason==='CAPACITY'));
  assert.equal(r.state.positions.length,3);
});
test('day-only gap triggers portfolio exit at the open and admits no waiting trade',()=>{
  const m=input(series(94),3),[a,b,c]=Object.keys(m);
  m[a][92]=candle(92,80,100,79,100);
  m[c][90]=candle(90,100,101,99,100);
  m[c][91]=candle(91,100,110,99,110);
  const r=replayRisk(m,opts(94));
  assert.deepEqual(r.events.find(e=>e.type==='BREACH').hits,['DAY']);
  assert.ok(r.trades.some(t=>t.pair===b&&t.reason==='DAY'&&t.exitPrice===110));
  assert.ok(r.events.some(e=>e.type==='REJECT'&&e.pair===c));
  assert.equal(r.daily.at(-1).dayLock,false);
});
test('multi-market crash discloses excess losses without resetting capital or resuming',()=>{
  const b=series(110);b[92]=candle(92,11,12,10,11);
  const r=run(b,7);
  assert.equal(r.trades.length,7);
  assert.ok(r.metrics.dailyMaxDrawdownPct>5);
  assert.ok(r.trades.every(x=>x.reason==='GAP'&&x.overrun>0));
  assert.ok(r.daily.slice(2).every(x=>x.emergency&&x.openCount===0));
  assert.equal(r.state.pending.length,0);assert.equal(r.realOrdersCreated,0);
});
