import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runPaperCycle} from '../src/crypto-paper-cycle-v1.mjs';
const DAY=86400,T=Date.parse('2026-12-27T00:00:00Z')/1000;
const keys={XBTUSD:'XXBTZUSD',ETHUSD:'XETHZUSD',SOLUSD:'SOLUSD',XRPUSD:'XXRPZUSD',LINKUSD:'LINKUSD',LTCUSD:'XLTCZUSD',ADAUSD:'ADAUSD'};
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'p9-cycle-')),directory=join(root,'cycle'),snapshotDirectory=join(root,'snapshots');mkdirSync(snapshotDirectory,{mode:0o700});
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {directory,snapshotDirectory,confirmPermitted:true};
}
function options(base,t=T,{fail=false,init=false}={}){
  return {...base,...(init?{evaluationFrom:'2026-12-27',model:'BREAKOUT',feeBps:25,slippageBps:25}:{}),
    now:()=>new Date(t*1000+3600000),pause:async()=>{},fetchImpl:async url=>{
      const p=url.searchParams.get('pair');const rows=Array.from({length:721},(_,i)=>{
        const ts=t-(720-i)*DAY,price=100+(ts-(T-720*DAY))/DAY/10;
        return [ts,price.toFixed(2),(price+1).toFixed(2),(price-1).toFixed(2),price.toFixed(2),price.toFixed(2),'2',3];
      });return new Response(JSON.stringify({error:fail&&p==='ADAUSD'?['failed']:[],result:{[keys[p]]:rows,last:t-DAY}}));
    }};
}
const read=(dir,file)=>JSON.parse(readFileSync(join(dir,file),'utf8'));
test('prospective freeze waits without ledger; next day opens paper state and duplicate stays byte identical',async t=>{
  const base=setup(t),a=await runPaperCycle(options(base,T,{init:true}));
  assert.equal(a.status,'WAITING_FOR_FIRST_COMPLETED_DAY');assert.equal(a.paper,null);assert.equal(existsSync(join(base.directory,'paper')),false);
  const b=await runPaperCycle(options(base,T+DAY));assert.equal(b.status,'PAPER_ADVANCED');assert.equal(b.paper.through,'2026-12-27');assert.equal(b.paper.simulatedEntries,0);
  const raw=readFileSync(join(base.directory,'paper/paper.json'));
  const c=await runPaperCycle(options(base,T+DAY));assert.equal(c.status,'ALREADY_APPLIED');assert.deepEqual(readFileSync(join(base.directory,'paper/paper.json')),raw);
  const d=await runPaperCycle(options(base,T+2*DAY));assert.equal(d.status,'PAPER_ADVANCED');assert.equal(d.paper.through,'2026-12-28');assert.equal(d.realOrdersCreated,0);
});
test('failed seventh pair records failure and does not create paper, retry succeeds on same day',async t=>{
  const base=setup(t);await runPaperCycle(options(base,T,{init:true}));
  await assert.rejects(runPaperCycle(options(base,T+DAY,{fail:true})),/refused/);
  assert.equal(read(base.directory,'health.json').phase,'INGESTION');
  assert.equal(existsSync(join(base.directory,'paper')),false);
  const r=await runPaperCycle(options(base,T+DAY));assert.equal(r.status,'PAPER_ADVANCED');
});
test('backdated start, changed config and missing permission fail closed',async t=>{
  const base=setup(t);
  await assert.rejects(runPaperCycle({...options(base,T,{init:true}),evaluationFrom:'2026-12-26'}),/current UTC day/);
  await runPaperCycle(options(base,T,{init:true}));
  await assert.rejects(runPaperCycle({...options(base),model:'CASH'}),/Frozen/);
  await assert.rejects(runPaperCycle({...options(base),confirmPermitted:false}),/permission/);
  assert.equal(read(base.directory,'config.json').model,'BREAKOUT');
});
test('missed first completed day refuses retrospective paper initialization',async t=>{
  const base=setup(t);await runPaperCycle(options(base,T,{init:true}));
  await assert.rejects(runPaperCycle(options(base,T+2*DAY)),/Missed first/);
  assert.equal(existsSync(join(base.directory,'paper')),false);
});
test('missed later day leaves existing ledger unchanged',async t=>{
  const base=setup(t);await runPaperCycle(options(base,T,{init:true}));await runPaperCycle(options(base,T+DAY));
  const raw=readFileSync(join(base.directory,'paper/paper.json'));
  await assert.rejects(runPaperCycle(options(base,T+3*DAY)),/Missed or stale/);
  assert.deepEqual(readFileSync(join(base.directory,'paper/paper.json')),raw);
});
test('orphan lock and nested data roots refuse',async t=>{
  const base=setup(t);await runPaperCycle(options(base,T,{init:true}));
  mkdirSync(join(base.directory,'.lock'),{mode:0o700});
  await assert.rejects(runPaperCycle(options(base)),/EEXIST/);
  await assert.rejects(runPaperCycle({...options(base),snapshotDirectory:base.directory}),/separate/);
});
test('paper lock after data publication refuses, then same-date recovery applies exactly once',async t=>{
  const base=setup(t);await runPaperCycle(options(base,T,{init:true}));
  mkdirSync(join(base.directory,'paper'),{mode:0o700});mkdirSync(join(base.directory,'paper/.lock'),{mode:0o700});
  await assert.rejects(runPaperCycle(options(base,T+DAY)),/locked/);
  assert.equal(read(base.directory,'health.json').phase,'PAPER');
  rmSync(join(base.directory,'paper/.lock'),{recursive:true});
  const b=await runPaperCycle(options(base,T+DAY));assert.equal(b.ingestion.status,'ALREADY_APPLIED');assert.equal(b.status,'PAPER_ADVANCED');
  const c=await runPaperCycle(options(base,T+DAY));assert.equal(c.status,'ALREADY_APPLIED');
});
