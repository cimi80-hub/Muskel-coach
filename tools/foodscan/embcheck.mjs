// Prüft, ob die gespeicherten Trainings-Merkmale exakt dem Browser-Weg (q8-Modell) entsprechen.
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { createRequire } from 'node:module';
import { env, AutoProcessor, CLIPVisionModelWithProjection, RawImage } from '@huggingface/transformers';
const require = createRequire(import.meta.url); const Core = require(path.resolve('foodscan/foodscan-core.js'));
env.cacheDir = path.resolve('foodscan/models'); env.allowLocalModels = false;
const BASE = 'https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset';
const files = fs.existsSync('/tmp/fscache') ? fs.readdirSync('/tmp/fscache').filter((f) => f.endsWith('.json.gz')).slice(0, 15) : [];
const out = { cached: files.length };
if (files.length) {
  const proc = await AutoProcessor.from_pretrained('Xenova/clip-vit-base-patch32'); const cos = (a, b) => { let s = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return s / Math.sqrt(x * y); };
  for (const dt of ['q8', 'fp32']) { const vm = await CLIPVisionModelWithProjection.from_pretrained('Xenova/clip-vit-base-patch32', { dtype: dt }); const c0 = [], cm = [];
    for (const f of files) { const id = f.replace('.json.gz', ''); const o = JSON.parse(zlib.gunzipSync(fs.readFileSync('/tmp/fscache/' + f))); const r = await fetch(`${BASE}/imagery/realsense_overhead/${id}/rgb.png`); if (!r.ok) continue;
      const img = await RawImage.fromBlob(new Blob([Buffer.from(await r.arrayBuffer())])); const cs = Core.crops(img.width, img.height); const crs = []; for (const c of cs) crs.push(await img.crop([c.x, c.y, c.x + c.w - 1, c.y + c.h - 1]));
      const { image_embeds } = await vm(await proc(crs)); const d = image_embeds.dims[1]; const e = cs.map((_, i) => Array.from(image_embeds.data.subarray(i * d, (i + 1) * d)));
      c0.push(cos(e[0], o.embs[0])); cm.push(e.reduce((a, v, i) => a + cos(v, o.embs[i]), 0) / e.length); }
    out[dt] = { n: c0.length, cosWhole: +(c0.reduce((a, b) => a + b, 0) / c0.length).toFixed(4), cosAllCrops: +(cm.reduce((a, b) => a + b, 0) / cm.length).toFixed(4), minCrop: +Math.min(...cm).toFixed(4) }; }
}
console.log(JSON.stringify(out)); fs.writeFileSync('/tmp/embcheck.json', JSON.stringify(out));
// Neuaufbau nötig, wenn der Cache nicht dem q8-Browserweg entspricht
const rebuild = !out.q8 || out.q8.cosAllCrops < 0.999; console.log('REBUILD=' + (rebuild ? 1 : 0)); fs.appendFileSync(process.env.GITHUB_ENV || '/dev/null', 'REBUILD=' + (rebuild ? 1 : 0) + '\n');
