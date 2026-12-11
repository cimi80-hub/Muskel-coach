/* node tools/foodscan/local-vision-test.cjs */
const assert=require('node:assert/strict');
const {jpeg,parseItems,server}=require('./local-vision-server.cjs');
const buf=Buffer.alloc(300);
buf.set([255,216,255]);buf.set([255,217],298);
const image=buf.toString('base64');
assert.ok(jpeg(image));
assert.equal(jpeg('https://example.com/image.jpg'),false);
assert.equal(jpeg('a'.repeat(700000)),false);
assert.deepEqual(parseItems('{"items":[{"name":" Reis ","grams":0},{"name":"reis","grams":80}]}'),[{name:'Reis',grams:null}]);
assert.deepEqual(parseItems('{"items":[]}'),[]);
assert.throws(()=>parseItems('{"items":[{"name":"<b>Reis</b>","grams":100}]}'));
assert.throws(()=>parseItems('{"items":[{"name":"Reis","grams":99999}]}'));
let calls=0;
const api=server(async(url,opts)=>{
 calls++;
 assert.equal(url,'http://127.0.0.1:8082/v1/chat/completions');
 assert.equal(opts.redirect,'error');
 const b=JSON.parse(opts.body);
 assert.match(b.messages[0].content[1].image_url.url,/^data:image\/jpeg;base64,/);
 assert.match(b.messages[0].content[0].text,/Do not output calories/);
 return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:'{"items":[{"name":"Reis gekocht","grams":140}]}'}}]})};
});
(async()=>{
 await new Promise(resolve=>api.listen(8780,'127.0.0.1',resolve));
 try{
  const host='http://127.0.0.1:8780';
  const page=await fetch(host);
  assert.match(page.url,/vision=local/);
  assert.match(await page.text(),/meal-scan-review.js/);
  const post=async(origin,body)=>fetch(host+'/api/meal-vision',{method:'POST',
    headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post('https://example.com',{image})).status,403);
  assert.equal((await post(host,{image:'http://127.0.0.1/image.jpg'})).status,400);
  assert.equal(calls,0);
  assert.deepEqual(await (await post(host,{image})).json(),{ok:true,items:[{name:'Reis gekocht',grams:140}]});
  assert.equal(calls,1);
  assert.equal((await fetch(host+'/.git/config')).status,404);
  console.log('Local service: model contract, same-origin access, input rejection, no arbitrary static-file reads.');
 }finally{api.close();}
})().catch(e=>{console.error(e);process.exit(1)});
