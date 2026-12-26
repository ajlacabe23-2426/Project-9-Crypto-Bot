import {readFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {parseKrakenDailyCsv,backtestCryptoV2} from '../src/crypto-backtest-v2.mjs';

export function runArchiveBacktest(args){
  assertPatchedNodeRuntime();
  const {values:v}=parseArgs({args,strict:true,allowPositionals:false,options:{
    input:{type:'string'},pair:{type:'string'},from:{type:'string'},through:{type:'string'},
    'completed-through':{type:'string'},'evaluation-from':{type:'string'},
    allocation:{type:'string',default:'1'},holding:{type:'string',default:'5'},
    capital:{type:'string',default:'10000'},'fee-bps':{type:'string',default:'10'},
    'slippage-bps':{type:'string',default:'10'},'confirm-permitted':{type:'boolean'}
  }});
  if(!v.input||!['BTC/USD','ETH/USD'].includes(v.pair)||!v.from||!v.through||
     !v['completed-through']||v['completed-through']<v.through||!v['confirm-permitted'])
    throw Error('Require --input, --pair BTC/USD|ETH/USD, --from, --through, --completed-through and --confirm-permitted');
  if(!/^(XBTUSD|BTCUSD|ETHUSD)_1440\.csv$/i.test(v.input.split('/').at(-1))||
     (v.pair==='ETH/USD')!==/^ETHUSD_/i.test(v.input.split('/').at(-1)))
    throw Error('Archive filename must match declared daily pair');
  const st=statSync(v.input);
  if(!st.isFile()||st.size>2_000_000)throw Error('Require bounded local archive CSV');
  const raw=readFileSync(v.input);
  if(raw.length>2_000_000)throw Error('Archive too large');
  const bars=parseKrakenDailyCsv(raw.toString('utf8'),{from:v.from,through:v.through});
  const number=k=>{if(!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(v[k]))throw Error('Invalid numeric option '+k);return Number(v[k]);};
  const report=backtestCryptoV2(bars,{pair:v.pair,source:'Operator-declared Kraken daily OHLCVT archive',
    completedThrough:v['completed-through'],evaluationFrom:v['evaluation-from']??null,evaluationThrough:v.through,
    allocation:number('allocation'),holdingBars:number('holding'),startingCapital:number('capital'),
    feeBps:number('fee-bps'),slippageBps:number('slippage-bps')});
  return {...report,archiveSha256:createHash('sha256').update(raw).digest('hex'),usagePermission:'OPERATOR_DECLARED'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(runArchiveBacktest(process.argv.slice(2)),null,2));}
  catch(e){console.error('Archive research refused:',e.message);process.exitCode=1;}
}
