/** Local archive runner, no broker, network, scheduler or persistent ledger. */
import {readFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {parseKrakenDailyCsv} from '../src/crypto-backtest-v2.mjs';
import {backtestPortfolioV4,MODELS,SUPPORTED_PAIRS} from '../src/crypto-portfolio-v4.mjs';

const FILES=Object.freeze(Object.fromEntries(SUPPORTED_PAIRS.map(p=>[p,(p==='BTC/USD'?'XBTUSD':p.replace('/',''))+'_1440.csv'])));
export function runPortfolioV4Archive(args){
  assertPatchedNodeRuntime();
  const {values:v}=parseArgs({args,strict:true,allowPositionals:false,options:{
    'archive-dir':{type:'string'},pairs:{type:'string'},from:{type:'string'},
    'evaluation-from':{type:'string'},through:{type:'string'},'completed-through':{type:'string'},
    model:{type:'string',default:'ALL'},capital:{type:'string',default:'10000'},
    allocation:{type:'string',default:'.25'},'max-exposure':{type:'string',default:'.5'},
    'max-drawdown':{type:'string',default:'15'},holding:{type:'string',default:'5'},
    'top-n':{type:'string',default:'2'},'min-dollar-volume':{type:'string',default:'0'},
    'fee-bps':{type:'string',default:'10'},'slippage-bps':{type:'string',default:'10'},
    'confirm-permitted':{type:'boolean'}
  }});
  const pairs=v.pairs?.split(',').sort()??[];
  if(!v['archive-dir']||!pairs.length||new Set(pairs).size!==pairs.length||
     pairs.some(p=>!Object.hasOwn(FILES,p))||!v.from||!v['evaluation-from']||!v.through||
     !v['completed-through']||v['completed-through']<v.through||!v['confirm-permitted']||
     !['ALL',...MODELS].includes(v.model))
    throw Error('Require permitted archives, unique supported pairs, explicit evaluation dates and model');
  const input={},archiveSha256={};
  for(const p of pairs){
    const path=join(v['archive-dir'],FILES[p]);
    const st=statSync(path);
    if(!st.isFile()||st.size>2_000_000)throw Error('Require bounded local daily archive');
    const raw=readFileSync(path);
    if(raw.length>2_000_000)throw Error('Archive too large');
    input[p]=parseKrakenDailyCsv(raw.toString('utf8'),{from:v.from,through:v.through});
    archiveSha256[p]=createHash('sha256').update(raw).digest('hex');
  }
  const number=k=>{if(!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(v[k]))throw Error('Invalid numeric option '+k);return Number(v[k]);};
  const options={completedThrough:v['completed-through'],evaluationFrom:v['evaluation-from'],
    evaluationThrough:v.through,startingCapital:number('capital'),perAssetAllocation:number('allocation'),
    maxPortfolioExposure:number('max-exposure'),maxDrawdownPct:number('max-drawdown'),
    holdingBars:number('holding'),topN:number('top-n'),minTrailingDollarVolume:number('min-dollar-volume'),
    feeBps:number('fee-bps'),slippageBps:number('slippage-bps')};
  const models=v.model==='ALL'?MODELS:[v.model];
  return {schema:'project9-portfolio-v4-comparison',archiveSha256,usagePermission:'OPERATOR_DECLARED',
    results:Object.fromEntries(models.map(model=>[model,backtestPortfolioV4(input,{...options,model})])),
    researchOnly:true,realOrdersCreated:0,brokerConnected:false,executionAllowed:false,productionGate:'NO_GO'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(runPortfolioV4Archive(process.argv.slice(2)),null,2));}
  catch(e){console.error('Multi-asset research refused:',e.message);process.exitCode=1;}
}
