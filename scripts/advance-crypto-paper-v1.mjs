/** Manual offline daily paper checkpoint advance. No data feed, network or live route. */
import {parseArgs} from 'node:util';
import {readFileSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {parseKrakenDailyCsv} from '../src/crypto-backtest-v2.mjs';
import {MODELS,SUPPORTED_PAIRS} from '../src/crypto-portfolio-v4.mjs';
import {advancePaperCheckpoint} from '../src/crypto-paper-state-v1.mjs';

export function runPaperArchive(args){
  assertPatchedNodeRuntime();
  const {values:v}=parseArgs({args,strict:true,allowPositionals:false,options:{
    'archive-dir':{type:'string'},'state-dir':{type:'string'},pairs:{type:'string'},
    from:{type:'string'},'evaluation-from':{type:'string'},through:{type:'string'},
    'completed-through':{type:'string'},model:{type:'string'},
    'fee-bps':{type:'string',default:'10'},'slippage-bps':{type:'string',default:'10'},
    'confirm-permitted':{type:'boolean'}
  }});
  const pairs=v.pairs?.split(',').sort()??[];
  if(!v['archive-dir']||!v['state-dir']||!v.from||!v['evaluation-from']||!v.through||
    v.through!==v['completed-through']||!MODELS.includes(v.model)||!v['confirm-permitted']||
    !pairs.length||new Set(pairs).size!==pairs.length||pairs.some(p=>!SUPPORTED_PAIRS.includes(p)))
    throw Error('Require explicit model, permission, private state directory, supported pairs and completed boundary');
  const number=k=>{if(!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(v[k]))throw Error('Invalid numeric option');return Number(v[k]);};
  const input={};
  for(const p of pairs){
    const filename=(p==='BTC/USD'?'XBTUSD':p.replace('/',''))+'_1440.csv';
    const path=join(v['archive-dir'],filename),st=statSync(path);
    if(!st.isFile()||st.size>2_000_000)throw Error('Require bounded local archive');
    const raw=readFileSync(path);
    if(raw.length>2_000_000)throw Error('Archive too large');
    input[p]=parseKrakenDailyCsv(raw.toString('utf8'),{from:v.from,through:v.through});
  }
  const {status,report:r}=advancePaperCheckpoint({directory:v['state-dir'],input,options:{
    sourceKind:'ARCHIVE_UNVERIFIED',model:v.model,evaluationFrom:v['evaluation-from'],
    evaluationThrough:v.through,completedThrough:v.through,feeBps:number('fee-bps'),slippageBps:number('slippage-bps')
  }});
  return {status,model:r.config.model,through:r.config.evaluationThrough,cash:r.paperState.cash,
    equity:r.metrics.endingCapital,positions:r.paperState.positions.length,pending:r.paperState.pending.length,
    simulatedEntries:r.events.filter(e=>e.type==='ENTRY').length,simulatedExits:r.trades.length,
    halted:r.controls.halted,checkpoint:join(resolve(v['state-dir']),'paper.json'),
    researchOnly:true,realOrdersCreated:0,brokerConnected:false,executionAllowed:false,productionGate:'NO_GO'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(runPaperArchive(process.argv.slice(2)),null,2));}
  catch(e){console.error('Paper advance refused:',e.message);process.exitCode=1;}
}
