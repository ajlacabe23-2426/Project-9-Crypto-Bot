/** Browser projection. Never expose raw exceptions, paths, orders or credentials. */
import {inspectPaperOperations} from './crypto-paper-operations-v1.mjs';

const good=['HEALTHY','WAITING_FOR_FIRST_COMPLETED_DAY','AWAITING_SCHEDULED_WINDOW'];
const safety={productionGate:'NO_GO',executionAllowed:false,realOrdersCreated:0,brokerConnected:false,researchOnly:true};
export function projectDashboard(r) {
  const base={...safety,checkedAt:r.checkedAt,status:'REVIEW_REQUIRED',portfolio:null};
  if(!Object.keys(safety).every(k=>r[k]===safety[k]))return base;
  if(r.status==='LOCKED_OR_INTERRUPTED')return {...base,status:r.status};
  if(!good.includes(r.status)||r.issues.length)return base;
  const view={...base,status:r.status,model:r.model,snapshotThrough:r.snapshotThrough,
    lastAttempt:r.lastAttempt,evaluationFrom:r.evaluationFrom};
  if(r.status!=='HEALTHY')return view;
  const p=r.performance,d=r.dashboard,m=p?.metrics;
  if(!p||!d||!m||!p.curve.length||p.through!==r.expectedThrough||p.through!==r.snapshotThrough||
    p.curve.at(-1).date!==p.through||p.curve.length!==d.btc.length||
    !d.btc.every(n=>Number.isFinite(n)&&n>0)||p.curve.at(-1).equity!==m.endingCapital)return base;
  const prior=p.curve.at(-2)?.equity??m.startingCapital;
  const positions=p.positions.map(x=>({...x,pnl:x.liquidationValue-d.outlays[x.pair]}));
  const delta=p.cash+positions.reduce((n,x)=>n+x.liquidationValue,0)-m.endingCapital;
  if(!Number.isFinite(delta)||Math.abs(delta)>.0001||positions.some(x=>!Number.isFinite(x.pnl)))return base;
  view.portfolio={through:p.through,start:m.startingCapital,equity:m.endingCapital,
    change:m.endingCapital-prior,returnPct:m.totalReturnPct,cash:p.cash,exposure:p.exposurePct,
    drawdown:m.dailyMaxDrawdownPct,halted:p.halted,haltDate:p.haltDate,positions,
    trades:p.closedTrades.slice().reverse(),pending:d.pending,events:d.events.slice().reverse(),
    entryCap:d.entryCapPct,haltAt:d.maxDrawdownPct,fee:d.feeBps,slippage:d.slippageBps,hold:d.holdingBars,
    curve:p.curve.map(({date,equity},i)=>({date,equity,btc:d.btc[i]}))};
  return view;
}

export function readDashboard(roots,now=new Date()){
  return projectDashboard(inspectPaperOperations({...roots,now,includeDashboard:true}));
}

// Each server process observes transitions, never backfills historical trade alerts.
export function createMonitor(read,emit=()=>{}){
  let alertKey,throughTrial,prev,through,halted=false,locks=0,sequence=0;
  const messages=[];
  function add(kind,at,detail=''){
    const event={id:++sequence,kind,at,detail};
    messages.unshift(event);
    messages.length=Math.min(messages.length,50);
    emit(kind);
  }
  return ()=>{
    const view=read(),p=view.portfolio,at=view.checkedAt;
    if(view.health){
      const key=view.health.flags.join(', ');
      if(key!==alertKey&&(key||alertKey))add(key?'OPS_ALERT':'RECOVERED',at,key);
      alertKey=key;
      if(view.trial.asOf){
        for(const a of view.trial.accounts){
          for(const e of a.events.slice().reverse()){
            const end=Date.parse(e.at)+a.minutes*60000;
            const prior=throughTrial?.[a.minutes];
            if(prior&&end>prior&&['ENTRY','EXIT','BREACH','REJECT','COOLDOWN'].includes(e.type))
              add('RISK_EVENT',at,[a.minutes+'m',e.type,e.pair,e.reason].filter(Boolean).join(' · '));
          }
        }
        throughTrial=Object.fromEntries(view.trial.accounts.map(a=>[a.minutes,Date.parse(a.throughExclusive)]));
      }
    }
    locks=view.status==='LOCKED_OR_INTERRUPTED'?locks+1:0;
    if(locks===1)return {...view,messages:[...messages]};
    if(view.status!==prev){
      if(!good.includes(view.status))add(view.status,at);
      else if(prev&&!good.includes(prev))add('RECOVERED',at);
    }
    if(p){
      if(p.halted&&!halted)add('HALT',at);
      if(!through&&(prev==='WAITING_FOR_FIRST_COMPLETED_DAY'||prev==='AWAITING_SCHEDULED_WINDOW'))add('DAY_COMPLETE',at,p.through);
      if(through&&p.through>through){
        for(const type of ['ENTRY','EXIT','REJECT_ENTRY']){
          const pairs=p.events.filter(e=>e.date>through&&e.type===type).map(e=>e.pair.split('/')[0]);
          if(pairs.length)add(type,at,pairs.join(', '));
        }
        add('DAY_COMPLETE',at,p.through);
      }
      through=p.through;
      halted=p.halted;
    }
    prev=view.status;
    return {...view,messages:[...messages]};
  };
}
