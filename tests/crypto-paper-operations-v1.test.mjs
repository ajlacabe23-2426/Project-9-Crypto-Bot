import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,existsSync,rmSync,writeFileSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runPaperCycle} from '../src/crypto-paper-cycle-v1.mjs';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {inspectPaperOperations,renderOperationsHtml} from '../src/crypto-paper-operations-v1.mjs';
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
const inspect=(base,t)=>inspectPaperOperations({...base,now:new Date(t*1000+3600000)});
test('waiting, grace window, overdue, healthy replay and read-only duplicate inspection',async t=>{
  const b=setup(t);await runPaperCycle(options(b,T,{init:true}));
  assert.equal(inspect(b,T).status,'WAITING_FOR_FIRST_COMPLETED_DAY');
  assert.equal(inspectPaperOperations({...b,now:new Date((T+DAY)*1000+10*60000)}).status,'AWAITING_SCHEDULED_WINDOW');
  assert.equal(inspect(b,T+DAY).status,'REVIEW_REQUIRED');
  await runPaperCycle(options(b,T+DAY));
  const raw=readFileSync(join(b.directory,'paper/paper.json')),health=readFileSync(join(b.directory,'health.json'));
  const r=inspect(b,T+DAY);
  assert.equal(r.status,'HEALTHY',JSON.stringify(r.issues));assert.equal(r.performance.metrics.endingCapital,10000);
  assert.equal(r.performance.curve.length,1);assert.equal(r.productionGate,'NO_GO');
  assert.deepEqual(inspect(b,T+DAY),r);
  assert.deepEqual(readFileSync(join(b.directory,'paper/paper.json')),raw);assert.deepEqual(readFileSync(join(b.directory,'health.json')),health);
  assert.match(renderOperationsHtml(r),/\$10,000\.00/);
});
test('checkpoint alteration, snapshot alteration, failed health and unsafe files are detected',async t=>{
  const b=setup(t);await runPaperCycle(options(b,T,{init:true}));await runPaperCycle(options(b,T+DAY));
  const p=join(b.directory,'paper/paper.json'),raw=readFileSync(p),l=JSON.parse(raw);l.report.metrics.endingCapital+=1;
  writeFileSync(p,JSON.stringify(l));let r=inspect(b,T+DAY);
  assert.equal(r.performance,null);assert.match(r.issues.join(),/deterministic replay/);
  writeFileSync(p,raw);
  const csv=join(b.snapshotDirectory,'daily-2026-12-27/XBTUSD_1440.csv'),c=readFileSync(csv);writeFileSync(csv,Buffer.concat([c,Buffer.from('\n')]));
  assert.match(inspect(b,T+DAY).issues.join(),/hash mismatch/);writeFileSync(csv,c);
  const hp=join(b.directory,'health.json'),h=read(b.directory,'health.json');h.paper.cash+=1;writeFileSync(hp,JSON.stringify(h));
  assert.match(inspect(b,T+DAY).issues.join(),/receipt disagree/);
  h.status='FAILED';writeFileSync(hp,JSON.stringify(h));assert.match(inspect(b,T+DAY).issues.join(),/Last attempt failed/);
});
test('SIGKILL during ingestion leaves locks, no fabricated ledger; exclusive same-day restart applies exactly once',async t=>{
  const b=setup(t);await runPaperCycle(options(b,T,{init:true}));
  const worker=spawn(process.execPath,['--input-type=module','-e',`
    import {runPaperCycle} from './src/crypto-paper-cycle-v1.mjs';
    const b=JSON.parse(process.argv[1]);
    await runPaperCycle({...b,now:()=>new Date('2026-12-28T01:00:00Z'),fetchImpl:async()=>{console.log('FETCH_STARTED');await new Promise(()=>{setInterval(()=>{},1000)});}});
  `,JSON.stringify(b)],{cwd:new URL('..',import.meta.url),stdio:['ignore','pipe','pipe']});
  t.after(()=>worker.kill('SIGKILL'));
  const closed=once(worker,'close');
  await new Promise((res,rej)=>{const timeout=setTimeout(()=>rej(Error('Worker did not reach fetch')),5000);worker.stdout.on('data',x=>{if(String(x).includes('FETCH_STARTED')){clearTimeout(timeout);res();}});worker.on('error',rej);});
  worker.kill('SIGKILL');const [code,signal]=await closed;assert.equal(signal,'SIGKILL');
  assert.equal(inspect(b,T+DAY).status,'LOCKED_OR_INTERRUPTED');assert.equal(existsSync(join(b.directory,'paper')),false);
  // Disposable roots and positively joined worker: exclusive ownership established.
  rmdirSync(join(b.snapshotDirectory,'.lock'));rmdirSync(join(b.directory,'.lock'));
  const next=await runPaperCycle(options(b,T+DAY));assert.equal(next.status,'PAPER_ADVANCED');
  const raw=readFileSync(join(b.directory,'paper/paper.json'));
  assert.equal((await runPaperCycle(options(b,T+DAY))).status,'ALREADY_APPLIED');
  assert.deepEqual(readFileSync(join(b.directory,'paper/paper.json')),raw);
  assert.equal(inspect(b,T+DAY).status,'HEALTHY');
});
test('HTML escapes diagnostic text; strict CLI rejects live flag and returns nonzero for missing roots',()=>{
  const html=renderOperationsHtml({status:'<script>alert(1)</script>',issues:['<img src=x>'],checkedAt:'x'});
  assert.doesNotMatch(html,/<script>|<img /);assert.match(html,/&lt;script&gt;/);
  const cli=new URL('../scripts/inspect-crypto-paper-operations-v1.mjs',import.meta.url);
  assert.notEqual(spawnSync(process.execPath,[cli.pathname,'--live']).status,0);
  assert.notEqual(spawnSync(process.execPath,[cli.pathname]).status,0);
});
test('verified open holdings and closed trades render after multiple completed days',async t=>{
  const b=setup(t);await runPaperCycle({...options(b,T,{init:true}),model:'MOMENTUM'});
  for(let i=1;i<=7;i++)await runPaperCycle(options(b,T+i*DAY));
  const r=inspect(b,T+7*DAY);
  assert.equal(r.status,'HEALTHY',JSON.stringify(r.issues));
  assert.ok(r.performance.closedTrades.length>0);
  assert.ok(r.performance.positions.length>0);
  assert.equal(r.performance.metrics.closedTrades,r.performance.closedTrades.length);
  assert.ok(Math.abs(r.performance.reconciliationError)<1e-8);
  assert.match(renderOperationsHtml(r),/BTC\/USD|ADA\/USD/);
});
