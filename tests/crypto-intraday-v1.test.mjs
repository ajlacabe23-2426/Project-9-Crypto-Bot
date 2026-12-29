import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,chmodSync,symlinkSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {SUPPORTED_PAIRS as pairs} from '../src/crypto-portfolio-v4.mjs';
import {replayIntervals} from '../src/crypto-risk-v1.mjs';
import {collect,parseQuarters,safety,digest,evaluate} from '../src/crypto-intraday-v1.mjs';
import {watch} from '../scripts/watch-crypto-intraday-v1.mjs';

const start=Date.parse('2026-01-01')/1000;
const iso=t=>new Date(t*1000).toISOString().slice(0,10);
const opts={sourceKind:'SYNTHETIC'};
const seed=Array.from({length:90},(_,i)=>({date:iso(start-(90-i)*86400),
  open:100,high:101,low:99,close:100,volumeBaseUnits:10}));
const one=a=>({'BTC/USD':a});
const all=a=>Object.fromEntries(pairs.map(p=>[p,structuredClone(a)]));
const q=(n,price=110)=>Array.from({length:n},(_,i)=>({time:start+900*i,open:price,
  high:price,low:price,close:price,volumeBaseUnits:2,count:1}));
const play=(a,m=15,opt={})=>replayIntervals(one(seed),one(a),m,{...opts,...opt});
const codes={'BTC/USD':'XXBTZUSD','ETH/USD':'XETHZUSD','XRP/USD':'XXRPZUSD',
  'LTC/USD':'XLTCZUSD','LINK/USD':'LINKUSD','ADA/USD':'ADAUSD','SOL/USD':'SOLUSD'};
function response(pair,n){
  const rows=q(n).map(b=>[b.time,'110','110','110','110','110','2',1]);
  rows.push([start+900*n,'9999','9999','9999','9999','9999','1',1]);
  return {error:[],result:{last:start+(n-1)*900,[codes[pair]]:rows}};
}
const noWait=async()=>{};
test('Kraken OHLC result keys match all seven markets including XLTCZUSD',()=>{
  assert.deepEqual(Object.keys(codes).sort(),[...pairs].sort());
  for(const pair of pairs)assert.deepEqual(parseQuarters(response(pair,4),pair,start+3600),q(4));
  const bad=response('LTC/USD',4);
  bad.result.LTCUSD=bad.result.XLTCZUSD;
  delete bad.result.XLTCZUSD;
  assert.throws(()=>parseQuarters(bad,'LTC/USD',start+3600),/refused market/);
});
test('uncommitted prices never enter the tape, stale cursor, duplicate and malformed rows fail',()=>{
  const a=response('BTC/USD',4);
  assert.deepEqual(parseQuarters(a,'BTC/USD',start+3600),q(4));
  for(const change of [r=>r.error.push('error'),r=>r.result.last--,
    r=>r.result.XXBTZUSD[1][0]++,r=>r.result.XXBTZUSD[2][3]='120',
    r=>r.result.XXBTZUSD[3][4]='Infinity',r=>r.result.XXBTZUSD.pop()]){
    const b=structuredClone(a);change(b);
    assert.throws(()=>parseQuarters(b,'BTC/USD',start+3600));
  }
  assert.throws(()=>parseQuarters(a,'ETH/USD',start+3600));
});
test('hourly calculation uses complete hours only and never signals on a partial day',()=>{
  for(const n of [4,7,93,95]){
    const z=play(q(n),60);
    assert.equal(z.daily.length,0);assert.equal(z.events.length,0);
    assert.equal(z.completedThrough,null);assert.equal(z.metrics,null);
    assert.equal(Date.parse(z.throughExclusive)/1000,start+3600*Math.floor(n/4));
  }
  assert.deepEqual(play(q(99),60),play(q(96),60));
  assert.equal(play(q(96)).state.pending.length,1);
  assert.equal(play(q(97)).state.positions.length,1);
  assert.equal(play(q(99),60).state.positions.length,0);
  assert.equal(play(q(100),60).state.positions.length,1);
});
test('quarterly trail only affects later bars, hour cannot see that path',()=>{
  const a=q(100);
  a[96].high=130;a[96].close=130;
  a[97].open=130;a[97].high=130;
  const x=play(a),y=play(a,60);
  assert.equal(x.trades[0].reason,'TRAIL');
  assert.equal(x.trades[0].intervalStart,a[97].time);
  assert.ok(x.trades[0].netProfit>0);
  assert.equal(y.trades.length,0);
  assert.deepEqual(x.events.filter(e=>e.intervalStart<a[97].time),play(a.slice(0,97)).events);
});
test('time exit remains the fifth daily close, never the fifth sample',()=>{
  for(const m of [15,60]){
    assert.equal(play(q(575),m).trades.length,0);
    const x=play(q(576),m);
    assert.equal(x.trades[0].reason,'TIME');assert.equal(x.trades[0].exitDate,'2026-01-06');
    assert.equal(x.daily.length,6);
  }
});
test('a correlated quarter-hour gap liquidates, records overruns and latches',()=>{
  const a=q(108);Object.assign(a[97],{open:1,low:1,close:1,high:1});
  const r=evaluate(all(seed),all(a));
  assert.equal(r[15].normal.state.emergency,true);
  assert.ok(r[15].normal.trades.every(x=>x.reason==='GAP'&&x.overrun>0));
  assert.equal(r[60].stress.state.emergency,true);
  for(const arm of Object.values(r))for(const paper of Object.values(arm)){
    assert.equal(paper.realOrdersCreated,0);assert.equal(paper.productionGate,'NO_GO');
    assert.equal(paper.executionAllowed,false);
  }
});
test('future prices cannot affect preceding checkpoints or events',()=>{
  const a=q(390),b=structuredClone(a);
  b[300].low=1;b[300].close=1;
  for(const m of [15,60]){
    const x=play(a,m),y=play(b,m);
    assert.deepEqual(x.daily.slice(0,3),y.daily.slice(0,3));
    assert.deepEqual(x.events.filter(e=>e.intervalStart<a[300].time),y.events.filter(e=>e.intervalStart<a[300].time));
  }
});
test('clock, universe, OHLC and cadence errors are refused',()=>{
  const a=q(5);a[2].time+=1;
  assert.throws(()=>play(a));assert.throws(()=>play(q(5),30));
  assert.throws(()=>play(q(5),15,{live:true}));
  assert.throws(()=>evaluate(one(seed),one(q(5))));
  assert.throws(()=>play(q(5,-1)));
});
test('overlap revisions, skipped feed and provider refusal abort the batch',async()=>{
  const old=all(q(4));
  for(const mode of ['revise','skip','error']){
    const get=async p=>{
      const a=response(p,6);
      if(p==='BTC/USD'){
        if(mode==='revise')a.result.XXBTZUSD[2][2]='121';
        if(mode==='skip')a.result.XXBTZUSD.splice(0,4);
        if(mode==='error')a.error.push('test');
      }
      return a;
    };
    await assert.rejects(collect(start,start+5400,old,get,noWait));
    assert.deepEqual(old,all(q(4)));
  }
});
function fixture(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'p9-intraday-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const directory=join(root,'trial'),seedSnapshot=join(root,'daily'),files={};
  for(const p of [directory,seedSnapshot])mkdirSync(p,{mode:0o700});
  const csv=seed.map(x=>[Date.parse(x.date)/1000,100,101,99,100,10,1].join(',')).join('\n')+'\n';
  for(const pair of pairs){
    const ticker=pair.replace('BTC','XBT').replace('/','');
    writeFileSync(join(seedSnapshot,ticker+'_1440.csv'),csv,{mode:0o600});
    files[ticker]={sha256:createHash('sha256').update(csv).digest('hex')};
  }
  writeFileSync(join(seedSnapshot,'manifest.json'),JSON.stringify({...safety,files,
    schema:'project9-public-daily-snapshot-v1',source:'KRAKEN_PUBLIC_OHLC',usagePermission:'OPERATOR_DECLARED',
    from:seed[0].date,through:seed.at(-1).date,rows:90}),{mode:0o600});
  const settings={directory,confirmPermitted:true};
  const deps=n=>({clock:()=>1000*(start+n*900+100),pause:noWait,fetchPair:async p=>response(p,n)});
  const file=join(directory,'intraday.json');
  return {directory,seedSnapshot,settings,init:{...settings,seedSnapshot},deps,file,read:()=>readFileSync(file,'utf8')};
}
test('private initialization, exact duplicate, verified restart, catch-up, stale and clock reversal',async t=>{
  const f=fixture(t);
  const x=await watch(f.init,f.deps(3));
  assert.equal(x.accounts[60].status,'WAITING_FOR_HOUR');
  const saved=f.read();
  assert.equal(statSync(f.file).mode&0o777,0o600);
  assert.equal((await watch(f.settings,f.deps(3))).action,'ALREADY_APPLIED');
  await assert.rejects(watch(f.init,f.deps(4)));
  assert.equal(f.read(),saved);
  assert.equal((await watch({...f.settings,checkOnly:true},f.deps(7))).missedIntervals,4);
  assert.equal((await watch(f.settings,f.deps(5))).action,'ADVANCED');
  const y=await watch({...f.settings,checkOnly:true},f.deps(5));
  assert.equal(y.accounts[60].equity,10000);
  assert.equal(y.quartersPerMarket,5);
  await assert.rejects(watch(f.settings,f.deps(4)));
});
test('partial network failure and candle rollover preserve prior state byte for byte',async t=>{
  const f=fixture(t);await watch(f.init,f.deps(10));const saved=f.read();
  const reject=async p=>{if(p==='SOL/USD')throw Error('offline');return response(p,11);};
  await assert.rejects(watch(f.settings,{...f.deps(11),fetchPair:reject}),/offline/);
  let tick=11;
  await assert.rejects(watch(f.settings,{...f.deps(11),clock:()=>1000*(start+900*tick++)}),/boundary/);
  assert.equal(f.read(),saved);
});
test('forged equity with recomputed checksum fails independent replay',async t=>{
  const f=fixture(t);await watch(f.init,f.deps(5));
  const {state}=JSON.parse(f.read());state.reports[15].normal.state.cash++;
  writeFileSync(f.file,JSON.stringify({state,checksum:digest(state)}));
  await assert.rejects(watch(f.settings,f.deps(6)),/replay/);
});
test('lock ownership, missing seed, no consent and symlinks refuse before network',async t=>{
  const f=fixture(t);
  await assert.rejects(watch(f.settings,f.deps(6)));
  await assert.rejects(watch({...f.init,confirmPermitted:false},f.deps(6)));
  await watch(f.init,f.deps(6));
  const lock=join(f.directory,'.lock');mkdirSync(lock);
  await assert.rejects(watch(f.settings,f.deps(7)),/EEXIST/);
  rmSync(lock,{recursive:true});
  const link=join(f.seedSnapshot,'alias');symlinkSync(f.directory,link);
  await assert.rejects(watch({...f.settings,directory:link},f.deps(7)),/Canonical/);
  chmodSync(f.file,0o644);
  await assert.rejects(watch(f.settings,f.deps(7)),/Unsafe/);
});
test('isolated CLI has no live mode and restores the checkpoint in a second process',async t=>{
  const f=fixture(t);await watch(f.init,f.deps(7));
  const args=['scripts/watch-crypto-intraday-v1.mjs','--directory',f.directory,'--check-only'];
  const result=spawnSync(process.execPath,args,{encoding:'utf8'});
  assert.ok([0,2].includes(result.status),result.stderr);
  assert.equal(JSON.parse(result.stdout).action,'VERIFIED');
  assert.equal(spawnSync(process.execPath,[...args,'--live']).status,1);
});
test('partial recovery preserves intraday drawdown and daily signal evidence',()=>{
  const a=q(104);
  a[97].low=106;a[97].close=106;
  const r=play(a);
  assert.ok(r.intervalDrawdownPct>0);
  assert.equal(r.metrics.dailyMaxDrawdownPct,0);
  const screen=r.events.filter(x=>x.type==='SCREEN');
  assert.equal(screen.length,1);
  assert.equal(screen[0].signal,'HISTORICAL_BREAKOUT');
  assert.equal(screen[0].checks.above50DayAverage,true);
});
