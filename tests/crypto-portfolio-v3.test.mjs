import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {backtestPortfolioV3} from '../src/crypto-portfolio-v3.mjs';
import {runPortfolioArchive} from '../scripts/backtest-portfolio-v3.mjs';
const eq=(x,y)=>assert.ok(Math.abs(x-y)<1e-7*Math.max(1,Math.abs(y)),x+' != '+y);
const fixture=(n=70,change=(i)=>i<49?100:100+i-48)=>{
  return Array.from({length:n},(_,i)=>{
    const c=change(i),o=c;
    return {date:new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10),
      open:o,high:Math.max(o,c),low:Math.min(o,c),close:c,volumeBaseUnits:1};
  });
};
const input=(b=fixture(),e=b)=>({'BTC/USD':b,'ETH/USD':e});
const run=(b,o={})=>backtestPortfolioV3(b,{sourceKind:'SYNTHETIC',
  completedThrough:b['BTC/USD'].at(-1).date,maxDrawdownPct:100,feeBps:0,slippageBps:0,...o});
function reconcile(r){
  const initial=r.metrics.startingCapital;
  eq(r.metrics.endingCapital,initial+r.trades.reduce((s,t)=>s+t.netProfit,0));
  assert.equal(r.daily.at(-1).positionCount,0);
  assert.equal(r.productionGate,'NO_GO');
  assert.equal(r.realOrdersCreated,0);
  assert.equal(r.executionAllowed,false);
  for(const d of r.daily){
    assert.ok(d.cash>=0);eq(d.equity,d.cash+d.liquidationValue);
    assert.ok(d.positionCount<=2);
  }
  for(const pair of ['BTC/USD','ETH/USD']){
    const ts=r.trades.filter(t=>t.pair===pair);
    ts.forEach((t,i)=>{
      assert.ok(t.entryIndex>t.signalIndex);
      assert.ok(t.exitIndex>=t.entryIndex);
      if(i)assert.ok(t.entryIndex>ts[i-1].exitIndex);
    });
  }
  assert.ok(r.events.filter(e=>e.type==='ADMISSION').every(e=>e.admitted<=e.budget+1e-8));
}
test('same-close competing signals use one cash balance and fair sizing',()=>{
  const b=input(),r=run(b,{perAssetAllocation:.75,maxPortfolioExposure:.5});
  const first=r.events.filter(e=>e.type==='ENTRY').slice(0,2);
  assert.equal(first.length,2);eq(first[0].outlay,2500);eq(first[1].outlay,2500);
  assert.ok(first.every(e=>e.date===b['BTC/USD'][50].date));
  eq(r.daily[0].cash,10000);eq(r.daily[1].cash,5000);
  reconcile(r);
});
test('allocation cannot borrow even with both assets requesting full cash',()=>{
  const r=run(input(),{perAssetAllocation:1,maxPortfolioExposure:1});
  eq(r.events.filter(e=>e.type==='ENTRY')[0].outlay,5000);
  eq(r.events.filter(e=>e.type==='ENTRY')[1].cash,0);reconcile(r);
});
test('an existing position reserves exposure and later signal cannot use same-close exit proceeds',()=>{
  const b=fixture(56,i=>i<49?100:i===49?120:110);
  const e=fixture(56,i=>i<50?100:i===50?120:110);
  const r=run(input(b,e),{holdingBars:2,perAssetAllocation:1,maxPortfolioExposure:1});
  assert.equal(r.trades.length,1);
  assert.ok(r.events.some(x=>x.type==='REJECT_ENTRY'&&x.pair==='ETH/USD'&&x.reason==='EXPOSURE_OR_CASH_LIMIT'));
  reconcile(r);
});
test('marked exposure may drift above cap; a competing order cannot add risk',()=>{
  const b=fixture(60,i=>i<49?100:i<51?120:360);
  const e=fixture(60,i=>i<50?100:i===50?120:110);
  const r=run(input(b,e),{holdingBars:5,perAssetAllocation:.5,maxPortfolioExposure:.5});
  assert.ok(r.daily[2].exposurePct>50);
  assert.ok(r.events.some(x=>x.type==='REJECT_ENTRY'&&x.pair==='ETH/USD'&&x.reason==='EXPOSURE_OR_CASH_LIMIT'));
  assert.ok(r.events.filter(x=>x.type==='ADMISSION'&&x.admitted>0).every(x=>x.postEntryExposure<=.5+1e-10));
  reconcile(r);
});
test('open gap halt refuses pending entry without invented forced exit',()=>{
  const b=fixture(65,i=>i<49?100:i===49?120:40);
  const e=fixture(65,i=>i<50?100:i===50?120:40);
  // BTC enters on day 50 at 120, then gaps to 40 day 51. ETH pending.
  b[50]={...b[50],open:120,close:120,high:120,low:120};
  const r=run(input(b,e),{holdingBars:5,perAssetAllocation:.5,maxPortfolioExposure:1,maxDrawdownPct:10});
  assert.ok(r.controls.halted);
  assert.ok(r.events.some(x=>x.type==='HALT'&&x.phase==='OPEN'));
  assert.ok(r.events.some(x=>x.type==='REJECT_ENTRY'&&x.pair==='ETH/USD'&&x.reason==='DRAWDOWN_HALT'));
  assert.equal(r.trades[0].exitIndex,54);
  assert.ok(r.metrics.dailyMaxDrawdownPct>=10);reconcile(r);
});
test('close drawdown latches permanently and leaves existing exit schedule intact',()=>{
  const b=fixture(75,i=>i<49?100:i===49?120:i===50?60:130+i);
  b[50]={...b[50],open:120,high:120,low:60};
  const r=run(input(b),{maxPortfolioExposure:1,perAssetAllocation:.5,maxDrawdownPct:15,holdingBars:5});
  assert.ok(r.controls.halted);
  assert.equal(r.trades.length,2);
  assert.ok(r.events.some(e=>e.type==='HALT'&&e.phase==='CLOSE'));
  assert.ok(r.trades.every(t=>t.exitIndex===54));
  reconcile(r);
});
test('costs and adverse slippage preserve ledger and admission cap',()=>{
  const b=input(),free=run(b),paid=run(b,{feeBps:50,slippageBps:100});
  assert.ok(paid.metrics.endingCapital<free.metrics.endingCapital);
  for(const a of paid.events.filter(e=>e.type==='ADMISSION'&&e.admitted>0))assert.ok(a.postEntryExposure<=.5+1e-10);
  reconcile(paid);
});
test('future changes cannot affect earlier marks or entries within same evaluation',()=>{
  const b=input(),first=run(b);
  const altered=input(b['BTC/USD'].map((x,i)=>i<55?x:{...x,open:20,high:20,low:20,close:20}),b['ETH/USD']);
  const second=run(altered);
  const through=b['BTC/USD'][54].date;
  assert.deepEqual(first.daily.filter(d=>d.date<=through),second.daily.filter(d=>d.date<=through));
  assert.deepEqual(first.events.filter(d=>d.date<=through),second.events.filter(d=>d.date<=through));
});
test('tail, calendar and invalid configuration fail closed',()=>{
  const b=input(fixture(50)),r=run(b);
  assert.equal(r.trades.length,0);assert.equal(r.controls.censoredSignals,2);
  assert.throws(()=>run(input(fixture(61),fixture(60))),/align/);
  for(const opt of [{perAssetAllocation:0},{maxPortfolioExposure:1.1},{maxDrawdownPct:0},{feeBps:-1},{holdingBars:31}])
    assert.throws(()=>run(input(),opt));
  const broken=fixture();broken[51]={...broken[51],open:NaN};
  assert.throws(()=>run(input(broken)));
});
test('repeat 25 engineered paths with fees and caps; deterministic exact replay',()=>{
  for(let seed=1;seed<=25;seed++){
    const series=(k)=>fixture(100,i=>100+i*.2+12*Math.sin(i*k*.17));
    const b=input(series(seed),series(seed+1));
    const o={perAssetAllocation:.2+(seed%4)*.2,maxPortfolioExposure:.6,feeBps:25,slippageBps:10,maxDrawdownPct:15};
    const a=run(b,o),again=run(b,o);
    assert.deepEqual(a,again);reconcile(a);
  }
});
test('CLI enforces two archives, explicit permission and refusal of live flags',()=>{
  const dir=mkdtempSync(join(tmpdir(),'p9-v3-'));
  try{
    const b=fixture(),csv=b.map(x=>[Date.parse(x.date)/1000,x.open,x.high,x.low,x.close,1,1].join(',')).join('\n');
    const btc=join(dir,'XBTUSD_1440.csv'),eth=join(dir,'ETHUSD_1440.csv');
    writeFileSync(btc,csv);writeFileSync(eth,csv);
    const args=['--btc',btc,'--eth',eth,'--from',b[0].date,'--through',b.at(-1).date,'--completed-through',b.at(-1).date,'--confirm-permitted'];
    const r=runPortfolioArchive(args);reconcile(r);
    assert.equal(JSON.stringify(r),JSON.stringify(runPortfolioArchive(args)));
    assert.equal(r.archiveSha256['BTC/USD'].length,64);
    assert.throws(()=>runPortfolioArchive(args.filter(x=>x!=='--confirm-permitted')));
    assert.throws(()=>runPortfolioArchive([...args,'--live']));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
