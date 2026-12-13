/* Prototype: parse one vision-model response into separately reviewable foods.
 * No network calls, no nutrition diary writes, no production integration.
 */
(function(root,factory){
 const api=factory(root.MealComponents);
 if(typeof module==='object'&&module.exports) module.exports=api;
 else root.MealVisionResponse=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(components){
 'use strict';
 const instruction=[
  'Analysiere dieses Foto einer fertigen Mahlzeit.',
  'Gib ausschließlich JSON zurück: {"components":[{"name":"...","preparation":"cooked|fried|baked|raw|unknown","confidence":0.0}]}',
  'Erkenne jede sichtbar unterscheidbare Lebensmittelkomponente separat, auch Soßen.',
  'Nutze keine erfundenen Zutaten. Bei Unsicherheit niedrige confidence angeben.',
  'Reis und Nudeln auf dem Teller sind normalerweise gekocht, nicht trocken.',
  'Schätze in diesem Schritt keine Kalorien oder Grammzahlen.'
 ].join(' ');
 function extract(text){
  if(typeof text!=='string') throw new TypeError('Model response must be text');
  let clean=text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,'');
  let data;
  try{data=JSON.parse(clean);}
  catch(e){
   const first=clean.indexOf('{'),last=clean.lastIndexOf('}');
   if(first<0||last<=first) throw new Error('No JSON object in model response');
   data=JSON.parse(clean.slice(first,last+1));
  }
  if(!data||!Array.isArray(data.components)) throw new Error('Missing components array');
  const normalizer=components?.normalizeMeal;
  if(typeof normalizer!=='function') throw new Error('MealComponents must be loaded first');
  return normalizer(data);
 }
 return {instruction,extract};
});
