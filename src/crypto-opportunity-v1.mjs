/** Fixed daily counterfactual. No order interface, optimizer or checkpoint writes. */
import {SUPPORTED_PAIRS as pairs} from './crypto-portfolio-v4.mjs';
import {replayOpportunityPair,POLICY} from './crypto-risk-v1.mjs';
import {period,auditResult} from './crypto-risk-review-v2.mjs';
import {safety,digest,requireValue as check} from './crypto-intraday-v1.mjs';

const scenarios={base:[25,25],fee40:[40,25],fee80:[80,25],double:[50,50],low:[25,25,true]};
const key=t=>t.signalDate+' '+t.pair;
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const net=xs=>sum(xs.map(t=>t.netProfit));
const noBest=xs=>net(xs)-Math.max(0,...xs.map(t=>t.netProfit));
const fillKeys=r=>new Set([...r.trades,...r.state.positions].map(key));
const count=(a,f)=>a.filter(f).length;

function results(r){
  const m=auditResult(r);
  const rejected=r.events.filter(e=>e.type==='REJECT');
  return {...m,net:m.end-r.startingCapital,withoutBest:noBest(r.trades)+m.openNet,
    rejected:Object.fromEntries(['CAPACITY','INVALID_STOP','LOCK'].map(k=>[k,count(rejected,e=>e.reason===k)]))};
}

// Compare actual fills by market AND decision date. A blocked or occupied
// control account never counts as passing up an otherwise eligible setup.
export function compareOpportunities(input,options){
  const {control,early,screens}=replayOpportunityPair(input,options);
  const a=results(control),b=results(early);
  const strict=fillKeys(control),loose=fillKeys(early);
  const near=screens.filter(x=>x.passes10&&!x.checks.brokePrior20DayHigh);
  const candidates=new Set(near.map(key));
  const extra=early.trades.filter(t=>!strict.has(key(t)));
  const direct=extra.filter(t=>candidates.has(key(t)));
  const indirect=extra.filter(t=>!candidates.has(key(t)));
  const displaced=control.trades.filter(t=>!loose.has(key(t)));
  // Paired positions share entry and stop geometry. Sizing or portfolio exits
  // may differ. Any still-open exposure belongs only in the marked component.
  const matched=net(early.trades.filter(t=>strict.has(key(t))))-
    net(control.trades.filter(t=>loose.has(key(t))));
  const marked=b.openNet-a.openNet;
  const delta=b.end-a.end;
  check(Math.abs(delta-(net(direct)+net(indirect)-net(displaced)+matched+marked))<1e-6,
    'Account difference does not reconcile');
  const rejected=early.events.filter(e=>e.type==='REJECT');
  const rejectedKeys=new Set(rejected.map(e=>new Date(Date.parse(e.date)-86400000).toISOString().slice(0,10)+' '+e.pair));
  const pending=new Set(early.state.pending.map(key));
  const bucket=t=>loose.has(key(t))?'FILLED':pending.has(key(t))?'PENDING':
    rejectedKeys.has(key(t))?'REJECTED':'UNAVAILABLE';
  const decisions=near.map(t=>bucket(t));
  const open=count(early.state.positions,t=>candidates.has(key(t)));
  check(count(decisions,x=>x==='FILLED')===direct.length+open,'Unmatched early signals');
  return {
    control:a,early:b,delta,deltaWithoutBestEarly:delta+b.withoutBest-b.net,
    screens:{eligible:screens.length,failedMean:count(screens,t=>!t.checks.above50DayAverage),
      failedHighOnly:count(screens,t=>t.checks.above50DayAverage&&!t.checks.brokePrior20DayHigh),
      passed:count(screens,t=>t.checks.above50DayAverage&&t.checks.brokePrior20DayHigh)},
    earlierOnly:{setups:near.length,closed:direct.length,open,pending:count(decisions,x=>x==='PENDING'),
      rejected:count(decisions,x=>x==='REJECTED'),unavailable:count(decisions,x=>x==='UNAVAILABLE'),
      wins:count(direct,t=>t.netProfit>0),losses:count(direct,t=>t.netProfit<0),
      net:net(direct),withoutBest:noBest(direct),
      trades:direct.map(({pair,signalDate,entryDate,exitDate,netProfit,reason,overrun})=>
        ({pair,signalDate,entryDate,exitDate,netProfit,reason,overrun}))},
    otherAdded:{closed:indirect.length,net:net(indirect)},
    displaced:{closed:displaced.length,net:net(displaced)},matched,marked
  };
}

function compareBlock(input,from,sourceKind){
  const rows=input[pairs[0]],through=rows.at(-1).date;
  const cases={};
  for(const [name,[feeBps,slippageBps,stressLow=false]] of Object.entries(scenarios)){
    cases[name]=compareOpportunities(input,{sourceKind,evaluationFrom:from,completedThrough:through,
      feeBps,slippageBps,stressLow});
  }
  return {from,through,days:rows.length-rows.findIndex(x=>x.date===from),cases};
}

export function opportunityStudy(input,sourceKind){
  check(Object.keys(input).sort().join()===pairs.join(),'Need all seven markets');
  const b=input[pairs[0]];
  check(b.length===period.rows&&b[0].date===period.first&&b.at(-1).date===period.through,'Unexpected history');
  const annual=compareBlock(input,period.from,sourceKind);
  const continuous=compareBlock(input,b[90].date,sourceKind);
  const windows=[];
  for(let i=90+(b.length-90)%90;i<b.length;i+=90){
    const block=Object.fromEntries(pairs.map(p=>[p,input[p].slice(i-90,i+90)]));
    windows.push(compareBlock(block,b[i].date,sourceKind));
  }
  check(annual.days===362&&continuous.days===632&&windows.length===7&&windows.every(w=>w.days===90),
    'Window coverage mismatch');
  return {schema:'project9-opportunity-audit-v1',...safety,sourceKind,inputDigest:digest(input),
    policy:POLICY,scenarios,annual,continuous,windows,independentHoldout:false,automaticSelection:false};
}
