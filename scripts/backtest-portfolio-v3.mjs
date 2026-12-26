import {readFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {resolve,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {parseKrakenDailyCsv} from '../src/crypto-backtest-v2.mjs';
import {backtestPortfolioV3} from '../src/crypto-portfolio-v3.mjs';
export function runPortfolioArchive(args){
  assertPatchedNodeRuntime();
  const {values:v}=parseArgs({args,strict:true,allowPositionals:false,options:{
    btc:{type:'string'},eth:{type:'string'},from:{type:'string'},through:{type:'string'},
    'completed-through':{type:'string'},'evaluation-from':{type:'string'},
    capital:{type:'string',default:'10000'},allocation:{type:'string',default:'.25'},
    'max-exposure':{type:'string',default:'.5'},'max-drawdown':{type:'string',default:'15'},
    holding:{type:'string',default:'5'},'fee-bps':{type:'string',default:'10'},
    'slippage-bps':{type:'string',default:'10'},'confirm-permitted':{type:'boolean'}
  }});
  if(!v.btc||!v.eth||!v.from||!v.through||!v['completed-through']||
     v['completed-through']<v.through||!v['confirm-permitted']||
     !/^(XBTUSD|BTCUSD)_1440\.csv$/i.test(basename(v.btc))||!/^ETHUSD_1440\.csv$/i.test(basename(v.eth)))
    throw Error('Require both permitted daily archives, exact date range and completed-through declaration');
  const input={},archiveSha256={};
  for(const [pair,file] of [['BTC/USD',v.btc],['ETH/USD',v.eth]]){
    const st=statSync(file);
    if(!st.isFile()||st.size>2_000_000)throw Error('Require bounded local archive CSV');
    const raw=readFileSync(file);
    if(raw.length>2_000_000)throw Error('Archive too large');
    input[pair]=parseKrakenDailyCsv(raw.toString('utf8'),{from:v.from,through:v.through});
    archiveSha256[pair]=createHash('sha256').update(raw).digest('hex');
  }
  const number=k=>{if(!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(v[k]))throw Error('Invalid numeric option '+k);return Number(v[k]);};
  return {...backtestPortfolioV3(input,{completedThrough:v['completed-through'],
    evaluationFrom:v['evaluation-from']??null,evaluationThrough:v.through,startingCapital:number('capital'),
    perAssetAllocation:number('allocation'),maxPortfolioExposure:number('max-exposure'),
    maxDrawdownPct:number('max-drawdown'),holdingBars:number('holding'),
    feeBps:number('fee-bps'),slippageBps:number('slippage-bps')}),
    archiveSha256,usagePermission:'OPERATOR_DECLARED'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(runPortfolioArchive(process.argv.slice(2)),null,2));}
  catch(e){console.error('Shared portfolio research refused:',e.message);process.exitCode=1;}
}
