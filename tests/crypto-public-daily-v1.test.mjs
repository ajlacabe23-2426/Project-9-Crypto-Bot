import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {parsePublicDaily,mergeDailyCsv,refreshPublicDaily} from '../src/crypto-public-daily-v1.mjs';
const DAY=86400,T=Date.parse('2026-12-27T00:00:00Z')/1000;
const keys={XBTUSD:'XXBTZUSD',ETHUSD:'XETHZUSD',SOLUSD:'SOLUSD',XRPUSD:'XXRPZUSD',LINKUSD:'LINKUSD',LTCUSD:'XLTCZUSD',ADAUSD:'ADAUSD'};
function payload(p,t=T){return {error:[],result:{[keys[p]]:Array.from({length:721},(_,i)=>[t-(720-i)*DAY,'100.00','102','98','101','100','1.0',2]),last:t-DAY}};}
function config(dir,t=T,mutate=()=>{}){
  const calls=[];
  return {calls,directory:dir,confirmPermitted:true,now:()=>new Date(t*1000+3600000),pause:async()=>{},
    fetchImpl:async(url,opts)=>{
      assert.equal(url.origin,'https://api.kraken.com');assert.equal(url.pathname,'/0/public/OHLC');
      assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');assert.deepEqual(opts.headers,{Accept:'application/json'});
      assert.equal(url.searchParams.get('interval'),'1440');
      const p=url.searchParams.get('pair');calls.push(p);
      const x=payload(p,t);mutate(x,p);return new Response(JSON.stringify(x));}};
}
function temp(t){const d=mkdtempSync(join(tmpdir(),'p9-ingestion-'));t.after(()=>rmSync(d,{recursive:true,force:true}));return d;}
test('all public aliases, current candle excluded, canonical decimal',()=>{
  for(const p of Object.keys(keys)){
    const x=payload(p);x.result[keys[p]].at(-1)[4]='102';
    const csv=parsePublicDaily(x,p,T);assert.equal(csv.trim().split('\n').length,720);
    assert.ok(csv.endsWith((T-DAY)+',100,102,98,101,1,2\n'));
  }
});
test('wrong alias, stale cursor, truncated window, missing day, malformed values refused',()=>{
  for(const mutate of [x=>x.result.last--,x=>x.result.XXBTZUSD.pop(),x=>x.result.XXBTZUSD[2][0]++,x=>x.result.XXBTZUSD[0][1]='NaN',x=>x.result.XXBTZUSD[0][2]='1',x=>x.error.push('refused'),x=>{x.result.ETHUSD=x.result.XXBTZUSD;delete x.result.XXBTZUSD;}]){
    const x=payload('XBTUSD');mutate(x);assert.throws(()=>parsePublicDaily(x,'XBTUSD',T));
  }
});
test('merge keeps prefix, refuses gaps and edits',()=>{
  const a=()=>parsePublicDaily(payload('XBTUSD'),'XBTUSD',T);
  const b=()=>parsePublicDaily(payload('XBTUSD',T+DAY),'XBTUSD',T+DAY);
  assert.ok(mergeDailyCsv(a(),b()).startsWith(a()));
  assert.throws(()=>mergeDailyCsv(a(),b().replace(',101,',',102,')),/revised/);
  assert.throws(()=>mergeDailyCsv(a(),parsePublicDaily(payload('XBTUSD',T+721*DAY),'XBTUSD',T+721*DAY)),/overlap/);
});
test('initial atomic snapshot and same-day retry preserve bytes; next day appends exactly one',async t=>{
  const dir=temp(t),cfg=config(dir),a=await refreshPublicDaily(cfg);
  assert.equal(a.status,'INITIALIZED');assert.equal(a.rows,720);assert.equal(cfg.calls.length,7);
  const raw=readFileSync(join(a.snapshot,'manifest.json'));
  const b=await refreshPublicDaily(config(dir));assert.equal(b.status,'ALREADY_APPLIED');assert.deepEqual(readFileSync(join(a.snapshot,'manifest.json')),raw);
  const c=await refreshPublicDaily(config(dir,T+DAY));assert.equal(c.status,'ADVANCED');assert.equal(c.rows,721);
  assert.ok(readFileSync(join(c.snapshot,'XBTUSD_1440.csv'),'utf8').startsWith(readFileSync(join(a.snapshot,'XBTUSD_1440.csv'),'utf8')));
  assert.equal(JSON.parse(readFileSync(join(c.snapshot,'manifest.json'))).previousManifestSha256.length,64);
  assert.equal(c.productionGate,'NO_GO');assert.equal(c.realOrdersCreated,0);
});
test('failed later pair or revised history does not publish anything',async t=>{
  const dir=temp(t),a=await refreshPublicDaily(config(dir));
  for(const mutate of [(x,p)=>{if(p==='ADAUSD')x.error.push('failed');},(x,p)=>{if(p==='ADAUSD')x.result.ADAUSD[1][4]='102';}]){
    await assert.rejects(refreshPublicDaily(config(dir,T+DAY,mutate)));
    assert.deepEqual(readdirSync(dir),[a.snapshot.split('/').at(-1)]);
  }
});
test('tamper, stale clock, orphan lock, permission and oversized response refused',async t=>{
  const dir=temp(t),cfg=config(dir),a=await refreshPublicDaily(cfg);
  await assert.rejects(refreshPublicDaily(config(dir,T-DAY)),/newer/);
  mkdirSync(join(dir,'.lock'),{mode:0o700});await assert.rejects(refreshPublicDaily(config(dir)),/EEXIST/);rmSync(join(dir,'.lock'),{recursive:true});
  await assert.rejects(refreshPublicDaily({...config(dir),confirmPermitted:false}),/permission/);
  await assert.rejects(refreshPublicDaily({...config(dir),fetchImpl:async()=>new Response('x'.repeat(2000001))}),/bound/);
  writeFileSync(join(a.snapshot,'XBTUSD_1440.csv'),'changed');await assert.rejects(refreshPublicDaily(config(dir)),/hash mismatch/);
});
test('UTC rollover refuses partial snapshot',async t=>{
  const dir=temp(t);let count=0;const cfg=config(dir);
  await assert.rejects(refreshPublicDaily({...cfg,now:()=>new Date((T+DAY*(count++>1?1:0))*1000+1000)}),/rollover/);
  assert.deepEqual(readdirSync(dir),[]);
});
test('published snapshot reads directly in existing offline paper CLI',async t=>{
  const dir=temp(t),a=await refreshPublicDaily(config(dir));
  const state=join(dir,'disposable-paper');
  const r=spawnSync(process.execPath,['scripts/advance-crypto-paper-v1.mjs','--archive-dir',a.snapshot,'--state-dir',state,'--pairs','BTC/USD,ETH/USD,SOL/USD,XRP/USD,LINK/USD,LTC/USD,ADA/USD','--from',a.from,'--evaluation-from',a.through,'--through',a.through,'--completed-through',a.through,'--model','CASH','--confirm-permitted'],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);const result=JSON.parse(r.stdout);assert.equal(result.equity,10000);assert.equal(result.productionGate,'NO_GO');
});
