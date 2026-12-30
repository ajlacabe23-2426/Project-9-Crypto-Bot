/** Explain recorded checks, including later rejections, without changing signals. */
import {SUPPORTED_PAIRS as pairs} from './crypto-portfolio-v4.mjs';
import {classifyDailyBreakoutAt} from './daily-breakout-research.mjs';
import {earlierBreakout} from './crypto-risk-v1.mjs';

const gap=(close,ref)=>ref>0?100*(close/ref-1):null;
function decision(pair,s,action,early){
  const {above50DayAverage:mean,brokePrior20DayHigh:high}=s.checks;
  return {pair,action:mean&&high?action:mean?'HIGH20':high?'MEAN50':'BOTH',
    close:s.lastCompletedClose,mean:s.average50,high:s.prior20DayHigh,
    vsMean:gap(s.lastCompletedClose,s.average50),vsHigh:gap(s.lastCompletedClose,s.prior20DayHigh),
    passes10:early?.passes10??null,vsTen:early?gap(s.lastCompletedClose,early.high10):null};
}

export function dailyDecisions(input,p){
  return pairs.map(pair=>{
    if(p.halted)return {pair,action:'HALTED'};
    if(p.positions.some(x=>x.pair===pair))return {pair,action:'HELD'};
    const b=input[pair],i=b.length-1,s=classifyDailyBreakoutAt(b,i);
    const pending=p.pending.some(x=>x.pair===pair&&x.signalDate===p.through);
    if(s.signalDate!==p.through||pending!==(s.signal==='HISTORICAL_BREAKOUT'))
      throw Error('Daily screen disagrees with verified ledger');
    return decision(pair,s,'QUEUED',earlierBreakout(b,i,s));
  });
}

export function intervalDecisions(r,state){
  const date=r.completedThrough;
  if(!date)return [];
  const last=r.daily.at(-1);
  const screens=r.events.filter(e=>e.date===date&&e.type==='SCREEN');
  const after=r.events.filter(e=>e.date>date&&['ENTRY','REJECT'].includes(e.type));
  const held=new Set([...r.trades,...r.state.positions].filter(x=>x.entryDate<=date&&
    (!x.exitDate||x.exitDate>date)).map(x=>x.pair));
  const end=(Date.parse(date)/1000+86400-state.start)/900;
  return pairs.map(pair=>{
    const s=screens.find(e=>e.pair===pair);
    if(!s)return {pair,action:last.emergency?'HALTED':held.has(pair)?'HELD':last.cooling?'COOLDOWN':'UNSCREENED'};
    const later=after.find(e=>e.pair===pair);
    const action=later?.type==='ENTRY'?'FILLED':later?.reason??
      (r.state.pending.some(x=>x.pair===pair&&x.signalDate===date)?'QUEUED':'REVIEW');
    // Daily highs before the screened day only. Never use the partial day.
    let early,faded=null;
    if(state.seed){
      const q=state.quarters[pair],seed=state.seed[pair];
      const high=days=>{
        const prior=q.slice(Math.max(0,end-(days+1)*96),end-96);
        const seedDays=days-prior.length/96;
        return Math.max(...seed.slice(seed.length-seedDays).map(b=>b.high),...prior.map(b=>b.high));
      };
      const high10=high(10),high20=high(20);
      early={high10,passes10:s.checks.above50DayAverage&&q[end-1].close>high10};
      // Count only completed 15-minute closes. This says nothing about fill quality.
      faded=!s.checks.brokePrior20DayHigh&&q.slice(end-96,end-1).some(b=>b.close>high20);
    }
    return {...decision(pair,s,action,early),faded};
  });
}
