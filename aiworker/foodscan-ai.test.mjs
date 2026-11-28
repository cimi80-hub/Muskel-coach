// Lauf: node aiworker/foodscan-ai.test.mjs
// Last-, Gleichzeitigkeits- und Umgehungstests für aiworker/foodscan-ai-worker.js (lokal, D1 über node:sqlite, KI simuliert)
// Jede DB-Anweisung wird asynchron verzögert → Anfragen verschränken sich wie bei echter Gleichzeitigkeit.
import { DatabaseSync } from 'node:sqlite'; import path from 'node:path';
const W = (await import(path.resolve('aiworker/foodscan-ai-worker.js'))).default;
const tick = () => new Promise((r) => setImmediate(r));
function makeD1() { const db = new DatabaseSync(':memory:'); let n = 0;
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => { await tick(); n++; const r = db.prepare(sql).get(...args); return r ? { ...r } : null; },
    all: async () => { await tick(); n++; return { results: db.prepare(sql).all(...args).map((r) => ({ ...r })) }; }, run: async () => { await tick(); n++; db.prepare(sql).run(...args); return { success: true }; } });
  return { prepare: (sql) => stmt(sql), batch: async (a) => { await tick(); db.exec('BEGIN'); try { const o = a.map((s) => ({ results: db.prepare(s._sql ?? '').all() })); db.exec('COMMIT'); return o; } catch (e) { db.exec('ROLLBACK'); throw e; } }, raw: db, ops: () => n };
}
// batch braucht SQL+Args: kleine Erweiterung
function D1() { const d = makeD1(); const p = d.prepare; d.prepare = (sql) => { const s = p(sql); const wrap = (st, args) => ({ ...st, _sql: sql, _args: args, bind: (...a) => wrap(p(sql).bind(...a), a) }); return wrap(s, []); };
  d.batch = async (a) => { await tick(); d.raw.exec('BEGIN'); try { const o = a.map((s) => ({ results: d.raw.prepare(s._sql).all(...s._args) })); d.raw.exec('COMMIT'); return o; } catch (e) { d.raw.exec('ROLLBACK'); throw e; } }; return d; }

let aiCalls = 0, aiFail = null;
const AI = { run: async (model, inp) => { if (/kimi|glm/.test(model)) throw new Error('AiError: 5035: This model requires a Workers Paid plan'); aiCalls++; await tick(); if (aiFail) throw new Error(aiFail);
  return { response: JSON.stringify({ items: [{ name: 'Nudeln mit Tomatensoße', grams: 350, kcal: 480, protein: 16, carbs: 82, fat: 10 }], confidence: 70 }), usage: { prompt_tokens: 1400, completion_tokens: 90 } }; } };
const IMG = Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xc0,0x00,0x11,0x08,0x01,0x68,0x01,0xe0,0x03]), Buffer.alloc(3000, 7)]).toString('base64');
const BIG = Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xc0,0x00,0x11,0x08,0x0f,0xa0,0x0b,0xb8,0x03]), Buffer.alloc(3000, 7)]).toString('base64');
const mk = () => ({ DB: D1(), AI, SALT: 'testsalt', ADMIN_KEY: 'master-geheim-123' });
const O = 'https://muskel-coach-beta.cimi80.workers.dev';
const call = async (env, p, body, h = {}) => { const r = await W.fetch(new Request('https://x' + p, { method: body ? 'POST' : 'GET', headers: { Origin: O, 'Content-Type': 'application/json', 'CF-Connecting-IP': h.ip || '1.1.1.1', ...h }, body: body ? JSON.stringify(body) : undefined }), env); return { s: r.status, j: await r.json().catch(() => null) }; };
const ok = (c, m) => { console.log((c ? '✅' : '❌') + ' ' + m); if (!c) process.exitCode = 1; };
const login = async (env, enable = true) => { const t = (await call(env, '/master/login', { key: 'master-geheim-123' })).j.token; if (enable) { const pc = await call(env, '/admin/plancheck', {}, { Authorization: 'Bearer ' + t }); await call(env, '/admin/cfg', { cfg: { masterEnabled: 1 } }, { Authorization: 'Bearer ' + t }); } return t; };
const codes = async (env, tok, n) => { const out = []; while (out.length < n) out.push(...(await call(env, '/admin/codes', { n: Math.min(200, n - out.length) }, { Authorization: 'Bearer ' + tok })).j.codes); return out; };
let uniq = 0; const scan = (env, code, extra = {}, h = {}) => call(env, '/scan', { img: IMG + 'A' + (uniq++).toString(36).replace(/[^A-Za-z0-9]/g,''), conf: 20, ...extra }, { 'X-FS-Code': code, ...h });

// ---- 1. Grundfunktionen & Sicherheit ----
{ const env = mk(); const tok = await login(env);
  ok((await call(env, '/master/login', { key: 'falsch' })).s === 401, 'falscher Master-Code → 401');
  ok((await call(env, '/admin/dash', {}, { Authorization: 'Bearer abc.def' })).s === 401, 'gefälschtes Token → 401');
  const [p, s] = tok.split('.'); const forged = Buffer.from(JSON.stringify({ r: 'm', exp: Date.now() + 9e9 })).toString('base64url') + '.' + s;
  ok((await call(env, '/admin/dash', {}, { Authorization: 'Bearer ' + forged })).s === 401, 'verändertes Token (andere Laufzeit) → 401');
  ok((await call(env, '/scan', { img: IMG, conf: 10 }, { 'X-FS-Code': '12345678' })).j.why === 'code', 'unbekannter Code → offline (kein KI-Aufruf)');
  const [c] = await codes(env, tok, 1);
  const r = await scan(env, c); ok(r.j.online && r.j.total.kcal === 480 && r.j.neurons === undefined, 'gültiger Code → Online-Ergebnis, ohne technische Zähler');
  ok((await scan(env, c, { conf: 90 })).j.why === 'sicher', 'sicheres lokales Ergebnis → kein Online-Aufruf');
  const same = { img: IMG, conf: 10 }; await call(env, '/scan', same, { 'X-FS-Code': c }); const before = aiCalls; const r2 = await call(env, '/scan', same, { 'X-FS-Code': c });
  ok(r2.j.cached && aiCalls === before, 'gleiches Bild → Cache, kein neuer KI-Aufruf');
  ok((await call(env, '/scan', { img: IMG, conf: 99, force: true }, { 'X-FS-Code': c })).j.why === 'sicher', 'Nutzer kann Online nicht erzwingen');
  const m = await call(env, '/scan', { img: IMG + 'Az', conf: 99, force: true }, { Authorization: 'Bearer ' + tok }); ok(m.j.online && m.j.neurons > 0, 'Master erzwingt Online + sieht Verbrauch');
  ok((await call(env, '/scan', { img: BIG, conf: 1 }, { 'X-FS-Code': c })).j.error === 'bildgroesse', 'zu großes Bild (4000×3000) → abgelehnt (Eingabe-Tokens bleiben begrenzt)');
  ok((await call(env, '/scan', { img: IMG, conf: 1 }, { 'X-FS-Code': c, Origin: 'https://boese.example' })).s === 403, 'fremde Herkunft → 403');
  const pub = await call(env, '/pub'); ok(pub.j.ok && pub.j.neuronsUsed === undefined, '/pub zeigt keine Zähler');
  ok((await call(env, '/admin/cfg', { cfg: { freeTotal: 20000 } }, { Authorization: 'Bearer ' + tok })).s === 400, 'Gesamtgrenze > 10000 wird abgelehnt');
  ok((await call(env, '/admin/cfg', { cfg: { poolUser: 9000, poolMaster: 1500 } }, { Authorization: 'Bearer ' + tok })).s === 400, 'Nutzer+Master+Puffer > Gesamt wird abgelehnt');
  ok((await call(env, '/admin/cfg', { cfg: { userDaily: 3 } }, { 'X-FS-Code': c })).s === 401, 'Nutzer kann Limits nicht ändern');
  // Brute Force
  const envB = mk(); let blocked = false; for (let i = 0; i < 12; i++) { const x = await call(envB, '/master/login', { key: 'x' + i }, { ip: '9.9.9.9' }); if (x.s === 429) blocked = true; }
  ok(blocked && (await call(envB, '/master/login', { key: 'master-geheim-123' }, { ip: '9.9.9.9' })).s === 429, 'Master-Code-Durchprobieren: IP nach 8 Fehlern gesperrt (auch richtiger Code)');
  let cb = false; for (let i = 0; i < 12; i++) { const x = await call(envB, '/scan', { img: IMG, conf: 1 }, { 'X-FS-Code': String(10000000 + i), ip: '8.8.8.8' }); if (x.s === 429) cb = true; } ok(cb, 'Freischaltcode-Durchprobieren gesperrt');
  aiFail = 'AiError: 3036: You have used up your daily free allocation of 10,000 neurons'; const e = await scan(env, (await codes(env, tok, 1))[0]); aiFail = null;
  const e2 = await scan(env, (await codes(env, tok, 1))[0]); ok(e.j.why === 'fehler' && e2.j.why === 'kontingent', 'Cloudflare-Meldung 3036 → Tag gesperrt, alle weiteren offline');
  const d = await call(env, '/admin/dash', {}, { Authorization: 'Bearer ' + tok }); ok(d.j.costEUR === 0 && d.j.costLock.startsWith('Tag gesperrt'), 'Dashboard zeigt Kostensperre');
}
// ---- 2. Gleichzeitigkeit: ein Nutzer, 40 parallele Anfragen ----
{ const env = mk(); const tok = await login(env); const [c] = await codes(env, tok, 1); aiCalls = 0;
  const rs = await Promise.all(Array.from({ length: 40 }, () => scan(env, c))); const on = rs.filter((r) => r.j.online).length;
  ok(on === 10 && aiCalls === 10, `40 parallele Anfragen eines Nutzers → genau ${on} online (Limit 10), ${aiCalls} KI-Aufrufe`);
  ok((await scan(env, c)).j.why === 'tageslimit', 'danach Tageslimit → offline');
  // Neuinstallation / lokale Daten gelöscht = gleicher Code → gleicher Zähler
  ok((await scan(env, c, {}, { ip: '5.5.5.5' })).j.why === 'tageslimit', 'andere IP/Neuinstallation mit gleichem Code → Limit bleibt');
}
// ---- 3. Simulierte Nutzerzahlen (Dry-Run spart nichts: echte Reservierung + Abgleich mit simuliertem Verbrauch) ----
for (const N of [100, 1000, 5000, 10000]) {
  const env = mk(); const tok = await login(env); const cs = await codes(env, tok, N); aiCalls = 0;
  const t0 = Date.now(); let on = 0, off = 0; const per = new Map(); const B = 400; const reqs = [];
  for (let i = 0; i < N; i++) { const k = 1 + (i % 4 === 0 ? 14 : i % 3); for (let j = 0; j < k; j++) reqs.push(cs[i]); } // gemischte Nutzung, Power-User mit 15 Anfragen
  for (let i = 0; i < reqs.length; i += B) { const rs = await Promise.all(reqs.slice(i, i + B).map((c) => scan(env, c, { conf: Math.floor(Math.random() * 54) }).then((r) => [c, r]))); for (const [c, r] of rs) { if (r.j.online) { on++; per.set(c, (per.get(c) || 0) + 1); } else off++; } }
  // Master während der Last
  const ms = await Promise.all(Array.from({ length: 30 }, (_, i) => call(env, '/scan', { img: IMG + 'Am' + i, conf: 99, force: true }, { Authorization: 'Bearer ' + tok })));
  const d = (await call(env, '/admin/dash', {}, { Authorization: 'Bearer ' + tok })).j; const maxPer = Math.max(0, ...per.values());
  ok(d.neuronsUsed <= 9500 && d.userPoolUsed <= 8000 && d.masterReserveUsed <= 1500 && maxPer <= 10 && ms.every((r) => r.j.online) && aiCalls <= Math.floor(9500 / 10),
    `${N} Nutzer, ${reqs.length} Anfragen: online ${on}, offline ${off}, KI-Aufrufe ${aiCalls}, Neuronen ${d.neuronsUsed} (Nutzer ${d.userPoolUsed}/8000, Master ${d.masterReserveUsed}/1500), max/Nutzer ${maxPer}, Master ${ms.filter((r) => r.j.online).length}/30 online, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (N === 10000) console.log('   Sperrgründe:', JSON.stringify(d.blocked), '· Ø/Scan', d.avgPerScan, '· geschätzt verbleibend', d.estOnlineLeft, '· dynamisch', JSON.stringify(d.dynamic));
}
// ---- 4. Master kann die 0-€-Grenze nicht überschreiten ----
{ const env = mk(); const tok = await login(env); let on = 0; const rs = await Promise.all(Array.from({ length: 2000 }, (_, i) => call(env, '/scan', { img: IMG + 'Aq' + i, conf: 0, force: true }, { Authorization: 'Bearer ' + tok })));
  on = rs.filter((r) => r.j.online).length; const d = (await call(env, '/admin/dash', {}, { Authorization: 'Bearer ' + tok })).j;
  ok(d.neuronsUsed <= 9500 && rs.some((r) => r.j.why === 'kontingent'), `Master 2000× parallel: ${on} online, dann gesperrt – Neuronen ${d.neuronsUsed} ≤ 9500 (Puffer 500 unangetastet)`); }
// ---- 5. Fremdverbrauch des Kontos (z. B. Entwicklung/Benchmarks) zählt in die 9.500-Grenze ----
{ const env = mk(); const tok = await login(env); const [c] = await codes(env, tok, 1); const d = new Date().toISOString().slice(0, 10);
  env.DB.raw.prepare('INSERT INTO pool (d, u, m, x) VALUES (?, 0, 0, 9450)').run(d);
  const r = await scan(env, c); const dash = (await call(env, '/admin/dash', {}, { Authorization: 'Bearer ' + tok })).j;
  console.log(JSON.stringify(r.j).slice(0,200)); ok(r.j.why === 'kontingent' && dash.neuronsUsed <= 9500, `9.450 Neuronen anderswo verbraucht → keine Online-Anfrage mehr (gesamt ${dash.neuronsUsed} ≤ 9500)`); }
// ---- 6. Direkte API-Aufrufe ohne Browser/CORS, gefälschte Werte ----
{ const env = mk(); const tok = await login(env); const [c] = await codes(env, tok, 1);
  const direct = async (b, h) => { const r = await W.fetch(new Request('https://x/scan', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '7.7.7.7', ...h }, body: JSON.stringify(b) }), env); return r.json(); };
  ok((await direct({ img: IMG, conf: 0, force: true, model: '@cf/meta/llama-4-scout-17b-16e-instruct', promptV: 2 }, { 'X-FS-Code': '87654321' })).why === 'code', 'direkter Aufruf ohne Herkunft + erfundener Code → kein Online');
  let n = 0; for (let i = 0; i < 14; i++) { const r = await direct({ img: IMG + 'Ad' + i, conf: 0, force: true, model: '@cf/mistralai/mistral-small-3.1-24b-instruct' }, { 'X-FS-Code': c }); if (r.online) { n++; if (r.model !== '@cf/google/gemma-4-26b-a4b-it') n += 100; } }
  ok(n === 10, `direkter Aufruf mit echtem Code: nur 10 online, Modellwahl/Erzwingen ignoriert (${n})`);
  await call(env, '/ev', { t: 'off' }); await call(env, '/ev', { t: 'off' }, { 'X-FS-Code': c }); const dd = (await call(env, '/admin/dash', {}, { Authorization: 'Bearer ' + tok })).j;
  ok(dd.offlineToday === 1, 'Offline-Meldungen nur mit gültigem Code gezählt');
  ok((await call(env, '/admin/cfg', { cfg: { model: '@cf/mistralai/mistral-small-3.1-24b-instruct' } }, { Authorization: 'Bearer ' + tok })).s === 400, 'Mistral nur nach Freigabe (allowMistral)');
  ok((await call(env, '/admin/cfg', { cfg: { model: '@cf/meta/llama-4-scout-17b-16e-instruct' } }, { Authorization: 'Bearer ' + tok })).s === 400, 'Llama (EU-Lizenz) nicht wählbar'); }
// ---- 7. Kostenfreiheit: Master-Online nur bei bestätigtem Free-Tarif ----
{ const env = mk(); const t = await login(env, false);
  ok((await call(env, '/scan', { img: IMG + 'Ax1', conf: 0, force: true }, { Authorization: 'Bearer ' + t })).j.why === 'aus', 'ohne Tarif-Nachweis: Master-Online aus');
  ok((await call(env, '/admin/cfg', { cfg: { masterEnabled: 1 } }, { Authorization: 'Bearer ' + t })).s === 400, 'Master-Online lässt sich ohne Nachweis nicht einschalten');
  const env2 = { ...mk(), AI: { run: async () => ({ response: '{}' }) } }; const t2 = (await call(env2, '/master/login', { key: 'master-geheim-123' })).j.token;
  const pc = await call(env2, '/admin/plancheck', {}, { Authorization: 'Bearer ' + t2 }); ok(pc.j.plan === 'paid' && (await call(env2, '/admin/cfg', { cfg: { masterEnabled: 1 } }, { Authorization: 'Bearer ' + t2 })).s === 400, 'Paid-Tarif erkannt → Master-Online bleibt aus');
  const t3 = await login(env); ok((await call(env, '/scan', { img: IMG + 'Ax2', conf: 0, force: true }, { Authorization: 'Bearer ' + t3 })).j.online === true, 'Free-Tarif bestätigt → Master-Online an'); }
