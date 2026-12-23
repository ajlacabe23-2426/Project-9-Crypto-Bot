import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {assertPatchedNodeRuntime} from '../src/runtime-security.mjs';
import {fetchKrakenPublicOHLC} from '../src/providers/kraken-public-ohlc.mjs';
import {studyCryptoHistory} from '../src/crypto-historical-study.mjs';

export async function runCryptoHistory(args,options={}){
  assertPatchedNodeRuntime();
  if(args.length!==1||!['BTC/USD','ETH/USD'].includes(args[0]))
    throw new Error('Usage: npm run research:crypto -- BTC/USD|ETH/USD');
  const observation=await fetchKrakenPublicOHLC({...options,pair:args[0],intervalMinutes:1440});
  return studyCryptoHistory(observation);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  runCryptoHistory(process.argv.slice(2))
    .then(report=>process.stdout.write(JSON.stringify(report,null,2)+'\n'))
    .catch(error=>{console.error('Crypto historical study refused:',error.message);process.exitCode=1;});
}
