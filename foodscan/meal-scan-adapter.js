/* Isolated adapter for the existing authenticated Cloudflare /scan endpoint. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MealScanAdapter=api;})(globalThis,function(){
'use strict';
const endpoint='https://muskel-coach-fs-ai.cimi80.workers.dev/scan';
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const aliasRules=[
 [/^(?:brokkoli|broccoli) (?:geduenstet|gedunstet|steamed)$/, 'G312152'],
 [/^(?:brokkoli|broccoli) (?:gekocht|boiled|cooked)$/, 'G312132'],
 [/^(?:brokkoli|broccoli) (?:roh|raw)$/, 'G312100'],
 [/^(?:reis|weisser reis|weissreis|white rice)(?: (?:gekocht|cooked))?$/, 'C352032'],
 [/^(?:haehnchenbrust(?:filet)?|haehnchen brust(?:filet)?|chicken breast) (?:gegrillt|grilled)$/, 'V416172'],
 [/^(?:haehnchenbrust(?:filet)?|haehnchen brust(?:filet)?|chicken breast) (?:gebraten|pan fried)$/, 'Y562032'],
 [/^(?:haehnchenbrust(?:filet)?|haehnchen brust(?:filet)?|chicken breast) (?:gekocht|boiled)$/, 'V416132'],
 [/^(?:haehnchenbrust(?:filet)?|haehnchen brust(?:filet)?|chicken breast) (?:roh|raw)$/, 'V416100'],
 [/^(?:rindersteak|rind steak|beef steak) (?:gegrillt|grilled)$/, 'Y135432'],
 [/^(?:kirschtomaten?|cherrytomaten?|cherry tomatoes|tomaten?|tomatoes)(?: roh| raw)?$/, 'G561100'],
 [/^(?:banane|bananen|banana)(?: roh| raw)?$/, 'F503100'],
 [/^(?:orange|orangen)(?: roh| raw)?$/, 'F603100'],
 [/^(?:mandarinen?|mandarin oranges)(?: roh| raw)?$/, 'F606100'],
 [/^(?:birne|birnen|pear|pears)(?: roh| raw)?$/, 'F130100'],
 [/^(?:kiwi|kiwis)(?: roh| raw)?$/, 'F514100'],
 [/^(?:erdbeeren?|strawberries)(?: roh| raw)?$/, 'F301100']
];
// Useful first choices for ambiguous names, never automatic assignments.
const suggestionRules=[
 [/^(?:haehnchenbruststuecke|haehnchenbrust|chicken breast pieces)$/, ['V416172','Y562032','V416132']],
 [/^(?:brokkoli|broccoli)$/, ['G312152','G312132','G312100']],
 [/^(?:schwarze oliven|black olives|oliven schwarz)$/, ['H520800']],
 [/^(?:weisser kaese feta|weisser kaese|feta)$/, ['M012200']],
 [/^(?:apfel|apple)$/, ['F110100']]
];
function state(name){
 if(/\b(ungekocht|trocken|roh|raw|uncooked)\b/i.test(name))return 'raw';
 if(/\b(gegrillt|grilled)\b/i.test(name))return 'grilled';
 if(/\b(frittiert|deep fried)\b/i.test(name))return 'deep-fried';
 if(/\b(gebraten|pan fried)\b/i.test(name))return 'fried';
 if(/\b(gebacken|baked)\b/i.test(name))return 'baked';
 if(/\b(geduenstet|gedunstet|steamed)\b/i.test(name))return 'steamed';
 if(/\b(gekocht|gegart|boiled|cooked)\b/i.test(name))return 'cooked';
 return 'unknown';
}
function amountNutrients(food,amount,unit,F){
 if(!food||typeof amount!=='number'||!Number.isFinite(amount)||amount<=0)return null;
 const basis=food.unit||'g';
 if(!['g','ml','portion'].includes(basis)||unit!==basis||amount>(basis==='portion'?20:3000))return null;
 const n=F.nutrients(food,basis==='portion'?amount*100:amount);
 return n&&['kcal','p','c','f'].every(k=>typeof n[k]==='number'&&Number.isFinite(n[k])&&n[k]>=0)?n:null;
}
function resolve(item,F){
 const name=typeof item.name==='string'?item.name.trim().slice(0,120):'';
 if(!name)return null;
 const grams=finite(item.grams)&&item.grams>0&&item.grams<=2500?item.grams:null;
 const norm=F.norm;
 const raw=norm(name).replace(/[,()\-]+/g,' ').replace(/\s+/g,' ').trim();
 // Only whole-label or individually verified aliases are auto-assigned.
 // Keep cooked and raw separate. Brand/preparation ambiguities require review.
 const preparationPattern='gegrillt|gebraten|gekocht|geduenstet|gedunstet|grilled|cooked|steamed|raw|boiled|pan fried';
 const germanEnding=/^(gegrillt|gebraten|gekocht|geduenstet|gedunstet)(?:es|em|en|er|e)$/;
 const normalizePrep=p=>p.replace(germanEnding,'$1');
 const variant=raw.replace(new RegExp('^((?:'+preparationPattern+')(?:es|em|en|er|e)?) (.+)$'),(_,p,n)=>n+' '+normalizePrep(p)).replace(new RegExp(' ((?:'+preparationPattern+')(?:es|em|en|er|e)?)$'),(_,p)=>' '+normalizePrep(p));
 const canonical=aliasRules.find(([re])=>re.test(variant));
 const prep=state(variant);
 const query=raw.replace(/\bbrokkoli\b/g,'broccoli');
 const search=(q)=>q.trim()?(F.search(q,{limit:16})||[]):[];
 const explicit=canonical ? F.getFood('bls:'+canonical[1]) : null;
 const suggested=(suggestionRules.find(([re])=>re.test(variant))?.[1]||[])
   .map(id=>F.getFood('bls:'+id)).filter(Boolean);
 const results=search(explicit?.n||query);
 const soft=search(query.replace(/\b(gegrillt|gebraten|gekocht|gegart|geduenstet|fried|grilled|cooked|steamed)\b/g,' ').trim());
 const unique=[...new Map([...(explicit?[explicit]:[]),...suggested,...results,...soft].map(f=>[f.id,f])).values()];
 const compatible=unique.filter(f=>{
  const label=norm(f.n||'');const actual=state(label);
  return prep==='unknown'||actual===prep||actual==='unknown';
 });
 const exact=compatible.filter(f=>f.src==='bls'&&norm(f.n||'').replace(/[,()\-]+/g,' ').replace(/\s+/g,' ').trim()===raw);
 const food=explicit?.src==='bls'?explicit:exact.length===1?exact[0]:null;
 return {name,preparation:prep,grams,unit:'g',foodId:food?.id??null,
  candidates:[...compatible,...unique.filter(f=>!compatible.includes(f))].slice(0,16).map(f=>({id:f.id,name:f.n})),
  nutrients:amountNutrients(food,grams,'g',F),needsReview:true};
}
function summarize(items,F){
 if(!Array.isArray(items)||items.length>20)throw new Error('Invalid components');
 const rows=items.map(x=>resolve(x||{},F)).filter(Boolean);
 const keys=['kcal','p','c','f'];
 const complete=rows.length>0&&rows.length===items.length&&rows.every(r=>r.nutrients&&keys.every(k=>finite(r.nutrients[k])));
 const total=complete?Object.fromEntries(keys.map(k=>[k,rows.reduce((s,r)=>s+r.nutrients[k],0)])):null;
 return {rows,total,complete,estimated:true};
}
const offlineMessages=Object.freeze({
 code:'Der Server hat den Testcode nicht akzeptiert. Bitte erzeuge in der App einen neuen.',
 aus:'Die Online-Analyse ist für die Beta gerade ausgeschaltet.',
 kontingent:'Das kostenlose Gesamtkontingent ist heute ausgeschöpft. Bitte versuche es morgen.',
 tageslimit:'Dein persönliches Tageslimit ist erreicht. Bitte versuche es morgen.',
 unplausibel:'Die Analyse hat kein verlässliches Ergebnis geliefert. Bitte versuche es mit einem neuen Foto.',
 fehler:'Die Bilderkennung antwortet gerade nicht. Bitte versuche es später.'
});
function testCodeError(code){
 if(!code)return 'Bitte gib den achtstelligen KI-Testcode ein.';
 return /^\d{8}$/.test(code)?'':'Der KI-Testcode muss aus acht Ziffern bestehen.';
}
async function scan({img,code,token,model,F,fetcher=fetch}){
 code=typeof code==='string'?code.trim():'';
 if(!token||code){const error=testCodeError(code);if(error)throw new Error(error);}
 if(typeof img!=='string'||!img||img.length>2000000)throw new Error('Das Foto konnte nicht vorbereitet werden.');
 const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),30000);
 let data;
 try{
  let r;
  try{r=await fetcher(endpoint,{method:'POST',headers:{'Content-Type':'application/json',...(code?{'X-FS-Code':code}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify({img,conf:0,reason:'unsicher',force:!!token,model:token?model:undefined,hints:[],portion:1}),signal:controller.signal});}
  catch(e){throw new Error(controller.signal.aborted?'Zeitüberschreitung bei der Fotoanalyse.':'Keine Verbindung zur Fotoanalyse. Bitte versuche es erneut.');}
  if(r.status===403)throw new Error('Der Server hat die Anfrage abgelehnt. Bitte öffne die offizielle Beta-Adresse.');
  if(r.status===429)throw new Error('Zu viele Anfragen. Bitte warte einen Moment.');
  if(r.status===503)throw new Error('Die Fotoanalyse ist vorübergehend nicht erreichbar.');
  if(!r.ok)throw new Error('Der Server konnte das Foto nicht analysieren.');
  try{data=await r.json();}catch(e){throw new Error('Die Fotoanalyse hat keine lesbare Antwort geliefert.');}
 }finally{clearTimeout(timeout);}
 if(data?.ok===true&&data.online===false&&Object.prototype.hasOwnProperty.call(offlineMessages,data.why))throw new Error(offlineMessages[data.why]);
 if(data?.ok!==true||data.online!==true||!Array.isArray(data.items))throw new Error('Die Fotoanalyse konnte nicht abgeschlossen werden.');
 return {...summarize(data.items,F),model:data.model,neurons:data.neurons};
}
return {resolve,summarize,scan,amountNutrients,testCodeError};
});
