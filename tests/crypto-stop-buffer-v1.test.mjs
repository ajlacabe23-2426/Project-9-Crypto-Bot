import test from 'node:test';
import assert from 'node:assert/strict';
import {replayTimingStudy,replayBufferedTimingStudy,STOP_SHOCK_BPS,POLICY} from '../src/crypto-risk-v1.mjs';
import {bufferScore,stopBufferStudy,stopBufferForward} from '../src/crypto-stop-buffer-v1.mjs';
import {SUPPORTED_PAIRS as pairs} from '../src/crypto-portfolio-v4.mjs';
import {digest} from '../src/crypto-intraday-v1.mjs';
const day=86400,start=Date.parse('2026-12-31')/1000;
const iso=t=>new Date(t*1000).toISOString().slice(0,10);
const price=p=>({open:p,low:p-.1,high:p+.1,close:p,volumeBaseUnits:10});
const hist=(t=start)=>Array.from({length:90},(_,i)=>({...price(i<80?95:100),
  high:i<80?96:101,low:i<80?94:99,date:iso(t+(i-90)*day)}));
const tape=(n,t=start)=>Array.from({length:n},(_,i)=>({...price(i<2?100:101.4),time:t+i*900}));
const cross=(n)=>{const a=tape(n);a[0].high=103;return a;};
const one=a=>({'BTC/USD':a}), panel=a=>Object.fromEntries(pairs.map(p=>[p,structuredClone(a)]));
const opts={sourceKind:'SYNTHETIC'};
const entries=r=>r.events.filter(e=>e.type==='ENTRY');
const run=(b,buf=true,extra={})=>(buf?replayBufferedTimingStudy:replayTimingStudy)(one(hist()),one(b),15,{...opts,...extra},'GUARDED');
const near=(a,b)=>assert(Math.abs(a-b)<1e-7);

test('stress reserve reduces units when risk sizing binds and does not move the stop',()=>{
  const a=cross(4),base=run(a,false),buf=run(a);
  const x=entries(base)[0],y=entries(buf)[0];
  assert.equal(buf.stopShockBps,STOP_SHOCK_BPS);
  assert.equal(base.stopShockBps,undefined);
  assert.equal(x.initialStop,y.initialStop);
  assert.equal(x.entryTime,y.entryTime);
  assert.equal(x.open,y.open);
  assert(y.units<x.units);
  near(y.bufferedStop,y.initialStop*.98);
  assert(y.bufferedLoss<=y.riskBudget+1e-8&&y.plannedLoss<y.bufferedLoss);
  assert(y.bufferedLoss>0);
  assert.equal(bufferScore(buf,true).entries,1);
});

test('bounded adverse fill stays within budget; deeper gaps can still overrun',()=>{
  const q=cross(4),x=entries(run(q))[0];
  q[2].low=x.bufferedStop;
  const base=run(q,false,{stressLow:true}),buf=run(q,true,{stressLow:true});
  assert(base.trades[0].overrun>0);
  assert.equal(bufferScore(buf,true).overruns,0);
  near(-buf.trades[0].netProfit,x.bufferedLoss);
  const deep=cross(4);deep[3]={...deep[3],...price(40)};
  const r=run(deep,true,{stressLow:true});
  assert.equal(r.trades[0].reason,'GAP');
  assert(r.trades[0].overrun>0);
  assert(bufferScore(r,true).overruns>0);
});

test('aggregate reserve, future-price independence and original operational option rejection',()=>{
  const a=cross(5),seed=panel(hist()),bars=panel(a),before=digest({seed,bars});
  const r=replayBufferedTimingStudy(seed,bars,15,opts,'GUARDED'),e=entries(r);
  assert(e.length>1);
  assert(e.reduce((s,x)=>s+x.bufferedLoss,0)<=e[0].room+1e-8);
  assert(e.every(x=>x.outlay<=POLICY.asset*x.equity+1e-8));
  assert.equal(digest({seed,bars}),before);
  const changed=structuredClone(bars);
  for(const p of pairs)changed[p][4]={...changed[p][4],...price(30)};
  const later=replayBufferedTimingStudy(seed,changed,15,opts,'GUARDED');
  assert.deepEqual(entries(later),e);
  assert.throws(()=>replayTimingStudy(seed,bars,15,{...opts,stopShockBps:200},'GUARDED'));
  assert.throws(()=>replayBufferedTimingStudy(seed,bars,60,opts,'GUARDED'));
  assert.throws(()=>replayBufferedTimingStudy(seed,bars,15,opts,'TOUCH'));
});

test('paired, deterministic, frozen forward study with no selection',()=>{
  const seed=panel(hist()),bars=panel(cross(96)),r=stopBufferStudy(seed,bars,'ARCHIVE_UNVERIFIED');
  assert.equal(r.completeDays,1);
  assert.equal(r.productionGate,'NO_GO');assert.equal(r.realOrdersCreated,0);
  assert.equal(r.automaticSelection,false);
  assert.deepEqual(Object.keys(r.cases),['base','fee80','low']);
  assert.equal(Object.keys(r.cases.base).length,4);
  assert(r.alerts.includes('INCOMPLETE'));
  assert.deepEqual(stopBufferStudy(seed,bars,'ARCHIVE_UNVERIFIED'),r);
  const old=structuredClone(bars);for(const p of pairs)old[p].forEach(b=>b.time-=day);
  assert.throws(()=>stopBufferStudy(seed,old,'ARCHIVE_UNVERIFIED'),/frozen forward/);
  const t=start-3*day,q=panel(tape(288,t));
  const state={start:t,end:start,seed:panel(hist(t)),quarters:q};
  assert.equal(stopBufferForward(state).status,'WAITING_FOR_FORWARD');
  for(const p of pairs)q[p].push({...price(100),time:start});
  state.end=start+900;
  const a=stopBufferForward(state);
  assert.equal(a.status,'COLLECTING');assert.equal(a.completeDays,0);
  assert.equal(a.start,new Date(start*1000).toISOString());
});
