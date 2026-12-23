import {classifyDailyBreakoutAt,BREAKOUT_STRATEGY_ID} from './daily-breakout-research.mjs';
import {modeledReturns} from './research-return-contract.mjs';
import {createHash} from 'node:crypto';

const HOLD=5, WARMUP=49, DAY=86400;
const COSTS=[0,10,25,50];

// Descriptive, fixed-rule historical study. No orders, accounts or signal notifications.
export function studyCryptoHistory(observation){
  const o=observation;
  if(!o||o.assetClass!=='CRYPTO_SPOT'||o.venue!=='KRAKEN_SPOT'||
     !['BTC/USD','ETH/USD'].includes(o.pair)||o.intervalMinutes!==1440||
     o.status!=='STRUCTURALLY_PLAUSIBLE_NOT_AUTHENTICATED'||o.missingIntervals!==0||
     o.incompleteCandlesExcluded!==1||!Array.isArray(o.completedCandles))
    throw new Error('Require structurally plausible, gap-free Kraken daily completed candles');
  const bars=o.completedCandles;
  if(bars.length<139||bars.length>720||o.completedCount!==bars.length)
    throw new Error('Require 139–720 completed daily candles');
  const retrieved=Date.parse(o.retrievedAt);
  if(!Number.isFinite(retrieved))throw new Error('Invalid retrieval timestamp');
  for(let i=0;i<bars.length;i++){
    const b=bars[i], t=b.startUnixSeconds;
    if(!Number.isSafeInteger(t)||t<0||t%DAY!==0||
       (i>0&&t-bars[i-1].startUnixSeconds!==DAY)||
       b.startUtc!==new Date(t*1000).toISOString()||(t+DAY)*1000>retrieved||
       ![b.open,b.high,b.low,b.close].every(x=>Number.isFinite(x)&&x>0)||
       b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close)||
       !Number.isFinite(b.volumeBaseUnits)||b.volumeBaseUnits<0)
      throw new Error('Invalid or incomplete daily candle at index '+i);
  }
  const lastEnd=(bars.at(-1).startUnixSeconds+DAY)*1000;
  if(retrieved-lastEnd>3*DAY*1000)throw new Error('Daily history is stale');
  // The existing classifier reads only bars through the signal index.
  const usable=bars.length-WARMUP;
  const sizes=[Math.floor(usable/2),Math.floor(usable/4)];
  sizes.push(usable-sizes[0]-sizes[1]);
  let start=WARMUP;
  function summarize(windows, bps){
    const values=windows.map(w=>modeledReturns(bars[w.i+1].open,bars[w.i+HOLD].close,
      {feeBps:bps,slippageBps:bps}).cashOutlayReturnPct);
    return {feeBpsEachSide:bps,slippageBpsEachSide:bps,count:values.length,
      meanNetPct:values.length?values.reduce((a,b)=>a+b,0)/values.length:null,
      positivePct:values.length?100*values.filter(x=>x>0).length/values.length:null,
      worstNetPct:values.length?Math.min(...values):null};
  }
  const phases=sizes.map((size,index)=>{
    const end=start+size-1, strategy=[], control=[];
    for(let i=start;i+HOLD<=end;){
      if(classifyDailyBreakoutAt(bars,i).signal==='HISTORICAL_BREAKOUT'){
        strategy.push({i}); i+=HOLD;
      }else i++;
    }
    for(let i=start;i+HOLD<=end;i+=HOLD)control.push({i});
    const phase={name:['DEVELOPMENT','VALIDATION','HOLDOUT'][index],
      startUtc:bars[start].startUtc,endUtc:bars[end].startUtc,
      completedDays:size,strategy: {windows:strategy.map(({i})=>({
        signalUtc:bars[i].startUtc,entryUtc:bars[i+1].startUtc,exitUtc:bars[i+HOLD].startUtc
      })),costSensitivity:COSTS.map(bps=>summarize(strategy,bps))},
      periodicControl:{costSensitivity:COSTS.map(bps=>summarize(control,bps))}};
    start=end+1;
    return phase;
  });
  return {schema:'project9-crypto-historical-study-v1',study:'DESCRIPTIVE_RESEARCH_ONLY',
    strategyId:BREAKOUT_STRATEGY_ID,venue:o.venue,pair:o.pair,source:o.source,
    retrievedAt:o.retrievedAt,intervalMinutes:1440,completedCount:bars.length,
    firstUtc:bars[0].startUtc,lastUtc:bars.at(-1).startUtc,
    inputSha256:createHash('sha256').update(JSON.stringify(bars)).digest('hex'),
    rule:'Close above 50-day SMA and prior 20-day high; next open to fifth subsequent close',
    partitions:'50/25/25 of post-warmup bars; full windows confined to each partition',
    control:'Fixed non-overlapping five-day exposures, independent of signals',
    phases,limitations:[
      'Venue-specific data and rights have not been independently verified',
      'Per-window returns are not compounded portfolio returns',
      'Daily OHLC cannot establish actual fills, liquidity or intraday risk',
      'No tuning or future performance validation'
    ],realOrdersCreated:0,brokerConnected:false,productionGate:'NO_GO'};
}
