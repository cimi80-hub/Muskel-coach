// Ursachenanalyse Kalorienverschiebung: INT8 (q8) / FP16 / FP32 × Vorverarbeitung, gleiche Bilder (Kalibrier-Testgerichte, NICHT die 40 Abschlussgerichte)
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import { createRequire } from 'node:module';
import { env, AutoProcessor, CLIPVisionModelWithProjection, RawImage } from '@huggingface/transformers';
const require = createRequire(import.meta.url); const Core = require(path.resolve('foodscan/foodscan-core.js')); const sharp = require('sharp');
env.cacheDir = '/tmp/hf'; env.allowLocalModels = false;
const BASE = 'https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset', N = +(process.env.DIAG_N || 30);
const T = JSON.parse(fs.readFileSync('foodscan/text-emb.json', 'utf8')), M = JSON.parse(fs.readFileSync('foodscan/model4.json', 'utf8'));
const MD = (dt) => { const f = `foodscan/model4-${dt}.json`; return fs.existsSync(f) ? (MD[dt] = MD[dt] || JSON.parse(fs.readFileSync(f, 'utf8'))) : M; };
const D = new Map(); for (const l of (await (await fetch(`${BASE}/metadata/dish_metadata_cafe1.csv`)).text()).split('\n')) { const f = l.split(','); if (f.length > 5 && /^dish_/.test(f[0])) D.set(f[0], { id: f[0], kcal: +f[1], mass: +f[2] }); }
const test = (await (await fetch(`${BASE}/dish_ids/splits/rgb_test_ids.txt`)).text()).split(/\s+/).filter((x) => D.has(x) && D.get(x).mass >= 10 && D.get(x).kcal > 0);
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; const order = test.sort(() => rnd() - 0.5);
const ids = order.slice(40, 40 + N); // 0–39 = Abschlusstest (gesperrt), 40–89 = Kalibrierung
fs.mkdirSync('/tmp/diag', { recursive: true });
const proc = await AutoProcessor.from_pretrained('Xenova/clip-vit-base-patch32');
const cfgP = proc.image_processor.config || {}; const PRE = { image_mean: cfgP.image_mean, image_std: cfgP.image_std, size: cfgP.size, crop_size: cfgP.crop_size, do_center_crop: cfgP.do_center_crop, resample: cfgP.resample, do_convert_rgb: cfgP.do_convert_rgb };
const models = {}; const sizes = {}, speed = {};
for (const dt of ['q8', 'int8', 'uint8', 'fp16', 'fp32', 'q4f16', 'bnb4', 'q4']) { try { models[dt] = await CLIPVisionModelWithProjection.from_pretrained('Xenova/clip-vit-base-patch32', { dtype: dt }); } catch (e) { models[dt] = null; console.log('kein', dt, String(e.message).slice(0, 80)); } }
const od = '/tmp/hf/Xenova/clip-vit-base-patch32/onnx'; if (fs.existsSync(od)) for (const f of fs.readdirSync(od)) sizes[f] = Math.round(fs.statSync(od + '/' + f).size / 1048576);
async function embed(vm, img) { const cs = Core.crops(img.width, img.height); const crs = []; for (const c of cs) crs.push(await img.crop([c.x, c.y, c.x + c.w - 1, c.y + c.h - 1])); const { image_embeds } = await vm(await proc(crs)); const d = image_embeds.dims[1]; return cs.map((_, i) => Array.from(image_embeds.data.subarray(i * d, (i + 1) * d))); }
const cos = (a, b) => { let s = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return s / Math.sqrt(x * y); };
const variants = { png: async (b) => b, jpeg92: async (b) => sharp(b).jpeg({ quality: 92 }).toBuffer(), jpeg75: async (b) => sharp(b).jpeg({ quality: 75 }).toBuffer(), up1280jpeg85: async (b) => sharp(b).resize(1280).jpeg({ quality: 85 }).toBuffer(), rgba: async (b) => sharp(b).ensureAlpha().png().toBuffer() };
const rows = []; const browserIn = [];
for (const id of ids) { const r = await fetch(`${BASE}/imagery/realsense_overhead/${id}/rgb.png`); if (!r.ok) continue; const buf = Buffer.from(await r.arrayBuffer()); fs.writeFileSync(`/tmp/diag/${id}.png`, buf); browserIn.push(id);
  const row = { id, truth: D.get(id).kcal, k: {}, cosToFp32: {} }; let ref = null;
  if (models.fp32) { ref = await embed(models.fp32, await RawImage.fromBlob(new Blob([buf]))); }
  for (const [dt, vm] of Object.entries(models)) { if (!vm) continue; for (const [vn, fn] of Object.entries(variants)) { if (!['q8', 'fp16'].includes(dt) && vn !== 'png') continue; if (dt === 'fp16' && !['png', 'jpeg92'].includes(vn)) continue;
    const img = await RawImage.fromBlob(new Blob([await fn(buf)])); const t0 = Date.now(); const e = await embed(vm, img); (speed[dt] = speed[dt] || []).push(Date.now() - t0); const key = dt + ':' + vn; row.k[key] = Core.estimate4(e, T, MD(dt), {}).kcal;
    if (ref) row.cosToFp32[key] = +(e.reduce((a, v, i) => a + cos(v, ref[i]), 0) / e.length).toFixed(4);
    if (key === 'uint8:png') { row.embU8 = e[0].map((x) => +x.toFixed(5)); }
    if (key === 'q8:png') { row.embQ8 = e[0].map((x) => +x.toFixed(5)); row.conf = M.conf ? Core.confidence(Core.confFeat(e, T, M, row.k[key]), M.conf) : null; } } }
  const fp = `/tmp/fscache/${id}.json.gz`; if (fs.existsSync(fp)) { const o = JSON.parse(zlib.gunzipSync(fs.readFileSync(fp))); row.k['cache'] = Core.estimate4(o.embs, T, M, {}).kcal; }
  rows.push(row); console.log(rows.length, id, Math.round(row.truth), JSON.stringify(row.k), JSON.stringify(row.cosToFp32)); }
const keys = [...new Set(rows.flatMap((r) => Object.keys(r.k)))]; const med = (a) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length / 2)].toFixed(3); };
const summary = Object.fromEntries(keys.map((k) => { const rr = rows.filter((r) => r.k[k] != null); return [k, { n: rr.length, medRatioToTruth: med(rr.map((r) => r.k[k] / r.truth)), medAPE: +(med(rr.map((r) => Math.abs(r.k[k] - r.truth) / r.truth)) * 100).toFixed(1), medRatioToFp32: rr[0].k['fp32:png'] ? med(rr.map((r) => r.k[k] / r.k['fp32:png'])) : null, meanCosToFp32: rr[0].cosToFp32[k] != null ? +(rr.reduce((a, r) => a + r.cosToFp32[k], 0) / rr.length).toFixed(4) : null }]; }));
fs.writeFileSync('/tmp/diag/ids.json', JSON.stringify(browserIn)); fs.writeFileSync('/tmp/diag/node.json', JSON.stringify(rows));
const out = { date: new Date().toISOString(), preprocessor: PRE, n: rows.length, fileMB: sizes, nodeMsPerScan: Object.fromEntries(Object.entries(speed).map(([k, v]) => [k, med(v)])), summary }; fs.writeFileSync('foodscan/quant-diag-report.json', JSON.stringify(out, null, 1)); console.log(JSON.stringify(out, null, 1));
