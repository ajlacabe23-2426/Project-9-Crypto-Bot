import test from 'node:test';
import assert from 'node:assert/strict';
import {realpathSync,mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync,rmdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runPaperCycle} from '../src/crypto-paper-cycle-v1.mjs';
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
const DAY=86400,T=Date.parse('2026-12-27T00:00:00Z')/1000;
const keys={XBTUSD:'XXBTZUSD',ETHUSD:'XETHZUSD',SOLUSD:'SOLUSD',XRPUSD:'XXRPZUSD',LINKUSD:'LINKUSD',LTCUSD:'XLTCZUSD',ADAUSD:'ADAUSD'};
function setup(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'p9-cycle-'))),directory=join(root,'cycle'),snapshotDirectory=join(root,'snapshots');mkdirSync(snapshotDirectory,{mode:0o700});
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

import {createMonitor,readDashboard,projectDashboard} from '../src/crypto-dashboard-v1.mjs';
import {createDashboardServer} from '../scripts/serve-crypto-dashboard-v1.mjs';
import {request} from 'node:http';
const at=i=>new Date((T+i*DAY)*1000+3600000);
test('read-only dashboard reconciles simulated positions, journal and aligned gross BTC',async t=>{
  const b=setup(t);
  await runPaperCycle({...options(b,T,{init:true}),model:'MOMENTUM'});
  const waiting=readDashboard(b,at(0));
  assert.equal(waiting.status,'WAITING_FOR_FIRST_COMPLETED_DAY');
  assert.equal(waiting.portfolio,null);
  for(let i=1;i<=7;i++)await runPaperCycle(options(b,T+i*DAY));
  const ledger=join(b.directory,'paper/paper.json'),before=readFileSync(ledger);
  const r=readDashboard(b,at(7)),p=r.portfolio;
  assert.equal(r.status,'HEALTHY');assert.equal(r.productionGate,'NO_GO');
  assert.equal(p.positions.length,2);assert.equal(p.trades.length,2);
  assert.equal(p.entryCap,50);assert.equal(p.hold,5);assert.equal(p.haltAt,15);
  assert.equal(p.curve.length,7);assert.equal(p.curve[0].btc,10000);
  assert.ok(Math.abs(p.curve[6].btc-10000*172.6/172)<1e-6);
  assert.ok(Math.abs(p.start+p.positions.reduce((s,x)=>s+x.pnl,0)+p.trades.reduce((s,x)=>s+x.netProfit,0)-p.equity)<1e-7);
  assert.ok(!JSON.stringify(r).includes(b.directory));assert.deepEqual(readFileSync(ledger),before);
  assert.equal(readDashboard(b,at(8)).portfolio,null);
  mkdirSync(join(b.directory,'.lock'));
  assert.equal(readDashboard(b,at(7)).status,'LOCKED_OR_INTERRUPTED');
  rmdirSync(join(b.directory,'.lock'));
  writeFileSync(ledger,'{}');
  assert.equal(readDashboard(b,at(7)).portfolio,null);
});
test('unsafe or unverified inputs never surface a balance',()=>{
  const r=projectDashboard({status:'HEALTHY',productionGate:'GO',performance:{cash:9999}});
  assert.equal(r.status,'REVIEW_REQUIRED');assert.equal(r.portfolio,null);
});
test('monitor suppresses duplicate alerts and brief locks, reports first close, recovery and risk halt',()=>{
  let status='WAITING_FOR_FIRST_COMPLETED_DAY',portfolio=null;
  const emitted=[],poll=createMonitor(()=>({status,portfolio,checkedAt:at(1).toISOString()}),x=>emitted.push(x));
  poll();status='HEALTHY';portfolio={through:'2026-12-27',events:[],halted:false};poll();poll();
  status='LOCKED_OR_INTERRUPTED';poll();status='HEALTHY';poll();
  assert.deepEqual(emitted,['DAY_COMPLETE']);
  status='LOCKED_OR_INTERRUPTED';poll();poll();poll();
  status='REVIEW_REQUIRED';poll();poll();
  status='HEALTHY';portfolio={through:'2026-12-28',events:[{type:'ENTRY',date:'2026-12-28',pair:'BTC/USD'}],halted:true};
  poll();const r=poll();
  assert.deepEqual(emitted,['DAY_COMPLETE','LOCKED_OR_INTERRUPTED','REVIEW_REQUIRED','RECOVERED','HALT','ENTRY','DAY_COMPLETE']);
  assert.equal(r.messages[1].detail,'BTC');assert.equal(r.messages.length,7);
  for(let i=0;i<70;i++){status=i%2?'HEALTHY':'REVIEW_REQUIRED';poll();}
  assert.equal(poll().messages.length,50);
});
test('loopback viewer requires token, denies hostile hosts, stale data, unexpected paths and writes',async t=>{
  let view={checkedAt:new Date().toISOString(),portfolio:{cash:12345.67}};
  const {server,key}=createDashboardServer(()=>view);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  function get(path='/api/portfolio',headers={},method='GET'){
    return new Promise((res,rej)=>request({host:'127.0.0.1',port:server.address().port,method,path,headers},r=>{
      let body='';r.on('data',s=>body+=s);r.on('end',()=>res({code:r.statusCode,h:r.headers,body}));
    }).on('error',rej).end());
  }
  const auth={Authorization:'Bearer '+key},page=await get('/');
  assert.equal(page.code,200);assert.ok(!page.body.includes(key)&&!page.body.includes('12345.67'));
  assert.match(page.h['content-security-policy'],/frame-ancestors 'none'/);
  assert.equal((await get()).code,401);assert.equal((await get(undefined,{Authorization:'Bearer '+'.'.repeat(43)})).code,401);
  for(const headers of [{Host:'example.org'},{Origin:'https://example.org'}])
    assert.equal((await get(undefined,{...auth,...headers})).code,403);
  assert.equal((await get('/api/portfolio?token=x',auth)).code,404);
  assert.equal((await get(undefined,auth,'POST')).code,405);
  const ok=await get(undefined,auth);assert.equal(ok.code,200);
  assert.equal(ok.h['cache-control'],'no-store');assert.deepEqual(JSON.parse(ok.body),view);
  view.checkedAt=at(-10000).toISOString();assert.equal((await get(undefined,auth)).code,503);
  view=null;assert.equal((await get(undefined,auth)).code,503);
});
test('dashboard CLI refuses live switches and missing arguments',()=>{
  for(const args of [[],['--live']]){
    const r=spawnSync(process.execPath,['scripts/serve-crypto-dashboard-v1.mjs',...args],{encoding:'utf8'});
    assert.equal(r.status,1);assert.equal(r.stdout,'');
  }
});

import {runStudy,outcomes} from '../scripts/crypto-study-v2.mjs';
test('study consumes the seven-market cycle snapshot with unmodified file hashes',async t=>{
  const b=setup(t);
  await runPaperCycle(options(b,T,{init:true}));
  const result=runStudy(join(b.snapshotDirectory,'daily-2026-12-26'));
  assert.equal(result.holdout.through,'2026-12-26');
  assert.equal(result.syntheticDrill.length,2);
});
const chrome=['google-chrome','chromium','chromium-browser'].find(bin=>
  spawnSync(bin,['--version'],{timeout:3000,encoding:'utf8'}).status===0);
test('Chromium renders synthetic overview, narrow journal, keyboard chart and local inbox',
  {skip:!chrome&&'No functioning Chromium on PATH'},async t=>{
  const b=setup(t);
  await runPaperCycle({...options(b,T,{init:true}),model:'MOMENTUM'});
  for(let i=1;i<=7;i++)await runPaperCycle(options(b,T+i*DAY));
  const r=readDashboard(b,at(7));
  r.research=runStudy(join(b.snapshotDirectory,'daily-'+r.snapshotThrough));
  r.health={flags:[],history:[{at:+at(7),flags:[]}],at:+at(7)};
  r.portfolio.stats=outcomes(r.portfolio.trades);
  r.trial={status:'CURRENT',accounts:[15,60].map(minutes=>({minutes,equity:10000,exposure:0,
    positions:[],events:[],open:0,pending:0,closed:0,screens:[{pair:'BTC/USD',checks:{}}],
    decisions:minutes===15?[{pair:'BTC/USD',action:'HIGH20',close:105,mean:100,high:110,
      vsMean:5,vsHigh:-4.54545,passes10:true,faded:true},{pair:'ETH/USD',action:'CAPACITY'}]:undefined,
    limits:[{name:'Day',used:0,cap:100}],throughExclusive:r.checkedAt}))};
  r.messages=[{kind:'DAY_COMPLETE',id:1,at:r.checkedAt,detail:r.portfolio.through}];
  const page=readFileSync(new URL('../src/crypto-dashboard-v1.html',import.meta.url),'utf8')
    .replace('/*SAMPLE*/null',()=>JSON.stringify(r).replaceAll('<','\\u003c'));
  const probe=`<script>
    function check(ok,msg){if(!ok)throw Error(msg);}
    function fits(){check(document.documentElement.scrollWidth<=innerWidth,'overflow');}
    try{
      fits();check(document.querySelector('.total').textContent.includes('$'),'equity');
      $('chart').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft'}));
      check(!$('tip').hidden,'cursor');
      document.querySelector('[data-compare]').click();
      check(!compare,'compare');
      for(const n of [7,90,0,30])document.querySelector('[data-range="'+n+'"]').click();
      document.querySelector('nav [data-page=positions]').click();fits();
      check(document.querySelectorAll('tbody tr').length===9,'markets');
      document.querySelector('nav [data-page=journal]').click();fits();
      $('asset').value='BTC/USD';$('asset').dispatchEvent(new Event('change',{bubbles:true}));
      document.querySelector('[data-tab=events]').click();fits();
      check($('body').innerText.includes('BTC')&&!$('body').innerText.includes('ETH ·'),'filter');
      document.querySelector('nav [data-page=risk]').click();fits();
      const decisions=$('body').innerText;
      check(['No new 20-day high','+5.00%','-4.55%','Pass','No capacity at open','fell back'].every(x=>decisions.includes(x)),'entry decisions');
      document.querySelector('[data-cadence="60"]').click();fits();
      check(cadence===60&&$('body').innerText.includes('no new high'),'risk');
      document.querySelector('nav [data-page=study]').click();fits();
      document.querySelector('[data-cost="50"]').click();fits();
      check(cost===50&&$('body').innerText.includes('Final 90d'),'study');
      $('bell').click();check($('alerts').open&&$('messages').innerText.includes('Daily cycle complete'),'inbox');
      $('close').click();
      view={status:'REVIEW_REQUIRED'};render();check(!document.querySelector('table'),'redact');
      parent.document.body.dataset.result='OK-'+innerWidth;
    }catch(err){parent.document.body.dataset.result='FAIL-'+err.message}
  </script>`;
  const file=join(b.directory,'browser.html');
  // Use a sized fixture frame because headless Chrome clamps the outer window to 500px.
  const content=page.replace('</body>',()=>probe+'</body>').replaceAll('&','&amp;').replaceAll('"','&quot;');
  for(const width of [390,1280]){
    writeFileSync(file,'<!doctype html><body><iframe width="'+width+'" height="900" srcdoc="'+content+'"></iframe></body>');
    const child=spawnSync(chrome,['--headless','--disable-gpu','--disable-background-networking',
      '--no-first-run','--user-data-dir='+join(b.directory,'profile'+width),
      '--window-size='+width+',900','--dump-dom','file://'+file],{encoding:'utf8',timeout:25000});
    assert.equal(child.status,0,child.stderr?.slice(-400));
    const result=child.stdout.match(/<body data-result="([^"]+)"/)?.[1];
    assert.equal(result,'OK-'+width);
  }
});
