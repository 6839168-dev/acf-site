// Yield between complete employee/day cards; never split or truncate a card.
const nextFrame=()=>new Promise(resolve=>{
  // The timer also resolves when a background tab suspends animation frames.
  let frame;
  const timer=setTimeout(()=>{if(frame!==undefined)cancelAnimationFrame(frame);resolve();},50);
  frame=requestAnimationFrame(()=>{clearTimeout(timer);resolve();});
});
export async function renderInBatches(groups,render,current,{weight=()=>1,budget=800,maxCards=40,timeBudgetMs=8,now=()=>performance.now(),yieldFrame=nextFrame}={}){
  let units=0,cards=0,started=now();
  for(const group of groups){
    if(!current())return false;
    const size=Math.max(1,weight(group));
    if(cards&&(now()-started>=timeBudgetMs||units+size>budget||cards>=maxCards)){
      await yieldFrame();
      if(!current())return false;
      units=0;cards=0;started=now();
    }
    render(group);
    units+=size;cards++;
  }
  return true;
}
