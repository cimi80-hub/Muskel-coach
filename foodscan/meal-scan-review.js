/* Standalone beta only. No diary writes and no automatic uploads. */
(() => {
 'use strict';
 const $ = id => document.getElementById(id);
 const F = window.DMCFood, A = window.MealScanAdapter;
 // Deliberately never send a test image or credential to a user-provided origin.
 const local = /^(127\.0\.0\.1|localhost)$/.test(location.hostname) && location.port==='8780' &&
   new URLSearchParams(location.search).get('vision')==='local';
 if(local){$('access').hidden=true;$('imagePrivacy').textContent='Lokaler Test: Das Bild bleibt auf diesem Computer. Keine KI-API und kein Testcode nötig.';}
 async function localScan(img) {
   const r=await fetch('/api/meal-vision',{method:'POST',headers:{'Content-Type':'application/json'},
      signal:AbortSignal.timeout(115000),body:JSON.stringify({image:img})});
   const result=await r.json();
   if(!r.ok||!result.ok||!Array.isArray(result.items))throw new Error(result.error||'Lokale Analyse nicht erreichbar.');
   return A.summarize(result.items,F);
 }
 const key = 'meal-beta-test-code', nutrients = ['kcal','p','c','f'];
 const labels = {g:'Gramm', ml:'Milliliter', portion:'Portionen'};
 let rows = [], file = null, version = 0, busy = false, previewUrl = '';
 const status = text => { $('status').textContent = text; };

 try {
   const saved = localStorage.getItem(key);
   if (saved && !A.testCodeError(saved)) { $('code').value = saved; $('remember').checked = true; }
 } catch {}
 $('remember').onchange = () => { if (!$('remember').checked) try { localStorage.removeItem(key); } catch {} };

 function sync() {
   $('run').disabled = !F.ready || !file || busy;
   $('add').disabled = !F.ready || busy;
 }
 function showPreview(url) {
   if (previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
   previewUrl = url;
   $('preview').hidden = !url;
   if (url) $('preview').src = url; else $('preview').removeAttribute('src');
 }
 function selectPhoto(input) {
   // Canceling the picker must not clear a prior selection.
   if (!input.files.length) return;
   ++version;
   busy = false;
   file = input.files[0];
   input.value = '';
   rows = [];
   render();
   try { showPreview(URL.createObjectURL(file)); } catch { showPreview(''); }
   if (F.ready) status('Foto ausgewählt. Die Analyse startet erst, wenn du auf „Analysieren“ tippst.');
   sync();
 }
 for (const id of ['camera','gallery']) $(id).onchange = () => selectPhoto($(id));

 async function preparePhoto(f) {
   let bitmap;
   if (typeof createImageBitmap === 'function') {
     try { bitmap = await createImageBitmap(f); } catch {}
   }
   let img = bitmap, url;
   try {
     if (!img) {
       img = new Image();
       url = URL.createObjectURL(f);
       await new Promise((resolve,reject) => {
         img.onload = resolve; img.onerror = reject; img.src = url;
       });
     }
     const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
     if (Math.min(w,h) < 64) throw new Error('Das Bild ist zu klein. Bitte wähle das Originalfoto.');
     const scale = Math.min(1, 512/Math.max(w,h));
     const canvas = document.createElement('canvas');
     canvas.width = Math.round(w*scale); canvas.height = Math.round(h*scale);
     if (Math.min(canvas.width,canvas.height) < 64) throw new Error('Das Bild ist zu schmal. Bitte wähle ein normales Tellerfoto.');
     canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
     return canvas.toDataURL('image/jpeg',.82);
   } finally {
     bitmap?.close(); if (url) URL.revokeObjectURL(url);
   }
 }

 function rowValues(row) {
   return A.amountNutrients(F.getFood(row.foodId),row.grams,row.unit||'g',F);
 }
 function totals() {
   const node = $('totals'); node.hidden = !rows.length;
   let reported = 0, open = 0, verified = 0;
   const sums = {kcal:0,p:0,c:0,f:0};
   for (const row of rows) {
     const n = rowValues(row);
     if (!n) { open++; continue; }
     reported++; if (row.verified) verified++;
     for (const key of nutrients) sums[key] += n[key];
   }
   const fmt = n => Math.round(n);
   node.textContent = !reported ? 'Noch keine Kalorien berechenbar. Wähle einen Datenbanktreffer und trage die Menge ein.' :
     (open ? 'Zwischensumme, '+open+' offen: ' : verified===reported ? 'Summe mit geprüften Mengen: ' : 'Geschätzte Gesamtsumme: ')+
     fmt(sums.kcal)+' kcal · Eiweiß '+fmt(sums.p)+' g · KH '+fmt(sums.c)+' g · Fett '+fmt(sums.f)+' g';
 }
 function render() {
   const box = $('rows'); box.replaceChildren();
   for (const [i,row] of rows.entries()) {
     const sec = document.createElement('section'), title = document.createElement('h3');
     title.textContent = row.observed ? 'KI-Vorschlag: '+row.observed : 'Manuell hinzugefügt';
     const name = document.createElement('input'), select = document.createElement('select'), amount = document.createElement('input');
     const source = document.createElement('p'), measured = document.createElement('input'), drop = document.createElement('button');
     const label = (text,node) => {const l=document.createElement('label');l.append(text,node);return l;};
     name.type = 'text'; name.autocomplete='off'; name.value=row.name??''; name.placeholder='z. B. Reis gekocht';
     amount.type='number'; amount.inputMode='decimal'; amount.value = row.grams??'';
     measured.type='checkbox'; measured.checked=!!row.verified;
     source.className='source';
     drop.textContent='Entfernen'; drop.type='button';
     function refresh() {
       const f=F.getFood(row.foodId), unit=f?.unit||'g';
       if ((row.unit||'g')!==unit) { row.grams=null;amount.value='';row.verified=false;measured.checked=false; }
       row.unit=unit;
       amount.min=unit==='portion'?.1:1;amount.max=unit==='portion'?20:3000;amount.step=unit==='portion'?.1:1;
       amountLabel.firstChild.textContent=labels[unit]+': ';
       const n=rowValues(row);
       measured.disabled=!n;
       if (!n) measured.checked=false;
       source.textContent=!f?'Datenbanktreffer noch nicht gewählt · nicht eingerechnet':
         !n?'Menge fehlt oder liegt außerhalb des gültigen Bereichs · nicht eingerechnet':
         Math.round(n.kcal)+' kcal aus '+(f.src==='bls'?'dem Bundeslebensmittelschlüssel':(f.src==='est'?'einem Datenbank-Schätzwert':'der Nährwertdatenbank'))+
         ' · '+(row.verified?'Menge von dir geprüft':'Menge noch nicht geprüft');
       totals();
     }
     let options = new Map();
     function suggest() {
       const records = [...(row.candidates||[]).map(x=>F.getFood(x.id)),...(F.search(name.value,{limit:12})||[])].filter(Boolean);
       const selected=F.getFood(row.foodId); if(selected)records.unshift(selected);
       options=new Map(records.slice(0,30).map(f=>[String(f.id),f]));
       select.replaceChildren(new Option('Datenbanktreffer auswählen',''));
       for (const [id,f] of options) select.add(new Option(f.n,id));
       select.value=row.foodId==null?'':String(row.foodId);
     }
     const amountLabel=label(labels[row.unit||'g']+': ',amount);
     sec.append(title,label('Lebensmittel suchen',name),label('Treffer',select),amountLabel,
       label(' Menge geprüft / gewogen',measured),source,drop);
     name.oninput=()=>{row.name=name.value;row.foodId=null;row.candidates=[];row.verified=false;measured.checked=false;suggest();refresh();};
     select.onchange=()=>{row.foodId=options.get(select.value)?.id??null;row.verified=false;measured.checked=false;refresh();};
     amount.oninput=()=>{row.grams=amount.valueAsNumber;row.verified=false;measured.checked=false;refresh();};
     measured.onchange=()=>{row.verified=measured.checked;refresh();};
     drop.onclick=()=>{rows.splice(i,1);render();};
     box.append(sec); suggest(); refresh();
   }
   totals();
 }
 $('add').onclick=()=>{rows.push({name:'',foodId:null,grams:null,unit:'g'});render();$('rows').lastElementChild?.querySelector('input').focus();};
 $('run').onclick=async()=>{
   if(!file||!F.ready||busy)return;
   const code=$('code').value.trim(), invalid=local?null:A.testCodeError(code);
   if(invalid){$('access').open=true;status(invalid);$('code').focus();return;}
   const id=++version, selected=file;
   busy=true;rows=[];render();sync();status('Foto wird vorbereitet …');
   try {
     let data;
     try { data=await preparePhoto(selected); }
     catch(e){throw new Error(/^Das Bild/.test(e?.message)?e.message:'Das Bild kann nicht geöffnet werden. Bitte wähle ein normales Foto.');}
     if(id!==version)return;
     showPreview(data); status('Lebensmittel werden erkannt …');
     const img=data.split(',')[1];
     const result=await (local?localScan(img):A.scan({img,code,F}));
     if(id!==version)return;
     if(!local)try{if($('remember').checked)localStorage.setItem(key,code);else localStorage.removeItem(key);}catch{}
     rows=result.rows.map(x=>({...x,observed:x.name,verified:false}));
     render();
     status(rows.length?'Vorschläge gefunden. Bitte prüfe Treffer und Mengen.':'Keine Lebensmittel erkannt. Du kannst sie unten ergänzen.');
   } catch(e) {if(id===version)status(e.message);}
   finally{if(id===version){busy=false;sync();}}
 };
 F.init({lang:'de'}).then(()=>{status(file?'Foto ausgewählt.':'Bereit. Wähle ein Tellerfoto.');sync();})
   .catch(()=>status('Die Nährwertdatenbank konnte nicht geladen werden. Bitte lade die Seite neu.'));
})();
