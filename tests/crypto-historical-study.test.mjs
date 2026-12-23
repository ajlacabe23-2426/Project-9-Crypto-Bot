import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectKrakenPublicOHLC} from '../src/providers/kraken-public-ohlc.mjs';
import {studyCryptoHistory} from '../src/crypto-historical-study.mjs';
import {runCryptoHistory} from '../scripts/research-crypto-history.mjs';

const day=86400,epoch=1704067200;
function fixture(count=200){
  const rows=Array.from({length:count+1},(_,i)=>{
    const c=100+i*0.2;
    return [epoch+i*day,String(c),String(c+0.1),String(c-0.1),String(c),String(c), '2.5',10];
  });
  const retrievedAt=new Date((epoch+count*day+60)*1000).toISOString();
  return {payload:{error:[],result:{XXBTZUSD:rows,last:epoch+count*day}},retrievedAt};
}
function observation(count=200){
  const {payload,retrievedAt}=fixture(count);
  return inspectKrakenPublicOHLC(payload,{pair:'BTC/USD',intervalMinutes:1440,retrievedAt});
}

test('historical study has deterministic disjoint windows and no execution',()=>{
  const input=observation();
  const r=studyCryptoHistory(input);
  assert.deepEqual(r,studyCryptoHistory(input));
  assert.equal(r.realOrdersCreated,0);
  assert.equal(r.productionGate,'NO_GO');
  assert.equal(r.phases.length,3);
  assert.equal(r.completedCount,200);
  assert.equal(r.phases.reduce((a,p)=>a+p.completedDays,0),151);
  for(const p of r.phases){
    for(const w of p.strategy.windows){
      assert.ok(w.signalUtc>=p.startUtc&&w.exitUtc<=p.endUtc);
      assert.ok(w.entryUtc>w.signalUtc&&w.exitUtc>w.entryUtc);
    }
    assert.equal(p.strategy.costSensitivity.length,4);
  }
  assert.ok(r.phases[0].strategy.windows.length>0);
  assert.ok(r.phases[0].strategy.costSensitivity[0].meanNetPct>
    r.phases[0].strategy.costSensitivity[1].meanNetPct);
});

test('rejects gaps, short history, stale history and future candles',()=>{
  const gap=observation();gap.completedCandles.splice(5,1);gap.completedCount--;
  assert.throws(()=>studyCryptoHistory(gap),/Invalid or incomplete/);
  assert.throws(()=>studyCryptoHistory(observation(100)),/139/);
  const stale=observation();stale.retrievedAt=new Date(Date.parse(stale.retrievedAt)+4*day*1000).toISOString();
  assert.throws(()=>studyCryptoHistory(stale),/stale/);
  const future=observation();future.retrievedAt=future.completedCandles.at(-1).startUtc;
  assert.throws(()=>studyCryptoHistory(future),/Invalid or incomplete/);
});

test('CLI uses only the public read-only endpoint and rejects unknown pairs',async()=>{
  const {payload,retrievedAt}=fixture();
  const fetchImpl=async(url,options)=>{
    assert.equal(url.pathname,'/0/public/OHLC');
    assert.equal(options.method,'GET');
    assert.deepEqual(options.headers,{Accept:'application/json'});
    return {ok:true,json:async()=>payload};
  };
  const r=await runCryptoHistory(['BTC/USD'],{fetchImpl,now:()=>new Date(retrievedAt)});
  assert.equal(r.pair,'BTC/USD');
  await assert.rejects(runCryptoHistory(['--live'],{fetchImpl}),/Usage/);
});
