/** Read-only evaluation of an existing private seven-market snapshot. */
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {parseKrakenDailyCsv} from '../src/crypto-backtest-v2.mjs';
import {SUPPORTED_PAIRS,replayPaperPortfolioV1} from '../src/crypto-portfolio-v4.mjs';
import {replayRisk,POLICY} from '../src/crypto-risk-v1.mjs';

const sha=x=>createHash('sha256').update(x).digest('hex');
const requireOk=(v,m)=>{if(!v)throw Error(m);};
const safe={researchOnly:true,executionAllowed:false,realOrdersCreated:0,brokerConnected:false,productionGate:'NO_GO'};
function check(path,dir=false){
  const s=lstatSync(path);
  requireOk((dir?s.isDirectory():s.isFile()&&s.nlink===1&&s.size<=2000000)&&
    (s.mode&0o077)===0&&s.uid===process.getuid(),'Unsafe snapshot path');
}
export function readRiskSnapshot({snapshot,through,confirmPermitted=false}){
  requireOk(confirmPermitted===true,'Confirm permitted use of local snapshot');
  const root=resolve(snapshot);
  requireOk(realpathSync(root)===root,'Require canonical snapshot path');
  check(root,true);
  function read(name){
    const path=join(root,name);
    check(path);
    return readFileSync(path);
  }
  const raw=read('manifest.json'),m=JSON.parse(raw.toString('utf8'));
  requireOk(m.schema==='project9-public-daily-snapshot-v1'&&m.source==='KRAKEN_PUBLIC_OHLC'&&
    m.usagePermission==='OPERATOR_DECLARED'&&Object.entries(safe).every(([k,v])=>m[k]===v)&&
    Object.keys(m.files??{}).length===7,'Invalid snapshot manifest');
  const end=through??m.through;
  const input={};
  for(const pair of SUPPORTED_PAIRS){
    const name=pair.replace('BTC','XBT').replace('/','');
    const csv=read(name+'_1440.csv');
    requireOk(sha(csv)===m.files[name]?.sha256,'Snapshot hash mismatch');
    const series=parseKrakenDailyCsv(csv.toString('utf8'),{from:m.from,through:m.through});
    requireOk(series.length===m.rows&&series.some(b=>b.date===end),'Invalid coverage');
    input[pair]=series.filter(x=>x.date<=end);
  }
  return {input,end,manifestSha256:sha(raw)};
}
export function compareSnapshot({snapshot,from,through,confirmPermitted=false,details=false}){
  const {input,end,manifestSha256}=readRiskSnapshot({snapshot,through,confirmPermitted});
  const options={evaluationFrom:from,completedThrough:end,sourceKind:'ARCHIVE_UNVERIFIED',model:'BREAKOUT'};
  requireOk(typeof from==='string'&&from.length===10,'Explicit start required');
  const {model,...common}=options;
  function summary(r){
    requireOk(Object.entries(safe).every(([k,v])=>r[k]===v),'Paper lock missing');
    const {endingCapital,totalReturnPct,dailyMaxDrawdownPct,closedTrades}=r.metrics;
    return {endingCapital,totalReturnPct,dailyMaxDrawdownPct,closedTrades,
      worstTrade:Math.min(0,...r.trades.map(t=>t.netProfit)),
      overruns:r.state?r.trades.filter(t=>t.overrun>1e-8).length:null,
      breaches:r.events.filter(e=>e.type==='BREACH').length,
      cooldowns:r.events.filter(e=>e.type==='COOLDOWN').length,
      emergency:r.state?.emergency??r.controls?.halted,open:(r.state??r.paperState).positions.length,
      ...(details?{report:r}:{})};
  }
  const cases={};
  for(const bps of [25,50]){
    const costs={feeBps:bps,slippageBps:bps};
    cases[bps]={baseline:summary(replayPaperPortfolioV1(input,{...common,model,...costs})),
      protected:summary(replayRisk(input,{...common,...costs})),
      stress:summary(replayRisk(input,{...common,...costs,stressLow:true}))};
  }
  return {schema:'project9-risk-comparison-v1',manifestSha256,...options,policy:POLICY,cases,...safe};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assertPatchedNodeRuntime();
    const {values:v}=parseArgs({strict:true,allowPositionals:false,options:{
      snapshot:{type:'string'},from:{type:'string'},through:{type:'string'},
      'confirm-permitted':{type:'boolean'},details:{type:'boolean'}}});
    console.log(JSON.stringify(compareSnapshot({...v,confirmPermitted:v['confirm-permitted']})));
  }catch(e){
    console.error('Paper risk comparison refused:',e.code??e.message);
    process.exitCode=1;
  }
}
