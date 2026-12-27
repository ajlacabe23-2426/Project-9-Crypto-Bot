/** Offline shared cash allocation study. No broker, scheduling or execution adapter. */
import {createHash} from 'node:crypto';
import {classifyDailyBreakoutAt,BREAKOUT_STRATEGY_ID} from './daily-breakout-research.mjs';
import {modeledReturns,RETURN_CONTRACT} from './research-return-contract.mjs';
import {validateDailyBars,riskMetrics} from './crypto-backtest-v2.mjs';
export const SUPPORTED_PAIRS=Object.freeze(['ADA/USD','BTC/USD','ETH/USD','LINK/USD','LTC/USD','SOL/USD','XRP/USD']);
export const MODELS=Object.freeze(['BREAKOUT','MOMENTUM','VOL_SCALED','CASH']);
const finitePositive=x=>Number.isFinite(x)&&x>0;
const fraction=x=>finitePositive(x)&&x<=1;
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const WARMUP=90;
const annualTarget=.40;
function momentum(b,i){
  const rs=[];
  for(let j=i-89;j<=i;j++)rs.push(b[j].close/b[j-1].close-1);
  const avg=sum(rs)/rs.length;
  const annualVol=Math.sqrt(sum(rs.map(r=>(r-avg)**2))/(rs.length-1)*365);
  const score=b[i].close/b[i-90].close-1;
  if(!Number.isFinite(score)||!Number.isFinite(annualVol))throw Error('Nonfinite momentum');
  return {score,annualVol};
}
export const PORTFOLIO_ENGINE='P9_MULTI_ASSET_PORTFOLIO_V4';

export function backtestPortfolioV4(input,options={}){
  return runPortfolio(input,options,false);
}

// Explicit paper-replay entry point: unlike a finite backtest, the last
// completed signal must survive as an intent for the next completed session.
export function replayPaperPortfolioV1(input,options={}){
  return runPortfolio(input,options,true);
}

function runPortfolio(input,options,paperMode){
  const {completedThrough,evaluationFrom=null,evaluationThrough=completedThrough,
    sourceKind='ARCHIVE_UNVERIFIED',model='BREAKOUT',topN=2,minTrailingDollarVolume=0,startingCapital=10000,perAssetAllocation=.25,
    maxPortfolioExposure=.5,maxDrawdownPct=15,holdingBars=5,feeBps=10,slippageBps=10}=options;
  const PAIRS=Object.keys(input??{}).sort();
  if(!PAIRS.length||PAIRS.some(p=>!SUPPORTED_PAIRS.includes(p))||!MODELS.includes(model)||
     !Number.isSafeInteger(topN)||topN<1||topN>SUPPORTED_PAIRS.length||
     !Number.isFinite(minTrailingDollarVolume)||minTrailingDollarVolume<0||
     !['ARCHIVE_UNVERIFIED','SYNTHETIC'].includes(sourceKind)||
     !finitePositive(startingCapital)||!fraction(perAssetAllocation)||!fraction(maxPortfolioExposure)||
     !finitePositive(maxDrawdownPct)||maxDrawdownPct>100||
     !Number.isSafeInteger(holdingBars)||holdingBars<1||holdingBars>30)
    throw Error('Invalid shared portfolio configuration');
  const costs={feeBps,slippageBps};
  modeledReturns(1,1,costs);
  const bars=Object.fromEntries(PAIRS.map(p=>[p,validateDailyBars(input[p],completedThrough)]));
  const clock=bars[PAIRS[0]];
  if(PAIRS.some(p=>bars[p].length!==clock.length||clock.some((b,i)=>b.date!==bars[p][i].date)))
    throw Error('Asset calendars must align exactly');
  const start=evaluationFrom===null?WARMUP:clock.findIndex(b=>b.date===evaluationFrom);
  const end=clock.findIndex(b=>b.date===evaluationThrough);
  if(start<WARMUP||end<start)throw Error('Evaluation needs exact boundaries and warmup');
  if(paperMode&&(end!==clock.length-1||evaluationThrough!==completedThrough))
    throw Error('Paper replay requires exact completed prefix');
  let cash=startingCapital,peak=startingCapital,halted=false,haltDate=null,exposed=0,censoredSignals=0;
  const positions=new Map(),pending=new Map(),daily=[],trades=[],events=[];
  const valuation=(i,field)=>{
    const values=Object.fromEntries(PAIRS.map(p=>{
      const pos=positions.get(p);
      const value=pos?pos.units*modeledReturns(pos.entryOpen,bars[p][i][field],costs).exitCashProceeds:0;
      return [p,value];
    }));
    const deployed=sum(Object.values(values)),equity=cash+deployed;
    if(!finitePositive(equity)||!Number.isFinite(cash)||cash<0||!Number.isFinite(deployed)||deployed<0)
      throw Error('Nonfinite or negative ledger');
    return {values,deployed,equity,exposure:deployed/equity};
  };
  const halt=(mark,date,phase)=>{
    if(!halted&&(1-mark.equity/peak)*100>=maxDrawdownPct){
      halted=true;haltDate=date;
      events.push({type:'HALT',date,phase,equity:mark.equity,peak,reason:'DRAWDOWN_THRESHOLD'});
    }
  };
  for(let i=start;i<=end;i++){
    const date=clock[i].date;
    // OPEN phase: only today's opening prices can enter decisions here.
    // Scheduled close proceeds are unavailable until the CLOSE phase.
    const open=valuation(i,'open');
    halt(open,date,'OPEN');
    const batch=PAIRS.filter(p=>pending.has(p));
    const planned=batch.map(p=>{
      const order=pending.get(p);
      if(order.entryIndex!==i||positions.has(p))throw Error('Invalid pending state');
      const cap=perAssetAllocation*open.equity*order.sizeScale;
      return {p,order,want:cap};
    });
    // Conservative admission budget: new cash outlay plus existing liquidation
    // value must fit the pre-entry NAV limit. After adverse entry/exit costs,
    // liquidation marked exposure still fits, for cap <= 1.
    const budget=Math.max(0,Math.min(cash,maxPortfolioExposure*open.equity-open.deployed));
    const totalWant=sum(planned.map(x=>x.want));
    const scale=halted||!totalWant?0:Math.min(1,budget/totalWant);
    let admitted=0;
    for(const {p,order,want} of planned){
      pending.delete(p);
      const outlay=Math.min(cash,want*scale);
      if(!finitePositive(outlay)){
        events.push({type:'REJECT_ENTRY',pair:p,date,signalDate:order.signalDate,
          reason:halted?'DRAWDOWN_HALT':'EXPOSURE_OR_CASH_LIMIT'});
        continue;
      }
      const entryOpen=bars[p][i].open;
      const r=modeledReturns(entryOpen,entryOpen,costs);
      const units=outlay/r.entryCashOutlay;
      if(!finitePositive(units))throw Error('Invalid shared position size');
      cash-=outlay;admitted+=outlay;
      positions.set(p,{...order,pair:p,entryDate:date,entryOpen,units,outlay,
        entryReference:r.entryReference,entryFee:units*r.entryFee});
      events.push({type:'ENTRY',pair:p,date,signalDate:order.signalDate,outlay,units,cash});
    }
    const afterOpen=valuation(i,'open');
    // Existing positions can drift beyond caps; refuse new admissions, never
    // invent forced fills. Cap is an admission control, not an intraday promise.
    if(admitted>0&&(afterOpen.exposure>maxPortfolioExposure+1e-10||
        planned.some(({p})=>positions.has(p)&&afterOpen.values[p]/afterOpen.equity>perAssetAllocation+1e-10)))
      throw Error('Portfolio admission invariant failed');
    if(batch.length)events.push({type:'ADMISSION',date,batch:batch.length,preEntryEquity:open.equity,
      existingLiquidation:open.deployed,budget,admitted,postEntryExposure:afterOpen.exposure,cash});
    halt(afterOpen,date,'AFTER_OPEN');
    const heldDuringDay=positions.size>0;
    if(heldDuringDay)exposed++;
    // CLOSE phase: exits first, then a single daily liquidation mark, then signals.
    for(const p of PAIRS){
      const pos=positions.get(p);
      if(!pos||pos.exitIndex!==i)continue;
      const exitClose=bars[p][i].close;
      const r=modeledReturns(pos.entryOpen,exitClose,costs);
      const proceeds=pos.units*r.exitCashProceeds,netProfit=proceeds-pos.outlay;
      cash+=proceeds;positions.delete(p);
      trades.push({...pos,exitDate:date,exitClose,exitReference:r.exitReference,
        exitFee:pos.units*r.exitFee,proceeds,netProfit,returnPct:r.cashOutlayReturnPct});
      events.push({type:'EXIT',pair:p,date,proceeds,cash});
    }
    const close=valuation(i,'close');
    peak=Math.max(peak,close.equity);
    halt(close,date,'CLOSE');
    daily.push({date,cash,equity:close.equity,liquidationValue:close.deployed,
      exposurePct:close.exposure*100,positionCount:positions.size,heldDuringDay,halted,
      positions:Object.fromEntries(PAIRS.map(p=>[p,{units:positions.get(p)?.units??0,liquidationValue:close.values[p]}]))});
    if(!halted&&model!=='CASH'){
      // Eligibility and ranking use only closes/volume through today, never tomorrow's open.
      const candidates=[];
      for(const p of PAIRS){
        const b=bars[p];
        const trailingDollarVolume=sum(b.slice(i-29,i+1).map(x=>x.close*x.volumeBaseUnits))/30;
        if(!Number.isFinite(trailingDollarVolume))throw Error('Nonfinite volume proxy');
        if(trailingDollarVolume<minTrailingDollarVolume)continue;
        if(model==='BREAKOUT'){
          if(classifyDailyBreakoutAt(b.slice(0,i+1),i).signal==='HISTORICAL_BREAKOUT')
            candidates.push({p,score:null,annualVol:null,sizeScale:1});
        }else{
          const {score,annualVol}=momentum(b,i);
          if(score<=0||(model==='VOL_SCALED'&&annualVol<=0))continue;
          candidates.push({p,score,annualVol,sizeScale:model==='VOL_SCALED'?Math.min(1,annualTarget/annualVol):1});
        }
      }
      if(model!=='BREAKOUT')candidates.sort((a,b)=>b.score-a.score||(a.p<b.p?-1:a.p>b.p?1:0));
      const selected=model==='BREAKOUT'?candidates:candidates.slice(0,topN);
      for(const {p,score,annualVol,sizeScale} of selected){
        if(positions.has(p))continue;
        if(!paperMode&&i+holdingBars>end){censoredSignals++;continue;}
        pending.set(p,{signalIndex:i,signalDate:date,entryIndex:i+1,exitIndex:i+holdingBars,score,annualVol,sizeScale});
        events.push({type:'SIGNAL',pair:p,date,entryIndex:i+1,exitIndex:i+holdingBars,score,annualVol,sizeScale});
      }
    }
  }
  if(!paperMode&&(positions.size||pending.size))throw Error('Unclosed portfolio state');
  const profits=trades.map(t=>t.netProfit);
  const reconciliationError=cash-startingCapital-sum(profits)+sum([...positions.values()].map(p=>p.outlay));
  if(!Number.isFinite(reconciliationError)||Math.abs(reconciliationError)>1e-8*Math.max(1,startingCapital,cash,sum(profits.map(Math.abs))))
    throw Error('Cash reconciliation failed');
  return {schema:paperMode?'project9-offline-paper-replay-v1':'project9-multi-asset-portfolio-v4',engine:PORTFOLIO_ENGINE,strategy:model==='BREAKOUT'?BREAKOUT_STRATEGY_ID:model,
    returnContract:RETURN_CONTRACT,config:{sourceKind,model,universe:PAIRS,topN,minTrailingDollarVolume,annualVolatilityTarget:annualTarget,completedThrough,evaluationFrom:clock[start].date,
      evaluationThrough:clock[end].date,startingCapital,perAssetAllocation,maxPortfolioExposure,maxDrawdownPct,
      holdingBars,feeBps,slippageBps},
    inputSha256:Object.fromEntries(PAIRS.map(p=>[p,hash(bars[p])])),
    metrics:riskMetrics(startingCapital,daily.map(x=>x.equity),profits,exposed),
    controls:{halted,haltDate,censoredSignals,reconciliationError,
      rejectedEntries:events.filter(e=>e.type==='REJECT_ENTRY').length,
      maxObservedCloseExposurePct:Math.max(...daily.map(x=>x.exposurePct))},
    daily,trades,events,
    ...(paperMode?{paperState:{completedThrough:evaluationThrough,cash,peak,halted,
      positions:[...positions.values()],pending:[...pending].map(([pair,order])=>({pair,...order}))}}:{}),
    limitations:['Offline long-only daily simulation; no broker or execution connectivity',
      'Exposure limits apply at admission using opening liquidation NAV; existing positions may drift over caps',
      'Drawdown halt blocks new entries for the remainder of the evaluation; existing positions exit on their original schedule',
      'Open and close marks cannot bound intraday drawdowns or gap losses; no liquidity, stop fill or exchange minimum modeled',
      'Archive identity and permissions are operator-declared; historical outcomes are not prospective evidence',
      'Fixed common-calendar universe is operator-selected; no point-in-time listings/delistings or survivorship correction',
      'Trailing close-times-volume is only a liquidity proxy, not executable depth; momentum ranks positive 90-day returns, and VOL_SCALED reduces allocation only; no correlation optimization'],
    researchOnly:true,realOrdersCreated:0,brokerConnected:false,executionAllowed:false,productionGate:'NO_GO'};
}
