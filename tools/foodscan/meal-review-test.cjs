/* node tools/foodscan/meal-review-test.cjs */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const A=require('../../foodscan/meal-scan-adapter.js');
const window={};
const engine=read('food-engine.js').replace('  window.DMCFood = api;', '  window.DMCFood = api; window.loadBlsForTest = loadBLS;');
vm.runInNewContext(engine,{window});
const F=window.DMCFood;window.loadBlsForTest(JSON.parse(read('lebensmittel-bls.json')));
F.ready=true;F.init=async()=>{};
const row=(name,grams=100)=>A.resolve({name,grams,kcal:999},F);
assert.equal(row('Gedünsteter Brokkoli').foodId,'bls:G312152');
assert.equal(row('Broccoli roh').foodId,'bls:G312100');
assert.equal(row('Reis').foodId,'bls:C352032');
assert.notEqual(row('Reis roh').foodId,'bls:C352032');
assert.equal(row('Gegrillte Hähnchenbrust').foodId,'bls:V416172');
assert.equal(row('Hähnchenbrust roh').foodId,'bls:V416100');
assert.equal(row('Hähnchenbruststücke').foodId,null);
assert.equal(row('Hähnchenbruststücke').candidates[0].id,'bls:V416172');
assert.equal(row('schwarze Oliven').candidates[0].id,'bls:H520800');
assert.equal(row('weißer Käse (Feta)').candidates[0].id,'bls:M012200');
assert.equal(row('Brokkoli mit Mandel und Bechamel').foodId,null);
assert.equal(row('Kirschtomaten').foodId,'bls:G561100');
assert.equal(row('Orange').foodId,'bls:F603100');
assert.equal(row('Orange',2501).grams,null);
assert.equal(row('Orange').nutrients.kcal, F.getFood('bls:F603100').kcal);
assert.equal(A.summarize([{name:'Orange',grams:100},{name:'Unklarer Brei',grams:120}],F).total,null);
assert.equal(A.amountNutrients({unit:'ml'},100,'g',F),null);
assert.equal(A.amountNutrients({unit:'portion',kcal:100,p:6,c:10,f:4},.5,'portion',F).kcal,50);
assert.equal(A.summarize([],F).total,null);

function element() {
 return {value:'',files:[],children:[],textContent:'',disabled:false,append(...x){for(const v of x)this.children.push(typeof v==='string'?{textContent:v}:v);},
  replaceChildren(...x){this.children=x},add(x){this.children.push(x)},focus(){this.focused=true}, removeAttribute(k){delete this[k]},
  get lastElementChild(){return this.children.at(-1)},querySelector(){return {focus(){}}},get firstChild(){return this.children[0]},
  set valueAsNumber(v){this.value=String(v)},get valueAsNumber(){return Number(this.value)},
  getContext(){return {drawImage(){}}},toDataURL(){return 'data:image/jpeg;base64,abc'}};
}
(async()=>{
 const nodes=new Map(), get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id)};
 const q=[];let calls=0;
 const ad={...A,scan:async()=>{calls++;return await q.shift()}};
 const cache=new Map();
 let usedFallback=false;
 const scope = {
  document:{getElementById:get,createElement:()=>element()},
  window:{DMCFood:F,MealScanAdapter:ad},location:{hostname:'example.invalid',port:'',search:''},localStorage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)},
  URL:{createObjectURL:()=> 'blob:fixture',revokeObjectURL(){}},
  Option:function(text,value){this.textContent=text;this.value=value},
  createImageBitmap:async()=>{throw Error('Use fallback')},
  Image:class {constructor(){this.width=400;this.height=300} set src(v){usedFallback=true;queueMicrotask(()=>this.onload())}}
 };
 vm.runInNewContext(read('foodscan/meal-scan-review.js'),scope);
 await Promise.resolve();
 assert.ok(get('run').disabled);
 const choose=id=>{get(id).files=[{}];get(id).onchange();};
 choose('gallery');
 await get('run').onclick();assert.equal(calls,0);assert.ok(get('access').open);
 get('code').value='12345678';
 q.push({rows:[row('Banane'),row('Unklarer Brei')]});
 await get('run').onclick();
 assert.ok(usedFallback);
 assert.match(get('totals').textContent,/Zwischensumme, 1 offen/);
 assert.equal(cache.size,0);
 const first=get('rows').children[0];
 const amountLabel=first.children[3], measuredLabel=first.children[4];
 const amount=amountLabel.children[1], measured=measuredLabel.children[1];
 amount.valueAsNumber=180;amount.oninput();
 assert.match(get('totals').textContent,new RegExp(Math.round(F.getFood('bls:F503100').kcal*1.8)+' kcal'));
 measured.checked=true;measured.onchange();
 get('rows').children[1].children.at(-1).onclick();
 assert.match(get('totals').textContent,/Summe mit geprüften Mengen/);
 assert.equal(get('rows').children.length,1);
 choose('camera');assert.ok(get('totals').hidden);
 get('remember').checked=true;q.push({rows:[row('Orange')]});
 await get('run').onclick();assert.equal(cache.get('meal-beta-test-code'),'12345678');
 get('remember').checked=false;get('remember').onchange();assert.equal(cache.size,0);
 q.push(Promise.reject(Error('offline')));await get('run').onclick();
 assert.ok(get('totals').hidden);assert.match(get('status').textContent,/offline/);
 console.log('All database, opt-in, iOS decode fallback, UI adjustment and error cases passed.');
})().catch(e=>{console.error(e);process.exit(1)});
