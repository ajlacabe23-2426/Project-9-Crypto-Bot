import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {backtestCryptoV2,parseKrakenDailyCsv,riskMetrics} from '../src/crypto-backtest-v2.mjs';
import {modeledReturns} from '../src/research-return-contract.mjs';
import {classifyDailyBreakoutAt} from '../src/daily-breakout-research.mjs';
import {runArchiveBacktest} from '../scripts/backtest-crypto-v2.mjs';

function fixture(n=60){
  return Array.from({length:n},(_,i)=>{
    const close=i<49?100:i===49?110:i===50?60:i===51?150:100;
    const open=i===50?120:close;
    return {date:new Date(Date.UTC(2024,0,i+1)).toISOString().slice(0,10),
      open,high:Math.max(open,close),low:Math.min(open,close),close,volumeBaseUnits:10};
  });
}
const opts=b=>({pair:'SIM',sourceKind:'SYNTHETIC',completedThrough:b.at(-1).date,
  holdingBars:2,allocation:.5,feeBps:0,slippageBps:0});
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);
const csv=b=>b.map(x=>[Date.parse(x.date)/1000,x.open,x.high,x.low,x.close,x.volumeBaseUnits,1].join(',')).join('\n')+'\n';

test('signal close leaves cash unchanged; next open buys; daily drawdown and close exit exact',()=>{
  const b=fixture(),r=backtestCryptoV2(b,opts(b));
  assert.equal(r.daily.length,11);
  assert.equal(r.daily[0].equity,10000);
  assert.equal(r.daily[0].units,0);
  close(r.daily[1].cash,5000);
  close(r.daily[1].units,5000/120);
  close(r.daily[1].equity,7500);
  close(r.daily[2].equity,11250);
  close(r.metrics.dailyMaxDrawdownPct,25);
  assert.equal(r.events[0].type,'SIGNAL');
  assert.equal(r.events[1].date,b[50].date);
  assert.equal(r.events[2].date,b[51].date);
  close(r.trades[0].netProfit,1250);
  assert.equal(r.trades[1].signalDate,b[51].date);
  assert.ok(r.trades.every((t,i)=>!i||t.entryIndex>r.trades[i-1].exitIndex));
});
test('cash fraction and exact fee plus slippage match existing contract',()=>{
  const b=fixture(),o={...opts(b),feeBps:10,slippageBps:25,evaluationThrough:b[51].date};
  const r=backtestCryptoV2(b,o),t=r.trades[0],c=modeledReturns(120,150,o);
  close(t.units,5000/c.entryCashOutlay);close(t.proceeds,t.units*c.exitCashProceeds);
  close(r.metrics.endingCapital,5000+t.proceeds);
  close(t.returnPct,c.cashOutlayReturnPct);
});
test('one-day holdings and no overlapping exposure, same-close next signal permitted',()=>{
  const b=fixture(90).map((x,i)=>({...x,open:100+i,close:100+i,high:100+i,low:100+i}));
  const r=backtestCryptoV2(b,{...opts(b),holdingBars:1});
  assert.equal(r.trades.length,40);
  assert.equal(r.daily.filter(d=>d.heldDuringDay).length,40);
  assert.ok(r.trades.every((t,i)=>!i||t.signalIndex===r.trades[i-1].exitIndex));
  assert.equal(r.censoredSignals,1);
});
test('fixed baseline matches original classifier and return contract for complete windows',()=>{
  const b=fixture(100).map((x,i)=>({...x,open:100+i,close:101+i,high:101+i,low:100+i}));
  const o={...opts(b),allocation:1,holdingBars:5,feeBps:10,slippageBps:10};
  let i=49,legacy=10000,count=0;
  while(i+5<b.length){if(classifyDailyBreakoutAt(b,i).signal==='HISTORICAL_BREAKOUT'){
    legacy*=1+modeledReturns(b[i+1].open,b[i+5].close,o).cashOutlayReturnPct/100;i+=5;count++;
  }else i++;}
  const r=backtestCryptoV2(b,o);
  close(r.metrics.endingCapital,legacy);assert.equal(r.trades.length,count);
});
test('future price mutations do not change completed evaluation or journal',()=>{
  const b=fixture(),o={...opts(b),evaluationThrough:b[51].date};
  const a=backtestCryptoV2(b,o);
  const changed=b.map((x,i)=>i<=51?x:{...x,open:1,high:1,low:1,close:1});
  const c=backtestCryptoV2(changed,o);
  assert.deepEqual(a.daily,c.daily);assert.deepEqual(a.trades,c.trades);
  assert.deepEqual(a.events,c.events);assert.notEqual(a.inputSha256,c.inputSha256);
});
test('deterministic replay, explicit window starts with cash, tail signals censored',()=>{
  const b=fixture(),o={...opts(b),evaluationFrom:b[49].date,evaluationThrough:b[49].date};
  const a=backtestCryptoV2(b,o);
  assert.equal(a.trades.length,0);assert.equal(a.censoredSignals,1);
  assert.equal(a.metrics.endingCapital,10000);assert.equal(a.metrics.sharpe,null);
  assert.deepEqual(a,backtestCryptoV2(b,o));
  assert.equal(a.productionGate,'NO_GO');assert.equal(a.realOrdersCreated,0);
  assert.equal(a.executionAllowed,false);
});
test('risk metrics use daily marks and dollar-based profits',()=>{
  const r=riskMetrics(100,[110,55,110],[10,-5],2);
  close(r.dailyMaxDrawdownPct,50);close(r.totalReturnPct,10);
  close(r.dollarProfitFactor,2);close(r.marketExposurePct,200/3);
  assert.equal(r.winRatePct,50);assert.ok(Number.isFinite(r.sharpe));
  assert.ok(Number.isFinite(r.sortino));
});
test('bad input, gaps, impossible OHLC and costs fail closed',()=>{
  const b=fixture(),o=opts(b);
  for(const input of [b.filter((_,i)=>i!==10),[...b,b.at(-1)],
    b.map((x,i)=>i===2?{...x,low:101}:x),b.map((x,i)=>i===2?{...x,close:NaN}:x)])
    assert.throws(()=>backtestCryptoV2(input,o));
  for(const bad of [{allocation:1.01},{allocation:0},{feeBps:-1},{holdingBars:0},
    {completedThrough:b[58].date},{evaluationFrom:b[48].date},{sourceKind:'LIVE'}])
    assert.throws(()=>backtestCryptoV2(b,{...o,...bad}));
});
test('archive parser validates exact selected daily interval, no fabricated gaps',()=>{
  const b=fixture(),range={from:b[0].date,through:b.at(-1).date};
  assert.deepEqual(parseKrakenDailyCsv(csv(b),range),b);
  assert.throws(()=>parseKrakenDailyCsv(csv(b.filter((_,i)=>i!==10)),range));
  assert.throws(()=>parseKrakenDailyCsv(csv(b.slice(1)),range));
  assert.throws(()=>parseKrakenDailyCsv(csv(b)+'junk\n',range));
});
test('multi-year archive beyond old 720 bar cap runs and replays',()=>{
  const b=fixture(2465).map(x=>({...x,open:100,high:100,low:100,close:100}));
  const r=backtestCryptoV2(b,opts(b));
  assert.equal(r.daily.length,2416);assert.equal(r.metrics.closedTrades,0);
  assert.equal(r.metrics.endingCapital,10000);assert.equal(r.metrics.sharpe,null);
});
test('CLI reads only local archive, requires declared permission, rejects live and mismatched pair',()=>{
  const dir=mkdtempSync(join(tmpdir(),'p9-v2-'));
  try{
    const b=fixture(),file=join(dir,'XBTUSD_1440.csv'),raw=csv(b);
    writeFileSync(file,raw);
    const args=['--input',file,'--pair','BTC/USD','--from',b[0].date,'--through',b.at(-1).date,
      '--completed-through',b.at(-1).date,'--confirm-permitted','--allocation','.5'];
    const r=runArchiveBacktest(args);
    assert.equal(r.archiveSha256.length,64);assert.equal(r.productionGate,'NO_GO');
    assert.deepEqual(r,runArchiveBacktest(args));
    assert.throws(()=>runArchiveBacktest(args.filter(x=>x!=='--confirm-permitted')));
    assert.throws(()=>runArchiveBacktest([...args,'--live']));
    assert.throws(()=>runArchiveBacktest(args.map(x=>x==='BTC/USD'?'ETH/USD':x)));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('higher modeled costs reduce ending value for fixed identical trade schedule',()=>{
  const b=fixture(),o=opts(b),a=backtestCryptoV2(b,o);
  const stressed=backtestCryptoV2(b,{...o,feeBps:50,slippageBps:100});
  assert.deepEqual(a.trades.map(t=>t.signalIndex),stressed.trades.map(t=>t.signalIndex));
  assert.ok(stressed.metrics.endingCapital<a.metrics.endingCapital);
  assert.ok(stressed.benchmark.metrics.endingCapital<a.benchmark.metrics.endingCapital);
});
test('benchmark uses identical date window and cost contract',()=>{
  const b=fixture(),o={...opts(b),feeBps:10,slippageBps:10,evaluationThrough:b[51].date};
  const r=backtestCryptoV2(b,o),ref=modeledReturns(b[49].open,b[51].close,o);
  close(r.benchmark.metrics.totalReturnPct,ref.cashOutlayReturnPct);
  assert.equal(r.benchmark.metrics.marketExposurePct,100);
});

test('Kraken scientific-notation volume parses inside and before selected range',()=>{
  const b=fixture(61);
  const lines=csv(b).trimEnd().split('\n');
  for(const i of [0,10]){
    const fields=lines[i].split(',');
    fields[5]='3.811e-05';
    lines[i]=fields.join(',');
  }
  const text=lines.join('\n')+'\n';
  const range={from:b[1].date,through:b.at(-1).date};
  const result=parseKrakenDailyCsv(text,range);
  assert.equal(result.length,60);
  assert.equal(result[9].volumeBaseUnits,0.00003811);
  assert.equal(result[0].date,b[1].date);
});
test('scientific-volume grammar fails closed on malformed or unrepresentable values',()=>{
  const b=fixture(),range={from:b[0].date,through:b.at(-1).date};
  for(const bad of ['-3e-5','3e','3e--5','NaN','Infinity','1e999','1e-9999','0x10',' 3e-5']){
    const lines=csv(b).trimEnd().split('\n');
    const fields=lines[10].split(',');
    fields[5]=bad;
    lines[10]=fields.join(',');
    assert.throws(()=>parseKrakenDailyCsv(lines.join('\n'),range),/Invalid Kraken/);
  }
  const lines=csv(b).trimEnd().split('\n');
  const fields=lines[10].split(',');
  fields[1]='1e2';
  lines[10]=fields.join(',');
  assert.throws(()=>parseKrakenDailyCsv(lines.join('\n'),range),/Invalid Kraken/);
});
