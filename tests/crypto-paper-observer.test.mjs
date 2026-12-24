import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync,statSync,unlinkSync,readFileSync,writeFileSync,
  mkdirSync,copyFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {observePaper} from '../src/crypto-paper-observer.mjs';

const day = 86400000, epoch = Date.UTC(2025,0,1);
function mockFeed(n, edit=()=>{}) {
  return async (url,options) => {
    assert.equal(url.origin + url.pathname,'https://api.kraken.com/0/public/OHLC');
    assert.equal(url.searchParams.get('interval'),'1440');
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.deepEqual(options.headers,{Accept:'application/json'});
    const pair = url.searchParams.get('pair');
    assert.ok(['XBTUSD','ETHUSD'].includes(pair));
    const rows = Array.from({length:81},(_,i) => {
      const d=n-80+i;
      const p=pair==='XBTUSD'?100+d:300;
      return [(epoch+day*d)/1000,String(p),String(p+0.8),String(p-1),String(p+0.5),String(p),'7',12];
    });
    edit(rows,pair);
    return {ok:true,json:async()=>({error:[],result:{[pair]:rows,last:1}})};
  };
}

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(),'paper-observer-'));
  t.after(()=>rmSync(home,{force:true,recursive:true}));
  return home;
}
function harness(t) {
  const home=sandbox(t), file=join(home,'journal.sqlite');
  function run(n,mode='tick',edit,options={}) {
    return observePaper({file,mode,commit:'a'.repeat(40),
      now:()=>new Date(epoch+day*n+60000),fetchImpl:mockFeed(n,edit),...options});
  }
  return {file,run,home};
}

test('enroll latest closed day only, exclude unfinished bar, status is offline and duplicate checks are idempotent',async t=>{
  const {file,run}=harness(t);
  const start=await run(80,'init');
  assert.equal(start.daysRecorded,1);
  assert.equal(start.pairs[0].pendingSince,new Date(epoch+79*day).toISOString());
  assert.equal(start.pairs[1].pendingSince,null);
  assert.equal(start.pairs[0].closedWindows,0);
  assert.equal(start.realOrdersCreated,0);
  assert.equal(start.productionGate,'NO_GO');
  assert.equal(statSync(file).mode & 0o777,0o600);
  const duplicate=await run(80,'tick',rows=>{rows.at(-1)[2]='1000000';});
  assert.deepEqual(duplicate,{...start,action:'ALREADY_RECORDED'});
  const status=await run(81,'status',null,{fetchImpl:()=>assert.fail('status used network')});
  assert.deepEqual(status,{...start,action:'STATUS',current:false});
});

test('cold restart on each day, no overlapping windows, next open through day five with modeled costs',async t=>{
  const {run}=harness(t);
  await run(80,'init');
  for(let n=81;n<85;n++) assert.equal((await run(n)).pairs[0].closedWindows,0);
  const {pairs}=await run(85);
  assert.equal(pairs[0].closedWindows,1);
  const trade=pairs[0].latestOutcome;
  assert.equal(trade.entry,180);
  assert.equal(trade.exit,184.5);
  const expected=100*(184.5*0.999**2/(180*1.001**2)-1);
  assert.ok(Math.abs(trade.cashOutlayReturnPct-expected)<1e-10);
  assert.equal(trade.exitDay,pairs[0].pendingSince);
  assert.equal(pairs[1].closedWindows,0);
  for(let n=86;n<=90;n++) await run(n);
  assert.equal((await run(90,'status')).pairs[0].closedWindows,2);
});

test('missed day interrupts open observations, never manufactures a result or a catch-up setup',async t=>{
  const {run}=harness(t);
  await run(80,'init');
  const r=await run(86);
  assert.equal(r.daysRecorded,2);
  assert.equal(r.pairs[0].closedWindows,0);
  assert.equal(r.pairs[0].interrupted,1);
  assert.equal(r.missedDays,5);
  assert.equal(r.pairs[0].pendingSince,r.latestCompletedDay);
  await assert.rejects(run(84),/backwards/);
});

test('invalid, stale, incomplete and gapped observations cannot initialize a journal',async t=>{
  const {run,file}=harness(t);
  for(const edit of [
    rows=>rows.splice(35,1),
    rows=>rows.pop(),
    rows=>{rows.at(-2)[7]=0;},
    rows=>{rows[40][2]='0';},
    rows=>{rows[8][0]=rows[7][0];},
    rows=>{rows.at(-1)[0]+=86400;}
  ]) {
    await assert.rejects(run(80,'init',edit));
    assert.equal(existsSync(file),false);
  }
  await assert.rejects(run(80,'init',null,{fetchImpl:mockFeed(79)}),/fresh/);
  assert.equal(existsSync(file),false);
});

test('ETH failure or edited BTC warmup bar never commits a partial day',async t=>{
  const {run,file}=harness(t);
  await run(80,'init');
  const before=readFileSync(file);
  await assert.rejects(run(81,'tick',(rows,pair)=>{if(pair==='ETHUSD')rows.splice(40,1);}),/fresh/);
  await assert.rejects(run(81,'tick',(rows,pair)=>{if(pair==='XBTUSD')rows[44][5]=rows[44][2];}),/changed/);
  await assert.rejects(run(80,'tick',rows=>{rows.at(-2)[7]=99;}),/changed/);
  assert.deepEqual(readFileSync(file),before);
  assert.equal((await run(81)).daysRecorded,2);
});

test('reject rollover, transport errors and unsupported operations',async t=>{
  const {run,file}=harness(t);
  let calls=0;
  await assert.rejects(run(80,'init',undefined,{now:()=>new Date(epoch+day*(++calls>2?81:80))}),/rollover/);
  await assert.rejects(run(80,'init',undefined,{fetchImpl:async()=>({ok:false,status:503})}),/503/);
  await assert.rejects(run(80,'live'),/Unknown/);
  assert.equal(existsSync(file),false);
});

test('missing, aliased or corrupted journals fail closed, including on restart',async t=>{
  const {run,file}=harness(t);
  await assert.rejects(run(80),/Missing/);
  await run(80,'init');
  const db=new DatabaseSync(file);
  db.exec("UPDATE days SET record=replace(record,'true','false')");
  db.close();
  await assert.rejects(run(81),/integrity/);
  await assert.rejects(run(81,'status'),/integrity/);
  unlinkSync(file);
  await assert.rejects(run(81),/Missing/);
  symlinkSync(import.meta.filename,file);
  await assert.rejects(run(81,'init'),/Unsafe/);
});

test('overlapping requests serialize to one committed pair of observations',async t=>{
  const {run}=harness(t);
  await run(80,'init');
  const results=await Promise.all([run(81),run(81)]);
  assert.deepEqual(results.map(r=>r.action).sort(),['ALREADY_RECORDED','RECORDED']);
  assert.equal((await run(81,'status')).daysRecorded,2);
});

// Exercise the Ubuntu entry point with an isolated HOME, disposable Git repo,
// mock service manager and mock user crontab. No real scheduler or HTTP calls.
test('Ubuntu wrapper starts once, pins the revision, retries, pauses and preserves unrelated jobs',
  {skip:process.platform!=='linux'||process.getuid()===0},t=>{
  const home=sandbox(t), cwd=join(home,'code'), bin=join(home,'bin');
  const script='deploy/digitalocean/paper.sh';
  for(const path of [bin,join(cwd,'deploy/digitalocean')]) mkdirSync(path,{recursive:true});
  copyFileSync(resolve(script),join(cwd,script));
  const write=(name,body)=>writeFileSync(join(bin,name),'#!/bin/bash\nset -eu\n'+body+'\n',{mode:0o700});
  write('systemctl','test "$3" = cron');
  write('node','echo "$2 $3" >> "$HOME/calls"\nif test -e "$HOME/fail"; then exit 2; fi');
  write('crontab','if test "$1" = -l; then cat "$HOME/jobs"; else cp "$1" "$HOME/jobs"; fi');
  const jobs=join(home,'jobs'), other='12 1 * * * echo unrelated\n';
  writeFileSync(jobs,other);
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
  git('init','-q');
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
  const sha=git('rev-parse','HEAD');
  const cmd=(args,ok=true)=>{
    const r=spawnSync('bash',[script,...args],{cwd,encoding:'utf8',
      env:{...process.env,HOME:home,PATH:bin+':'+process.env.PATH}});
    assert.equal(r.status===0,ok,r.stderr+' '+r.stdout);
    return r.stdout;
  };
  cmd(['live'],false);
  writeFileSync(join(home,'fail'),'');
  cmd(['start'],false);
  assert.equal(readFileSync(jobs,'utf8'),other);
  unlinkSync(join(home,'fail'));
  cmd(['start']); cmd(['start']);
  const list=readFileSync(jobs,'utf8');
  assert.equal(list.split('# project9-crypto-paper-v1').length,2);
  assert.ok(list.includes('7 * * * * ') && list.includes('tick '+sha));
  cmd(['tick','b'.repeat(40)],false);
  cmd(['tick',sha]);
  assert.ok(cmd(['status']).includes(sha));
  assert.match(readFileSync(join(home,'calls'),'utf8'),/init .*\ninit .*\ntick .*\ntick .*\nstatus /);
  cmd(['stop']);
  assert.equal(readFileSync(jobs,'utf8').trim(),other.trim());
  const calls=readFileSync(join(home,'calls'),'utf8');
  cmd(['tick',sha]);
  assert.equal(readFileSync(join(home,'calls'),'utf8'),calls);
});

test('real CLI cold processes share private state and reject unexpected arguments offline',
  {skip:process.platform!=='linux'||process.getuid()===0},t=>{
  const home=sandbox(t), fixture=join(home,'offline.mjs');
  mkdirSync(join(home,'.project9-crypto-paper'),{mode:0o700});
  writeFileSync(fixture,[
    "import assert from 'node:assert/strict';",
    'const day=86400000, epoch=Date.UTC(2025,0,1);',
    mockFeed.toString(),
    'globalThis.fetch = mockFeed(Math.floor((Date.now()-epoch)/day));'
  ].join('\n'));
  const cli=(...args)=>spawnSync(process.execPath,['--import',fixture,
    'scripts/observe-crypto-paper.mjs',...args],{encoding:'utf8',env:{HOME:home}});
  const commit='a'.repeat(40);
  for(const [mode,expected] of [['init','RECORDED'],['tick','ALREADY_RECORDED'],['status','STATUS']]){
    const r=cli(mode,commit);
    assert.equal(r.status,0,r.stderr);
    const data=JSON.parse(r.stdout);
    assert.equal(data.action,expected);
    assert.equal(data.current,true);
    assert.equal(data.daysRecorded,1);
  }
  assert.notEqual(cli('init',commit,'--live').status,0);
});
