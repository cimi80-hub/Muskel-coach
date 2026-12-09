/* Experimental meal-component normalization. Not loaded by the production app. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  else root.MealComponents=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const states=[
    {re:/\b(reis|rice|basmati|jasminreis)\b/i,state:'cooked',label:'gekocht'},
    {re:/\b(nudeln|pasta|spaghetti|penne|fusilli|macaroni)\b/i,state:'cooked',label:'gekocht'},
    {re:/\b(kartoffel|potato)\b/i,state:'cooked',label:'gegart'}
  ];
  function normalizeComponent(raw){
    if(!raw||typeof raw.name!=='string'||!raw.name.trim()) return null;
    const name=raw.name.trim().slice(0,100);
    const explicit=String(raw.preparation||'').toLowerCase();
    const isDry=/\b(trocken|ungekocht|roh|dry|uncooked|raw)\b/i.test(name+' '+explicit);
    const fried=/\b(gebraten(?:er|es|e|en|em)?|fried|frittiert(?:er|es|e|en|em)?|pommes)\b/i.test(name+' '+explicit);
    const matched=states.find(x=>x.re.test(name));
    const preparation=isDry?'raw':fried?'fried':matched?'cooked':(explicit||'unknown');
    const grams=Number(raw.grams);
    const confidence=Number(raw.confidence);
    return {
      name,preparation,
      grams:Number.isFinite(grams)&&grams>0?Math.round(grams):null,
      confidence:Number.isFinite(confidence)?Math.max(0,Math.min(1,confidence)):null,
      needsReview:!Number.isFinite(confidence)||confidence<0.75,
      estimated:true
    };
  }
  function normalizeMeal(raw){
    const entries=Array.isArray(raw)?raw:Array.isArray(raw?.components)?raw.components:[];
    return entries.slice(0,20).map(normalizeComponent).filter(Boolean);
  }
  return {normalizeComponent,normalizeMeal};
});
