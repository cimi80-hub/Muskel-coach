// Runde 2: robuste Auswahl auf größerer Kalibrierung, danach EIN neuer unabhängiger Abschlusstest.
// Seed-7-Reihenfolge der Nutrition5k-Testgerichte: 0–39 = Abschlusstest 1 (verbraucht, hier nicht benutzt), 40–189 = Kalibrierung 2, 200–239 = Abschlusstest 2 (gesperrt bis zum Schluss).
// Auswahl nur, wenn die Verbesserung im Bootstrap (1000 Ziehungen) in ≥ 90 % der Fälle positiv ist – sonst bleibt offline.
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { env, AutoProcessor, CLIPVisionModelWithProjection, RawImage } from '@huggingface/transformers';
const require = createRequire(import.meta.url); const Core = require(path.resolve('foodscan/foodscan-core.js')); const sharp = require('sharp');
env.cacheDir = '/tmp/hf'; env.allowLocalModels = false;
const URL = process.env.URL, DT = process.env.LOCAL_DT || 'q8', KEEP = +(process.env.KEEP_NEURONS || 2000), GEM = '@cf/google/gemma-4-26b-a4b-it';
const BASE = 'https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset';
const T = JSON.parse(fs.readFileSync('foodscan/text-emb.json', 'utf8')), M = JSON.parse(fs.readFileSync(DT === 'q8' ? 'foodscan/model4.json' : `foodscan/model4-${DT}.json`, 'utf8'));
const prev = fs.existsSync('foodscan/ai-eval-report.json') ? JSON.parse(fs.readFileSync('foodscan/ai-eval-report.json', 'utf8')) : null;
const reuse = new Map((prev ? prev.rows.calibration : []).filter((r) => r.on.gem_p1_512 && r.on.gem_p1_512.kcal != null).map((r) => [r.id, r.on.gem_p1_512]));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const tok = (await (await fetch(URL + '/master/login', { method: 'POST', body: JSON.stringify({ key: process.env.MC_ADMIN_KEY }) })).json()).token;
const api = async (p, b) => (await fetch(URL + p, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) })).json();
const D = new Map(); for (const l of (await (await fetch(`${BASE}/metadata/dish_metadata_cafe1.csv`)).text()).split('\n')) { const f = l.split(','); if (f.length > 5 && /^dish_/.test(f[0])) D.set(f[0], { kcal: +f[1], mass: +f[2], f: +f[3], c: +f[4], p: +f[5] }); }
const test = (await (await fetch(`${BASE}/dish_ids/splits/rgb_test_ids.txt`)).text()).split(/\s+/).filter((x) => D.has(x) && D.get(x).mass >= 10 && D.get(x).kcal > 0);
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; const order = test.sort(() => rnd() - 0.5);
const CAL = order.slice(40, 190), HOLD = order.slice(200, 240);
const proc = await AutoProcessor.from_pretrained('Xenova/clip-vit-base-patch32'); const vm = await CLIPVisionModelWithProjection.from_pretrained('Xenova/clip-vit-base-patch32', { dtype: DT });
const K = ['kcal', 'mass', 'p', 'c', 'f']; let spent = 0;
async function row(id) { const r = await fetch(`${BASE}/imagery/realsense_overhead/${id}/rgb.png`); if (!r.ok) return null; const buf = Buffer.from(await r.arrayBuffer()); const d = D.get(id);
  const img = await RawImage.fromBlob(new Blob([buf])); const cs = Core.crops(img.width, img.height); const crs = []; for (const c of cs) crs.push(await img.crop([c.x, c.y, c.x + c.w - 1, c.y + c.h - 1]));
  const { image_embeds } = await vm(await proc(crs)); const dd = image_embeds.dims[1]; const embs = cs.map((_, i) => Array.from(image_embeds.data.subarray(i * dd, (i + 1) * dd)));
  const e = Core.estimate4(embs, T, M, {}); const conf = M.conf ? Core.confidence(Core.confFeat(embs, T, M, e.kcal), M.conf) : null;
  let on = reuse.get(id) || null;
  if (!on) { const dash = await api('/admin/dash'); if (dash.neuronsLeft >= KEEP) { const jpg = (await sharp(buf).resize(512, 512, { fit: 'inside' }).jpeg({ quality: 82 }).toBuffer()).toString('base64');
    const o = await api('/scan', { img: jpg, conf: 0, force: true, model: GEM, promptV: 1, reason: 'eval', portion: 'ev2:' + id }); if (o.online) { on = { kcal: o.total.kcal, mass: o.total.g, p: o.total.p, c: o.total.c, f: o.total.f, neurons: o.neurons }; spent += o.neurons || 0; } } }
  return { id, conf, truth: { kcal: d.kcal, mass: d.mass, p: d.p, c: d.c, f: d.f }, local: { kcal: e.kcal, mass: e.mass, p: e.p, c: e.c, f: e.f }, on }; }
// Strategien je Zielgröße: w = Gewicht der Online-Schätzung (geometrisch gemischt), thr = Sicherheits-Schwelle; "mx" = Makro-Anteile online, Gesamtenergie lokal
const STRATS = []; for (const w of [0, 0.25, 0.5, 0.75, 1]) for (const thr of [101, 60, 50, 45, 40, 35, 30]) STRATS.push({ w, thr }); STRATS.push({ mx: true, thr: 101 }); STRATS.push({ mx: true, thr: 40 });
const pred = (r, k, s) => { const l = r.local[k]; if (!r.on || r.on[k] == null || !(r.conf < s.thr)) return l;
  if (s.mx) { if (!['p', 'c', 'f'].includes(k)) return l; const eO = 4 * r.on.p + 4 * r.on.c + 9 * r.on.f; if (eO <= 0) return l; const share = { p: 4, c: 4, f: 9 }[k] * r.on[k] / eO; return share * r.local.kcal / { p: 4, c: 4, f: 9 }[k]; }
  return Math.exp((1 - s.w) * Math.log(Math.max(0.5, l)) + s.w * Math.log(Math.max(0.5, r.on[k]))); };
const wape = (rows, k, s) => { let a = 0, b = 0; for (const r of rows) { a += Math.abs(pred(r, k, s) - r.truth[k]); b += r.truth[k]; } return a / b * 100; };
const medape = (rows, k, s) => { const v = rows.map((r) => Math.abs(pred(r, k, s) - r.truth[k]) / Math.max(1e-6, r.truth[k])).sort((x, y) => x - y); return v[Math.floor(v.length / 2)] * 100; };
const neur = (rows, s) => rows.reduce((a, r) => a + (r.on && r.conf < s.thr ? (r.on.neurons || 8) : 0), 0);
const OFF = { w: 0, thr: 101 };
const cal = []; for (const id of CAL) { const r = await row(id); if (r) cal.push(r); if (cal.length % 25 === 0) log('KAL', cal.length); }
const calOK = cal.filter((r) => r.on); log('Kalibrierung', cal.length, 'mit Online', calOK.length, 'neu verbraucht', spent.toFixed(1));
let sd2 = 99; const r2 = () => (sd2 = (sd2 * 1103515245 + 12345) % 2147483648) / 2147483648;
const R = { date: new Date().toISOString(), localDtype: DT, design: 'Kalibrierung 2 = Plätze 40–189, Abschlusstest 2 = Plätze 200–239 (vorher unberührt)', calibration: { n: cal.length, withOnline: calOK.length }, choice: {}, holdout2: {} };
for (const k of K) { const base = wape(calOK, k, OFF); const res = STRATS.map((s) => ({ s, W: wape(calOK, k, s), Med: medape(calOK, k, s) })).sort((a, b) => a.W - b.W); const best = res[0];
  let wins = 0; for (let b = 0; b < 1000; b++) { const smp = calOK.map(() => calOK[Math.floor(r2() * calOK.length)]); if (wape(smp, k, best.s) < wape(smp, k, OFF)) wins++; }
  const accept = best.W < base && wins >= 900 && !(best.s.w === 0 && !best.s.mx);
  R.choice[k] = { offlineWAPE: +base.toFixed(1), best: { ...best.s, WAPE: +best.W.toFixed(1), MedAPE: +best.Med.toFixed(1) }, bootstrapWinShare: wins / 1000, accepted: accept, top5: res.slice(0, 5).map((x) => ({ ...x.s, WAPE: +x.W.toFixed(1) })) }; }
const chosen = Object.fromEntries(K.map((k) => [k, R.choice[k].accepted ? R.choice[k].best : OFF])); R.chosen = chosen;
log('Auswahl', JSON.stringify(chosen));
// ===== Abschlusstest 2 (einmalig) =====
const hold = []; for (const id of HOLD) { const r = await row(id); if (r) hold.push(r); }
const holdOK = hold.filter((r) => r.on);
for (const k of K) { const s = chosen[k]; R.holdout2[k] = { n: holdOK.length, offline: { WAPE: +wape(holdOK, k, OFF).toFixed(1), MedAPE: +medape(holdOK, k, OFF).toFixed(1) }, gemmaOnly: { WAPE: +wape(holdOK, k, { w: 1, thr: 101 }).toFixed(1), MedAPE: +medape(holdOK, k, { w: 1, thr: 101 }).toFixed(1) }, chosen: { WAPE: +wape(holdOK, k, s).toFixed(1), MedAPE: +medape(holdOK, k, s).toFixed(1), strategy: s } }; }
const anyOn = K.some((k) => chosen[k] !== OFF); const thrUse = anyOn ? Math.max(...K.filter((k) => chosen[k] !== OFF).map((k) => chosen[k].thr)) : 0;
const nH = neur(holdOK, { thr: thrUse }); const errOff = holdOK.reduce((a, r) => a + Math.abs(r.local.kcal - r.truth.kcal), 0), errCh = holdOK.reduce((a, r) => a + Math.abs(pred(r, 'kcal', chosen.kcal) - r.truth.kcal), 0);
R.holdout2.routing = { thrOnline: thrUse, onlineShare: +(holdOK.filter((r) => r.conf < thrUse).length / Math.max(1, holdOK.length) * 100).toFixed(1), neuronsPerScan: +(nH / Math.max(1, holdOK.length)).toFixed(2), kcalErrRemovedPer100Neurons: nH ? +((errOff - errCh) / nH * 100).toFixed(1) : 0 };
R.neuronsSpent = +spent.toFixed(1);
R.rows = { calibration: cal, holdout2: hold }; fs.writeFileSync('foodscan/ai-eval2-report.json', JSON.stringify(R, null, 1)); const { rows, ...S } = R; console.log(JSON.stringify(S, null, 1));
