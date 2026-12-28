/** Public, closed quarter-hour candles only. No exchange credentials or orders. */
import {createHash} from 'node:crypto';
import {SUPPORTED_PAIRS as pairs} from './crypto-portfolio-v4.mjs';
import {replayIntervals} from './crypto-risk-v1.mjs';

export const safety=Object.freeze({productionGate:'NO_GO',researchOnly:true,
  executionAllowed:false,realOrdersCreated:0,brokerConnected:false});
const symbols={XBTUSD:'XXBTZUSD',ETHUSD:'XETHZUSD',ADAUSD:'ADAUSD',SOLUSD:'SOLUSD',
  LINKUSD:'LINKUSD',LTCUSD:'XLTCZUSD',XRPUSD:'XXRPZUSD'};
const ticker=p=>p.replace('BTC','XBT').replace('/','');
export const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export const requireValue=(ok,reason)=>{if(!ok)throw Error(reason);};
const check=requireValue;
export const boundary=ms=>Math.floor(ms/900000)*900;
const price=x=>{
  check(typeof x==='string'&&x.length<=64&&/^\d+(?:\.\d+)?$/.test(x)&&
    Number.isFinite(+x)&&(+x!==0||!/[1-9]/.test(x)),'Bad number');
  return +x;
};

export function parseQuarters(payload,pair,end){
  check(pairs.includes(pair)&&Number.isSafeInteger(end)&&end%900===0,'Bad target');
  const key=symbols[ticker(pair)],r=payload?.result;
  check(Array.isArray(payload?.error)&&!payload.error.length&&r&&
    Object.keys(r).filter(k=>k!=='last').join()===key&&r.last===end-900,'Stale or refused market');
  const raw=r[key];
  check(Array.isArray(raw)&&raw.length>=2&&raw.length<=721&&raw.at(-1)?.[0]===end,'Unconfirmed boundary');
  return raw.slice(0,-1).map((row,i)=>{
    check(Array.isArray(row)&&row.length===8&&row[0]===end-900*(raw.length-1-i)&&
      Number.isSafeInteger(row[7])&&row[7]>=0,'Missing or invalid candle');
    const [open,high,low,close,vwap,volumeBaseUnits]=row.slice(1,7).map(price);
    check(low>0&&low<=Math.min(open,close)&&high>=Math.max(open,close)&&
      (row[7]>0?volumeBaseUnits>0&&vwap>0:volumeBaseUnits===0&&high===low),'Invalid OHLC');
    return {time:row[0],open,high,low,close,volumeBaseUnits,count:row[7]};
  });
}

async function request(pair){
  const url='https://api.kraken.com/0/public/OHLC?pair='+ticker(pair)+'&interval=15';
  const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
  check(res.ok&&res.body,'Public request failed');
  const chunks=[];
  let length=0;
  for await(const part of res.body){
    length+=part.length;
    check(length<=1000000,'Excess response');
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function collect(start,end,prior={},fetchPair=request,pause=()=>new Promise(f=>setTimeout(f,1200))){
  check(Number.isSafeInteger(start)&&start%86400===0&&end>start&&end-start<=366*86400,'Review trial dates');
  const result={};
  for(const [i,pair] of pairs.entries()){
    if(i)await pause();
    const fresh=parseQuarters(await fetchPair(pair),pair,end);
    const old=prior[pair]??[];
    const next=start+old.length*900;
    check(next<=end&&fresh[0].time<=(old.length?next-900:start),'Missing overlap or clock regression');
    for(const b of fresh){
      if(b.time>=start&&b.time<next)
        check(digest(old[(b.time-start)/900])===digest(b),'Closed candle revision');
    }
    result[pair]=old.concat(fresh.filter(b=>b.time>=next));
    check(start+result[pair].length*900===end,'Incomplete series');
  }
  return result;
}

export function evaluate(seed,quarters){
  check([seed,quarters].every(x=>Object.keys(x).sort().join()===pairs.join()),'Incomplete universe');
  const reports={};
  for(const minutes of [15,60]){
    if(quarters[pairs[0]].length<minutes/15){reports[minutes]=null;continue;}
    const run=stressLow=>replayIntervals(seed,quarters,minutes,
      {sourceKind:'ARCHIVE_UNVERIFIED',feeBps:25,slippageBps:25,stressLow});
    const normal=run(false),stress=run(true);
    reports[minutes]={normal,stress};
  }
  return reports;
}

export function summarize(state,action,now){
  const lag=boundary(now)-state.end;
  check(lag>=0,'Future checkpoint');
  const accounts={};
  for(const [minutes,arms] of Object.entries(state.reports)){
    if(!arms){accounts[minutes]={status:'WAITING_FOR_HOUR'};continue;}
    const r=arms.normal,mark=r.current??r.daily.at(-1);
    accounts[minutes]={throughExclusive:r.throughExclusive,equity:mark.equity,cash:r.state.cash,
      intervalDrawdownPct:r.intervalDrawdownPct,lastDailyScreen:r.completedThrough,
      open:r.state.positions.length,pending:r.state.pending.length,closed:r.trades.length,
      dayLock:mark.dayLock,weekLock:mark.weekLock,cooling:mark.cooling,emergency:r.state.emergency,
      overruns:r.trades.filter(t=>t.overrun>1e-8).length,
      stressEquity:(arms.stress.current??arms.stress.daily.at(-1)).equity,
      stressHalted:arms.stress.state.emergency};
  }
  return {action,source:'KRAKEN_PUBLIC_OHLC',markets:pairs.length,quartersPerMarket:(state.end-state.start)/900,
    missedIntervals:lag/900,startedAt:state.startedAt,accounts,...safety};
}
