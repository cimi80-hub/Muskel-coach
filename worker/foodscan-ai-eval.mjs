// Vergleich lokal (Browser-Weg: CLIP q8 + model4) vs. Online-KI auf Nutrition5k-TESTgerichten (nie für Training/Auswahl benutzt).
// Läuft in GitHub Actions; Online-Aufrufe gehen über den Test-Worker (Master, erzwungen) und damit durch dieselbe Kostensperre.
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { env, AutoProcessor, CLIPVisionModelWithProjection, RawImage } from '@huggingface/transformers';
const require = createRequire(import.meta.url); const Core = require(path.resolve('foodscan/foodscan-core.js')); const sharp = require('sharp');
env.cacheDir = '/tmp/hf'; env.allowLocalModels = false;
const URL = process.env.URL, N = +(process.env.EVAL_N || 40), MODELS = (process.env.EVAL_MODELS || '@cf/google/gemma-4-26b-a4b-it').split(',');
const BASE = 'https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset';
const T = JSON.parse(fs.readFileSync('foodscan/text-emb.json', 'utf8')), M = JSON.parse(fs.readFileSync('foodscan/model4.json', 'utf8'));
const tok = (await (await fetch(URL + '/master/login', { method: 'POST', body: JSON.stringify({ key: process.env.MC_ADMIN_KEY }) })).json()).token;
const D = new Map(); const txt = await (await fetch(`${BASE}/metadata/dish_metadata_cafe1.csv`)).text();
for (const l of txt.split('\n')) { const f = l.split(','); if (f.length < 6 || !/^dish_/.test(f[0])) continue; D.set(f[0], { id: f[0], kcal: +f[1], mass: +f[2], fat: +f[3], carb: +f[4], prot: +f[5] }); }
const test = (await (await fetch(`${BASE}/dish_ids/splits/rgb_test_ids.txt`)).text()).split(/\s+/).filter((x) => D.has(x) && D.get(x).mass >= 10 && D.get(x).kcal > 0);
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; const pick = test.sort(() => rnd() - 0.5);
const proc = await AutoProcessor.from_pretrained('Xenova/clip-vit-base-patch32'); const vm = await CLIPVisionModelWithProjection.from_pretrained('Xenova/clip-vit-base-patch32', { dtype: 'q8' });
const rows = [];
for (const id of pick) { if (rows.length >= N) break; const d = D.get(id);
  const r = await fetch(`${BASE}/imagery/realsense_overhead/${id}/rgb.png`); if (!r.ok) continue; const buf = Buffer.from(await r.arrayBuffer());
  const img = await RawImage.fromBlob(new Blob([buf])); const cs = Core.crops(img.width, img.height); const crs = []; for (const c of cs) crs.push(await img.crop([c.x, c.y, c.x + c.w - 1, c.y + c.h - 1]));
  const { image_embeds } = await vm(await proc(crs)); const dd = image_embeds.dims[1]; const embs = cs.map((_, i) => Array.from(image_embeds.data.subarray(i * dd, (i + 1) * dd)));
  const est = Core.estimate4(embs, T, M, {}); const conf = M.conf ? Core.confidence(Core.confFeat(embs, T, M, est.kcal), M.conf) : null;
  const jpg = (await sharp(buf).resize(512, 512, { fit: 'inside' }).jpeg({ quality: 82 }).toBuffer()).toString('base64');
  const row = { id, truth: { kcal: d.kcal, mass: d.mass, p: d.prot, c: d.carb, f: d.fat }, local: { kcal: est.kcal, mass: est.mass, p: est.p, c: est.c, f: est.f }, conf, online: {} };
  for (const m of MODELS) { const o = await (await fetch(URL + '/scan', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ img: jpg, conf: 0, force: true, model: m, reason: 'eval', portion: 'eval' + id }) })).json();
    row.online[m] = o.online ? { kcal: o.total.kcal, mass: o.total.g, p: o.total.p, c: o.total.c, f: o.total.f, neurons: o.neurons, ms: o.ms } : { fail: o.why || o.error }; }
  rows.push(row); console.log(rows.length, id, Math.round(d.kcal), '→ lokal', est.kcal, 'conf', conf, '| online', JSON.stringify(Object.fromEntries(Object.entries(row.online).map(([k, v]) => [k.split('/').pop(), v.kcal ?? v.fail])))); }
const met = (pred, truth) => { const ii = pred.map((p, i) => i).filter((i) => pred[i] != null && truth[i] > 0); const ape = ii.map((i) => Math.abs(pred[i] - truth[i]) / truth[i]).sort((a, b) => a - b); const s = (a) => a.reduce((x, y) => x + y, 0);
  return ii.length ? { n: ii.length, MedAPE: +(ape[Math.floor(ape.length / 2)] * 100).toFixed(1), WAPE: +(s(ii.map((i) => Math.abs(pred[i] - truth[i]))) / s(ii.map((i) => truth[i])) * 100).toFixed(1), bias: +(s(ii.map((i) => pred[i] - truth[i])) / s(ii.map((i) => truth[i])) * 100).toFixed(1), lt20: +(ape.filter((x) => x <= 0.2).length / ape.length * 100).toFixed(1) } : null; };
const R = { date: new Date().toISOString(), n: rows.length, split: 'Nutrition5k cafe1 offizieller Test (zufällige Auswahl, Seed 7)', thrOnline: M.conf && M.conf.thrOnline, local: {}, online: {}, routed: {}, meanAvg: {} };
for (const k of ['kcal', 'mass', 'p', 'c', 'f']) { const tr = rows.map((r) => r.truth[k]); R.local[k] = met(rows.map((r) => r.local[k]), tr);
  for (const m of MODELS) { const nm = m.split('/').pop(); R.online[nm] = R.online[nm] || {}; R.routed[nm] = R.routed[nm] || {}; R.meanAvg[nm] = R.meanAvg[nm] || {};
    R.online[nm][k] = met(rows.map((r) => r.online[m][k] ?? null), tr);
    R.routed[nm][k] = met(rows.map((r) => (r.conf != null && r.conf < R.thrOnline && r.online[m][k] != null) ? r.online[m][k] : r.local[k]), tr);
    R.meanAvg[nm][k] = met(rows.map((r) => r.online[m][k] != null ? (r.local[k] + r.online[m][k]) / 2 : r.local[k]), tr); } }
for (const m of MODELS) { const nm = m.split('/').pop(); const lo = rows.filter((r) => r.conf != null && r.conf < R.thrOnline), hi = rows.filter((r) => r.conf != null && r.conf >= R.thrOnline);
  R.online[nm].lowConf = { local: met(lo.map((r) => r.local.kcal), lo.map((r) => r.truth.kcal)), online: met(lo.map((r) => r.online[m].kcal ?? null), lo.map((r) => r.truth.kcal)) };
  R.online[nm].highConf = { local: met(hi.map((r) => r.local.kcal), hi.map((r) => r.truth.kcal)), online: met(hi.map((r) => r.online[m].kcal ?? null), hi.map((r) => r.truth.kcal)) };
  const ok = rows.map((r) => r.online[m]).filter((o) => o.neurons != null); R.online[nm].cost = { failed: rows.length - ok.length, avgNeurons: ok.length ? +(ok.reduce((a, o) => a + o.neurons, 0) / ok.length).toFixed(1) : null, avgMs: ok.length ? Math.round(ok.reduce((a, o) => a + o.ms, 0) / ok.length) : null }; }
R.rows = rows; fs.writeFileSync('foodscan/ai-eval-report.json', JSON.stringify(R, null, 1)); const { rows: _, ...S } = R; console.log(JSON.stringify(S, null, 1));
