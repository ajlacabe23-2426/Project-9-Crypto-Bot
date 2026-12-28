/** Separate, deterministic, long-only daily paper replay. No order or storage API. */
import {createHash} from 'node:crypto';
import {validateDailyBars,riskMetrics} from './crypto-backtest-v2.mjs';
import {SUPPORTED_PAIRS} from './crypto-portfolio-v4.mjs';
import {classifyDailyBreakoutAt} from './daily-breakout-research.mjs';
import {modeledReturns} from './research-return-contract.mjs';

export const POLICY=Object.freeze({
  trade:.005,day:.01,week:.03,emergency:.05,asset:.10,gross:.30,
  atrDays:14,atrMultiple:2,holdingDays:5,lossLimit:3,pauseDays:3
});
const P=POLICY;
const sum=a=>a.reduce((x,y)=>x+y,0);
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const positive=x=>Number.isFinite(x)&&x>0;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

function distance(b,i){
  let tr=0;
  for(let j=i-P.atrDays+1;j<=i;j++){
    const prev=b[j-1].close;
    tr+=Math.max(b[j].high,prev)-Math.min(b[j].low,prev);
  }
  return tr/P.atrDays*P.atrMultiple;
}

export function replayRisk(input,options={}){
  const {evaluationFrom,completedThrough,sourceKind,startingCapital=10000,
    feeBps=25,slippageBps=25,stressLow=false}=options;
  const allowed=['evaluationFrom','completedThrough','sourceKind','startingCapital','feeBps','slippageBps','stressLow'];
  need(Object.keys(options).every(k=>allowed.includes(k))&&positive(startingCapital)&&
    ['SYNTHETIC','ARCHIVE_UNVERIFIED'].includes(sourceKind)&&typeof stressLow==='boolean','Invalid settings');
  const costs={feeBps,slippageBps};
  modeledReturns(1,1,costs);
  const pairs=Object.keys(input??{}).sort();
  need(pairs.length&&pairs.every(p=>SUPPORTED_PAIRS.includes(p)),'Invalid universe');
  const bars=Object.fromEntries(pairs.map(p=>[p,validateDailyBars(input[p],completedThrough)]));
  const clock=bars[pairs[0]],start=clock.findIndex(b=>b.date===evaluationFrom);
  need(start>=90&&clock.at(-1).date===completedThrough&&pairs.every(p=>
    bars[p].length===clock.length&&clock.every((b,i)=>bars[p][i].date===b.date)),'Invalid calendar or warmup');

  const positions=new Map(),pending=new Map(),daily=[],events=[],trades=[];
  const held=()=>[...positions.values()];
  let cash=startingCapital,peak=cash,previous=cash,weekBase=cash;
  let emergency=false,weekLock=false,streak=0,blockedThrough=-1;
  const proceeds=(pos,price)=>pos.units*modeledReturns(pos.open,price,costs).exitCashProceeds;
  for(let i=start;i<clock.length;i++){
    const date=clock[i].date,dayBase=previous;
    if(new Date(date+'T00:00:00Z').getUTCDay()===1){weekBase=previous;weekLock=false;}
    let dayLock=false,exposed=positions.size>0;
    const event=(type,data)=>events.push({date,type,...data});
    const bar=p=>bars[p][i];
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
      const trade={...pos,exitDate:date,exitPrice:price,reason,proceeds:value,netProfit,overrun};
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
    const reserve=sum(held().map(x=>Math.max(0,proceeds(x,bar(x.pair).open)-proceeds(x,x.stop))));
    const room=Math.max(0,equity-floor()-reserve);
    const proposals=[];
    for(const [pair,order] of pending){
      const open=bar(pair).open,stop=open-order.distance;
      if(blocked()||!positive(stop)||!(stop<open)){
        event('REJECT',{pair,reason:blocked()?'LOCK':'INVALID_STOP'});
        continue;
      }
      const {entryCashOutlay,exitCashProceeds}=modeledReturns(open,stop,costs);
      const lossRate=1-exitCashProceeds/entryCashOutlay;
      need(positive(lossRate)&&lossRate<=1,'Invalid unit risk');
      const want=Math.min(equity*P.asset,equity*P.trade/lossRate);
      proposals.push({...order,pair,open,stop,lossRate,entryCashOutlay,want});
    }
    pending.clear();
    if(proposals.length){
      const scale=Math.min(1,Math.max(0,Math.min(cash,equity*P.gross-gross))/sum(proposals.map(x=>x.want)),
        room/sum(proposals.map(x=>x.want*x.lossRate)));
      for(const x of proposals){
        const outlay=x.want*scale,plannedLoss=outlay*x.lossRate;
        if(!(outlay>equity*1e-12)){event('REJECT',{pair:x.pair,reason:'CAPACITY'});continue;}
        const units=outlay/x.entryCashOutlay;
        need(positive(units)&&positive(plannedLoss)&&plannedLoss<=equity*P.trade+1e-8&&
          outlay<=equity*P.asset+1e-8&&!positions.has(x.pair),'Invalid admission');
        const pos={pair:x.pair,signalDate:x.signalDate,entryDate:date,open:x.open,
          stop:x.stop,initialStop:x.stop,units,outlay,plannedLoss,riskBudget:equity*P.trade,
          exitIndex:i+P.holdingDays-1};
        cash-=outlay;
        positions.set(x.pair,pos);
        event('ENTRY',{...pos,equity,room});
        exposed=true;
      }
      need(sum(proposals.map(x=>x.want*x.lossRate))*scale<=room+1e-8&&
        mark('open').gross<=Math.max(gross,equity*P.gross)+1e-8,'Aggregate limit exceeded');
      checkLimits('open','AFTER_OPEN');
    }

    // Today's low can touch only a stop already set at the open or earlier.
    for(const x of held()){
      const b=bar(x.pair);
      if(b.low<=x.stop)exit(x,stressLow?b.low:x.stop,x.stop>x.initialStop?'TRAIL':'STOP');
      else if(i===x.exitIndex)exit(x,b.close,'TIME');
    }
    checkLimits('close','CLOSE');
    const close=mark('close');
    previous=close.equity;
    peak=Math.max(peak,previous);
    for(const x of held()){
      const next=bar(x.pair).close-distance(bars[x.pair],i);
      if(next>x.stop&&next<bar(x.pair).close){
        event('TRAIL_NEXT_OPEN',{pair:x.pair,prior:x.stop,stop:next});
        x.stop=next;
      }
    }
    if(!emergency&&i+1>blockedThrough){
      for(const pair of pairs){
        if(positions.has(pair))continue;
        const b=bars[pair];
        if(classifyDailyBreakoutAt(b,i).signal==='HISTORICAL_BREAKOUT'){
          const order={pair,signalDate:date,distance:distance(b,i)};
          pending.set(pair,order);
          event('SIGNAL',order);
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
    metrics:riskMetrics(startingCapital,daily.map(x=>x.equity),profits,daily.filter(x=>x.exposed).length),
    state:{cash,peak,emergency,weekLock,weekBase,blockedThrough,streak,positions:held(),pending:[...pending.values()]},
    researchOnly:true,executionAllowed:false,realOrdersCreated:0,brokerConnected:false,productionGate:'NO_GO'};
}
