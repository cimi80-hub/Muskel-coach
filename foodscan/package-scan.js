/* Product search helpers. No images or raw ingredient text leave the device. */
(function () {
  'use strict';

  const boilerplate = /\b(?:zutaten|ingredients|nährwerte|naehrwerte|nutrition|nährwertangaben|durchschnittliche|energie|energy|fett|fat|kohlenhydrate|carbohydrates|protein|eiweiß|salt|salz|enthält|contains|mindestens|haltbar|pfand|recycling|www|https|kcal|\d+\s*(?:g|ml|kg|kj|%)\b)/iu;
  const flavors = [['cherry','kirsche'],['vanilla','vanille'],['lemon','zitrone'],['peach','pfirsich'],['mango'],['lime','limette']];
  const ignored = new Set(['the', 'and', 'und', 'mit', 'ohne', 'für', 'aus', 'with', 'von', 'original', 'taste', 'ohnezucker', 'zucker', 'sugar', 'free', 'zero', 'light', 'diet', 'neu', 'name']);

  function normalize(text) {
    return String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/ß/g, 'ss').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  function validCode(code) {
    if (!/^(?:\d{8}|\d{12,14})$/.test(code)) return false;
    const digits = Array.from(code, Number);
    return digits.pop() === (10 - digits.reverse().reduce((sum, digit, i) => sum + digit * (i % 2 ? 1 : 3), 0) % 10) % 10;
  }

  function variant(text) {
    const value = normalize(text).replace(/\bzer0\b/g, 'zero')
      .replace(/\b(?:zero|ohne|no) (?:kaffeein|koffein|caffeine)\b/g, '');
    if (/\b(?:light|diet)\b/.test(value)) return 'light';
    if (/\b(?:zero|superzero|zuckerfrei|ohne zucker|no sugar|sugar ?free|sans sucres?|sin azucar)\b/.test(value)
      || /\bpepsi max\b/.test(value)) return 'zero';
    if (/\b(?:original|classic|klassisch|mit zucker)\b/.test(value)) return 'regular';
    return null;
  }

  function labelLines(text) {
    return String(text||'').split(/\n+/)
      .map(line => line.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/\s+/g, ' ').trim())
      .filter(line => line.length >= 3 && line.length <= 65 && /[\p{L}]{3}/u.test(line) && !boilerplate.test(line));
  }

  function productLines(reads) {
    const lines = reads.flatMap(labelLines)
      .filter(line => normalize(line).split(' ').some(word => word.length >= 3 && !ignored.has(word)));
    return [...new Map(lines.map(line => [normalize(line), line])).values()].slice(0, 5);
  }

  function identityWords(text) {
    return [...new Set(normalize(text).split(' ').filter(word => word.length >= 3 && !ignored.has(word)))];
  }

  function rank(foods, query, expected) {
    const terms = identityWords(query);
    const wantedFlavors = flavors.filter(names => names.some(name => terms.includes(name)));
    const results = [];
    const seen = new Set();
    for (const food of foods) {
      if (!food?.id || !food.n || !Number.isFinite(food.kcal ?? (food.kj == null ? NaN : food.kj / 4.184))) continue;
      const key = food.ean || food.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const title = normalize([food.n, food.brand].filter(Boolean).join(' '));
      const tokens = new Set(title.split(' '));
      const hit = terms.filter(term => tokens.has(term) || wantedFlavors.some(names=>names.includes(term)&&names.some(name=>tokens.has(name)))).length;
      if (wantedFlavors.some(names => !names.some(name => tokens.has(name)))) continue;
      if (!terms.length || hit < Math.ceil(terms.length * 0.65)) continue;
      const type = variant(title);
      if (expected === 'zero' && (type !== 'zero' || (food.sug ?? 0) > 1)) continue;
      if (expected === 'light' && type !== 'light') continue;
      if (expected === 'regular' && (type === 'zero' || type === 'light')) continue;
      const score = hit / terms.length * 8 + (title.includes(normalize(query)) ? 3 : 0) + (expected === type && type ? 2 : 0);
      results.push({food, score});
    }
    return results.sort((a,b) => b.score - a.score).slice(0, 8).map(result => result.food);
  }

  // Find a saturated, colored package against a less saturated background.
  // The result is used only as an extra OCR crop, never as a product verdict.
  function labelRegion(canvas) {
    const small=document.createElement('canvas');
    small.width=70;
    small.height=Math.max(20,Math.round(70*canvas.height/canvas.width));
    const ctx=small.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(canvas,0,0,small.width,small.height);
    const {data}=ctx.getImageData(0,0,small.width,small.height);
    const x=new Array(small.width).fill(0), y=new Array(small.height).fill(0);
    let count=0;
    for(let row=0;row<small.height;row++){
      for(let col=0;col<small.width;col++){
        const i=(row*small.width+col)*4;
        const r=data[i], g=data[i+1], b=data[i+2];
        if(r>100&&r>g*1.65&&r>b*1.5){ x[col]++; y[row]++; count++; }
      }
    }
    if(count<small.width*small.height*.035) return null;
    function edge(values,fraction){
      let seen=0;
      return values.findIndex(value=>(seen+=value)>=count*fraction)/values.length;
    }
    const left=Math.max(0,edge(x,.04)-.015), right=Math.min(1,edge(x,.96)+.025);
    const top=Math.max(0,edge(y,.04)-.015), bottom=Math.min(1,edge(y,.96)+.025);
    return right-left>.10&&bottom-top>.16&&right-left<.85?[left,top,right-left,bottom-top]:null;
  }

  window.PackageScan = {normalize, validCode, variant, labelLines, productLines, rank, labelRegion};
})();
