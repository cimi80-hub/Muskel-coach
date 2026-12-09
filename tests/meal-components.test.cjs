// Run: node --test tests/meal-components.test.cjs
const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeMeal,normalizeComponent}=require('../foodscan/meal-components.js');

test('three foods remain separate',()=>{
 const out=normalizeMeal({components:[
  {name:'Reis',grams:200,confidence:0.94},
  {name:'Hähnchen',grams:180,confidence:0.91},
  {name:'Brokkoli',grams:100,confidence:0.88}
 ]});
 assert.equal(out.length,3);
 assert.deepEqual(out.map(x=>x.name),['Reis','Hähnchen','Brokkoli']);
 assert.equal(out[0].preparation,'cooked');
});
test('cooked pasta is default, dry pasta is explicit exception',()=>{
 assert.equal(normalizeComponent({name:'Spaghetti'}).preparation,'cooked');
 assert.equal(normalizeComponent({name:'Nudeln trocken'}).preparation,'raw');
});
test('fried preparation overrides cooked default',()=>{
 assert.equal(normalizeComponent({name:'gebratener Reis'}).preparation,'fried');
});
test('unknown food is not falsely confirmed',()=>{
 const out=normalizeComponent({name:'unbekannte Soße',confidence:0.3});
 assert.equal(out.needsReview,true);
 assert.equal(out.preparation,'unknown');
});
test('invalid and missing items are filtered',()=>{
 assert.equal(normalizeMeal({components:[null,{}, {name:'  '},{name:'Reis'}]}).length,1);
});
test('portion is not silently invented',()=>{
 assert.equal(normalizeComponent({name:'Reis'}).grams,null);
});
