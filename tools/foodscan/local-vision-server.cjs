/* Local-only alternative vision backend. Requires llama.cpp, no API key.
 * Inference API pattern: ggml-org/llama.cpp/tools/server/README.md (MIT).
 * The existing browser does all food matching and nutrient calculations.
 */
'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const HOST='127.0.0.1', PORT=8780;
const UPSTREAM='http://127.0.0.1:8082/v1/chat/completions';
const localToken=process.env.MEAL_LOCAL_TOKEN||'';
const BASE=path.resolve(__dirname,'../..');
const files=new Set([
 '/meal-scan-beta.html','/food-engine.js','/lebensmittel-bls.json',
 '/gerichte-schaetzwerte.json','/restaurants.json','/foods_turkish.json','/off-de.json',
 '/foodscan/meal-scan-adapter.js','/foodscan/meal-scan-review.js'
]);
const maxBody=620000;
const finiteGrams=x=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<=2500;
const schema={
 type:'object',additionalProperties:false,required:['items'],properties:{
  items:{type:'array',maxItems:8,items:{type:'object',additionalProperties:false,required:['name','grams'],properties:{
   name:{type:'string',minLength:1,maxLength:80},grams:{type:'integer',minimum:0,maximum:2500}
  }}}
 }
};
const prompt=[
 'Identify only visible, separately distinguishable foods in this image. Give German food names.',
 'Do not infer a sauce, cheese, cooking oil, side dish, hidden ingredient, exact cut, or cooking method if it is not clearly visible.',
 'Do not add another row for the same food. For an ambiguous item use a broad name, not a random guess.',
 'Estimate edible weight for each item in grams; use zero if the amount is not estimable. Do not output calories or macros.',
 'Return an empty items array for a non-food photo or a screenshot of an app. Provide JSON only.'
].join(' ');
function parseItems(text){
 if(typeof text!=='string'||text.length>6000)throw Error('response');
 const data=JSON.parse(text);
 if(!data||!Array.isArray(data.items)||data.items.length>8)throw Error('schema');
 const seen=new Set(),out=[];
 for(const x of data.items){
  if(!x||typeof x.name!=='string'||x.name.length>80||!x.name.trim()||/[^\S \t]|[<>]/.test(x.name)||typeof x.grams!=='number'||!(x.grams===0||finiteGrams(x.grams)))throw Error('item');
  const name=x.name.trim().replace(/\s+/g,' '),k=name.toLowerCase();
  if(seen.has(k))continue;
  seen.add(k);
  out.push({name,grams:finiteGrams(x.grams)?x.grams:null});
 }
 return out;
}
function jpeg(s){
 if(typeof s!=='string'||s.length>600000||!s.length||!/^[A-Za-z0-9+/]+={0,2}$/.test(s)||s.length%4!==0)return false;
 const b=Buffer.from(s,'base64');
 return b.length>256&&b[0]===255&&b[1]===216&&b[2]===255&&b[b.length-2]===255&&b[b.length-1]===217;
}
async function infer(img,fetcher=fetch){
 const res=await fetcher(UPSTREAM,{
  method:'POST',redirect:'error',headers:{'Content-Type':'application/json',...(localToken?{Authorization:'Bearer '+localToken}:{})},
  signal:AbortSignal.timeout(105000),body:JSON.stringify({
   model:'meal-vision-local',temperature:0,seed:42,max_tokens:240,stream:false,
   response_format:{type:'json_schema',schema},
   messages:[{role:'user',content:[
    {type:'text',text:prompt},{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+img}}
   ]}]
  })
 });
 if(!res.ok)throw Error('inference');
 const data=await res.json(),answer=data?.choices?.[0];
 if(answer?.finish_reason==='length')throw Error('truncated');
 return parseItems(answer?.message?.content);
}
function server(fetcher=fetch){
 let active=false;
 return http.createServer({requestTimeout:120000,headersTimeout:10000},async(req,res)=>{
  const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
  const here=new Set(['127.0.0.1:'+PORT,'localhost:'+PORT]);
  if(!here.has(req.headers.host)||req.headers.origin&&!here.has(req.headers.origin.replace(/^http:\/\//,''))){
   req.resume();return reply(403,{ok:false,error:'Nur auf diesem Computer verfügbar.'});
  }
  const route=String(req.url||'').split('?')[0];
  if(req.method==='GET'){
   if(route==='/'){res.writeHead(302,{Location:'/meal-scan-beta.html?vision=local'});return res.end();}
   if(!files.has(route))return reply(404,{ok:false});
   try{
    const content=await fs.readFile(path.join(BASE,route.slice(1)));
    const type=route.endsWith('.html')?'text/html; charset=utf-8':route.endsWith('.js')?'application/javascript': 'application/json';
    res.writeHead(200,{'Content-Type':type,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});return res.end(content);
   }catch{return reply(404,{ok:false});}
  }
  if(req.method!=='POST'||route!=='/api/meal-vision'){req.resume();return reply(404,{ok:false});}
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')){req.resume();return reply(415,{ok:false});}
  if(active){req.resume();return reply(429,{ok:false,error:'Eine Analyse läuft bereits.'});}
  active=true;
  try{
   let size=0;const chunks=[];
   for await(const chunk of req){size+=chunk.length;if(size>maxBody){reply(413,{ok:false,error:'Das Foto ist zu groß.'});return;}chunks.push(chunk);}
   let payload;
   try{payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return reply(400,{ok:false,error:'Ungültige Bildanfrage.'});}
   if(!jpeg(payload?.image))return reply(400,{ok:false,error:'Bitte wähle ein JPEG-Foto.'});
   const items=await infer(payload.image,fetcher);
   return reply(200,{ok:true,items});
  }catch{return reply(503,{ok:false,error:'Das lokale Modell konnte kein verlässliches Ergebnis liefern.'});}
  finally{active=false;}
 });
}
if(require.main===module){
 if(!/^[a-zA-Z0-9_-]{32,128}$/.test(localToken))throw Error('Set MEAL_LOCAL_TOKEN to a random local-only token for llama.cpp.');
 server().listen(PORT,HOST,()=>console.log('Meal scan: http://'+HOST+':'+PORT));
}
module.exports={infer,parseItems,jpeg,server};
