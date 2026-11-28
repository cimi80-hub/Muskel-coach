/* FoodScan KI-Routing (Cloudflare Worker, Workers AI) – NUR TESTVERSION
   - Offline zuerst: die App fragt diesen Worker nur bei unsicheren Ergebnissen (Sicherheitswert 0–100).
   - Kostensperre 0 €: Alle Neuronen werden VOR dem Aufruf atomar reserviert (D1, eine einzige bedingte Anweisung)
     und danach mit dem tatsächlichen Verbrauch abgeglichen. Pools: Nutzer / Master-Reserve / Sicherheitspuffer.
     Die Summe ist hart auf das kostenlose Tageskontingent begrenzt – auch für Master.
   - Je Nutzer (Freischaltcode → nur als HMAC gespeichert) ein Tageslimit, serverseitig, atomar.
   - Master: Master-Code wird nur serverseitig geprüft (Secret ADMIN_KEY), Ergebnis ist ein kurzlebiges signiertes Token.
   - Eigene Datenbank (Bindung DB) – Live-Datenbank, Kundendaten und echte Freischaltcodes werden nicht berührt.
   Bindungen: AI (Workers AI), DB (D1). Secrets: ADMIN_KEY (Master-Code), SALT. */

const DEF = { // alle Werte im Dashboard änderbar (Tabelle cfg)
  enabled: 1, userDaily: 10, freeTotal: 10000, poolUser: 8000, poolMaster: 1500, buffer: 500,
  thrOnline: 55,        // App fragt online, wenn Sicherheit < thrOnline
  model: '@cf/google/gemma-4-26b-a4b-it', maxOut: 450, dynamic: 1, cacheDays: 14, maxFail: 8,
  useLocalHints: 0, allowDry: 0, promptV: 1, imgMax: 512, imgQ: 82, allowMistral: 0, syncMin: 5, failGlobal: 2000, masterEnabled: 0
};
// Neuronen je 1 Mio. Tokens (Cloudflare-Preisliste) und Lizenzhinweis. imgTok = konservative Obergrenze je Bild.
const MODELS = {
  '@cf/google/gemma-4-26b-a4b-it': { in: 9091, out: 27273, imgTok: 6404, lic: 'Gemma 4 (Apache 2.0)', ok: 1 },
  '@cf/mistralai/mistral-small-3.1-24b-instruct': { in: 31876, out: 50488, imgTok: 6404, lic: 'Apache 2.0', ok: 1 },
  '@cf/meta/llama-3.2-11b-vision-instruct': { in: 4410, out: 61493, imgTok: 6404, lic: 'Llama 3.2: multimodale Nutzung für EU-Ansässige ausgeschlossen', ok: 0 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { in: 24545, out: 77273, imgTok: 6404, lic: 'Llama 4: multimodale Nutzung für EU-Ansässige ausgeschlossen', ok: 0 }
};
const PROMPT_TOK = 900; // System- + Nutzertext, großzügig
const ORIGINS = ['https://cimi80-hub.github.io', 'https://muskel-coach-beta.cimi80.workers.dev', 'http://localhost:8769', 'http://127.0.0.1:8769'];

const enc = new TextEncoder();
const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10); // Cloudflare setzt um 00:00 UTC zurück
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function hmac(key, msg) { const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(msg))); }
async function sha(s) { return b64u(await crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s)); }
function eqConst(a, b) { a = String(a); b = String(b); let r = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return r === 0; }

function cors(req) { const o = req.headers.get('Origin') || ''; return { 'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : 'null', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-FS-Code', 'Vary': 'Origin', 'Cache-Control': 'no-store' }; }
const J = (req, o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(req) } });

const schemaOk = new WeakSet();
async function schema(db) {
  if (schemaOk.has(db)) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS cfg (k TEXT PRIMARY KEY, v TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS pool (d TEXT PRIMARY KEY, u REAL NOT NULL DEFAULT 0, m REAL NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE TABLE IF NOT EXISTS uq (d TEXT, uid TEXT, n INTEGER NOT NULL, PRIMARY KEY (d, uid))'),
    db.prepare('CREATE TABLE IF NOT EXISTS ctr (d TEXT, k TEXT, v REAL NOT NULL, PRIMARY KEY (d, k))'),
    db.prepare('CREATE TABLE IF NOT EXISTS codes (h TEXT PRIMARY KEY, created INTEGER, note TEXT, active INTEGER DEFAULT 1)'),
    db.prepare('CREATE TABLE IF NOT EXISTS cache (h TEXT PRIMARY KEY, ts INTEGER, res TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS fails (d TEXT, ip TEXT, n INTEGER NOT NULL, PRIMARY KEY (d, ip))'),
    db.prepare("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)"),
    db.prepare('CREATE TABLE IF NOT EXISTS cmp (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, model TEXT, conf INTEGER, local INTEGER, online INTEGER, truth INTEGER, used TEXT)')
  ]); try { await db.prepare('ALTER TABLE pool ADD COLUMN x REAL NOT NULL DEFAULT 0').run(); } catch (e) { /* vorhanden */ } schemaOk.add(db);
}
async function getCfg(db) { const r = await db.prepare('SELECT k, v FROM cfg').all(); const c = { ...DEF }; for (const x of r.results || []) c[x.k] = typeof DEF[x.k] === 'number' ? +x.v : x.v; return c; }
const inc = (db, d, k, v = 1) => db.prepare('INSERT INTO ctr (d, k, v) VALUES (?, ?, ?) ON CONFLICT(d, k) DO UPDATE SET v = v + excluded.v').bind(d, k, v);

/* ---------- Identität ---------- */
async function master(req, env) { // Authorization: Bearer <token>
  const t = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''); const [p, s] = t.split('.');
  if (!p || !s || !env.SALT) return false;
  if (!eqConst(await hmac(env.SALT, 'm|' + p), s)) return false;
  try { const o = JSON.parse(atob(p.replace(/-/g, '+').replace(/_/g, '/'))); return o.r === 'm' && o.exp > Date.now(); } catch (e) { return false; }
}
async function userId(req, env, db) { // Freischaltcode → HMAC; der Code selbst wird nie gespeichert
  const code = String(req.headers.get('X-FS-Code') || '').replace(/\D/g, ''); if (!/^\d{8}$/.test(code)) return null;
  const h = await hmac(env.SALT, 'c|' + code); const row = await db.prepare('SELECT active FROM codes WHERE h = ?').bind(h).first();
  return row && row.active ? h.slice(0, 24) : null;
}
const ipKey = async (req, env) => (await hmac(env.SALT, 'ip|' + (req.headers.get('CF-Connecting-IP') || '0'))).slice(0, 16);
async function failGate(req, env, db, cfg, add) { // Schutz gegen Durchprobieren von Codes / Master-Code
  const ip = await ipKey(req, env), d = day();
  if (add) { const r = await db.prepare('INSERT INTO fails (d, ip, n) VALUES (?, ?, 1) ON CONFLICT(d, ip) DO UPDATE SET n = n + 1 RETURNING n').bind(d, ip).first(); return r.n <= cfg.maxFail; }
  const r = await db.prepare('SELECT n FROM fails WHERE d = ? AND ip = ?').bind(d, ip).first(); return !r || r.n < cfg.maxFail;
}

/* ---------- Kontingent (atomar) ---------- */
async function reserve(db, cfg, d, isMaster, amt) {
  await db.prepare('INSERT INTO pool (d) VALUES (?) ON CONFLICT(d) DO NOTHING').bind(d).run();
  const total = Math.min(cfg.freeTotal - cfg.buffer, cfg.poolUser + cfg.poolMaster); // harte 0-€-Grenze
  if (isMaster) { // erst Master-Reserve, dann freier Nutzer-Pool – nie über die Gesamtgrenze
    let r = await db.prepare('UPDATE pool SET m = m + ?1 WHERE d = ?2 AND locked = 0 AND m + ?1 <= ?3 AND u + m + x + ?1 <= ?4 RETURNING u, m').bind(amt, d, cfg.poolMaster, total).first();
    if (r) return { pool: 'm', ...r };
    r = await db.prepare('UPDATE pool SET u = u + ?1 WHERE d = ?2 AND locked = 0 AND u + ?1 <= ?3 AND u + m + x + ?1 <= ?4 RETURNING u, m').bind(amt, d, cfg.poolUser, total).first();
    return r ? { pool: 'u', ...r } : null;
  }
  const r = await db.prepare('UPDATE pool SET u = u + ?1 WHERE d = ?2 AND locked = 0 AND u + ?1 <= ?3 AND u + m + x + ?1 <= ?4 RETURNING u, m').bind(amt, d, cfg.poolUser, total).first();
  return r ? { pool: 'u', ...r } : null;
}
const settle = (db, d, pool, delta) => db.prepare(`UPDATE pool SET ${pool === 'm' ? 'm = MAX(0, m + ?1)' : 'u = MAX(0, u + ?1)'} WHERE d = ?2`).bind(delta, d);
async function userTake(db, d, uid, lim) { const r = await db.prepare('INSERT INTO uq (d, uid, n) VALUES (?1, ?2, 1) ON CONFLICT(d, uid) DO UPDATE SET n = n + 1 WHERE n < ?3 RETURNING n').bind(d, uid, lim).first(); return r ? r.n : 0; }
const userGive = (db, d, uid) => db.prepare('UPDATE uq SET n = MAX(0, n - 1) WHERE d = ? AND uid = ?').bind(d, uid);

/* Reservierung = harte Obergrenze eines Aufrufs: Ausgabe ist durch max_tokens begrenzt, die Eingabe durch die feste Bildgröße (≤ MAX_SIDE).
   Solange für ein Modell noch keine echten Messwerte vorliegen, wird mit dem Höchstwert der Preisliste (6404 Bild-Tokens) gerechnet,
   danach mit dem größten gemessenen Eingabewert × 1,25. */
const MAX_SIDE = 512; // = Bildgröße der App; größere Bilder werden abgelehnt (Eingabe-Tokens bleiben begrenzt)
function costOf(model, cfg, ptMax) { const m = MODELS[model]; const inTok = ptMax ? Math.min(m.imgTok + PROMPT_TOK, Math.ceil(ptMax * 1.25)) : m.imgTok + PROMPT_TOK; return Math.ceil((inTok * m.in + cfg.maxOut * m.out) / 1e6); }
async function ptMaxOf(db, model, pv) { const r = await db.prepare("SELECT v FROM ctr WHERE d = 'all' AND k = ?").bind('ptmax:' + model + ':' + pv).first(); return r ? r.v : 0; }
function jpegSize(b64) { // Breite/Höhe aus dem JPEG-Kopf (SOF), ohne Dekodieren
  let bin; try { bin = atob(b64.slice(0, Math.min(40000, b64.length - (b64.length % 4)))); } catch (e) { return null; } if (bin.charCodeAt(0) !== 0xff || bin.charCodeAt(1) !== 0xd8) return null;
  let i = 2; while (i + 9 < bin.length) { if (bin.charCodeAt(i) !== 0xff) { i++; continue; } const mk = bin.charCodeAt(i + 1), len = (bin.charCodeAt(i + 2) << 8) + bin.charCodeAt(i + 3);
    if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return { h: (bin.charCodeAt(i + 5) << 8) + bin.charCodeAt(i + 6), w: (bin.charCodeAt(i + 7) << 8) + bin.charCodeAt(i + 8) }; i += 2 + len; } return null; }

/* Dynamische Steuerung: reicht das Rest-Kontingent nicht für die erwartete Nachfrage, kommen nur noch die unsichersten Scans durch. */
async function dynamicBar(db, cfg, d, poolRow) {
  if (!cfg.dynamic) return { minUrgency: 0, ratio: 1 };
  const c = Object.fromEntries(((await db.prepare("SELECT k, v FROM ctr WHERE d = ? AND k IN ('ask','neur','on')").bind(d).all()).results || []).map((x) => [x.k, x.v]));
  const now = new Date(), hrs = Math.max(0.5, now.getUTCHours() + now.getUTCMinutes() / 60), left = 24 - hrs;
  const avg = c.on ? c.neur / c.on : costOf(cfg.model, cfg) * 0.6; // Ø-Verbrauch je Online-Scan (gemessen, sonst Schätzung)
  const expected = ((c.ask || 0) / hrs) * left;                        // erwartete weitere Anfragen heute
  const P = poolRow || { u: 0, m: 0, x: 0 }; const remaining = Math.max(0, Math.min(cfg.poolUser - P.u, cfg.freeTotal - cfg.buffer - P.u - P.m - (P.x || 0)));
  const ratio = expected > 0 ? remaining / (expected * avg) : 9;
  return { ratio: +ratio.toFixed(2), minUrgency: ratio >= 1 ? 0 : Math.min(0.9, 1 - ratio), avg: +avg.toFixed(1), expected: Math.round(expected), remaining: Math.round(remaining) };
}

/* ---------- Konto-Abgleich: gesamter Workers-AI-Verbrauch des Kontos (GraphQL), falls ein Nur-Lese-Analyse-Token hinterlegt ist ----------
   Verbrauch außerhalb dieses Servers (Entwicklung, Dashboard-Tests, andere Worker) wird als x gebucht und zählt in die 9.500-Grenze. */
async function syncAccount(env, db, cfg, d) {
  if (!env.CF_ANALYTICS_TOKEN || !env.CF_ACCOUNT_ID) return;
  const last = await db.prepare("SELECT v FROM meta WHERE k = 'acct'").first(); const L = last ? JSON.parse(last.v) : null;
  if (L && L.day === d && Date.now() - L.ts < cfg.syncMin * 60e3) return;
  try {
    const q = 'query($a:String!,$s:Time!,$e:Time!){viewer{accounts(filter:{accountTag:$a}){aiInferenceAdaptiveGroups(limit:1000,filter:{datetime_geq:$s,datetime_leq:$e}){sum{totalNeurons}}}}}';
    const r = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: 'Bearer ' + env.CF_ANALYTICS_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q, variables: { a: env.CF_ACCOUNT_ID, s: d + 'T00:00:00Z', e: new Date().toISOString() } }) });
    const j = await r.json(); const g = j && j.data && j.data.viewer.accounts[0]; if (!g) throw new Error(JSON.stringify(j.errors || j).slice(0, 160));
    const total = g.aiInferenceAdaptiveGroups.reduce((a, x) => a + (x.sum.totalNeurons || 0), 0);
    await db.prepare('INSERT INTO pool (d) VALUES (?) ON CONFLICT(d) DO NOTHING').bind(d).run();
    const own = await db.prepare('SELECT u, m FROM pool WHERE d = ?').bind(d).first(); const ext = Math.max(0, total - (own.u + own.m));
    await db.batch([db.prepare('UPDATE pool SET x = MAX(x, ?) WHERE d = ?').bind(ext, d), db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('acct', ?)").bind(JSON.stringify({ day: d, ts: Date.now(), account: +total.toFixed(1), external: +ext.toFixed(1), status: 'ok' }))]);
  } catch (e) { await db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('acct', ?)").bind(JSON.stringify({ day: d, ts: Date.now(), status: 'Fehler: ' + String(e.message || e).slice(0, 120) })).run(); }
}

/* ---------- KI-Aufruf ---------- */
const SYS = `Du bist ein Ernährungsexperte. Analysiere das Foto einer Mahlzeit oder eines Getränks.
Antworte NUR mit JSON, ohne Text davor oder danach:
{"items":[{"name":"deutscher Name","grams":Zahl,"kcal":Zahl,"protein":Zahl,"carbs":Zahl,"fat":Zahl}],"confidence":0-100}
Regeln: grams = geschätztes Gewicht der sichtbaren Portion (bei Getränken ml). Werte realistisch, Atwater-konsistent (kcal ≈ 4·Eiweiß + 4·KH + 9·Fett).
Höchstens 6 Bestandteile. Wenn kein Essen erkennbar ist: {"items":[],"confidence":0}.`;
const SYS2 = `Ernährungsanalyse eines Fotos. Antworte nur mit JSON: {"i":[["Name",Gramm,kcal,Eiweiß,KH,Fett]],"c":0-100}. Max. 6 Einträge, deutsche Namen, Getränke in ml, Werte realistisch und Atwater-konsistent. Kein Essen: {"i":[],"c":0}`;
function fromCompact(o) { return o && Array.isArray(o.i) ? { items: o.i.filter(Array.isArray).map((a) => ({ name: a[0], grams: a[1], kcal: a[2], protein: a[3], carbs: a[4], fat: a[5] })), confidence: o.c } : o; }
function parseAI(r) {
  let txt = typeof r === 'string' ? r : (r && [r.response, r.result?.response, r.choices?.[0]?.message?.content, r.choices?.[0]?.text].find((x) => x && (typeof x === 'object' || String(x).trim()))) || '';
  if (typeof txt === 'object') return txt; const m = String(txt).match(/\{[\s\S]*\}/); if (!m) return null;
  try { return fromCompact(JSON.parse(m[0])); } catch (e) { try { return fromCompact(JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1'))); } catch (e2) { return null; } }
}
function plausible(o) { // nur geprüfte Ergebnisse werden zurückgegeben
  if (!o || !Array.isArray(o.items) || !o.items.length) return { ok: false, why: 'leer' };
  const it = o.items.slice(0, 6).map((x) => ({ name: String(x.name || '').slice(0, 60), grams: +x.grams || 0, kcal: +x.kcal || 0, p: +x.protein || 0, c: +x.carbs || 0, f: +x.fat || 0 }))
    .filter((x) => x.name && x.grams > 0 && x.grams <= 2500 && x.kcal >= 0 && x.kcal <= 3000);
  if (!it.length) return { ok: false, why: 'werte' };
  const t = it.reduce((a, x) => ({ kcal: a.kcal + x.kcal, p: a.p + x.p, c: a.c + x.c, f: a.f + x.f, g: a.g + x.grams }), { kcal: 0, p: 0, c: 0, f: 0, g: 0 });
  const atw = 4 * t.p + 4 * t.c + 9 * t.f, dev = t.kcal > 20 ? Math.abs(atw - t.kcal) / t.kcal : 0;
  if (t.kcal > 4000 || dev > 0.35) return { ok: false, why: 'atwater' };
  for (const x of it) { const kd = x.kcal / x.grams * 100; if (kd > 900) return { ok: false, why: 'dichte' }; }
  return { ok: true, items: it, total: { kcal: Math.round(t.kcal), p: Math.round(t.p), c: Math.round(t.c), f: Math.round(t.f), g: Math.round(t.g) }, atwaterDev: +dev.toFixed(2), conf: Math.max(0, Math.min(100, +o.confidence || 0)) };
}
async function callAI(env, model, cfg, img, hints, pv) {
  const text = (pv === 2 ? 'Analysiere.' : 'Schätze Bestandteile, Gewicht und Nährwerte.') + (hints && hints.length ? ` Lokale Erkennung (kann falsch sein): ${hints.slice(0, 4).join(', ')}.` : '');
  const messages = [{ role: 'system', content: pv === 2 ? SYS2 : SYS }, { role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + img } }] }];
  const inp = { messages, max_tokens: pv === 2 ? Math.min(cfg.maxOut, 220) : cfg.maxOut, temperature: 0.1 };
  if (/gemma-4/.test(model)) { inp.chat_template_kwargs = { enable_thinking: false }; inp.max_completion_tokens = inp.max_tokens; delete inp.max_tokens; } // ohne Denkphase (sonst leere Antwort)
  const t0 = Date.now(); const r = await env.AI.run(model, inp);
  const u = r && (r.usage || r.result?.usage); const m = MODELS[model];
  const neur = u && u.neurons != null ? +u.neurons : u && u.prompt_tokens != null ? (u.prompt_tokens * m.in + (u.completion_tokens || 0) * m.out) / 1e6 : null; // Cloudflare liefert den echten Verbrauch mit
  return { raw: r, parsed: parseAI(r), neur, usage: u || null, ms: Date.now() - t0 };
}

/* ---------- Endpunkte ---------- */
async function scan(req, env, db, cfg, body) {
  const d = day(), isM = await master(req, env); const uid = isM ? 'master' : await userId(req, env, db);
  const off = (why, extra = {}) => J(req, { ok: true, online: false, why, ...extra }); // transparent: App bleibt beim Offline-Ergebnis
  await inc(db, d, 'ask').run();
  if (!uid) { const g = await db.prepare("INSERT INTO ctr (d, k, v) VALUES (?, 'failcode', 1) ON CONFLICT(d, k) DO UPDATE SET v = v + 1 RETURNING v").bind(d).first(); if (g.v > cfg.failGlobal) return J(req, { ok: false, error: 'gesperrt' }, 429); // verteiltes Durchprobieren
    if (!(await failGate(req, env, db, cfg, true))) return J(req, { ok: false, error: 'gesperrt' }, 429); await inc(db, d, 'blk:code').run(); return off('code'); }
  if (!cfg.enabled && !isM) { await inc(db, d, 'blk:aus').run(); return off('aus'); }
  if (isM && !cfg.masterEnabled) { await inc(db, d, 'blk:master-aus').run(); return off('aus'); } // Kostenfreiheit nicht bestätigt → auch Master offline
  const img = String(body.img || ''); if (img.length < 1000 || img.length > 600000 || !/^[A-Za-z0-9+/=]+$/.test(img)) return J(req, { ok: false, error: 'bild' }, 400);
  const js = jpegSize(img); if (!js || js.w > MAX_SIDE || js.h > MAX_SIDE || js.w < 64 || js.h < 64) return J(req, { ok: false, error: 'bildgroesse' }, 400);
  const conf = Math.max(0, Math.min(100, Math.round(+body.conf || 0))), force = isM && !!body.force;
  const reason = String(body.reason || 'unsicher').slice(0, 20); const model = isM && MODELS[body.model] ? body.model : cfg.model;
  const pv = isM && [1, 2].includes(+body.promptV) ? +body.promptV : cfg.promptV;
  if (!MODELS[model].ok && !(isM && body.allowLic)) return off('lizenz');
  if (!force && conf >= cfg.thrOnline) { await inc(db, d, 'blk:sicher').run(); return off('sicher'); }
  // Cache (exakt gleiches Bild + gleiche Portion)
  const h = await sha(img + '|' + (body.portion || 1) + '|' + model);
  const hit = await db.prepare('SELECT ts, res FROM cache WHERE h = ?').bind(h).first();
  if (hit && Date.now() - hit.ts < cfg.cacheDays * 864e5 && !force) { await db.batch([inc(db, d, 'cache'), inc(db, d, 'saved')]); return J(req, { ok: true, online: true, cached: true, ...JSON.parse(hit.res) }); }
  // Dynamische Steuerung
  await syncAccount(env, db, cfg, d);
  const prow = await db.prepare('SELECT u, m, x, locked FROM pool WHERE d = ?').bind(d).first();
  if (prow && prow.locked) { await inc(db, d, 'blk:cf').run(); return off('kontingent'); }
  const dyn = await dynamicBar(db, cfg, d, prow);
  if (!isM && (1 - conf / 100) < dyn.minUrgency) { await inc(db, d, 'blk:dyn').run(); return off('kontingent'); }
  // Nutzer-Tageslimit (atomar), dann Neuronen reservieren (atomar)
  if (!isM && !(await userTake(db, d, uid, cfg.userDaily))) { await inc(db, d, 'blk:nutzer').run(); return off('tageslimit'); }
  const amt = costOf(model, cfg, await ptMaxOf(db, model, pv)), res = await reserve(db, cfg, d, isM, amt);
  if (!res) { const q = [inc(db, d, 'blk:neuronen')]; if (!isM) q.push(userGive(db, d, uid)); await db.batch(q); return off('kontingent'); }
  if (body.dry && isM) { await settle(db, d, res.pool, -amt).run(); return J(req, { ok: true, dry: true, reserved: amt, pool: res.pool }); }
  if (body.dry && cfg.allowDry) { await settle(db, d, res.pool, -amt).run(); return J(req, { ok: true, dry: true }); } // Lasttest: Zähler zählt, aber kein KI-Aufruf
  let out;
  try { out = await callAI(env, model, cfg, img, cfg.useLocalHints ? body.hints : null, pv); }
  catch (e) {
    const msg = String(e && e.message || e); const q = [settle(db, d, res.pool, -amt), inc(db, d, 'err')]; if (!isM) q.push(userGive(db, d, uid));
    if (/3036|daily free allocation|5035|Paid/i.test(msg)) q.push(db.prepare('UPDATE pool SET locked = 1 WHERE d = ?').bind(d)); // Cloudflare meldet Kontingent/Tarif → Tag sperren
    await db.batch(q); return off('fehler');
  }
  const used = out.neur != null ? out.neur : amt; // ohne Verbrauchsangabe: volle Reservierung verbuchen (konservativ)
  const pl = plausible(out.parsed);
  const q = [db.prepare("INSERT INTO ctr (d, k, v) VALUES ('all', ?1, ?2) ON CONFLICT(d, k) DO UPDATE SET v = MAX(v, excluded.v)").bind('ptmax:' + model + ':' + pv, out.usage && out.usage.prompt_tokens || 0), settle(db, d, res.pool, used - amt), inc(db, d, 'on'), inc(db, d, 'neur', used), inc(db, d, 'why:' + reason), inc(db, d, isM ? 'on:m' : 'on:u')];
  if (!pl.ok) { q.push(inc(db, d, 'unplausibel')); await db.batch(q); return off('unplausibel', isM ? { debug: { why: pl.why, raw: JSON.stringify(out.raw).slice(0, 900) } } : {}); }
  const payload = { model, pv, items: pl.items, total: pl.total, aiConf: pl.conf, atwaterDev: pl.atwaterDev, ms: out.ms };
  q.push(db.prepare('INSERT OR REPLACE INTO cache (h, ts, res) VALUES (?, ?, ?)').bind(h, Date.now(), JSON.stringify(payload)));
  q.push(db.prepare('INSERT INTO cmp (ts, model, conf, local, online, truth, used) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(Date.now(), model, conf, Math.round(+body.localKcal || 0), pl.total.kcal, body.truth ? Math.round(+body.truth) : null, 'offen'));
  await db.batch(q);
  return J(req, { ok: true, online: true, ...payload, ...(isM ? { neurons: +used.toFixed(1), reserved: amt, usage: out.usage } : {}) });
}

async function dash(req, env, db, cfg) {
  const d = day(); const p = (await db.prepare('SELECT u, m, locked FROM pool WHERE d = ?').bind(d).first()) || { u: 0, m: 0, locked: 0 };
  const c = Object.fromEntries(((await db.prepare('SELECT k, v FROM ctr WHERE d = ?').bind(d).all()).results || []).map((x) => [x.k, x.v]));
  const users = await db.prepare('SELECT COUNT(*) n, SUM(n) s, MAX(n) mx FROM uq WHERE d = ?').bind(d).first();
  const cmp = (await db.prepare('SELECT conf, local, online, truth FROM cmp WHERE truth IS NOT NULL ORDER BY id DESC LIMIT 500').all()).results || [];
  const ape = (a, t) => Math.abs(a - t) / t; const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? +(s[Math.floor(s.length / 2)] * 100).toFixed(1) : null; };
  await syncAccount(env, db, cfg, d); const p2 = await db.prepare('SELECT x FROM pool WHERE d = ?').bind(d).first(); p.x = p2 ? p2.x : 0;
  const acct = await db.prepare("SELECT v FROM meta WHERE k = 'acct'").first();
  const used = p.u + p.m + p.x, avg = c.on ? c.neur / c.on : null, cost = costOf(cfg.model, cfg, await ptMaxOf(db, cfg.model, cfg.promptV));
  const dyn = await dynamicBar(db, cfg, d, p);
  return J(req, { ok: true, day: d, cfg, models: MODELS,
    onlineToday: c.on || 0, offlineToday: c.off || 0, savedRequests: (c.saved || 0) + (c['off:mem'] || 0), cacheHits: c.cache || 0,
    cacheRate: c.on || c.cache ? +((c.cache || 0) / ((c.on || 0) + (c.cache || 0)) * 100).toFixed(1) : 0,
    activeUsers: users.n || 0, onlinePerUser: users.n ? +((users.s || 0) / users.n).toFixed(2) : 0, maxPerUser: users.mx || 0,
    neuronsUsed: +used.toFixed(1), neuronsLeft: +Math.max(0, cfg.freeTotal - cfg.buffer - used).toFixed(1), userPoolUsed: +p.u.toFixed(1), masterReserveUsed: +p.m.toFixed(1),
    masterReserve: cfg.poolMaster, buffer: cfg.buffer, avgPerScan: avg ? +avg.toFixed(1) : null, reservePerScan: cost,
    estOnlineLeft: Math.floor(Math.max(0, cfg.poolUser - p.u) / (avg || cost)),
    blocked: Object.fromEntries(Object.entries(c).filter(([k]) => k.startsWith('blk:')).map(([k, v]) => [k.slice(4), v])),
    reasons: Object.fromEntries(Object.entries(c).filter(([k]) => k.startsWith('why:')).map(([k, v]) => [k.slice(4), v])),
    errors: c.err || 0, implausible: c.unplausibel || 0, requests: c.ask || 0,
    accuracy: cmp.length ? { n: cmp.length, localMedAPE: med(cmp.map((x) => ape(x.local, x.truth))), onlineMedAPE: med(cmp.map((x) => ape(x.online, x.truth))) } : null,
    plan: await db.prepare("SELECT v FROM meta WHERE k = 'plan'").first().then((r) => r ? JSON.parse(r.v) : null),
    externalNeurons: +(p.x || 0).toFixed(1), accountSync: acct ? JSON.parse(acct.v) : { status: 'kein Analyse-Token – Konto-Verbrauch nur über diesen Server erfasst' },
    costEUR: 0, costLock: p.locked ? 'Tag gesperrt (Cloudflare-Meldung)' : used >= cfg.freeTotal - cfg.buffer - cost ? 'Grenze erreicht' : 'aktiv – max. ' + (cfg.freeTotal - cfg.buffer) + ' von ' + cfg.freeTotal + ' Neuronen', dynamic: dyn });
}

async function setCfg(req, db, cfg, body) {
  const n = { ...cfg }; for (const [k, v] of Object.entries(body.cfg || {})) { if (!(k in DEF)) continue; if (typeof DEF[k] === 'number') { const x = +v; if (!Number.isFinite(x) || x < 0) return J(req, { ok: false, error: k }, 400); n[k] = x; } else n[k] = String(v); }
  if (!MODELS[n.model] || !MODELS[n.model].ok) return J(req, { ok: false, error: 'model' }, 400);
  if (/mistral/.test(n.model) && !n.allowMistral) return J(req, { ok: false, error: 'Mistral nur nach nachgewiesenem Nutzen (allowMistral=1)' }, 400);
  if (n.imgMax > MAX_SIDE || n.imgMax < 128 || n.imgQ < 30 || n.imgQ > 95 || ![1, 2].includes(n.promptV)) return J(req, { ok: false, error: 'bild/prompt' }, 400);
  if (n.masterEnabled && !cfg.masterEnabled) { const pl = await db.prepare("SELECT v FROM meta WHERE k = 'plan'").first(); if (!pl || JSON.parse(pl.v).plan !== 'free') return J(req, { ok: false, error: 'Master-Online erst nach bestätigtem Free-Tarif' }, 400); }
  if (n.freeTotal > 10000) return J(req, { ok: false, error: 'freeTotal darf das kostenlose Kontingent (10000) nicht übersteigen' }, 400);
  if (n.poolUser + n.poolMaster + n.buffer > n.freeTotal) return J(req, { ok: false, error: 'Nutzer + Master + Puffer > Gesamt' }, 400);
  if (n.userDaily > 1000 || n.thrOnline > 100 || n.maxOut > 1500) return J(req, { ok: false, error: 'wert' }, 400);
  await db.batch(Object.keys(DEF).map((k) => db.prepare('INSERT INTO cfg (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(n[k]))));
  return J(req, { ok: true, cfg: n });
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(req) });
    const url = new URL(req.url), path = url.pathname;
    if (path === '/') return new Response('FoodScan KI-Routing (Testversion) läuft', { headers: cors(req) });
    const o = req.headers.get('Origin'); if (o && !ORIGINS.includes(o)) return J(req, { ok: false, error: 'origin' }, 403);
    if (!env.DB || !env.SALT) return J(req, { ok: false, error: 'setup' }, 503);
    const db = env.DB; await schema(db); const cfg = await getCfg(db);
    if (path === '/pub' && req.method === 'GET') return J(req, { ok: true, enabled: !!cfg.enabled, thrOnline: cfg.thrOnline, imgMax: cfg.imgMax, imgQ: cfg.imgQ }); // keine Zähler für Nutzer
    if (req.method !== 'POST') return J(req, { ok: false, error: 'method' }, 405);
    const raw = await req.text(); if (raw.length > 700000) return J(req, { ok: false, error: 'gross' }, 413);
    let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch (e) { return J(req, { ok: false, error: 'json' }, 400); }
    if (path === '/scan') return scan(req, env, db, cfg, body);
    if (path === '/ev') { // gemeldete Offline-Scans (nur Zähler, keine Bilder/Daten)
      const k = { off: 'off', mem: 'off:mem' }[body.t]; if (k && ((await master(req, env)) || (await userId(req, env, db)))) await inc(db, day(), k).run(); return J(req, { ok: true }); }
    if (path === '/master/login') {
      if (!(await failGate(req, env, db, cfg, false))) return J(req, { ok: false, error: 'gesperrt' }, 429);
      if (!env.ADMIN_KEY || !eqConst(String(body.key || ''), env.ADMIN_KEY)) { await failGate(req, env, db, cfg, true); await new Promise((r) => setTimeout(r, 400)); return J(req, { ok: false, error: 'falsch' }, 401); }
      const p = b64u(enc.encode(JSON.stringify({ r: 'm', exp: Date.now() + 12 * 3600e3 }))); return J(req, { ok: true, token: p + '.' + (await hmac(env.SALT, 'm|' + p)), hours: 12 });
    }
    if (path.startsWith('/admin/')) {
      if (!(await master(req, env))) return J(req, { ok: false, error: 'auth' }, 401);
      if (path === '/admin/dash') return dash(req, env, db, cfg);
      if (path === '/admin/cfg') return setCfg(req, db, cfg, body);
      if (path === '/admin/codes') { // Test-Freischaltcodes (nur in dieser Beta-Datenbank, nur als HMAC gespeichert)
        const n = Math.max(1, Math.min(200, +body.n || 1)), out = [];
        for (let i = 0; i < n; i++) { const a = new Uint32Array(1); crypto.getRandomValues(a); const c = String(10000000 + (a[0] % 90000000)); out.push(c); }
        for (const c of out) await db.prepare('INSERT OR IGNORE INTO codes (h, created, note, active) VALUES (?, ?, ?, 1)').bind(await hmac(env.SALT, 'c|' + c), Date.now(), String(body.note || '').slice(0, 40)).run();
        return J(req, { ok: true, codes: out });
      }
      if (path === '/admin/acct') { // Konto-Gesamtverbrauch heute (aus GitHub-Actions per GraphQL gemeldet) → Fremdverbrauch x
        const d = day(), total = +body.total; if (!Number.isFinite(total) || total < 0 || body.day !== d) return J(req, { ok: false, error: 'wert' }, 400);
        await db.prepare('INSERT INTO pool (d) VALUES (?) ON CONFLICT(d) DO NOTHING').bind(d).run(); const own = await db.prepare('SELECT u, m FROM pool WHERE d = ?').bind(d).first(); const ext = Math.max(0, total - own.u - own.m);
        await db.batch([db.prepare('UPDATE pool SET x = MAX(x, ?) WHERE d = ?').bind(ext, d), db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('acct', ?)").bind(JSON.stringify({ day: d, ts: Date.now(), account: +total.toFixed(1), external: +ext.toFixed(1), status: 'ok (GitHub-Abgleich)' }))]);
        return J(req, { ok: true, external: ext }); }
      if (path === '/admin/plancheck') { // Tarif-Nachweis: Modelle, die Workers Paid verlangen, antworten im Free-Tarif mit 5035 → Überschreitung kann nichts kosten
        let plan = 'unbekannt', detail = '';
        if (body.manual === 'free' && String(body.evidence || '').length > 10) { // vom Inhaber per Dashboard bestätigt (automatischer Nachweis nicht mehr möglich)
          await db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('plan', ?)").bind(JSON.stringify({ plan: 'free', detail: 'vom Inhaber bestätigt: ' + String(body.evidence).slice(0, 200), ts: Date.now() })).run();
          return J(req, { ok: true, plan: 'free', detail: 'vom Inhaber bestätigt' }); }
        for (const pm of ['@cf/zai-org/glm-5.2', '@cf/moonshotai/kimi-k2.7-code', '@cf/moonshotai/kimi-k2.6']) { // laut Cloudflare nur im Paid-Tarif nutzbar
          try { await env.AI.run(pm, { messages: [{ role: 'user', content: 'ok' }], max_tokens: 1 }); plan = 'paid'; detail = pm + ' antwortet'; break; }
          catch (e) { const m = String(e && e.message || e).slice(0, 160); detail += pm.split('/').pop() + ': ' + m + ' | '; if (/5035|requires a Workers Paid|Paid plan/i.test(m)) { plan = 'free'; break; } } }
        await db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('plan', ?)").bind(JSON.stringify({ plan, detail, ts: Date.now() })).run();
        if (plan !== 'free') await db.prepare("INSERT INTO cfg (k, v) VALUES ('masterEnabled', '0') ON CONFLICT(k) DO UPDATE SET v = '0'").run();
        return J(req, { ok: true, plan, detail }); }
      if (path === '/admin/truth') { await db.prepare('UPDATE cmp SET truth = ? WHERE id = (SELECT MAX(id) FROM cmp)').bind(Math.round(+body.kcal)).run(); return J(req, { ok: true }); }
      if (path === '/admin/reset-day') {
        if (body.code) { const h = (await hmac(env.SALT, 'c|' + String(body.code).replace(/\D/g, ''))).slice(0, 24); await db.batch([db.prepare('DELETE FROM uq WHERE d = ? AND uid = ?').bind(day(), h), db.prepare('UPDATE codes SET active = 0 WHERE h = ?').bind(await hmac(env.SALT, 'c|' + String(body.code).replace(/\D/g, '')))]); return J(req, { ok: true, one: true }); } // nur Testcode (danach deaktiviert)
        await db.batch([db.prepare('DELETE FROM uq WHERE d = ?').bind(day()), db.prepare('UPDATE pool SET locked = 0 WHERE d = ?').bind(day())]); return J(req, { ok: true }); }
    }
    return J(req, { ok: false, error: '404' }, 404);
  }
};
export { DEF, MODELS, plausible, parseAI, costOf, jpegSize };
