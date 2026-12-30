/** Fixed offline hypotheses. Level inputs end before the UTC trading day. */
export const timingRules=Object.freeze(['DAILY','LAG','H4','TOUCH','TREND_TOUCH','BTC_TOUCH','GUARDED']);
const mean=(bars,end)=>bars.slice(end-50,end).reduce((n,b)=>n+b.close,0)/50;
export function dailyLevels(bars,index,rule,pair,stopDistance){
  const b=bars[pair],btc=bars['BTC/USD'];
  const high=Math.max(...b.slice(index-20,index).map(x=>x.high));
  const average=mean(b,index);
  const trend=average>mean(b,index-10);
  const market=btc.at(index-1).close>mean(btc,index);
  const level=Math.max(high,average);
  const filter=(rule==='TREND_TOUCH'||rule==='GUARDED')&&!trend?'TREND':
    (rule==='BTC_TOUCH'||rule==='GUARDED')&&!market?'BTC':null;
  // A 2 ATR stop means that a quarter of the stop distance is half an ATR.
  return {level,ceiling:level+stopDistance/4,distance:stopDistance,filter};
}
export function observed(rule,k,minutes,bar,level){
  if(rule==='H4')return ((k+1)*minutes)%240===0&&bar.close>level;
  return bar.high>level;
}
