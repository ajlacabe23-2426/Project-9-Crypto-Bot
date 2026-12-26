/** Offline, single-asset archival portfolio research. Never an execution adapter. */
import {createHash} from 'node:crypto';
import {classifyDailyBreakoutAt, BREAKOUT_STRATEGY_ID} from './daily-breakout-research.mjs';
import {modeledReturns, RETURN_CONTRACT} from './research-return-contract.mjs';
import {isStrictISODate} from './market-intelligence.mjs';

const DAY=86400000, WARMUP=49;
export const ENGINE='P9_ARCHIVAL_PORTFOLIO_V2';
const hash=x=>createHash('sha256').update(x).digest('hex');
const mean=a=>a.reduce((s,x)=>s+x/a.length,0);
const positive=x=>Number.isFinite(x)&&x>0;
const validDate=x=>isStrictISODate(x);
const stamp=x=>Date.parse(x+'T00:00:00.000Z');

export function validateDailyBars(bars,completedThrough){
  if(!validDate(completedThrough)||!Array.isArray(bars)||bars.length<50||bars.length>10000)
    throw Error('Require 50–10000 daily bars and explicit completed-through date');
  return bars.map((b,i)=>{
    if(!b||!validDate(b.date)||b.date>completedThrough||
       (i&&stamp(b.date)-stamp(bars[i-1].date)!==DAY)||
       ![b.open,b.high,b.low,b.close].every(positive)||
       b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close)||
       !Number.isFinite(b.volumeBaseUnits)||b.volumeBaseUnits<0)
      throw Error('Invalid, noncontiguous or unconfirmed daily bar at '+i);
    return {date:b.date,open:b.open,high:b.high,low:b.low,close:b.close,volumeBaseUnits:b.volumeBaseUnits};
  });
}

export function parseKrakenDailyCsv(text,{from,through}){
  if(!validDate(from)||!validDate(through)||from>through||stamp(through)-stamp(from)>9999*DAY)
    throw Error('Invalid archival date range');
  if(typeof text!=='string'||text.length>2_000_000)throw Error('CSV exceeds research bound');
  const bars=[];
  const decimal=/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/;
  // Kraken may serialize very small base-unit volumes in scientific notation.
  // Only the volume field gets the additional lexical form; dates, trades and
  // prices retain their existing grammar. Refuse overflow and nonzero underflow.
  const volumeDecimal=/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
  function validVolume(raw){
    if(!volumeDecimal.test(raw))return false;
    const n=Number(raw);
    return Number.isFinite(n)&&n>=0&&(n!==0||!/[1-9]/.test(raw.split(/[eE]/)[0]));
  }
  let prev=-1;
  for(const line of text.trimEnd().split(/\r?\n/)){
    const r=line.split(',');
    if(r.length!==7||!/^\d+$/.test(r[0])||!r.slice(1,5).every(x=>decimal.test(x))||!validVolume(r[5])||!/^\d+$/.test(r[6]))
      throw Error('Invalid Kraken OHLCVT CSV row');
    const t=Number(r[0]);
    if(!Number.isSafeInteger(t)||t%86400||t<=prev||!Number.isSafeInteger(Number(r[6])))
      throw Error('Invalid or unordered archive timestamps/trade count');
    prev=t;
    const date=new Date(t*1000).toISOString().slice(0,10);
    if(date<from||date>through)continue;
    const [open,high,low,close,volumeBaseUnits]=r.slice(1,6).map(Number);
    bars.push({date,open,high,low,close,volumeBaseUnits});
  }
  const checked=validateDailyBars(bars,through);
  if(checked[0].date!==from||checked.at(-1).date!==through)
    throw Error('Archive missing requested boundary');
  return checked;
}

/** Daily close liquidation-value marks; one return per calendar day, including cash days. */
export function riskMetrics(initial,values,profits,exposed){
  if(!positive(initial)||!Array.isArray(values)||!values.length||!values.every(positive)||
     !Array.isArray(profits)||!profits.every(Number.isFinite)||!Number.isInteger(exposed)||exposed<0||exposed>values.length)
    throw Error('Invalid metric inputs');
  let peak=initial,dd=0,prev=initial;
  const rs=values.map(v=>{peak=Math.max(peak,v);dd=Math.max(dd,1-v/peak);const r=v/prev-1;prev=v;return r;});
  const avg=mean(rs);
  const variance=rs.length>1?rs.reduce((s,r)=>s+(r-avg)**2/(rs.length-1),0):0;
  const sd=Math.sqrt(variance),down=Math.sqrt(mean(rs.map(r=>Math.min(0,r)**2)));
  const gains=profits.filter(x=>x>0),losses=profits.filter(x=>x<0);
  const grossProfit=gains.reduce((a,b)=>a+b,0),grossLoss=-losses.reduce((a,b)=>a+b,0);
  const growth=values.at(-1)/initial;
  const result={startingCapital:initial,endingCapital:values.at(-1),totalReturnPct:100*(growth-1),
    cagrPct:100*(growth**(365/values.length)-1),dailyMaxDrawdownPct:100*dd,
    annualVolatilityPct:100*sd*Math.sqrt(365),sharpe:sd?avg/sd*Math.sqrt(365):null,
    sortino:down?avg/down*Math.sqrt(365):null,closedTrades:profits.length,
    winRatePct:profits.length?100*gains.length/profits.length:null,
    dollarProfitFactor:grossLoss?grossProfit/grossLoss:null,grossProfit,grossLoss,
    expectancyDollars:profits.length?mean(profits):null,marketExposurePct:100*exposed/values.length};
  if(Object.values(result).some(v=>v!==null&&!Number.isFinite(v)))throw Error('Nonfinite risk metric');
  return result;
}

export function backtestCryptoV2(input,options={}){
  const {completedThrough,sourceKind='ARCHIVE_UNVERIFIED',pair='BTC/USD',source='Local archive',
    startingCapital=10000,allocation=1,holdingBars=5,feeBps=10,slippageBps=10,
    evaluationFrom=null,evaluationThrough=completedThrough}=options;
  if(!['ARCHIVE_UNVERIFIED','SYNTHETIC'].includes(sourceKind)||!['BTC/USD','ETH/USD','SIM'].includes(pair)||
     (sourceKind==='SYNTHETIC')!==(pair==='SIM')||typeof source!=='string'||!source.trim()||source.length>200||
     !positive(startingCapital)||!positive(allocation)||allocation>1||
     !Number.isInteger(holdingBars)||holdingBars<1||holdingBars>30)
    throw Error('Invalid research configuration');
  const costs={feeBps,slippageBps};
  modeledReturns(1,1,costs); // validate costs using shared contract
  const bars=validateDailyBars(input,completedThrough);
  if(!validDate(evaluationThrough)||(evaluationFrom!==null&&!validDate(evaluationFrom)))
    throw Error('Invalid evaluation dates');
  const start=evaluationFrom===null?WARMUP:bars.findIndex(b=>b.date===evaluationFrom);
  const end=bars.findIndex(b=>b.date===evaluationThrough);
  if(start<WARMUP||end<start)throw Error('Evaluation requires 49 prior warmup days and exact boundaries');
  let cash=startingCapital,position=null,pending=null,exposed=0,censoredSignals=0;
  const daily=[],trades=[],events=[];
  for(let i=start;i<=end;i++){
    const b=bars[i];
    // A committed signal becomes an entry at this session OPEN, never at yesterday's close.
    if(pending){
      if(pending.entryIndex!==i||position)throw Error('Invalid entry state');
      const entry=modeledReturns(b.open,b.open,costs);
      const outlay=cash*allocation,units=outlay/entry.entryCashOutlay;
      if(!positive(outlay)||!positive(units))throw Error('Invalid position sizing');
      cash-=outlay;
      position={...pending,entryDate:b.date,entryOpen:b.open,units,outlay,
        entryReference:entry.entryReference,entryFee:units*entry.entryFee};
      events.push({type:'ENTRY',date:b.date,signalDate:pending.signalDate,units,outlay,cash});
      pending=null;
    }
    const wasHeld=position!==null;
    if(wasHeld)exposed++;
    let liquidationValue=0;
    if(position){
      const r=modeledReturns(position.entryOpen,b.close,costs);
      liquidationValue=position.units*r.exitCashProceeds;
      if(i===position.exitIndex){
        const proceeds=liquidationValue,netProfit=proceeds-position.outlay;
        cash+=proceeds;
        trades.push({...position,exitDate:b.date,exitClose:b.close,exitReference:r.exitReference,
          exitFee:position.units*r.exitFee,proceeds,netProfit,returnPct:r.cashOutlayReturnPct});
        events.push({type:'EXIT',date:b.date,signalDate:position.signalDate,proceeds,cash});
        position=null;liquidationValue=0;
      }
    }
    const equity=cash+liquidationValue;
    if(!positive(equity)||!Number.isFinite(cash)||cash<0)throw Error('Invalid cash or equity');
    daily.push({date:b.date,cash,units:position?.units??0,liquidationValue,equity,heldDuringDay:wasHeld});
    // Exit close may also be a new signal. Only completed prefix reaches classifier.
    if(!position&&classifyDailyBreakoutAt(bars.slice(0,i+1),i).signal==='HISTORICAL_BREAKOUT'){
      if(i+holdingBars>end){censoredSignals++;continue;}
      pending={signalIndex:i,signalDate:b.date,entryIndex:i+1,exitIndex:i+holdingBars};
      events.push({type:'SIGNAL',date:b.date,entryIndex:i+1,exitIndex:i+holdingBars});
    }
  }
  if(position||pending)throw Error('Unclosed evaluation position');
  const benchmarkEntry=bars[start].open;
  const benchmarkValues=bars.slice(start,end+1).map(b=>
    startingCapital*(1+modeledReturns(benchmarkEntry,b.close,costs).cashOutlayReturnPct/100));
  const config={pair,sourceKind,source,completedThrough,startingCapital,allocation,holdingBars,feeBps,slippageBps,
    evaluationFrom:bars[start].date,evaluationThrough:bars[end].date};
  return {schema:'project9-crypto-portfolio-backtest-v2',engine:ENGINE,strategy:BREAKOUT_STRATEGY_ID,
    returnContract:RETURN_CONTRACT,config,inputSha256:hash(JSON.stringify(bars)),
    metrics:riskMetrics(startingCapital,daily.map(d=>d.equity),trades.map(t=>t.netProfit),exposed),
    benchmark:{kind:'BUY_AND_HOLD_SAME_WINDOW_SAME_COSTS',
      metrics:riskMetrics(startingCapital,benchmarkValues,[benchmarkValues.at(-1)-startingCapital],benchmarkValues.length)},
    censoredSignals,daily,trades,events,
    limitations:['Single asset, independent capital; no shared BTC/ETH portfolio or intraday risk',
      'Daily equity is estimated liquidation proceeds, not verified fills; entry/exit fees and slippage modeled',
      '365-day annualization, sample volatility, zero risk-free rate and idle-cash interest',
      'Completed-through, provenance and usage rights are operator declarations; historical data is not independently authenticated',
      'Tail signals without a scheduled exit in the selected window are censored; no tuning or prospective validation'],
    researchOnly:true,realOrdersCreated:0,brokerConnected:false,executionAllowed:false,productionGate:'NO_GO'};
}
