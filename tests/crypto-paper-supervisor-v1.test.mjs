import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,existsSync,rmSync,writeFileSync,rmdirSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runPaperCycle} from '../src/crypto-paper-cycle-v1.mjs';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {inspectPaperOperations} from '../src/crypto-paper-operations-v1.mjs';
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

import {pathToFileURL} from 'node:url';
async function harness(t){
  const b=setup(t), root=join(b.directory,'..'),reports=join(root,'reports');
  const today=Math.floor(Date.now()/1000/DAY)*DAY;
  const evaluationFrom=new Date((today-DAY)*1000).toISOString().slice(0,10);
  await runPaperCycle({...options(b,today-DAY,{init:true}),evaluationFrom});
  mkdirSync(reports,{mode:0o700});
  const preload=join(root,'fixture.mjs');
  // Test process only. Replace public HTTP before the worker module loads.
  writeFileSync(preload,`
    import fs from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    const T=${T}, DAY=${DAY}, keys=${JSON.stringify(keys)};
    ${options.toString()}
    const mock=options({},${today}).fetchImpl;
    const marker=${JSON.stringify(join(root,'crashed'))};
    function crash(){
      if(fs.existsSync(marker)&&process.env.FAULT!=='repeat')return;
      fs.writeFileSync(marker,'1');
      process.kill(process.pid,'SIGKILL');
    }
    globalThis.fetch=async url=>{
      if(process.env.FAULT==='fetch'||process.env.FAULT==='repeat')crash();
      if(process.env.FAULT==='provider')throw Error('private-provider-detail');
      return mock(url);
    };
    const original=fs.renameSync;
    fs.renameSync=(a,b)=>{
      original(a,b);
      if(b.endsWith('/paper.json')&&process.env.FAULT==='commit'){
        fs.copyFileSync(b,marker+'.checkpoint');
        crash();
      }
    };
    syncBuiltinESMExports();
  `);
  function invoke(fault='',args=['--confirm-permitted','--report-dir',reports,'--retry-crash']){
    return spawnSync('python3',['-B','scripts/supervise-crypto-paper-v1.py',
      '--cycle-dir',b.directory,'--snapshot-dir',b.snapshotDirectory,...args],
      {cwd:new URL('..',import.meta.url),encoding:'utf8',timeout:45000,
       env:{...process.env,NODE_OPTIONS:'--import='+pathToFileURL(preload).href,FAULT:fault}});
  }
  return {b,root,reports,invoke,ledger:join(b.directory,'paper/paper.json')};
}
test('real supervisor recovers a killed worker after ledger rename and verifies exact replay',linux,async t=>{
  const {root,reports,invoke,ledger}=await harness(t);
  const r=invoke('commit');
  assert.equal(r.status,0,r.stderr+r.stdout);
  const q=JSON.parse(r.stdout);
  assert.equal(q.status,'OK');assert.equal(q.workerAttempts,2);
  assert.equal(q.cycleStatus,'ALREADY_APPLIED');
  assert.deepEqual(q.recoveredLocks,['cycle','paper']);
  assert.match(r.stderr,/P9_PAPER_RECOVERED/);
  assert.deepEqual(readFileSync(ledger),readFileSync(join(root,'crashed.checkpoint')));
  const files=readdirSync(reports);assert.equal(files.length,1);
  assert.deepEqual(read(reports,files[0]),q);
  assert.equal(statSync(join(reports,files[0])).mode&0o077,0);
  const check=invoke('provider',['--check-only']);
  assert.equal(check.status,0,check.stderr);assert.equal(JSON.parse(check.stdout).status,'HEALTHY');
  assert.equal(readdirSync(reports).length,1);
});
test('supervisor bounds retries, watchdog leaves locks alone and next call recovers',linux,async t=>{
  const {b,invoke,ledger,reports}=await harness(t);
  const r=invoke('repeat');assert.equal(r.status,2,r.stdout+r.stderr);
  assert.equal(JSON.parse(r.stdout).workerAttempts,2);assert.match(r.stderr,/P9_PAPER_ALERT REVIEW_REQUIRED/);
  assert.equal(existsSync(ledger),false);
  const lock=join(b.directory,'.lock','owner.json'),original=readFileSync(lock);
  const check=invoke('', ['--check-only']);
  assert.equal(check.status,2);assert.match(check.stderr,/P9_PAPER_ALERT LOCKED_OR_INTERRUPTED/);
  assert.deepEqual(readFileSync(lock),original);assert.equal(readdirSync(reports).length,1);
  const recovered=invoke();assert.equal(recovered.status,0,recovered.stderr+recovered.stdout);
  assert.equal(JSON.parse(recovered.stdout).cycleStatus,'PAPER_ADVANCED');
  assert.equal(JSON.parse(recovered.stdout).workerAttempts,1);
  assert.equal(readdirSync(reports).length,2);
});
test('ordinary provider rejection is never retried and alerts omit raw diagnostics',linux,async t=>{
  const {invoke,ledger,reports}=await harness(t);
  const r=invoke('provider');assert.equal(r.status,2);
  assert.equal(JSON.parse(r.stdout).workerAttempts,1);assert.equal(existsSync(ledger),false);
  assert.match(r.stderr,/P9_PAPER_ALERT/);
  assert.doesNotMatch(r.stdout+r.stderr+readFileSync(join(reports,readdirSync(reports)[0]),'utf8'),/private-provider-detail/);
  assert.equal(invoke('', ['--check-only','--retry-crash']).status,2);
  assert.equal(invoke('', ['--report-dir',reports]).status,2);
  assert.equal(readdirSync(reports).length,1);
});
test('ambiguous identities, reboot and invalid settings preserve every lock',linux,async t=>{
  const {b,invoke,reports,ledger}=await harness(t);
  const lock=join(b.directory,'.lock'),marker=join(lock,'owner.json');
  mkdirSync(lock,{mode:0o700});
  const r=py(`print(json.dumps(dict(schema="project9-managed-lock-v1",pid=2100000000,
    start="1234",boot=m.boot(),pidNamespace=m.os.readlink("/proc/self/ns/pid"))))`,b);
  const owner=JSON.parse(r.stdout);
  const cfg=read(b.directory,'config.json');
  for(const change of [{boot:'another-boot'},{pidNamespace:'unknown'},{pid:process.pid,start:'0'},{pid:true},{}]){
    writeFileSync(marker,JSON.stringify({...owner,...change}),{mode:0o600});
    if(!Object.keys(change).length)writeFileSync(join(b.directory,'config.json'),JSON.stringify({...cfg,realOrdersCreated:false}));
    const before=readFileSync(marker),res=invoke('provider');
    assert.equal(res.status,2);assert.equal(JSON.parse(res.stdout).workerAttempts,0);
    assert.deepEqual(readFileSync(marker),before);
  }
  assert.equal(existsSync(ledger),false);assert.equal(readdirSync(reports).length,5);
});
test('unsafe receipt root and missed first day refuse to run',linux,async t=>{
  const {b,invoke,ledger,reports}=await harness(t);
  const res=invoke('provider',['--report-dir',b.directory,'--confirm-permitted']);
  assert.equal(res.status,1);assert.match(res.stderr,/SUPERVISOR_REFUSED/);
  const cfg=read(b.directory,'config.json');
  writeFileSync(join(b.directory,'config.json'),JSON.stringify({...cfg,evaluationFrom:'2000-01-01'}));
  const failure=invoke('provider');assert.equal(failure.status,2);
  assert.equal(JSON.parse(failure.stdout).workerAttempts,0);assert.match(failure.stderr,/Missed initial day/);
  assert.equal(existsSync(ledger),false);assert.equal(readdirSync(reports).length,1);
});
