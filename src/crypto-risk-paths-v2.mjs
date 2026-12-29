/** Conditional price-path sensitivity. No signal or policy selection. */
import {SUPPORTED_PAIRS as pairs} from './crypto-portfolio-v4.mjs';
import {safety,digest,requireValue as check} from './crypto-intraday-v1.mjs';
import {comparePeriod,period} from './crypto-risk-review-v2.mjs';
import {validateDailyBars} from './crypto-backtest-v2.mjs';

const panel=fn=>Object.fromEntries(pairs.map(p=>[p,fn(p)]));
const date=i=>new Date(Date.UTC(2025,9,3+i)).toISOString().slice(0,10);
const seed=9;

// Same seven simultaneous signals, then a common shock, then recovery.
// Keep the realized gap distinct from a stop touched within the day.
export function crashStudy(){
  const cases=[];
  for(const shock of ['GAP','LOW']){
    const data=panel(()=>Array.from({length:105},(_,i)=>{
      const normal=i<90?100:i>94?120:110;
      const price=i===92&&shock==='GAP'?45:normal;
      return {date:date(i),open:price,close:price,high:i<90?101:price,
        low:i<90?99:i===92?45:price,volumeBaseUnits:1};
    }));
    const r=comparePeriod(data,date(90),'SYNTHETIC');
    cases.push({shock,...r});
  }
  return {...safety,sourceKind:'SYNTHETIC',cases};
}

// Joint moving blocks, sampled with replacement. Preserve the opening
// gap relative to the sampled prior close, including at block boundaries.
export function rebuildPath(bars,indices){
  const start=bars['BTC/USD'].findIndex(x=>x.date===period.from);
  check(start>=90&&indices.length===bars['BTC/USD'].length-start&&
    indices.every(i=>Number.isInteger(i)&&i>=start&&i<bars['BTC/USD'].length),'Invalid resample indices');
  return panel(pair=>{
    const series=bars[pair];
    const rows=series.slice(start-90,start);
    for(const [j,i] of indices.entries()){
      const b=series[i],scale=rows.at(-1).close/series[i-1].close;
      rows.push({date:series[start+j].date,open:b.open*scale,high:b.high*scale,
        low:b.low*scale,close:b.close*scale,volumeBaseUnits:b.volumeBaseUnits});
    }
    return rows;
  });
}

function distribution(samples){
  const quantile=(field,q)=>samples.map(x=>x[field]).sort((a,b)=>a-b)[Math.ceil(samples.length*q)-1];
  const count=fn=>samples.filter(fn).length;
  return {count:samples.length,losses:count(x=>x.returnPct<0),halts:count(x=>x.haltDate!==null),
    noCloses:count(x=>!x.closed),pathsDown250InADay:count(x=>x.daysDown250>0),
    returnP05:quantile('returnPct',.05),returnMedian:quantile('returnPct',.50),
    drawdownP95:quantile('drawdownPct',.95)};
}

export function resample(input,pathsPerBlock=200){
  check(Number.isSafeInteger(pathsPerBlock)&&pathsPerBlock>=1&&pathsPerBlock<=200,'Invalid simulation count');
  const clock=input['BTC/USD'],start=clock.findIndex(b=>b.date===period.from),n=clock.length-start;
  check(Object.keys(input).sort().join()===pairs.join()&&start===360&&n===362&&
    clock[0].date===period.first&&clock.at(-1).date===period.through,'Wrong resampling period');
  const bars=panel(p=>validateDailyBars(input[p],period.through));
  check(pairs.every(p=>bars[p].length===clock.length&&bars[p][0].date===period.first),'Mismatched markets');
  const blocks=[];
  for(const length of [30,90]){
    let state=seed;
    const random=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/2**32);
    const samples=new Map(),draws=[];
    for(let j=0;j<pathsPerBlock;j++){
      const indices=[];
      while(indices.length<n){
        const base=start+Math.floor(random()*(n-length+1));
        for(let k=0;k<length&&indices.length<n;k++)indices.push(base+k);
      }
      draws.push(indices);
      const path=rebuildPath(bars,indices);
      for(const row of comparePeriod(path,period.from,'SYNTHETIC').rows){
        const key=row.bps+'-'+row.model;
        if(!samples.has(key))samples.set(key,[]);
        samples.get(key).push(row);
      }
    }
    const results=[];
    for(const rows of samples.values()){
      const {bps,model}=rows[0];
      const reference=model==='conservative'?'protected':model==='conservativeStress'?'stress':null;
      const base=reference?samples.get(bps+'-'+reference):null;
      results.push({bps,model,...distribution(rows),pairedWith:reference,
        smallerDrawdown:base?rows.filter((x,i)=>x.drawdownPct<base[i].drawdownPct).length:null,
        higherReturn:base?rows.filter((x,i)=>x.returnPct>base[i].returnPct).length:null});
    }
    blocks.push({length,drawDigest:digest(draws),results});
  }
  return {...safety,sourceKind:'SYNTHETIC',method:'JOINT_MOVING_BLOCK_OHLC',seed,pathsPerBlock,
    days:n,blocks,forecast:false};
}
