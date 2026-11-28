// FoodScan: Offline-KI vs. Gemma vs. Mistral vs. Hybrid – identische Referenzbilder (Nutrition5k cafe1, offizieller Test, gewogen).
// Seed-7-Reihenfolge: Plätze 0–39 = ABSCHLUSSTEST (gesperrt, nur einmal am Ende mit festgelegten Einstellungen),
//                     Plätze 40–89 = KALIBRIERUNG (Prompt/Bildgröße/Schwelle/Fusion werden NUR hier gewählt).
// Alle Online-Aufrufe laufen über den Test-Server (Master) und damit durch dieselbe 9.500-Neuronen-Sperre.
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { env, AutoProcessor, CLIPVisionModelWithProjection, RawImage } from '@huggingface/transformers';
const require = createRequire(import.meta.url); const Core = require(path.resolve('foodscan/foodscan-core.js')); const sharp = require('sharp');
env.cacheDir = '/tmp/hf'; env.allowLocalModels = false;
const URL = process.env.URL, NCAL = +(process.env.NCAL || 50), NHOLD = 40, RESERVE_LEFT = +(process.env.KEEP_NEURONS || 2500);
const GEM = '@cf/google/gemma-4-26b-a4b-it', MIS = '@cf/mistralai/mistral-small-3.1-24b-instruct';
const BASE = 'https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset';
const T = JSON.parse(fs.readFileSync('foodscan/text-emb.json', 'utf8')), M = JSON.parse(fs.readFileSync('foodscan/model4.json', 'utf8'));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const tok = (await (await fetch(URL + '/master/login', { method: 'POST', body: JSON.stringify({ key: process.env.MC_ADMIN_KEY }) })).json()).token;
const api = async (p, b) => (await fetch(URL + p, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) })).json();
const D = new Map(); for (const l of (await (await fetch(`${BASE}/metadata/dish_metadata_cafe1.csv`)).text()).split('\n')) { const f = l.split(','); if (f.length > 5 && /^dish_/.test(f[0])) D.set(f[0], { id: f[0], kcal: +f[1], mass: +f[2], f: +f[3], c: +f[4], p: +f[5] }); }
const test = (await (await fetch(`${BASE}/dish_ids/splits/rgb_test_ids.txt`)).text()).split(/\s+/).filter((x) => D.has(x) && D.get(x).mass >= 10 && D.get(x).kcal > 0);
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; const order = test.sort(() => rnd() - 0.5);
const HOLD = order.slice(0, NHOLD), CAL = order.slice(40, 40 + NCAL);
const proc = await AutoProcessor.from_pretrained('Xenova/clip-vit-base-patch32'); const vm = await CLIPVisionModelWithProjection.from_pretrained('Xenova/clip-vit-base-patch32', { dtype: 'q8' });
async function prep(id) { const r = await fetch(`${BASE}/imagery/realsense_overhead/${id}/rgb.png`); if (!r.ok) return null; const buf = Buffer.from(await r.arrayBuffer()); const d = D.get(id);
  const img = await RawImage.fromBlob(new Blob([buf])); const cs = Core.crops(img.width, img.height); const crs = []; for (const c of cs) crs.push(await img.crop([c.x, c.y, c.x + c.w - 1, c.y + c.h - 1]));
  const { image_embeds } = await vm(await proc(crs)); const dd = image_embeds.dims[1]; const embs = cs.map((_, i) => Array.from(image_embeds.data.subarray(i * dd, (i + 1) * dd)));
  const est = Core.estimate4(embs, T, M, {}); const conf = M.conf ? Core.confidence(Core.confFeat(embs, T, M, est.kcal), M.conf) : null;
  return { id, buf, truth: { kcal: d.kcal, mass: d.mass, p: d.p, c: d.c, f: d.f }, local: { kcal: est.kcal, mass: est.mass, p: est.p, c: est.c, f: est.f }, conf, on: {} }; }
const jpg = async (buf, side, q) => (await sharp(buf).resize(side, side, { fit: 'inside' }).jpeg({ quality: q }).toBuffer()).toString('base64');
let spent = 0;
async function online(row, v) { const dash = await api('/admin/dash'); if (dash.neuronsLeft < RESERVE_LEFT) { row.on[v.name] = { fail: 'budget' }; return; }
  const o = await api('/scan', { img: await jpg(row.buf, v.side, v.q), conf: 0, force: true, model: v.model, promptV: v.pv, reason: 'eval', portion: 'ev:' + v.name + ':' + row.id });
  row.on[v.name] = o.online ? { kcal: o.total.kcal, mass: o.total.g, p: o.total.p, c: o.total.c, f: o.total.f, neurons: o.neurons, ms: o.ms } : { fail: o.why || o.error }; if (o.neurons) spent += o.neurons; }
const ape = (p, t) => Math.abs(p - t) / t, med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
function met(rows, f, k = 'kcal') { const v = rows.map((r) => [f(r), r.truth[k]]).filter(([p, t]) => p != null && t > 0); if (!v.length) return null; const s = (a) => a.reduce((x, y) => x + y, 0);
  return { n: v.length, MedAPE: +(med(v.map(([p, t]) => ape(p, t))) * 100).toFixed(1), WAPE: +(s(v.map(([p, t]) => Math.abs(p - t))) / s(v.map(([, t]) => t)) * 100).toFixed(1), bias: +(s(v.map(([p, t]) => p - t)) / s(v.map(([, t]) => t)) * 100).toFixed(1), lt20: +(v.filter(([p, t]) => ape(p, t) <= 0.2).length / v.length * 100).toFixed(1), MAE: +(s(v.map(([p, t]) => Math.abs(p - t))) / v.length).toFixed(1) }; }
const val = (r, name, k = 'kcal') => r.on[name] && r.on[name][k] != null ? r.on[name][k] : null;
const fuse = { online: (l, o) => o, mean: (l, o) => (l + o) / 2, geo: (l, o) => Math.sqrt(Math.max(1, l) * Math.max(1, o)) };
const routed = (r, name, thr, fz, k = 'kcal') => (r.conf != null && r.conf < thr && val(r, name, k) != null) ? fuse[fz](r.local[k], val(r, name, k)) : r.local[k];

// ===== 1) KALIBRIERUNG =====
const VARIANTS = [{ name: 'gem_p1_512', model: GEM, pv: 1, side: 512, q: 82 }, { name: 'gem_p2_512', model: GEM, pv: 2, side: 512, q: 82 }, { name: 'gem_p2_384', model: GEM, pv: 2, side: 384, q: 70 }, { name: 'gem_p2_256', model: GEM, pv: 2, side: 256, q: 65 }, { name: 'mis_p1_512', model: MIS, pv: 1, side: 512, q: 82 }];
const cal = []; for (const id of CAL) { const r = await prep(id); if (!r) continue; for (const v of VARIANTS) await online(r, v); cal.push(r); log('KAL', cal.length, id, Math.round(r.truth.kcal), 'lokal', r.local.kcal, 'conf', r.conf, JSON.stringify(Object.fromEntries(Object.entries(r.on).map(([k, o]) => [k, o.kcal ?? o.fail])))); }
const R = { date: new Date().toISOString(), design: 'Nutrition5k cafe1 Test, Seed 7: 0–39 Abschluss (gesperrt), 40–89 Kalibrierung', calibration: { n: cal.length, local: met(cal, (r) => r.local.kcal), variants: {} } };
for (const v of VARIANTS) { const ok = cal.filter((r) => r.on[v.name] && r.on[v.name].neurons != null); R.calibration.variants[v.name] = { kcal: met(cal, (r) => val(r, v.name)), avgNeurons: ok.length ? +(ok.reduce((a, r) => a + r.on[v.name].neurons, 0) / ok.length).toFixed(2) : null, avgMs: ok.length ? Math.round(ok.reduce((a, r) => a + r.on[v.name].ms, 0) / ok.length) : null, failed: cal.length - ok.length }; }
// günstigste Gemma-Variante ohne Genauigkeitsverlust (WAPE höchstens +1 Prozentpunkt ggü. Gemma-Standard)
const gv = VARIANTS.filter((v) => v.model === GEM).map((v) => ({ v, s: R.calibration.variants[v.name] })).filter((x) => x.s.kcal && x.s.avgNeurons);
const baseW = R.calibration.variants.gem_p1_512.kcal ? R.calibration.variants.gem_p1_512.kcal.WAPE : 1e9;
const pickV = gv.filter((x) => x.s.kcal.WAPE <= baseW + 1).sort((a, b) => a.s.avgNeurons - b.s.avgNeurons)[0] || gv[0];
R.calibration.chosenVariant = pickV.v.name;
// Schwelle + Fusion: maximiere Fehlerreduktion (kcal) je Neuron; nur Schwellen, bei denen Online im Mittel tatsächlich hilft
const opts = []; for (const name of [pickV.v.name, 'mis_p1_512']) for (const fz of Object.keys(fuse)) for (let thr = 0; thr <= 100; thr += 5) {
  const used = cal.filter((r) => r.conf != null && r.conf < thr && val(r, name) != null); const nOn = used.length; const neur = used.reduce((a, r) => a + (r.on[name].neurons || 0), 0);
  const errL = cal.reduce((a, r) => a + Math.abs(r.local.kcal - r.truth.kcal), 0), errR = cal.reduce((a, r) => a + Math.abs(routed(r, name, thr, fz) - r.truth.kcal), 0);
  opts.push({ name, fz, thr, share: +(nOn / cal.length * 100).toFixed(1), WAPE: met(cal, (r) => routed(r, name, thr, fz)).WAPE, MedAPE: met(cal, (r) => routed(r, name, thr, fz)).MedAPE, kcalErrRemovedPer100Neurons: neur ? +((errL - errR) / neur * 100).toFixed(1) : 0, neurPerScan: +(neur / cal.length).toFixed(2) }); }
R.calibration.routingGrid = opts;
const localW = R.calibration.local.WAPE; const good = opts.filter((o) => o.share > 0 && o.WAPE < localW - 0.5);
const best = (name) => good.filter((o) => o.name === name).sort((a, b) => a.WAPE - b.WAPE || b.kcalErrRemovedPer100Neurons - a.kcalErrRemovedPer100Neurons)[0] || null;
const bG = best(pickV.v.name), bM = best('mis_p1_512');
// Mistral nur, wenn messbar besser UND der Mehrverbrauch gerechtfertigt ist (Fehlerreduktion je 100 Neuronen mindestens so gut wie Gemma)
const useMistral = !!(bM && (!bG || (bM.WAPE < bG.WAPE - 1 && bM.kcalErrRemovedPer100Neurons >= bG.kcalErrRemovedPer100Neurons)));
const chosen = useMistral ? bM : bG; R.calibration.decision = { gemma: bG, mistral: bM, useMistral, chosen, onlineHelps: !!chosen };
log('Entscheidung', JSON.stringify(R.calibration.decision));
// Einstellungen festschreiben (vor dem Abschlusstest!)
const V = VARIANTS.find((v) => v.name === pickV.v.name);
const cfg = { promptV: V.pv, imgMax: V.side, imgQ: V.q, thrOnline: chosen ? chosen.thr : 0 }; R.calibration.appliedConfig = { ...cfg, fusion: chosen ? chosen.fz : null };
R.calibration.applyResult = await api('/admin/cfg', { cfg });

// ===== 2) ABSCHLUSSTEST (einmalig, unverändert) =====
const hold = []; const HV = [V, VARIANTS.find((v) => v.name === 'mis_p1_512')];
for (const id of HOLD) { const r = await prep(id); if (!r) continue; for (const v of HV) await online(r, v); hold.push(r); log('TEST', hold.length, id, Math.round(r.truth.kcal), 'lokal', r.local.kcal, 'conf', r.conf, JSON.stringify(Object.fromEntries(Object.entries(r.on).map(([k, o]) => [k, o.kcal ?? o.fail])))); }
const fz = chosen ? chosen.fz : 'online', thr = chosen ? chosen.thr : 0, rn = chosen ? (useMistral ? 'mis_p1_512' : V.name) : V.name;
R.holdout = { n: hold.length, settings: { variant: rn, thr, fusion: fz } };
for (const k of ['kcal', 'mass', 'p', 'c', 'f']) R.holdout[k] = { offline: met(hold, (r) => r.local[k], k), gemma: met(hold, (r) => val(r, V.name, k), k), mistral: met(hold, (r) => val(r, 'mis_p1_512', k), k), hybrid: met(hold, (r) => routed(r, rn, thr, fz, k), k) };
const usedH = hold.filter((r) => r.conf != null && r.conf < thr && val(r, rn) != null); const neurH = usedH.reduce((a, r) => a + (r.on[rn].neurons || 0), 0);
const eL = hold.reduce((a, r) => a + Math.abs(r.local.kcal - r.truth.kcal), 0), eH = hold.reduce((a, r) => a + Math.abs(routed(r, rn, thr, fz) - r.truth.kcal), 0);
R.holdout.routing = { onlineShare: +(usedH.length / hold.length * 100).toFixed(1), neuronsPerScanAvg: +(neurH / hold.length).toFixed(2), kcalErrRemovedPer100Neurons: neurH ? +((eL - eH) / neurH * 100).toFixed(1) : 0, deltaWAPEpp: +(R.holdout.kcal.offline.WAPE - R.holdout.kcal.hybrid.WAPE).toFixed(1) };
R.holdout.costs = Object.fromEntries(HV.map((v) => { const ok = hold.filter((r) => r.on[v.name] && r.on[v.name].neurons != null); return [v.name, { avgNeurons: ok.length ? +(ok.reduce((a, r) => a + r.on[v.name].neurons, 0) / ok.length).toFixed(2) : null, avgMs: ok.length ? Math.round(ok.reduce((a, r) => a + r.on[v.name].ms, 0) / ok.length) : null, failed: hold.length - ok.length }]; }));
R.neuronsSpentByEval = +spent.toFixed(1);
R.rows = { calibration: cal.map(({ buf, ...r }) => r), holdout: hold.map(({ buf, ...r }) => r) };
fs.writeFileSync('foodscan/ai-eval-report.json', JSON.stringify(R, null, 1)); const { rows, ...S } = R; S.calibration = { ...S.calibration, routingGrid: undefined }; console.log(JSON.stringify(S, null, 1));
