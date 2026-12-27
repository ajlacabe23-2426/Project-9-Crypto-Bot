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
const linux={skip:process.platform!=='linux'};
const py=(script,b)=>spawnSync('python3',['-B','-c',`
import importlib.util,sys,json
from pathlib import Path
s=importlib.util.spec_from_file_location('supervisor','scripts/supervise-crypto-paper-v1.py')
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
b=json.loads(sys.argv[1]);c=Path(b['directory']);d=Path(b['snapshotDirectory'])
`+script,JSON.stringify(b)],{cwd:new URL('..',import.meta.url),encoding:'utf8'});
test('managed SIGKILL is reclaimed exclusively; retry produces identical checkpoint on duplicate',linux,async t=>{
  const b=setup(t);await runPaperCycle(options(b,T,{init:true}));
  const worker=spawn(process.execPath,['--input-type=module','-e',`
    import {runPaperCycle} from './src/crypto-paper-cycle-v1.mjs';
    import {enableManagedLockMarkers} from './src/crypto-managed-lock-v1.mjs';
    enableManagedLockMarkers();
    const b=JSON.parse(process.argv[1]);
    await runPaperCycle({...b,now:()=>new Date('2026-12-28T01:00:00Z'),fetchImpl:async()=>{console.log('FETCH_STARTED');await new Promise(()=>{setInterval(()=>{},1000)});}});
  `,JSON.stringify(b)],{cwd:new URL('..',import.meta.url),stdio:['ignore','pipe','pipe']});
  t.after(()=>worker.kill('SIGKILL'));const closed=once(worker,'close');
  await new Promise((res,rej)=>{const timeout=setTimeout(()=>rej(Error('Worker did not reach fetch')),5000);worker.stdout.on('data',x=>{if(String(x).includes('FETCH_STARTED')){clearTimeout(timeout);res();}});worker.on('error',rej);});
  const recover=`
fds=[m.gate(p) for p in sorted((c,d))]
print(json.dumps(m.recover_locks(c,d)))
`;
  const live=py(recover,b);assert.notEqual(live.status,0);assert.match(live.stderr,/still active/);
  worker.kill('SIGKILL');assert.equal((await closed)[1],'SIGKILL');
  assert.equal(inspect(b,T+DAY).status,'LOCKED_OR_INTERRUPTED');
  const dead=py(recover,b);assert.equal(dead.status,0,dead.stderr);assert.deepEqual(JSON.parse(dead.stdout),['cycle','snapshot']);
  assert.equal((await runPaperCycle(options(b,T+DAY))).status,'PAPER_ADVANCED');
  const raw=readFileSync(join(b.directory,'paper/paper.json'));
  assert.equal((await runPaperCycle(options(b,T+DAY))).status,'ALREADY_APPLIED');
  assert.deepEqual(readFileSync(join(b.directory,'paper/paper.json')),raw);
});
test('legacy lock and unexpected staging remain untouched; kernel contention fails',linux,async t=>{
  const b=setup(t);await runPaperCycle(options(b,T,{init:true}));
  mkdirSync(join(b.directory,'.lock'),{mode:0o700});
  let r=py('fds=[m.gate(p) for p in sorted((c,d))]\nm.recover_locks(c,d)',b);
  assert.notEqual(r.status,0);assert.match(r.stderr,/Unknown or partial/);assert.ok(existsSync(join(b.directory,'.lock')));
  r=py('fd=m.gate(c)\nm.gate(c)',b);assert.notEqual(r.status,0);assert.match(r.stderr,/BlockingIOError/);
  rmdirSync(join(b.directory,'.lock'));mkdirSync(join(b.snapshotDirectory,'.stage-test'),{mode:0o700});
  r=py('fds=[m.gate(p) for p in sorted((c,d))]\nm.recover_locks(c,d)',b);
  assert.notEqual(r.status,0);assert.match(r.stderr,/Interrupted snapshot staging/);
});
test('failure receipt persisted privately without state mutation or external connection',linux,async t=>{
  const b=setup(t);await runPaperCycle(options(b,T,{init:true}));
  const r=py(`
reports=c.parent/'reports';reports.mkdir(mode=0o700)
# Current wall clock differs from fixture date; force an invalid config path
# through a held kernel gate instead, without contacting the provider.
fd=m.gate(c)
r=m.run_supervisor(c,d,reports,'/not-used')
m.write_receipt(reports,r)
print(json.dumps(r))
`,b);
  assert.equal(r.status,0,r.stderr);const q=JSON.parse(r.stdout);
  assert.equal(q.status,'REVIEW_REQUIRED');assert.equal(q.reason,'BlockingIOError');assert.equal(q.productionGate,'NO_GO');
  assert.equal(existsSync(join(b.directory,'paper')),false);
});
test('kernel lease survives parent descriptor closure while inherited worker holds it',linux,async t=>{
  const b=setup(t);
  mkdirSync(b.directory,{mode:0o700});
  const worker=py(`
import subprocess,os
fd=m.gate(c)
child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(2)'],pass_fds=(fd,),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
os.close(fd)
try:
 m.gate(c)
except BlockingIOError:
 print('HELD')
else:
 raise RuntimeError('gate unexpectedly free')
child.wait()
fd=m.gate(c);os.close(fd)
print('RELEASED')
`,b);
  assert.equal(worker.status,0,worker.stderr);
  assert.equal(worker.stdout,'HELD\nRELEASED\n');
});
