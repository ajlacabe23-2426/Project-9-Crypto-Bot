/** Read-only local operational inspection. Never calls a provider, writes state or steals locks. */
import {lstatSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {parseKrakenDailyCsv} from './crypto-backtest-v2.mjs';
import {replayPaperPortfolioV1,MODELS} from './crypto-portfolio-v4.mjs';

const DAY=86400000, PAIRS=['BTC/USD','ETH/USD','SOL/USD','XRP/USD','LINK/USD','LTC/USD','ADA/USD'];
const safety={researchOnly:true,realOrdersCreated:0,brokerConnected:false,executionAllowed:false,productionGate:'NO_GO'};
const sha=b=>createHash('sha256').update(b).digest('hex');
const need=(v,m)=>{if(!v)throw Error(m);};
const stat=p=>{try{return lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const dir=p=>{const s=lstatSync(p);need(s.isDirectory()&&(s.mode&0o077)===0,'Unsafe private directory');};
const file=(p,max=2_000_000)=>{const s=lstatSync(p);need(s.isFile()&&(s.mode&0o077)===0&&s.size<=max,'Unsafe private file');const b=readFileSync(p);need(b.length<=max,'File exceeds bound');return b;};
const json=b=>JSON.parse(b.toString('utf8'));
const safe=r=>Object.entries(safety).every(([k,v])=>r?.[k]===v);
const iso=n=>new Date(n).toISOString().slice(0,10);
function stamp(d){const n=Date.parse(d+'T00:00:00Z');need(typeof d==='string'&&Number.isFinite(n)&&iso(n)===d,'Invalid date');return n;}
function inside(a,b){const r=relative(a,b);return r===''||(!r.startsWith('../')&&r!=='..'&&!isAbsolute(r));}
function snapshot(root,date){
  const p=join(root,'daily-'+date);dir(p);
  const raw=file(join(p,'manifest.json')),m=json(raw);
  need(safe(m)&&m.schema==='project9-public-daily-snapshot-v1'&&m.source==='KRAKEN_PUBLIC_OHLC'&&m.through===date&&Object.keys(m.files??{}).length===7,'Invalid snapshot manifest');
  const input={};for(const pair of [...PAIRS].sort()){
    const ticker=pair==='BTC/USD'?'XBTUSD':pair.replace('/','');
    const b=file(join(p,ticker+'_1440.csv'));
    need(sha(b)===m.files[ticker]?.sha256,'Snapshot hash mismatch');
    input[pair]=parseKrakenDailyCsv(b.toString('utf8'),{from:m.from,through:date});
    need(input[pair].length===m.rows&&b.toString('utf8').trimEnd().split('\n').length===m.rows,'Snapshot row count mismatch');
  }
  return {input,m,hash:sha(raw)};
}
export function inspectPaperOperations({directory,snapshotDirectory,now=new Date(),includeDashboard=false}={}){
  const out={schema:'project9-paper-operations-v1',checkedAt:now.toISOString(),status:'REVIEW_REQUIRED',issues:[],performance:null,...safety};
  try{
    need(typeof directory==='string'&&directory&&typeof snapshotDirectory==='string'&&snapshotDirectory,'Explicit roots required');
    const root=resolve(directory),data=resolve(snapshotDirectory),paper=join(root,'paper');
    dir(root);dir(data);need(!inside(realpathSync(root),realpathSync(data))&&!inside(realpathSync(data),realpathSync(root)),'Distinct roots required');
    const locks=[join(root,'.lock'),join(data,'.lock'),join(paper,'.lock')];
    const lockCheck=()=>locks.some(p=>stat(p));
    if(lockCheck()){out.status='LOCKED_OR_INTERRUPTED';out.issues.push('Writer active or orphan lock; do not remove until exclusive operator review');return out;}
    if(stat(paper))dir(paper);
    need(readdirSync(data).every(n=>/^daily-\d{4}-\d{2}-\d{2}$/.test(n)),'Unexpected snapshot contents; inspect interrupted staging');
    need(readdirSync(root).every(n=>['config.json','health.json','paper'].includes(n)),'Unexpected cycle contents');
    need(!stat(paper)||readdirSync(paper).every(n=>n==='paper.json'),'Unexpected paper contents');
    const cfgPath=join(root,'config.json'),healthPath=join(root,'health.json'),ledgerPath=join(paper,'paper.json');
    const cfgRaw=file(cfgPath),cfg=json(cfgRaw),healthRaw=file(healthPath),health=json(healthRaw);
    need(safe(cfg)&&cfg.schema==='project9-paper-cycle-v1'&&cfg.snapshotDirectory===data&&cfg.pairs===PAIRS.join(',')&&MODELS.includes(cfg.model)&&[cfg.feeBps,cfg.slippageBps].every(n=>Number.isInteger(n)&&n>=0&&n<=100),'Invalid frozen configuration');
    const today=stamp(iso(now.getTime())),expected=iso(today-DAY),deadline=today+30*60000;
    need(stamp(cfg.evaluationFrom)<=today,'Future evaluation start');
    need(safe(health)&&health.schema==='project9-paper-cycle-health-v1'&&Number.isFinite(Date.parse(health.checkedAt))&&Date.parse(health.checkedAt)<=now.getTime(),'Invalid health report');
    const names=()=>readdirSync(data).filter(n=>n.startsWith('daily-')).sort();
    const listing=names(),latest=listing.at(-1)?.slice(6);
    need(latest&&stamp(latest)<=stamp(expected),'Missing or future snapshot');
    const latestSnap=snapshot(data,latest);
    out.expectedThrough=expected;out.snapshotThrough=latest;out.evaluationFrom=cfg.evaluationFrom;out.model=cfg.model;
    out.lastAttempt=health.checkedAt;out.lastCycleStatus=health.status;
    let dashboard;
    const ledgerRaw=stat(ledgerPath)?file(ledgerPath,64*1024*1024):null;
    let through=null;
    if(ledgerRaw){
      const l=json(ledgerRaw);need(l.schema==='project9-paper-checkpoint-v1'&&l.productionGate==='NO_GO'&&l.realOrdersCreated===0&&l.executionAllowed===false,'Unsafe checkpoint');
      through=l.report?.config?.evaluationThrough;
      need(stamp(through)>=stamp(cfg.evaluationFrom)&&through<=latest,'Invalid ledger boundary');
      const old=through===latest?latestSnap:snapshot(data,through);
      need(old.m.from===latestSnap.m.from&&PAIRS.every(pair=>JSON.stringify(old.input[pair])===JSON.stringify(latestSnap.input[pair].filter(b=>b.date<=through))),'Snapshot prefix differs from ledger lineage');
      const replay=replayPaperPortfolioV1(old.input,{sourceKind:'ARCHIVE_UNVERIFIED',model:cfg.model,evaluationFrom:cfg.evaluationFrom,evaluationThrough:through,completedThrough:through,feeBps:cfg.feeBps,slippageBps:cfg.slippageBps});
      need(JSON.stringify(l.report)===JSON.stringify(replay),'Ledger differs from deterministic replay');
      const last=replay.daily.at(-1);
      out.performance={through,metrics:replay.metrics,cash:replay.paperState.cash,exposurePct:last.exposurePct,positions:replay.paperState.positions.map(p=>({pair:p.pair,units:p.units,entryDate:p.entryDate,liquidationValue:last.positions[p.pair].liquidationValue})),pending:replay.paperState.pending.length,simulatedEntries:replay.events.filter(e=>e.type==='ENTRY').length,halted:replay.controls.halted,haltDate:replay.controls.haltDate,reconciliationError:replay.controls.reconciliationError,curve:replay.daily.map(d=>({date:d.date,equity:d.equity,exposurePct:d.exposurePct})),closedTrades:replay.trades.map(t=>({pair:t.pair,entryDate:t.entryDate,exitDate:t.exitDate,netProfit:t.netProfit}))};
      if(includeDashboard){
        const {startingCapital,maxDrawdownPct,maxPortfolioExposure,feeBps,slippageBps,holdingBars}=replay.config;
        const btc=old.input['BTC/USD'].slice(-replay.daily.length);
        need(btc.every((b,i)=>b.date===replay.daily[i].date),'Benchmark date mismatch');
        dashboard={
          maxDrawdownPct,entryCapPct:maxPortfolioExposure*100,feeBps,slippageBps,holdingBars,
          btc:btc.map(b=>startingCapital*b.close/btc[0].open),
          pending:replay.paperState.pending.map(({pair,signalDate})=>({pair,signalDate})),
          outlays:Object.fromEntries(replay.paperState.positions.map(p=>[p.pair,p.outlay])),
          events:replay.events.filter(e=>['SIGNAL','ENTRY','EXIT','HALT','REJECT_ENTRY'].includes(e.type))
            .map(({date,type,pair,reason,outlay,proceeds})=>({date,type,pair,reason,outlay,proceeds}))
        };
      }
    }
    // Verify health is a corresponding receipt, not an independent source of balances.
    if(health.status==='FAILED')out.issues.push('Last attempt failed; operator review or same-day retry required');
    else {
      need(['WAITING_FOR_FIRST_COMPLETED_DAY','PAPER_ADVANCED','ALREADY_APPLIED'].includes(health.status)&&health.evaluationFrom===cfg.evaluationFrom&&health.model===cfg.model&&health.feeBps===cfg.feeBps&&health.slippageBps===cfg.slippageBps&&safe(health.ingestion),'Health/config mismatch');
      const h=health.ingestion;
      if(h.through!==latest||h.snapshot!==join(data,'daily-'+latest)||h.from!==latestSnap.m.from||h.rows!==latestSnap.m.rows)out.issues.push('Snapshot publication and health receipt disagree');
      if(through){
        const p=health.paper,m=out.performance;
        if(!safe(p)||p.through!==through||p.cash!==m.cash||p.equity!==m.metrics.endingCapital||p.positions!==m.positions.length||p.pending!==m.pending||p.simulatedEntries!==m.simulatedEntries||p.simulatedExits!==m.closedTrades.length||p.halted!==m.halted)out.issues.push('Ledger and health receipt disagree');
      }else if(health.paper!==null||health.status!=='WAITING_FOR_FIRST_COMPLETED_DAY')out.issues.push('Missing prospective ledger');
    }
    const applicable=expected>=cfg.evaluationFrom;
    const lag=latest!==expected||(applicable&&through!==expected);
    if(lag&&(now.getTime()>=deadline||stamp(expected)-stamp(latest)>DAY||(through&&stamp(expected)-stamp(through)>DAY)||(!through&&applicable&&stamp(expected)>stamp(cfg.evaluationFrom))))out.issues.push('Completed UTC day overdue; do not backfill missed prospective sessions');
    // Detect publication races; this is a point-in-time read, not a distributed lock.
    need(!lockCheck()&&JSON.stringify(names())===JSON.stringify(listing)&&sha(file(cfgPath))===sha(cfgRaw)&&sha(file(healthPath))===sha(healthRaw)&& (ledgerRaw?stat(ledgerPath)&&sha(file(ledgerPath,64*1024*1024))===sha(ledgerRaw):!stat(ledgerPath)),'State changed during inspection; retry');
    out.status=out.issues.length?'REVIEW_REQUIRED':lag?'AWAITING_SCHEDULED_WINDOW':applicable?'HEALTHY':'WAITING_FOR_FIRST_COMPLETED_DAY';
    if(includeDashboard&&out.status==='HEALTHY')out.dashboard=dashboard;
    return out;
  }catch(e){out.performance=null;out.issues.push(e.message);return out;}
}
const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const usd=v=>Number.isFinite(v)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v):'—';
const pct=v=>Number.isFinite(v)?v.toFixed(2)+'%':'—';
export function renderOperationsHtml(r){
  const p=r.performance,m=p?.metrics;
  const table=(headers,rows)=>'<table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>Project 9 paper operations</title><style>body{font:16px system-ui;background:#101923;color:#e7edf3;max-width:1050px;margin:auto;padding:24px}h1,h2{margin:1em 0 .4em}section{border:1px solid #455366;padding:16px;border-radius:12px;margin:16px 0;overflow:auto}table{border-collapse:collapse;width:100%;text-align:left}td,th{border-bottom:1px solid #455366;padding:10px}strong{color:#f4c67d}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:12px}.grid div{background:#1e2d3e;padding:14px;border-radius:8px}.grid b{display:block;font-size:1.4rem}</style><main><h1>Project 9 · Paper operations</h1><p><strong>NO_GO — research only</strong> · No real orders · Snapshot report, not live streaming.</p><section><h2>'+esc(r.status)+'</h2><p>Checked '+esc(r.checkedAt)+' UTC · Market through '+esc(r.snapshotThrough)+' · Expected '+esc(r.expectedThrough)+'</p><ul>'+r.issues.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul></section>'+
  (p?'<section><h2>Simulated portfolio · '+esc(p.through)+'</h2><div class="grid">'+[['Equity',usd(m.endingCapital)],['Cash',usd(p.cash)],['Return',pct(m.totalReturnPct)],['Max drawdown',pct(m.dailyMaxDrawdownPct)],['Exposure',pct(p.exposurePct)],['Closed trades',m.closedTrades],['Risk halt',p.halted?'Latched':'No'],['Pending intents',p.pending]].map(([k,v])=>'<div>'+esc(k)+'<b>'+esc(v)+'</b></div>').join('')+'</div></section><section><h2>Positions</h2>'+table(['Pair','Units','Entry','Liquidation mark'],p.positions.map(x=>[x.pair,x.units,x.entryDate,usd(x.liquidationValue)]))+'</section><section><h2>Daily equity (latest 30)</h2>'+table(['Date','Equity','Exposure'],p.curve.slice(-30).reverse().map(x=>[x.date,usd(x.equity),pct(x.exposurePct)]))+'</section><section><h2>Closed paper trades (latest 30)</h2>'+table(['Pair','Entry','Exit','Net P/L'],p.closedTrades.slice(-30).reverse().map(x=>[x.pair,x.entryDate,x.exitDate,usd(x.netProfit)]))+'</section>':'<section>No verified prospective portfolio available.</section>')+'<p>Simulated performance is not evidence of future profitability. No broker integration.</p></main></html>';
}
