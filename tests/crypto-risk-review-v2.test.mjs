import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,realpathSync,writeFileSync,readFileSync,rmSync,readdirSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {replayRisk,replayIntervals,replayEntryStudy,replayConservativeStudy,
  CONSERVATIVE_STUDY,POLICY} from '../src/crypto-risk-v1.mjs';
import {SUPPORTED_PAIRS as pairs} from '../src/crypto-portfolio-v4.mjs';
import {comparePeriod,annualReview,auditResult,period} from '../src/crypto-risk-review-v2.mjs';
import {rebuildPath,crashStudy,resample} from '../src/crypto-risk-paths-v2.mjs';
import {compareSnapshot} from '../scripts/compare-crypto-risk-v1.mjs';
import {runReview,verifySix} from '../scripts/crypto-risk-review-v2.mjs';
import {safety,digest} from '../src/crypto-intraday-v1.mjs';

const panel=b=>Object.fromEntries(pairs.map(p=>[p,structuredClone(b)]));
const rows=(n=722)=>Array.from({length:n},(_,i)=>{
  const price=100+i*.3;
  return {date:new Date(Date.UTC(2025,0,6+i)).toISOString().slice(0,10),
    open:price,close:price,high:price+.1,low:price-.1,volumeBaseUnits:100};
});
const opts=b=>({sourceKind:'SYNTHETIC',evaluationFrom:b[90].date,completedThrough:b.at(-1).date});
const single=b=>({'BTC/USD':b});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' vs '+b);
function shock(n=98){
  const b=rows(n);
  for(const [i,x] of b.entries()){
    const price=i<90?100:110;
    Object.assign(x,{open:price,close:price,high:price+1,low:price-1});
  }
  return b;
}

test('the tighter policy is frozen and unreachable by operational or filter options',()=>{
  assert.ok(Object.isFrozen(CONSERVATIVE_STUDY)&&Object.isFrozen(POLICY));
  assert.deepEqual(CONSERVATIVE_STUDY,{...POLICY,trade:.0025,day:.005,week:.02,emergency:.03,asset:.05,gross:.15});
  const b=shock(),input=single(b),opt=opts(b);
  const a=replayRisk(input,opt),c=replayConservativeStudy(input,opt);
  assert.equal(a.policy,POLICY);
  assert.equal(c.policy,CONSERVATIVE_STUDY);
  near(a.trades[0].plannedLoss,50);
  near(c.trades[0].plannedLoss,25);
  near(a.trades[0].outlay,2*c.trades[0].outlay);
  for(const extra of [{policy:CONSERVATIVE_STUDY},{trade:.1},{executionAllowed:true},{sourceKind:'LIVE'}]){
    for(const f of [replayRisk,replayConservativeStudy])assert.throws(()=>f(input,{...opt,...extra}));
    assert.throws(()=>replayEntryStudy(input,{...opt,...extra},'CONTROL'));
  }
  const seed=single(b.slice(0,90)),q=single([{time:Date.parse(b[90].date)/1000,open:100,high:100,close:100,low:100,volumeBaseUnits:1}]);
  assert.throws(()=>replayIntervals(seed,q,15,{sourceKind:'SYNTHETIC',policy:CONSERVATIVE_STUDY}),/settings/);
  assert.equal(replayIntervals(seed,q,15,{sourceKind:'SYNTHETIC'}).policy,POLICY);
});

test('aggregate and single admission caps hold after costs and before future data',()=>{
  const b=rows(96),a=panel(b),first=replayConservativeStudy(a,opts(b));
  const entries=first.events.filter(e=>e.type==='ENTRY'&&e.date===b[91].date);
  assert.equal(entries.length,7);
  assert.ok(entries.every(x=>x.outlay<=500&&x.plannedLoss<=25));
  near(entries.reduce((s,x)=>s+x.outlay,0),1500);
  assert.ok(entries.reduce((s,x)=>s+x.plannedLoss,0)<=50+1e-8);
  const prefix=b.slice(0,93);
  const r=replayConservativeStudy(panel(prefix),opts(prefix));
  assert.deepEqual(r.daily,first.daily.slice(0,3));
  assert.deepEqual(r.events,first.events.filter(x=>x.date<=prefix.at(-1).date));
  near(auditResult(r).openNet,r.metrics.endingCapital-10000);
  assert.equal(auditResult(r).worstTrade,null);
});

test('scaled stop excess and full budget excess are distinct, as are trade and daily losses',()=>{
  const b=shock();
  b[91].low=100;
  const r=replayRisk(panel(b),{...opts(b),stressLow:true});
  const x=auditResult(r);
  assert.equal(x.overPlan,7);
  assert.equal(x.overBudget,0);
  assert.ok(x.worstDay.net<x.worstTrade.net);
  assert.equal(x.tradesDown250,0);
  assert.equal(x.daysDown250,0);
  assert.equal(x.limits.DAY,1);
  assert.ok(x.largestDrop.dollars>100);
});

test('opening gaps bypass both stop targets, force exits and latch after recovery',()=>{
  const b=shock();
  Object.assign(b[92],{open:45,low:45,close:45,high:45});
  const r=replayConservativeStudy(panel(b),opts(b));
  const x=auditResult(r);
  assert.equal(x.closed,7);
  assert.equal(x.overBudget,7);
  assert.equal(x.daysDown250,1);
  assert.equal(x.tradesDown250,0);
  assert.deepEqual(x.limits,{DAY:1,WEEK:1,EMERGENCY:1});
  assert.equal(x.haltDate,b[92].date);
  assert.ok(x.drawdownPct>3&&r.trades.every(t=>t.exitPrice===45));
  assert.ok(r.daily.slice(2).every(d=>d.emergency&&!d.openCount));
  for(const change of [
    v=>{v.daily.at(-1).emergency=false;},v=>{v.daily[2].cash+=1;},
    v=>{v.events.push({type:'SIGNAL'});},v=>{v.executionAllowed=true;},
    v=>{v.trades[0].netProfit+=1;},v=>{v.metrics.endingCapital+=1;}
  ]){
    const bad=structuredClone(r);
    change(bad);
    assert.throws(()=>auditResult(bad));
  }
});

test('only adverse fill variants take the low on a recovered intraday shock',()=>{
  const {cases,sourceKind}=crashStudy();
  assert.equal(sourceKind,'SYNTHETIC');
  const by=(i,m)=>cases[i].rows.find(x=>x.model===m&&x.bps===25);
  for(const [normal,stress] of [['protected','stress'],['conservative','conservativeStress']]){
    assert.equal(by(0,normal).end,by(0,stress).end);
    assert.equal(by(1,normal).haltDate,null);
    assert.ok(by(1,stress).haltDate);
    assert.equal(by(1,stress).end,by(0,normal).end);
  }
  near(10000-by(0,'protected').end,2*(10000-by(0,'conservative').end));
});

test('same 362 days, four nonoverlapping fixed quarters, no future leakage or retroactive relabeling',()=>{
  const data=panel(rows()),before=digest(data),r=annualReview(data,'SYNTHETIC');
  assert.equal(digest(data),before);
  assert.equal(r.full.days,362);
  assert.equal(r.full.rows.length,10);
  assert.deepEqual(r.quarters.map(q=>q.days),[90,91,92,89]);
  assert.equal(r.quarters[3].through,period.through);
  assert.ok(r.full.benchmarks[0].btcPct>r.full.benchmarks[1].btcPct);
  assert.ok(!r.automaticSelection&&!r.independentHoldout&&r.productionGate==='NO_GO');
  for(const b of Object.values(data))Object.assign(b.at(-1),{low:5,close:5});
  const later=annualReview(data,'SYNTHETIC');
  assert.deepEqual(r.quarters.slice(0,3),later.quarters.slice(0,3));
  assert.notDeepEqual(r.quarters.at(-1),later.quarters.at(-1));
  assert.throws(()=>annualReview(panel(rows(721)),'SYNTHETIC'));
  assert.throws(()=>comparePeriod(data,period.from,'LIVE'));
  delete data['ETH/USD'];
  assert.throws(()=>annualReview(data,'SYNTHETIC'));
});

test('reconstructed blocks retain aligned dates and overnight moves across a seam',()=>{
  const input=panel(rows()),b=input['BTC/USD'];
  b[500].open*=.85;b[500].low=b[500].open;
  const indices=Array.from({length:362},(_,i)=>i===2?500:360+i);
  const path=rebuildPath(input,indices);
  for(const p of pairs){
    const x=path[p],original=input[p];
    assert.equal(x[92].date,original[362].date);
    for(const field of ['open','low','high','close'])near(x[92][field]/x[91].close,original[500][field]/original[499].close);
    near(x[93].close/x[92].close,original[363].close/original[362].close);
  }
  indices[0]=359;
  assert.throws(()=>rebuildPath(input,indices));
});

test('paired block simulation repeats on the same seed and refuses invalid panels',()=>{
  const input=panel(rows()),r=resample(input,1);
  assert.deepEqual(r,resample(input,1));
  assert.equal(r.forecast,false);
  assert.equal(r.sourceKind,'SYNTHETIC');
  assert.notEqual(r.blocks[0].drawDigest,r.blocks[1].drawDigest);
  for(const b of r.blocks){
    assert.equal(b.results.length,10);
    assert.ok(b.results.every(x=>x.count===1&&x.returnP05===x.returnMedian));
    assert.equal(b.results.filter(x=>x.pairedWith).length,4);
  }
  for(const n of [0,201,1.1,Infinity])assert.throws(()=>resample(input,n));
  input['ADA/USD'][4].open=NaN;
  assert.throws(()=>resample(input,1));
});

function fixture(t){
  const snapshot=realpathSync(mkdtempSync(join(tmpdir(),'risk-v2-')));
  t.after(()=>rmSync(snapshot,{recursive:true,force:true}));
  const files={},b=shock(722);
  for(const i of [365,470,601,710])Object.assign(b[i],{high:120+i,close:120+i});
  const csv=b.map(x=>[Date.parse(x.date)/1000,x.open,x.high,x.low,x.close,100,1].join(',')).join('\n')+'\n';
  for(const p of pairs){
    const name=p.replace('BTC','XBT').replace('/','');
    writeFileSync(join(snapshot,name+'_1440.csv'),csv,{mode:0o600});
    files[name]={sha256:createHash('sha256').update(csv).digest('hex')};
  }
  writeFileSync(join(snapshot,'manifest.json'),JSON.stringify({schema:'project9-public-daily-snapshot-v1',
    source:'KRAKEN_PUBLIC_OHLC',usagePermission:'OPERATOR_DECLARED',from:period.first,through:period.through,
    rows:722,files,...safety}),{mode:0o600});
  return {snapshot,confirmPermitted:true};
}

test('read-only snapshot evidence exactly matches all six legacy cases and catches disagreement',t=>{
  const args=fixture(t),{snapshot}=args;
  const identity=()=>digest(readdirSync(snapshot).sort().map(f=>[f,readFileSync(join(snapshot,f),'utf8')]));
  const before=identity();
  const report=runReview(args),legacy=compareSnapshot({...args,from:period.from,through:period.through});
  assert.equal(before,identity());
  assert.ok(report.repeat&&report.sixMatched&&report.simulation===null);
  assert.equal(report.manifestSha256,legacy.manifestSha256);
  assert.ok(report.full.rows.some(x=>x.closed>0));
  verifySix(report,legacy);
  legacy.cases[50].stress.endingCapital+=.01;
  assert.throws(()=>verifySix(report,legacy),/disagreement/);
  assert.throws(()=>runReview({snapshot}));
  const path=join(snapshot,'ADAUSD_1440.csv');
  chmodSync(path,0o644);
  assert.throws(()=>runReview(args),/Unsafe/);
  chmodSync(path,0o600);
  writeFileSync(path,'changed');
  assert.throws(()=>runReview(args),/hash/);
});

test('CLI rejects live, configuration injection, mixed sources and missing consent',()=>{
  const cli=args=>spawnSync(process.execPath,['scripts/crypto-risk-review-v2.mjs',...args],{encoding:'utf8'});
  for(const args of [['--live'],['--trade','1'],['--crash-only','--snapshot','path'],['--snapshot','path'],
    ['--compact','--bootstrap'],['--crash-only','--confirm-permitted']]){
    const r=cli(args);
    assert.equal(r.status,1);assert.equal(r.stdout,'');
  }
  const r=cli(['--crash-only']);
  assert.equal(r.status,0,r.stderr);
  assert.deepEqual(JSON.parse(r.stdout),crashStudy());
});
