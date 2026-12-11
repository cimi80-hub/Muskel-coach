/* Isolated adapter for the existing authenticated Cloudflare /scan endpoint. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MealScanAdapter=api;})(globalThis,function(){
'use strict';
const endpoint='https://muskel-coach-fs-ai.cimi80.workers.dev/scan';
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const stateWords={cooked:'gekocht',fried:'gebraten',baked:'gebacken',raw:'roh',unknown:''};
function state(name){if(/ungekocht|trocken|\broh\b/i.test(name))return 'raw';if(/gebraten|frittiert|pommes/i.test(name))return 'fried';if(/gebacken/i.test(name))return 'baked';if(/gekocht|gegart|geduenstet|gedünstet/i.test(name))return 'cooked';return 'unknown';}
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
 const grams=finite(item.grams)&&item.grams>0&&item.grams<=3000?item.grams:null;
 let prep=state(name);
 if(prep==='unknown'&&/\b(reis|basmatireis|nudeln|spaghetti|penne|pasta|kartoffeln?)\b/i.test(name))prep='cooked';
 const query=name+(prep!=='unknown'&&state(name)==='unknown'?' '+stateWords[prep]:'');
 const candidates=F.search(query,{limit:12})||[];
 const norm=F.norm;
 const tokens=norm(name).split(' ').filter(t=>t.length>2&&!/^(gekocht|gegart|gebraten|gebacken|roh|trocken)$/.test(t));
 const matches=candidates.filter(f=>{
 const label=norm(f.n||'');const actual=state(label);
 return tokens.length>0&&tokens.every(t=>label.split(' ').includes(t))&&(prep==='unknown'||actual===prep)&&finite(F.nutrients(f,100).kcal);
 });
 const food=matches.length===1?matches[0]:matches.find(f=>norm(f.n)===norm(query))||null;
 return {name,preparation:prep,grams,foodId:food?.id??null,candidates:matches.map(f=>({id:f.id,name:f.n})),nutrients:amountNutrients(food,grams,'g',F),needsReview:true};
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
