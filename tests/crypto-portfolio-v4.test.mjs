import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {backtestPortfolioV4,MODELS} from '../src/crypto-portfolio-v4.mjs';
import {backtestPortfolioV3} from '../src/crypto-portfolio-v3.mjs';
import {runPortfolioV4Archive} from '../scripts/backtest-portfolio-v4.mjs';
const fixture=(fn,n=140)=>Array.from({length:n},(_,i)=>{
  const c=fn(i);
  return {date:new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10),open:c,high:c,low:c,close:c,volumeBaseUnits:100000};
});
const b=fixture(i=>i<90?100:100+i-89);
const e=fixture(i=>100+i*.2);
const s=fixture(i=>100+i*.6+3*Math.sin(i));
const options={sourceKind:'SYNTHETIC',completedThrough:b.at(-1).date,evaluationFrom:b[90].date,maxDrawdownPct:100,feeBps:10,slippageBps:10};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7*Math.max(1,Math.abs(b)),a+' != '+b);
const run=(input,model,more={})=>backtestPortfolioV4(input,{...options,model,...more});
function reconcile(r){
  close(r.metrics.endingCapital,r.metrics.startingCapital+r.trades.reduce((sum,t)=>sum+t.netProfit,0));
  assert.equal(r.productionGate,'NO_GO');assert.equal(r.executionAllowed,false);assert.equal(r.realOrdersCreated,0);
  for(const d of r.daily){assert.ok(d.cash>=0);close(d.cash+d.liquidationValue,d.equity);}
  for(const e of r.events.filter(e=>e.type==='ADMISSION'&&e.admitted>0)){assert.ok(e.admitted<=e.budget+1e-8);assert.ok(e.postEntryExposure<=r.config.maxPortfolioExposure+1e-10);}
  for(const p of r.config.universe){const ts=r.trades.filter(t=>t.pair===p);ts.forEach((t,i)=>{assert.ok(t.entryIndex>t.signalIndex);if(i)assert.ok(t.entryIndex>ts[i-1].exitIndex);});}
}
test('BREAKOUT preserves V3 exact accounting on same explicit dates and two assets',()=>{
  const input={'BTC/USD':b,'ETH/USD':e};
  const a=backtestPortfolioV3(input,options),v=run(input,'BREAKOUT');
  assert.deepEqual(a.metrics,v.metrics);assert.deepEqual(a.daily,v.daily);assert.deepEqual(a.controls,v.controls);
  reconcile(v);
});
test('all seven assets share cash, admission cap and deterministic replay',()=>{
  const input=Object.fromEntries(['ADA','BTC','ETH','LINK','LTC','SOL','XRP'].map(x=>[x+'/USD',b]));
  const r=run(input,'BREAKOUT',{perAssetAllocation:.75,maxPortfolioExposure:.5});
  const entries=r.events.filter(x=>x.type==='ENTRY').slice(0,7);
  assert.equal(entries.length,7);for(const x of entries)close(x.outlay,5000/7);
  assert.deepEqual(r,run(Object.fromEntries(Object.entries(input).reverse()),'BREAKOUT',{perAssetAllocation:.75,maxPortfolioExposure:.5}));
  reconcile(r);
});
test('momentum ranks positive trailing returns, deterministic ties, and selects top N',()=>{
  const input={'SOL/USD':s,'ETH/USD':e,'BTC/USD':e};
  const r=run(input,'MOMENTUM',{topN:2});
  const signals=r.events.filter(x=>x.type==='SIGNAL'&&x.date===b[90].date);
  assert.deepEqual(signals.map(x=>x.pair),['SOL/USD','BTC/USD']);
  assert.ok(signals[0].score>signals[1].score);reconcile(r);
});
test('cash baseline and negative momentum hold no positions',()=>{
  const down=fixture(i=>300-i);
  for(const [input,model] of [[{'BTC/USD':b},'CASH'],[{'BTC/USD':down},'MOMENTUM']]){
    const r=run(input,model);assert.equal(r.trades.length,0);close(r.metrics.endingCapital,10000);reconcile(r);
  }
});
test('volatility sizing only reduces requested capital and never borrows',()=>{
  const noisy=fixture(i=>100+i*.8+20*Math.sin(i));
  const input={'BTC/USD':noisy};
  const a=run(input,'MOMENTUM'),v=run(input,'VOL_SCALED');
  const get=r=>r.events.find(x=>x.type==='ENTRY');
  assert.ok(get(v).outlay<get(a).outlay);assert.ok(v.trades[0].sizeScale<1);reconcile(v);
});
test('liquidity proxy rejects thin assets using completed trailing history',()=>{
  const thin=b.map(x=>({...x,volumeBaseUnits:0}));
  const r=run({'BTC/USD':thin},'BREAKOUT',{minTrailingDollarVolume:100});
  assert.equal(r.trades.length,0);reconcile(r);
});
test('future changes do not alter prior signals or daily marks across all models',()=>{
  const altered=b.map((x,i)=>i<111?x:{...x,open:40,high:40,low:40,close:40});
  for(const model of MODELS){
    const a=run({'BTC/USD':b,'SOL/USD':s},model),v=run({'BTC/USD':altered,'SOL/USD':s},model);
    const cutoff=b[110].date;
    assert.deepEqual(a.daily.filter(d=>d.date<=cutoff),v.daily.filter(d=>d.date<=cutoff));
    assert.deepEqual(a.events.filter(d=>d.date<=cutoff),v.events.filter(d=>d.date<=cutoff));reconcile(a);reconcile(v);
  }
});
test('drawdown halt prevents new trades, leaves scheduled exits and cash reconciles',()=>{
  const crash=fixture(i=>i<90?100: i<92?120:40);
  const r=run({'BTC/USD':crash},'BREAKOUT',{maxDrawdownPct:10,perAssetAllocation:.5});
  assert.ok(r.controls.halted);assert.equal(r.trades.length,1);assert.equal(r.trades[0].exitIndex,95);reconcile(r);
});
test('unsupported universe, misaligned calendars, inadequate history and invalid parameters refuse',()=>{
  for(const [input,more] of [[{'DOGE/USD':b},{}],[{'BTC/USD':b,'ETH/USD':e.slice(1)},{}],[{'BTC/USD':b},{evaluationFrom:b[89].date}],[{'BTC/USD':b},{topN:0}],[{'BTC/USD':b},{minTrailingDollarVolume:-1}]])
    assert.throws(()=>run(input,'MOMENTUM',more));
});
test('CLI exact repeat comparison, raw hashes, local permission and live refusal',()=>{
  const dir=mkdtempSync(join(tmpdir(),'p9-v4-'));
  try{
    for(const [filename,series] of [['XBTUSD_1440.csv',b],['SOLUSD_1440.csv',s]]){
      writeFileSync(join(dir,filename),series.map(x=>[Date.parse(x.date)/1000,x.open.toFixed(8),x.high.toFixed(8),x.low.toFixed(8),x.close.toFixed(8),x.volumeBaseUnits,1].join(',')).join('\n'));
    }
    const args=['--archive-dir',dir,'--pairs','SOL/USD,BTC/USD','--from',b[0].date,'--evaluation-from',b[90].date,'--through',b.at(-1).date,'--completed-through',b.at(-1).date,'--confirm-permitted'];
    const r=runPortfolioV4Archive(args);assert.deepEqual(r,runPortfolioV4Archive(args));
    const invoke=a=>spawnSync(process.execPath,['scripts/backtest-portfolio-v4.mjs',...a],{encoding:'utf8',maxBuffer:10_000_000});
    const first=invoke(args),second=invoke(args),invalid=invoke([...args,'--live']);
    assert.equal(first.status,0,first.stderr);assert.equal(second.status,0,second.stderr);
    assert.equal(first.stdout,second.stdout);assert.equal(JSON.stringify(JSON.parse(first.stdout)),JSON.stringify(r));
    assert.notEqual(invalid.status,0);assert.equal(invalid.stdout,'');

    assert.deepEqual(Object.keys(r.results),MODELS);assert.ok(Object.values(r.archiveSha256).every(x=>x.length===64));for(const v of Object.values(r.results))reconcile(v);
    assert.throws(()=>runPortfolioV4Archive([...args,'--live']));assert.throws(()=>runPortfolioV4Archive(args.filter(x=>x!=='--confirm-permitted')));
    assert.throws(()=>runPortfolioV4Archive([...args,'--pairs','BTC/USD,BTC/USD']));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('fixed momentum schedule has lower ending capital under higher costs',()=>{
  const input={'BTC/USD':b,'SOL/USD':s};
  const low=run(input,'MOMENTUM',{feeBps:10,slippageBps:10});
  const high=run(input,'MOMENTUM',{feeBps:50,slippageBps:50});
  assert.deepEqual(low.trades.map(t=>[t.pair,t.entryDate,t.exitDate]),high.trades.map(t=>[t.pair,t.entryDate,t.exitDate]));
  assert.ok(high.metrics.endingCapital<low.metrics.endingCapital);reconcile(low);reconcile(high);
});
