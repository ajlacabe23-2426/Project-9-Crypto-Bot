/** Separate, deterministic, long-only daily paper replay. No order or storage API. */
import {timingRules,dailyLevels,observed} from './crypto-timing-rules-v1.mjs';
import {createHash} from 'node:crypto';
import {validateDailyBars,riskMetrics} from './crypto-backtest-v2.mjs';
import {SUPPORTED_PAIRS} from './crypto-portfolio-v4.mjs';
import {classifyDailyBreakoutAt} from './daily-breakout-research.mjs';
import {modeledReturns} from './research-return-contract.mjs';

export const POLICY=Object.freeze({
  trade:.005,day:.01,week:.03,emergency:.05,asset:.10,gross:.30,
  atrDays:14,atrMultiple:2,holdingDays:5,lossLimit:3,pauseDays:3
});
// This alternative is only selectable through the isolated daily study below.
export const CONSERVATIVE_STUDY=Object.freeze({
  ...POLICY,trade:.0025,day:.005,week:.02,emergency:.03,asset:.05,gross:.15
});
const sum=a=>a.reduce((x,y)=>x+y,0);
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const positive=x=>Number.isFinite(x)&&x>0;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

function distance(b,i,P){
  let tr=0;
  for(let j=i-P.atrDays+1;j<=i;j++){
    const prev=b[j-1].close;
    tr+=Math.max(b[j].high,prev)-Math.min(b[j].low,prev);
  }
  return tr/P.atrDays*P.atrMultiple;
}

export function replayRisk(input,options={}){
  return simulate(input,options);
}

export function replayConservativeStudy(input,options={}){
  return {...simulate(input,options,null,1440,'CONTROL',CONSERVATIVE_STUDY),
    schema:'project9-conservative-daily-study-v1'};
}

// Only this adapter can supply intraday frames. Build the daily signal bars
// from the same stream and never evaluate a partial UTC day as a signal.
export function replayIntervals(seed,quarters,minutes,options={}){
  return intervals(seed,quarters,minutes,options,'CONTROL');
}

// Fixed research adapters. No operational option can select the earlier signal.
export function replayEarlyIntervals(seed,quarters,minutes,options={}){
  return {...intervals(seed,quarters,minutes,options,'EARLY'),schema:'project9-early-interval-study-v1'};
}
export function replayOpportunityPair(input,options){
  const screens=[];
  const control=simulate(input,options,null,1440,'CONTROL',POLICY,screens);
  const early=simulate(input,options,null,1440,'EARLY');
  return {control,screens,early:{...early,schema:'project9-early-daily-study-v1'}};
}
export function earlierBreakout(b,i,signal){
  const high10=Math.max(...b.slice(i-10,i).map(x=>x.high));
  return {high10,passes10:signal.checks.above50DayAverage&&b[i].close>high10};
}

// Offline only. The cadence is the native source resolution, never upsampled.
export function replayTimingStudy(seed,frames,minutes,options,arm){
  return timingReplay(seed,frames,minutes,options,arm,0);
}

// Fixed research-only reserve: a hypothetical execution 2% below the stop.
// Neither existing entry points nor caller options select this experiment.
export const STOP_SHOCK_BPS=200;
export function replayBufferedTimingStudy(seed,frames,minutes,options,arm){
  need(['DAILY','GUARDED'].includes(arm)&&minutes===15,'Unsupported buffer study');
  return timingReplay(seed,frames,minutes,options,arm,STOP_SHOCK_BPS);
}
function timingReplay(seed,frames,minutes,options,arm,stopShockBps){
  need(timingRules.includes(arm)&&Object.hasOwn(seed,'BTC/USD'),'Unknown timing study or missing benchmark');
  const rule=arm==='DAILY'?'CONTROL':'TIMING_'+arm;
  const r=intervals(seed,frames,minutes,options,rule,minutes,stopShockBps);
  // Fail the entire comparison on an unpriced modeled entry. Never use the
  // entry bar's eventual volume to grant another market extra buying power.
  for(const e of r.events)if(e.type==='ENTRY'){
    const index=(e.intervalStart-frames[e.pair][0].time)/(minutes*60);
    need(frames[e.pair][index].volumeBaseUnits>0,'No opening print for entry');
  }
  return {...r,schema:'project9-paper-timing-v1',timingStudy:arm,...(stopShockBps?{stopShockBps}:{})};
}

function intervals(seed,quarters,minutes,options,rule,resolution=15,stopShockBps=0){
  need([15,60].includes(minutes),'Unsupported cadence');
  const pairs=Object.keys(seed).sort(),stride=minutes/resolution;
  const dayBars=1440/resolution,step=resolution*60;
  need(pairs.length&&pairs.join()===Object.keys(quarters).sort().join(),'Calendar mismatch');
  const start=Date.parse(seed[pairs[0]].at(-1).date+'T00:00:00Z')/1000+86400;
  const n=quarters[pairs[0]].length;
  need(n>=stride&&n<=366*dayBars,'Invalid interval count');
  const used=n-n%stride,frames={},input={};
  const iso=t=>new Date(t*1000).toISOString();
  const combine=rows=>({time:rows[0].time,open:rows[0].open,close:rows.at(-1).close,
    low:Math.min(...rows.map(x=>x.low)),high:Math.max(...rows.map(x=>x.high)),
    volumeBaseUnits:sum(rows.map(x=>x.volumeBaseUnits))});
  for(const pair of pairs){
    const a=quarters[pair];
    need(a.length===n&&a.every((b,j)=>b.time===start+step*j&&
      [b.open,b.high,b.low,b.close].every(positive)&&b.high>=Math.max(b.open,b.close)&&
      b.low<=Math.min(b.open,b.close)&&Number.isFinite(b.volumeBaseUnits)&&b.volumeBaseUnits>=0),
      'Invalid or missing quarter');
    input[pair]=seed[pair].slice();
    frames[pair]=[];
    for(let j=0;j<used;j+=dayBars){
      const rows=a.slice(j,Math.min(used,j+dayBars)),day=[];
      for(let k=0;k<rows.length;k+=stride)day.push(combine(rows.slice(k,k+stride)));
      frames[pair].push(day);
      input[pair].push({...combine(rows),date:iso(rows[0].time).slice(0,10)});
    }
  }
  const end=start+used*step;
  const r=simulate(input,{...options,evaluationFrom:iso(start).slice(0,10),
    completedThrough:iso(end-1).slice(0,10)},frames,minutes,rule,POLICY,null,stopShockBps);
  const partial=end%86400!==0;
  const current=partial?r.daily.pop():null;
  // A partial day has no daily return. Never annualize sub-day observations.
  const metrics=r.daily.length?riskMetrics(r.startingCapital,r.daily.map(x=>x.equity),
    r.trades.filter(t=>t.exitDate<=r.daily.at(-1).date).map(t=>t.netProfit),
    r.daily.filter(x=>x.exposed).length):null;
  return {...r,schema:'project9-intraday-replay-v1',minutes,metrics,current,
    completedThrough:r.daily.at(-1)?.date??null,throughExclusive:iso(end),inputSha256:hash({seed,frames})};
}

// Daily experiments only. The operational entry points above take no filter.
export function replayEntryStudy(input,options,rule){
  need(['CONTROL','TREND','VOLUME'].includes(rule),'Unknown entry study');
  return {...simulate(input,options,null,1440,rule),entryStudy:rule};
}
function confirms(b,i,rule){
  if(rule==='TREND'){
    // Sign of SMA50(t) - SMA50(t-10), cancelling the shared 40 days.
    const total=end=>sum(b.slice(end-10,end).map(x=>x.close));
    return total(i+1)>total(i-49);
  }
  if(rule==='VOLUME'){
    const previous=sum(b.slice(i-20,i).map(x=>x.volumeBaseUnits));
    return previous>0&&b[i].volumeBaseUnits>previous/20;
  }
  return true;
}

function simulate(input,options,frames=null,minutes=1440,rule='CONTROL',P=POLICY,screens=null,stopShockBps=0){
  const {evaluationFrom,completedThrough,sourceKind,startingCapital=10000,
    feeBps=25,slippageBps=25,stressLow=false}=options;
  const allowed=['evaluationFrom','completedThrough','sourceKind','startingCapital','feeBps','slippageBps','stressLow'];
  need(Object.keys(options).every(k=>allowed.includes(k))&&positive(startingCapital)&&
    ['SYNTHETIC','ARCHIVE_UNVERIFIED'].includes(sourceKind)&&typeof stressLow==='boolean','Invalid settings');
  const costs={feeBps,slippageBps};
  const reservePrice=stop=>stopShockBps?stop*(1-stopShockBps/10000):stop;
  modeledReturns(1,1,costs);
  const pairs=Object.keys(input??{}).sort();
  need(pairs.length&&pairs.every(p=>SUPPORTED_PAIRS.includes(p)),'Invalid universe');
  const bars=Object.fromEntries(pairs.map(p=>[p,validateDailyBars(input[p],completedThrough)]));
  const clock=bars[pairs[0]],start=clock.findIndex(b=>b.date===evaluationFrom);
  need(start>=90&&clock.at(-1).date===completedThrough&&pairs.every(p=>
    bars[p].length===clock.length&&clock.every((b,i)=>bars[p][i].date===b.date)),'Invalid calendar or warmup');

  const timing=rule.startsWith('TIMING_')?rule.slice(7):null;
  const intraday=timing&&timing!=='LAG';
  const positions=new Map(),pending=new Map(),daily=[],events=[],trades=[];
  let intervalDrawdownPct=0;
  const held=()=>[...positions.values()];
  let cash=startingCapital,peak=cash,previous=cash,weekBase=cash;
  let emergency=false,weekLock=false,streak=0,blockedThrough=-1;
  const proceeds=(pos,price)=>pos.units*modeledReturns(pos.open,price,costs).exitCashProceeds;
  for(let i=start;i<clock.length;i++){
    const date=clock[i].date,dayBase=previous;
    if(new Date(date+'T00:00:00Z').getUTCDay()===1){weekBase=previous;weekLock=false;}
    let dayLock=false,exposed=positions.size>0;
    // Freeze the lines at midnight. No OHLC field from the current day goes into them.
    const levels=intraday?new Map(pairs.map(pair=>[pair,
      dailyLevels(bars,i,timing,pair,distance(bars[pair],i-1,P))])):null;
    const attempted=intraday?new Set([...positions.keys(),...pending.keys()]):null;
    const count=frames?frames[pairs[0]][i-start].length:1;
    let close;
    for(let k=0;k<count;k++){
      const last=(k+1)*minutes===1440;
      const bar=p=>frames?frames[p][i-start][k]:bars[p][i];
      const stamp=frames?{intervalStart:bar(pairs[0]).time}:{};
      const event=(type,data)=>events.push({date,...stamp,type,...data});
      const mark=field=>{
        const gross=sum(held().map(x=>proceeds(x,bar(x.pair)[field])));
        need(positive(cash+gross)&&Number.isFinite(cash)&&cash>=0,'Invalid NAV');
        return {gross,equity:cash+gross};
      };
      const blocked=()=>emergency||weekLock||dayLock||i<=blockedThrough;
      const floor=()=>Math.max(dayBase*(1-P.day),weekBase*(1-P.week),peak*(1-P.emergency));
      const exit=(pos,price,reason)=>{
        const value=proceeds(pos,price),netProfit=value-pos.outlay;
        need(positive(value)&&positions.delete(pos.pair),'Invalid exit');
        cash+=value;
        const overrun=Math.max(0,-netProfit-pos.riskBudget);
        const trade={...pos,...stamp,exitDate:date,exitPrice:price,reason,proceeds:value,netProfit,overrun};
        trades.push(trade);
        event('EXIT',{pair:pos.pair,price,reason,netProfit,overrun});
        streak=netProfit<0?streak+1:0;
        if(streak>=P.lossLimit){
          blockedThrough=i+P.pauseDays;
          event('COOLDOWN',{blockedThroughIndex:blockedThrough,losses:streak});
          streak=0;
        }
      };
      // Reference levels include all modeled exit costs. Marks cannot observe the intraday path.
      const checkLimits=(field,phase)=>{
        const {equity}=mark(field);
        if(frames)intervalDrawdownPct=Math.max(intervalDrawdownPct,100*(1-equity/peak));
        const hits=[];
        if(!dayLock&&equity<=dayBase*(1-P.day)){dayLock=true;hits.push('DAY');}
        if(!weekLock&&equity<=weekBase*(1-P.week)){weekLock=true;hits.push('WEEK');}
        if(!emergency&&equity<=peak*(1-P.emergency)){emergency=true;hits.push('EMERGENCY');}
        if(hits.length){
          event('BREACH',{phase,equity,hits,peak,dayBase,weekBase});
          for(const x of held())exit(x,bar(x.pair)[field],hits.at(-1));
        }
      };

      // At an adverse gap use the actual open, never the better, stale stop.
      for(const x of held())if(bar(x.pair).open<=x.stop)exit(x,bar(x.pair).open,'GAP');
      checkLimits('open','OPEN');
      const {equity,gross}=mark('open');
      const reserve=sum(held().map(x=>Math.max(0,proceeds(x,bar(x.pair).open)-proceeds(x,reservePrice(x.stop)))));
      const room=Math.max(0,equity-floor()-reserve);
      const proposals=[];
      for(const [pair,order] of pending){
        if(timing&&stamp.intervalStart<order.due&&!blocked())continue;
        pending.delete(pair);
        const open=bar(pair).open,stop=open-order.distance;
        if(blocked()||!positive(stop)||!(stop<open)){
          event('REJECT',{pair,reason:blocked()?'LOCK':'INVALID_STOP'});
          continue;
        }
        if(timing){
          need(stamp.intervalStart===order.due,'Expired research signal');
          const reason=intraday&&open<=order.level?'FADED':intraday&&open>order.ceiling?'EXTENDED':null;
          if(reason){event('REJECT',{pair,reason});continue;}
        }
        const {entryCashOutlay,exitCashProceeds}=modeledReturns(open,stop,costs);
        const lossRate=1-exitCashProceeds/entryCashOutlay;
        need(positive(lossRate)&&lossRate<=1,'Invalid unit risk');
        const bufferedRate=stopShockBps?1-modeledReturns(open,reservePrice(stop),costs).exitCashProceeds/entryCashOutlay:lossRate;
        need(bufferedRate>=lossRate&&bufferedRate<=1,'Invalid buffered risk');
        const want=Math.min(equity*P.asset,equity*P.trade/bufferedRate);
        proposals.push({...order,pair,open,stop,lossRate,bufferedRate,entryCashOutlay,want});
      }
      if(proposals.length){
        const scale=Math.min(1,Math.max(0,Math.min(cash,equity*P.gross-gross))/sum(proposals.map(x=>x.want)),
          room/sum(proposals.map(x=>x.want*x.bufferedRate)));
        for(const x of proposals){
          const outlay=x.want*scale,plannedLoss=outlay*x.lossRate,bufferedLoss=outlay*x.bufferedRate;
          if(!(outlay>equity*1e-12)){event('REJECT',{pair:x.pair,reason:'CAPACITY'});continue;}
          const units=outlay/x.entryCashOutlay;
          need(positive(units)&&positive(plannedLoss)&&plannedLoss<=equity*P.trade+1e-8&&
            bufferedLoss<=equity*P.trade+1e-8&&outlay<=equity*P.asset+1e-8&&!positions.has(x.pair),'Invalid admission');
          const pos={pair:x.pair,signalDate:x.signalDate,entryDate:date,open:x.open,
            stop:x.stop,initialStop:x.stop,units,outlay,plannedLoss,riskBudget:equity*P.trade,
            ...(stopShockBps?{bufferedStop:reservePrice(x.stop),bufferedLoss}:{}),
            ...(timing?{entryTime:stamp.intervalStart,signalTime:x.observedAt}:{}),
            exitIndex:i+P.holdingDays-1};
          cash-=outlay;
          positions.set(x.pair,pos);
          event('ENTRY',{...pos,equity,room});
          exposed=true;
        }
        need(sum(proposals.map(x=>x.want*x.bufferedRate))*scale<=room+1e-8&&
          mark('open').gross<=Math.max(gross,equity*P.gross)+1e-8,'Aggregate limit exceeded');
        checkLimits('open','AFTER_OPEN');
      }

      // The current interval low can touch only a stop already set at the open or earlier.
      for(const x of held()){
        const b=bar(x.pair);
        if(b.low<=x.stop)exit(x,stressLow?b.low:x.stop,x.stop>x.initialStop?'TRAIL':'STOP');
        else if(last&&i===x.exitIndex)exit(x,b.close,'TIME');
      }
      checkLimits('close','CLOSE');
      close=mark('close');
      previous=close.equity;
      peak=Math.max(peak,previous);
      for(const x of held()){
        const next=bar(x.pair).close-distance(bars[x.pair],last?i:i-1,P);
        if(next>x.stop&&next<bar(x.pair).close){
          event('TRAIL_NEXT_OPEN',{pair:x.pair,prior:x.stop,stop:next});
          x.stop=next;
        }
      }
      if(timing&&blocked()){
        for(const pair of pending.keys())event('REJECT',{pair,reason:'LOCK'});
        pending.clear();
      }
      if(intraday){
        // A high is evidence of a crossing only after its interval is known.
        // Wait a further complete interval for the collector before any simulated fill.
        if(!blocked())for(const pair of pairs){
          if(attempted.has(pair)||positions.has(pair)||pending.has(pair))continue;
          const {level,ceiling,distance:width,filter}=levels.get(pair);
          const current=bar(pair);
          if(!current.volumeBaseUnits||!observed(timing,k,minutes,current,level))continue;
          attempted.add(pair);
          if(filter){event('FILTERED',{pair,reason:filter});continue;}
          const observedAt=stamp.intervalStart+minutes*60;
          const order={pair,signalDate:date,level,ceiling,distance:width,observedAt,due:observedAt+minutes*60};
          pending.set(pair,order);
          event('SIGNAL',order);
        }
      }else if(last&&!emergency&&i+1>blockedThrough){
        for(const pair of pairs){
          if(positions.has(pair))continue;
          const b=bars[pair];
          const signal=classifyDailyBreakoutAt(b,i);
          if(screens)screens.push({pair,...signal,...earlierBreakout(b,i,signal)});
          const early=rule==='EARLY'?earlierBreakout(b,i,signal):null;
          if(frames)event('SCREEN',early?{pair,...signal,...early,signal20:signal.signal,
            signal:early.passes10?'HISTORICAL_BREAKOUT':'NO_BREAKOUT'}:{pair,...signal});
          if(early?early.passes10:signal.signal==='HISTORICAL_BREAKOUT'){
            if(!confirms(b,i,rule)){
              event('FILTERED',{pair,rule});
              continue;
            }
            const order={pair,signalDate:date,distance:distance(b,i,P)};
            if(timing==='LAG'){
              order.observedAt=stamp.intervalStart+minutes*60;
              order.due=order.observedAt+minutes*60;
            }
            pending.set(pair,order);
            event('SIGNAL',order);
          }
        }
      }
    }
    daily.push({date,cash,equity:previous,gross:close.gross,exposed,dayLock,weekLock,emergency,
      cooling:i<=blockedThrough,streak,dayBase,weekBase,peak,openCount:positions.size});
  }
  const profits=trades.map(x=>x.netProfit);
  const error=cash+sum(held().map(x=>x.outlay))-startingCapital-sum(profits);
  need(Math.abs(error)<1e-8*startingCapital,'Ledger mismatch');
  return {schema:'project9-crypto-risk-v1',policy:P,sourceKind,startingCapital,costs,stressLow,
    evaluationFrom,completedThrough,inputSha256:hash(bars),daily,events,trades,
    metrics:frames?null:riskMetrics(startingCapital,daily.map(x=>x.equity),profits,daily.filter(x=>x.exposed).length),
    ...(frames?{intervalDrawdownPct}:{}),
    state:{cash,peak,emergency,weekLock,weekBase,blockedThrough,streak,positions:held(),pending:[...pending.values()]},
    researchOnly:true,executionAllowed:false,realOrdersCreated:0,brokerConnected:false,productionGate:'NO_GO'};
}
