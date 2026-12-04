/**
 * Dr. Muskel Coach – Konten, Lizenzen, Lizenzmodus, E-Mail (SMTP netcup), Stripe-Webhook, Kundenverwaltung
 *
 * Secrets / Variablen (Cloudflare Worker):
 *   SMTP_PASS              Passwort des Postfachs (Secret)        – ohne: keine Mails, Konten funktionieren trotzdem
 *   SMTP_USER              Absender/Login (Var, Standard muskel.coach@cimi3.de)
 *   SMTP_HOST / SMTP_PORT  Standard mxf929.netcup.net / 465 (SSL/TLS)
 *   APP_URL                Link in Mails (Standard https://cimi80-hub.github.io/Muskel-coach/)
 *   MAIL_REDIRECT          nur Testserver: ALLE Mails gehen an diese Adresse (nie an echte Kunden)
 *   STRIPE_WEBHOOK_SECRET  whsec_… (Secret) – ohne: Webhook antwortet 503
 *   STRIPE_ALLOW_LIVE      "1" erlaubt Live-Ereignisse (sonst nur Stripe-Testmodus)
 *
 * Kein Klartext-Passwort, kein Klartext-Token in der Datenbank (PBKDF2 bzw. SHA-256).
 * Lokale Trainings-/Ernährungsdaten werden NICHT übertragen – das Konto trägt nur die Lizenz.
 */
import { connect } from 'cloudflare:sockets';

export const PROMO_UNTIL = Date.UTC(2027, 11, 3, 23, 0, 0); // Ende des 03.12.2027 (Europe/Berlin, MEZ)
export const PROMO_LABEL = '03.12.2027';
const D = 86400e3;
export const TRIAL_DAYS = 14;
const PBKDF2_ITER = 100000;          // Höchstwert, den Cloudflare Workers für PBKDF2 erlauben
const SESSION_DAYS = 365;
const VERIFY_HOURS = 24, RESET_MIN = 60;
const MAIL_HOUR_MAX = 60, MAIL_DAY_MAX = 250, MAIL_ACC_DAY = 6, MAIL_GAP_MS = 90e3;

/* ---------------- kleine Helfer ---------------- */
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
export async function sha(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
function randToken(n = 32) { const b = crypto.getRandomValues(new Uint8Array(n)); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function randId() { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; const b = crypto.getRandomValues(new Uint8Array(10)); return 'A' + [...b].map((x) => A[x % A.length]).join(''); }
async function pbkdf2(pw, saltHex, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
function eq(a, b) { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
const normEmail = (e) => String(e || '').trim().toLowerCase();
const emailOk = (e) => e.length >= 6 && e.length <= 254 && /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[a-z]{2,}$/i.test(e);
const pwOk = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 128;
const langOf = (l) => (l === 'en' ? 'en' : 'de');
const appUrl = (env) => (env.APP_URL || 'https://cimi80-hub.github.io/Muskel-coach/');
function fmtDate(ms, lang) { return new Date(ms - 1).toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' }); }
function addMonths(base, m) { const d = new Date(base); d.setUTCMonth(d.getUTCMonth() + m); return d.getTime(); }

/* ---------------- Schema (nur neue Tabellen, bestehende bleiben unverändert) ---------------- */
let ready = false;
export async function acctSchema(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, pw_hash TEXT NOT NULL, pw_salt TEXT NOT NULL, pw_iter INTEGER NOT NULL,
      lang TEXT, created INTEGER NOT NULL, verified INTEGER, blocked INTEGER, promo_eligible INTEGER NOT NULL DEFAULT 0, trial_start INTEGER,
      license_until INTEGER, license_kind TEXT, note TEXT, last_login INTEGER, fails INTEGER NOT NULL DEFAULT 0, lock_until INTEGER)`),
    db.prepare('CREATE INDEX IF NOT EXISTS ix_acc_created ON accounts(created)'),
    db.prepare('CREATE TABLE IF NOT EXISTS sessions (th TEXT PRIMARY KEY, account_id TEXT NOT NULL, created INTEGER NOT NULL, last_seen INTEGER, expires INTEGER NOT NULL, ua TEXT)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ix_sess_acc ON sessions(account_id)'),
    db.prepare('CREATE TABLE IF NOT EXISTS auth_tokens (th TEXT PRIMARY KEY, account_id TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ix_tok_acc ON auth_tokens(account_id, kind)'),
    db.prepare('CREATE TABLE IF NOT EXISTS mail_log (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, kind TEXT NOT NULL, ts INTEGER NOT NULL, ok INTEGER NOT NULL, err TEXT)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ix_mail_ts ON mail_log(ts)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ix_mail_acc ON mail_log(account_id, kind)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS mail_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, log_id INTEGER, account_id TEXT, to_addr TEXT NOT NULL, mime TEXT NOT NULL,
      created INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_try INTEGER NOT NULL, lock_until INTEGER, status TEXT NOT NULL, err TEXT)`),
    db.prepare('CREATE INDEX IF NOT EXISTS ix_outbox ON mail_outbox(status, next_try)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS lic_events (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL,
      until_before INTEGER, until_after INTEGER, actor TEXT, ref TEXT)`),
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS ux_lic_promo ON lic_events(account_id) WHERE kind = 'promo'"),
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS ux_lic_ref ON lic_events(kind, ref) WHERE ref IS NOT NULL AND kind = 'paid'"),
    db.prepare('CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, type TEXT, livemode INTEGER, session TEXT, account_id TEXT, status TEXT, email_hash TEXT)'),
  ]);
  ready = true;
}

/* ---------------- Lizenzmodus (weltweit) ---------------- */
export async function getMode(db, env) {
  const r = await db.prepare("SELECT key, value FROM app_settings WHERE key IN ('license_sale','license_sale_since','accounts_open')").all();
  const m = {}; (r.results || []).forEach((x) => { m[x.key] = x.value; });
  // Registrierung nur offen, wenn freigegeben UND Mailversand eingerichtet (sonst keine Bestätigung möglich)
  const open = m.accounts_open === 1 && !!(env && (env.SMTP_PASS || env.MAIL_DRYRUN === '1'));
  return { mode: m.license_sale === 1 ? 'sale' : 'free', sale_since: m.license_sale_since || null, accounts: open, trial_days: TRIAL_DAYS };
}
export async function setAccountsOpen(db, open) {
  await db.prepare("INSERT INTO app_settings (key,value) VALUES ('accounts_open',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(open ? 1 : 0).run();
}
/* Kundendaten nur mit starkem Admin-Schlüssel (mind. 16 Zeichen, nicht trivial) */
export function strongAdmin(env) {
  const k = String(env.ADMIN_KEY || '');
  return k.length >= 16 && new Set(k).size >= 8;
}
export async function setMode(db, mode) {
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO app_settings (key,value) VALUES ('license_sale',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(mode === 'sale' ? 1 : 0),
    // Erste Aktivierung des Verkaufsmodus merken (Start der 14-Tage-Testphase für Bestandsgeräte ohne Konto) – wird nie überschrieben
    ...(mode === 'sale' ? [db.prepare("INSERT INTO app_settings (key,value) VALUES ('license_sale_since',?) ON CONFLICT(key) DO NOTHING").bind(now)] : []),
    db.prepare("INSERT INTO counters (k, v) VALUES (?, 1) ON CONFLICT(k) DO UPDATE SET v = v + 1").bind('mode-' + mode + '-' + new Date(now).toISOString().slice(0, 10)),
  ]);
  return getMode(db, null);
}

/* ---------------- Konto-Darstellung ---------------- */
function pub(a) {
  return { id: a.id, email: a.email, lang: a.lang || 'de', verified: !!a.verified, blocked: !!a.blocked, created: a.created,
    trial_start: a.trial_start || null, trial_until: a.trial_start ? a.trial_start + TRIAL_DAYS * D : null, license_until: a.blocked ? null : (a.license_until || null), license_kind: a.license_kind || null,
    promo: !!a.promo_eligible, promo_until: PROMO_UNTIL };
}
async function byEmail(db, email) { return db.prepare('SELECT * FROM accounts WHERE email = ?').bind(email).first(); }
async function byId(db, id) { return db.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first(); }

async function newSession(db, accId, req) {
  const t = randToken(32), now = Date.now();
  await db.prepare('INSERT INTO sessions (th, account_id, created, last_seen, expires, ua) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(await sha('s|' + t), accId, now, now, now + SESSION_DAYS * D, String(req.headers.get('User-Agent') || '').slice(0, 120)).run();
  return t;
}
export async function sessionAccount(req, env) {
  const a = req.headers.get('Authorization') || ''; const t = a.startsWith('Bearer ') ? a.slice(7).trim() : '';
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(t)) return null;
  const th = await sha('s|' + t), now = Date.now();
  const s = await env.DB.prepare('SELECT account_id, last_seen, expires FROM sessions WHERE th = ?').bind(th).first();
  if (!s || s.expires < now) return null;
  if (now - (s.last_seen || 0) > D) await env.DB.prepare('UPDATE sessions SET last_seen = ?, expires = ? WHERE th = ?').bind(now, now + SESSION_DAYS * D, th).run();
  const acc = await byId(env.DB, s.account_id); if (!acc) return null;
  return { acc, th };
}
async function newAuthToken(db, accId, kind, ms) {
  const t = randToken(32), now = Date.now();
  await db.batch([
    db.prepare('UPDATE auth_tokens SET used = ? WHERE account_id = ? AND kind = ? AND used IS NULL').bind(now, accId, kind), // ältere Links ungültig
    db.prepare('INSERT INTO auth_tokens (th, account_id, kind, created, expires) VALUES (?, ?, ?, ?, ?)').bind(await sha('t|' + t), accId, kind, now, now + ms),
  ]);
  return t;
}
async function useAuthToken(db, t, kind) {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(String(t || ''))) return { err: 'invalid' };
  const th = await sha('t|' + t), now = Date.now();
  const r = await db.prepare('SELECT * FROM auth_tokens WHERE th = ? AND kind = ?').bind(th, kind).first();
  if (!r) return { err: 'invalid' };
  if (r.used) return { err: 'used', account_id: r.account_id };
  if (r.expires < now) return { err: 'expired', account_id: r.account_id };
  const u = await db.prepare('UPDATE auth_tokens SET used = ? WHERE th = ? AND used IS NULL').bind(now, th).run();
  if (!(u.meta && u.meta.changes)) return { err: 'used', account_id: r.account_id };
  return { account_id: r.account_id };
}

/* ---------------- Lizenzvergabe (doppelt geschützt: eindeutige Indizes + Bedingungen) ---------------- */
async function licEvent(db, accId, kind, before, after, actor, ref) {
  return db.prepare('INSERT OR IGNORE INTO lic_events (account_id, ts, kind, until_before, until_after, actor, ref) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(accId, Date.now(), kind, before || null, after || null, actor || null, ref || null).run();
}
export async function grantPromo(db, acc) {
  if (!acc.promo_eligible || acc.blocked) return null;
  const before = acc.license_until || 0; const after = Math.max(before, PROMO_UNTIL);
  const ev = await licEvent(db, acc.id, 'promo', before, after, 'system', null);
  if (!(ev.meta && ev.meta.changes)) return null; // schon vergeben – keine Doppelvergabe
  await db.prepare("UPDATE accounts SET license_until = ?, license_kind = CASE WHEN COALESCE(license_until,0) >= ? THEN license_kind ELSE 'promo' END WHERE id = ?").bind(after, after, acc.id).run();
  return after;
}
export async function extendLicense(db, accId, { months, until }, kind, actor, ref) {
  const acc = await byId(db, accId); if (!acc) return { err: 'not_found' };
  const now = Date.now(); const before = acc.license_until || 0;
  let after;
  if (until) after = Number(until);
  else after = addMonths(Math.max(now, before), months);
  if (!Number.isFinite(after) || after < 0) return { err: 'invalid' };
  if (ref) { const ev = await licEvent(db, accId, kind, before, after, actor, ref); if (!(ev.meta && ev.meta.changes)) return { err: 'duplicate', until: before }; }
  else await licEvent(db, accId, kind, before, after, actor, null);
  await db.prepare('UPDATE accounts SET license_until = ?, license_kind = ? WHERE id = ?').bind(after, kind, accId).run();
  return { until: after, before };
}

/* ---------------- E-Mail über SMTP (netcup, Port 465, SSL/TLS) ---------------- */
const b64 = (s) => { const b = enc.encode(s); let out = ''; for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(out); };
const wrap76 = (s) => s.replace(/.{1,76}/g, '$&\r\n');
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + b64(s) + '?=');
export function buildMime({ from, fromName, to, subject, text, html, replyTo }) {
  const bnd = 'mc_' + randToken(12); const dom = from.split('@')[1];
  const head = [
    `From: ${/^[\x20-\x7e]*$/.test(fromName) ? '"' + fromName.replace(/["\\]/g, '') + '"' : encWord(fromName)} <${from}>`, `To: <${to}>`, `Subject: ${encWord(subject)}`, `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randToken(18)}@${dom}>`, 'MIME-Version: 1.0', `Reply-To: <${replyTo || from}>`, 'Auto-Submitted: auto-generated',
    `Content-Type: multipart/alternative; boundary="${bnd}"`,
  ];
  const part = (type, body) => `--${bnd}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(body))}`;
  return head.join('\r\n') + '\r\n\r\n' + part('text/plain', text) + '\r\n' + part('text/html', html) + '\r\n--' + bnd + '--\r\n';
}
/* SMTP-Versand. Standard: Port 465 (SSL/TLS). Alternative: Port 587 mit STARTTLS (SMTP_PORT=587).
   Bei SMTP_PORT=auto wird 465 versucht und bei Verbindungsproblemen 587 genommen. */
function smtpSession(sock) {
  let w = sock.writable.getWriter(), r = sock.readable.getReader(); const dec = new TextDecoder(); let buf = '';
  const timeout = (ms, what) => new Promise((_, rej) => setTimeout(() => rej(new Error('smtp_timeout_' + what)), ms));
  let pending = null;
  async function reply(what, ms = 20000) {
    for (;;) {
      const lines = buf.split('\r\n');
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i])) { const code = +lines[i].slice(0, 3); buf = lines.slice(i + 1).join('\r\n'); return { code, msg: lines.slice(0, i + 1).join('\n') }; }
      }
      pending = pending || r.read();
      const { value, done } = await Promise.race([pending, timeout(ms, what)]); pending = null;
      if (done) throw new Error('smtp_closed_' + what);
      buf += dec.decode(value, { stream: true });
    }
  }
  return {
    reply, send: (x) => w.write(enc.encode(x + '\r\n')), raw: (x) => w.write(enc.encode(x)),
    async expect(ok, step, ms) { const x = await reply(step, ms); if (this.trace) this.trace(step + ' ' + x.code); if (!ok.includes(x.code)) throw new Error(`smtp_${step}_${x.code}`); return x; },
    attach(nsock) { w = nsock.writable.getWriter(); r = nsock.readable.getReader(); buf = ''; pending = null; },
    release() { try { w.releaseLock(); r.releaseLock(); } catch (e) {} },
  };
}
async function smtpOnce(env, to, mime, connectFn, port, trace) {
  const t0 = Date.now(); const T = (x) => { if (trace) trace.push(x + '@' + (Date.now() - t0)); };
  const host = env.SMTP_HOST || 'mxf929.netcup.net';
  const user = env.SMTP_USER || 'muskel.coach@cimi3.de', helo = user.split('@')[1] || 'localhost';
  let sock = connectFn({ hostname: host, port }, { secureTransport: port === 465 ? 'on' : 'starttls', allowHalfOpen: false });
  const S = smtpSession(sock); S.trace = T;
  try {
    await S.expect([220], 'greet', 25000);
    await S.send('EHLO ' + helo); await S.expect([250], 'ehlo');
    if (port !== 465) {
      await S.send('STARTTLS'); await S.expect([220], 'starttls');
      S.release(); const tls = sock.startTls(); S.attach(tls); sock = tls;
      await S.send('EHLO ' + helo); await S.expect([250], 'ehlo2');
    }
    await S.send('AUTH LOGIN'); await S.expect([334], 'auth');
    await S.send(b64(user)); await S.expect([334], 'user');
    await S.send(b64(env.SMTP_PASS)); await S.expect([235], 'pass');
    await S.send(`MAIL FROM:<${user}>`); await S.expect([250], 'from');
    await S.send(`RCPT TO:<${to}>`); await S.expect([250, 251], 'rcpt');
    await S.send('DATA'); await S.expect([354], 'data');
    const body = mime.replace(/\r?\n/g, '\r\n').split('\r\n').map((l) => (l.startsWith('.') ? '.' + l : l)).join('\r\n');
    await S.raw(body + '\r\n.\r\n'); await S.expect([250], 'body', 30000);
    await S.send('QUIT'); try { await S.reply('quit', 3000); } catch (e) {}
    return { ok: true, port };
  } finally { S.release(); try { await sock.close(); } catch (e) {} }
}
export async function smtpSend(env, to, mime, connectFn = connect, trace) {
  const want = String(env.SMTP_PORT || '465');
  if (want === 'auto') {
    try { return await smtpOnce(env, to, mime, connectFn, 465, trace); }
    catch (e) { if (trace) trace.push('465 fehlgeschlagen: ' + String(e && e.message)); if (!/timeout_greet|closed_greet|connect|refused|network/i.test(String(e && e.message))) throw e; return await smtpOnce(env, to, mime, connectFn, 587, trace); }
  }
  return smtpOnce(env, to, mime, connectFn, Number(want) || 465, trace);
}
/* Nur Testserver: Verbindungsdiagnose (keine Mail, kein Passwort im Ergebnis) */
export async function smtpDiag(env, port) {
  const t0 = Date.now(); const out = { port, steps: [] };
  try {
    const sock = connect({ hostname: env.SMTP_HOST || 'mxf929.netcup.net', port }, { secureTransport: port === 465 ? 'on' : 'starttls', allowHalfOpen: false });
    const S = smtpSession(sock);
    try {
      const o = await Promise.race([sock.opened.then(() => 'opened'), new Promise((r) => setTimeout(() => r('opened_timeout'), 15000))]); out.steps.push(o + '@' + (Date.now() - t0));
      const g = await S.reply('greet', 25000); out.steps.push('greet ' + g.code + '@' + (Date.now() - t0));
      await S.send('EHLO cimi3.de'); const e = await S.reply('ehlo'); out.steps.push('ehlo ' + e.code);
      if (port !== 465) { await S.send('STARTTLS'); const st = await S.reply('starttls'); out.steps.push('starttls ' + st.code); S.release(); const tls = sock.startTls(); S.attach(tls); await S.send('EHLO cimi3.de'); const e2 = await S.reply('ehlo2'); out.steps.push('ehlo2 ' + e2.code); }
      await S.send('QUIT'); out.ok = true;
    } finally { S.release(); try { await sock.close(); } catch (e) {} }
  } catch (e) { out.error = String(e && e.message || e).slice(0, 120); }
  out.ms = Date.now() - t0; return out;
}

/* Mail-Texte (DE/EN) */
const BRAND = 'Dr. Muskel Coach';
function shell(title, inner, lang) {
  const foot = lang === 'en' ? 'You receive this e-mail because an account was created in the Dr. Muskel Coach app with this address. If that wasn’t you, simply ignore this e-mail.'
    : 'Du bekommst diese E-Mail, weil mit dieser Adresse ein Konto in der App Dr. Muskel Coach angelegt wurde. Warst du das nicht, ignoriere diese E-Mail einfach.';
  return `<!doctype html><html><body style="margin:0;background:#0f1012;font-family:Arial,Helvetica,sans-serif;color:#eaeaea">
<div style="max-width:520px;margin:0 auto;padding:28px 18px"><div style="font-size:20px;font-weight:800;color:#c6ff1a;margin-bottom:14px">💪 ${BRAND}</div>
<div style="background:#1a1c20;border-radius:16px;padding:22px"><h1 style="font-size:20px;margin:0 0 12px;color:#fff">${title}</h1>${inner}</div>
<p style="font-size:12px;color:#8a8f98;margin-top:16px">${foot}</p></div></body></html>`;
}
const btn = (href, label) => `<p style="margin:20px 0"><a href="${href}" style="background:#c6ff1a;color:#111;text-decoration:none;font-weight:800;padding:13px 20px;border-radius:12px;display:inline-block">${label}</a></p><p style="font-size:12px;color:#8a8f98;word-break:break-all">${href}</p>`;
const P = (t) => `<p style="font-size:15px;line-height:1.5;margin:0 0 10px">${t}</p>`;
export function mailContent(kind, lang, d) {
  const en = lang === 'en';
  switch (kind) {
    case 'verify': {
      const s = en ? 'Confirm your e-mail – Dr. Muskel Coach' : 'Bitte bestätige deine E-Mail – Dr. Muskel Coach';
      const promo = d.promo ? (en ? `After confirming, your account automatically gets the <b>full version until ${PROMO_LABEL}</b> – free.` : `Nach der Bestätigung bekommt dein Konto automatisch die <b>Vollversion bis ${PROMO_LABEL}</b> – kostenlos.`) : '';
      const t = en ? `Please confirm your e-mail address to activate your account.\n${d.promo ? `After confirming, your account automatically gets the full version until ${PROMO_LABEL} – free.\n` : ''}\nConfirm: ${d.link}\n\nThe link is valid for ${VERIFY_HOURS} hours and can be used once.`
        : `Bitte bestätige deine E-Mail-Adresse, um dein Konto zu aktivieren.\n${d.promo ? `Nach der Bestätigung bekommt dein Konto automatisch die Vollversion bis ${PROMO_LABEL} – kostenlos.\n` : ''}\nBestätigen: ${d.link}\n\nDer Link gilt ${VERIFY_HOURS} Stunden und nur einmal.`;
      return { s, t, h: shell(en ? 'Confirm your e-mail' : 'E-Mail bestätigen', P(en ? 'Please confirm your e-mail address to activate your account.' : 'Bitte bestätige deine E-Mail-Adresse, um dein Konto zu aktivieren.') + (promo ? P(promo) : '') + btn(d.link, en ? '✅ Confirm e-mail' : '✅ E-Mail bestätigen') + P(`<small style="color:#8a8f98">${en ? `Valid for ${VERIFY_HOURS} hours, single use.` : `Gültig ${VERIFY_HOURS} Stunden, nur einmal verwendbar.`}</small>`), lang) };
    }
    case 'activated': {
      const s = en ? `Your full version is active until ${d.date} 🎉` : `Deine Vollversion ist aktiv bis ${d.date} 🎉`;
      const t = en ? `Congratulations! Your e-mail is confirmed and your account has the full version until ${d.date}.\nIt works on all devices where you sign in with this account. Your training and nutrition data stay stored on each device.\n\nOpen the app: ${d.app}`
        : `Glückwunsch! Deine E-Mail ist bestätigt und dein Konto hat die Vollversion bis ${d.date}.\nSie gilt auf allen Geräten, auf denen du dich mit diesem Konto anmeldest. Deine Trainings- und Ernährungsdaten bleiben auf dem jeweiligen Gerät gespeichert.\n\nApp öffnen: ${d.app}`;
      return { s, t, h: shell(en ? 'Congratulations! 🎉' : 'Glückwunsch! 🎉', P(en ? `Your e-mail is confirmed and your account has the <b>full version until ${d.date}</b>.` : `Deine E-Mail ist bestätigt und dein Konto hat die <b>Vollversion bis ${d.date}</b>.`) + P(en ? 'It works on all devices where you sign in with this account. Your training and nutrition data stay stored on each device.' : 'Sie gilt auf allen Geräten, auf denen du dich mit diesem Konto anmeldest. Deine Trainings- und Ernährungsdaten bleiben auf dem jeweiligen Gerät gespeichert.') + btn(d.app, en ? '💪 Open app' : '💪 App öffnen'), lang) };
    }
    case 'reset': {
      const s = en ? 'Reset your password – Dr. Muskel Coach' : 'Passwort zurücksetzen – Dr. Muskel Coach';
      const t = en ? `You requested a new password. Set it here: ${d.link}\n\nThe link is valid for ${RESET_MIN} minutes and can be used once. If you didn’t request this, ignore this e-mail – your password stays the same.`
        : `Du hast ein neues Passwort angefordert. Hier festlegen: ${d.link}\n\nDer Link gilt ${RESET_MIN} Minuten und nur einmal. Hast du das nicht angefordert, ignoriere diese E-Mail – dein Passwort bleibt unverändert.`;
      return { s, t, h: shell(en ? 'Reset password' : 'Passwort zurücksetzen', P(en ? 'You requested a new password for your account.' : 'Du hast ein neues Passwort für dein Konto angefordert.') + btn(d.link, en ? '🔑 Set new password' : '🔑 Neues Passwort festlegen') + P(`<small style="color:#8a8f98">${en ? `Valid for ${RESET_MIN} minutes, single use. Not you? Just ignore this e-mail.` : `Gültig ${RESET_MIN} Minuten, nur einmal. Nicht du? Ignoriere diese E-Mail einfach.`}</small>`), lang) };
    }
    case 'expiring': {
      const s = en ? `Your full version ends on ${d.date}` : `Deine Vollversion endet am ${d.date}`;
      const body = en ? `Your full version is valid until <b>${d.date}</b> (${d.days} days left). After that, the app continues as the free basic version – your data stays on your device.${d.sale ? ' You can extend anytime in the app under Profile → Full version.' : ' We will let you know in good time how you can extend it.'}`
        : `Deine Vollversion gilt noch bis <b>${d.date}</b> (noch ${d.days} Tage). Danach läuft die App als kostenlose Basis-Version weiter – deine Daten bleiben auf deinem Gerät.${d.sale ? ' Verlängern kannst du jederzeit in der App unter Profil → Vollversion.' : ' Wie du verlängern kannst, sagen wir dir rechtzeitig.'}`;
      return { s, t: body.replace(/<[^>]+>/g, '') + '\n\n' + d.app, h: shell(s, P(body) + btn(d.app, en ? 'Open app' : 'App öffnen'), lang) };
    }
    case 'expired': {
      const s = en ? 'Your full version has ended' : 'Deine Vollversion ist abgelaufen';
      const body = en ? 'Your full version has ended. The app continues as the free basic version and your data stays on your device. You can unlock the full version again in the app under Profile → Full version.'
        : 'Deine Vollversion ist abgelaufen. Die App läuft als kostenlose Basis-Version weiter, deine Daten bleiben auf deinem Gerät. In der App unter Profil → Vollversion kannst du sie wieder freischalten.';
      return { s, t: body + '\n\n' + d.app, h: shell(s, P(body) + btn(d.app, en ? 'Open app' : 'App öffnen'), lang) };
    }
    case 'paid': {
      const s = en ? `Payment received – full version until ${d.date}` : `Zahlung erhalten – Vollversion bis ${d.date}`;
      const body = en ? `Thank you for your purchase! Your account now has the <b>full version until ${d.date}</b>. Simply sign in with this account on your devices.`
        : `Danke für deinen Kauf! Dein Konto hat jetzt die <b>Vollversion bis ${d.date}</b>. Melde dich einfach auf deinen Geräten mit diesem Konto an.`;
      return { s, t: body.replace(/<[^>]+>/g, '') + '\n\n' + d.app, h: shell(en ? 'Thank you! 💪' : 'Danke! 💪', P(body) + btn(d.app, en ? 'Open app' : 'App öffnen'), lang) };
    }
  }
  throw new Error('mail_kind');
}

/* Versand mit Missbrauchsschutz. Testserver: MAIL_REDIRECT schickt alles an das Testpostfach. */
/* Mailversand über Warteschlange: netcup braucht je Mail 10–30 s. Die App bekommt sofort eine Antwort,
   die Mail geht im Hintergrund raus (waitUntil); ein Minuten-Job stellt Liegengebliebenes erneut zu (bis 6 Versuche).
   mail_log.ok: 2 = in Warteschlange, 1 = zugestellt an den Mailserver, 0 = fehlgeschlagen */
const RETRY_MIN = [1, 2, 5, 15, 60, 180];
export async function sendMail(env, acc, kind, data, opt = {}) {
  const db = env.DB, now = Date.now(), lang = langOf(acc.lang); const lkind = opt.logKind || kind;
  const log = (ok, err) => db.prepare('INSERT INTO mail_log (account_id, kind, ts, ok, err) VALUES (?, ?, ?, ?, ?) RETURNING id').bind(acc.id, lkind, now, ok, err || null).first();
  if (!opt.skipLimits) {
    const g = await db.prepare('SELECT SUM(ts > ?) AS h, COUNT(*) AS d FROM mail_log WHERE ts > ? AND ok >= 1').bind(now - 3600e3, now - D).first();
    if ((g.h || 0) >= MAIL_HOUR_MAX || (g.d || 0) >= MAIL_DAY_MAX) { await log(0, 'global_limit'); return { ok: false, error: 'mail_limit' }; }
    const a = await db.prepare('SELECT COUNT(*) AS n, MAX(CASE WHEN kind = ? THEN ts END) AS last FROM mail_log WHERE account_id = ? AND ts > ? AND ok >= 1').bind(kind, acc.id, now - D).first();
    if ((a.n || 0) >= MAIL_ACC_DAY) return { ok: false, error: 'mail_limit' };
    if (a.last && now - a.last < MAIL_GAP_MS) return { ok: false, error: 'mail_wait', wait: Math.ceil((MAIL_GAP_MS - (now - a.last)) / 1000) };
  }
  if (!env.SMTP_PASS && env.MAIL_DRYRUN === '1' && env.STAGING) { await log(1, 'dryrun'); return { ok: true, dryrun: true }; } // nur Testserver ohne Postfach
  if (!env.SMTP_PASS) { await log(0, 'not_configured'); return { ok: false, error: 'mail_not_configured' }; }
  if (typeof data.link === 'function') data = { ...data, link: await data.link() }; // Link erst nach bestandener Prüfung erzeugen (alte Links bleiben sonst gültig)
  const c = mailContent(kind, lang, { ...data, app: appUrl(env) });
  let to = acc.email, subject = c.s;
  const allowTest = env.MAIL_ALLOW_DOMAINS && env.MAIL_ALLOW_DOMAINS.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean).includes(acc.email.split('@')[1]);
  if (env.MAIL_REDIRECT && !allowTest) { subject = `[TEST → ${acc.email}] ` + subject; to = env.MAIL_REDIRECT; }
  else if (env.MAIL_REDIRECT) subject = '[TEST] ' + subject;
  const from = env.SMTP_USER || 'muskel.coach@cimi3.de';
  const L = await log(2, null);
  const row = await db.prepare('INSERT INTO mail_outbox (log_id, account_id, to_addr, mime, created, next_try, status) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(L.id, acc.id, to, buildMime({ from, fromName: BRAND, to, subject, text: c.t, html: c.h }), now, now, 'pending').first();
  const job = deliver(env, row.id, opt.connect);
  if (opt.ctx && opt.ctx.waitUntil) opt.ctx.waitUntil(job.catch(() => {})); else await job.catch(() => {});
  return { ok: true, queued: true };
}
export async function deliver(env, id, connectFn) {
  const db = env.DB, now = Date.now();
  const lock = await db.prepare("UPDATE mail_outbox SET status = 'sending', lock_until = ? WHERE id = ? AND (status = 'pending' OR (status = 'sending' AND lock_until < ?)) RETURNING *").bind(now + 120e3, id, now).first();
  if (!lock) return { skipped: true };
  try {
    await Promise.race([smtpSend(env, lock.to_addr, lock.mime, connectFn || connect), new Promise((_, rej) => setTimeout(() => rej(new Error('smtp_total_timeout')), 90000))]);
    await db.batch([
      db.prepare("UPDATE mail_outbox SET status = 'sent', attempts = attempts + 1, mime = '', err = NULL WHERE id = ?").bind(id), // Inhalt nach Versand löschen
      db.prepare('UPDATE mail_log SET ok = 1, err = NULL WHERE id = ?').bind(lock.log_id),
    ]);
    return { ok: true };
  } catch (e) {
    const err = String(e && e.message || e).slice(0, 80); const n = (lock.attempts || 0) + 1; const final = n >= RETRY_MIN.length;
    await db.batch([
      db.prepare('UPDATE mail_outbox SET status = ?, attempts = ?, next_try = ?, err = ?, mime = CASE WHEN ? THEN \'\' ELSE mime END WHERE id = ?').bind(final ? 'failed' : 'pending', n, Date.now() + RETRY_MIN[Math.min(n - 1, RETRY_MIN.length - 1)] * 60e3, err, final ? 1 : 0, id),
      db.prepare('UPDATE mail_log SET ok = ?, err = ? WHERE id = ?').bind(final ? 0 : 2, err, lock.log_id),
    ]);
    return { ok: false, error: err };
  }
}
export async function processOutbox(env) {
  const db = env.DB; await acctSchema(db); const now = Date.now(); let sent = 0, failed = 0;
  const rows = (await db.prepare("SELECT id FROM mail_outbox WHERE (status = 'pending' AND next_try <= ?) OR (status = 'sending' AND lock_until < ?) ORDER BY id LIMIT 8").bind(now, now).all()).results || [];
  for (const r of rows) { const x = await deliver(env, r.id); if (x.ok) sent++; else if (!x.skipped) failed++; }
  await db.prepare("DELETE FROM mail_outbox WHERE status IN ('sent','failed') AND created < ?").bind(now - 7 * D).run();
  return { sent, failed, checked: rows.length };
}

/* ---------------- öffentliche Konto-Endpunkte ---------------- */
async function body(req) { try { return await req.json(); } catch (e) { return {}; } }
async function limited(h, req, env, kind, max, ms) {
  const k = await h.clientKey(req, env); const n = await h.countSince(env.DB, k, kind, Date.now() - ms);
  return { over: n >= max, hit: () => env.DB.prepare('INSERT INTO rate (k, kind, ts) VALUES (?, ?, ?)').bind(k, kind, Date.now()).run() };
}
async function verifyLink(env, acc) { const t = await newAuthToken(env.DB, acc.id, 'verify', VERIFY_HOURS * 3600e3); return appUrl(env) + '?verify=' + t; }

export async function handleAuth(req, env, url, h) {
  const db = env.DB; await acctSchema(db);
  const J = (d, s) => h.json(req, env, d, s);
  const p = url.pathname, now = Date.now();

  if (p === '/auth/register' && req.method === 'POST') {
    const b = await body(req); const email = normEmail(b.email);
    if (b.website) return J({ ok: false, error: 'invalid' }, 400);
    if (!emailOk(email)) return J({ ok: false, error: 'email' }, 400);
    if (!pwOk(b.password)) return J({ ok: false, error: 'password' }, 400);
    const M0 = await getMode(db, env); if (!M0.accounts) return J({ ok: false, error: 'closed' }, 503);
    const L = await limited(h, req, env, 'reg', Number(env.REG_PER_HOUR || 5), 3600e3); if (L.over) return J({ ok: false, error: 'rate' }, 429);
    await L.hit();
    if (await byEmail(db, email)) return J({ ok: false, error: 'exists' }, 409);
    const { mode } = M0;
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    // Testphase gibt es nur im Verkaufsmodus und beginnt mit dem eigenen ersten Teststart (= Registrierung bzw. ein schon laufender früherer Gerätetest).
    // Sie wird serverseitig gespeichert und nie zurückgesetzt (Neuinstallation, Gerätewechsel, erneutes Umschalten).
    const ts = Number(b.trial_start); const trialStart = mode !== 'sale' ? null : (ts > Date.UTC(2025, 0, 1) && ts <= now ? Math.round(ts) : now);
    const acc = { id: randId(), email, pw_hash: await pbkdf2(b.password, salt, PBKDF2_ITER), pw_salt: salt, pw_iter: PBKDF2_ITER, lang: langOf(b.lang), created: now, promo_eligible: mode === 'free' ? 1 : 0, trial_start: trialStart };
    try {
      await db.prepare('INSERT INTO accounts (id, email, pw_hash, pw_salt, pw_iter, lang, created, promo_eligible, trial_start) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(acc.id, acc.email, acc.pw_hash, acc.pw_salt, acc.pw_iter, acc.lang, acc.created, acc.promo_eligible, acc.trial_start).run();
    } catch (e) { return J({ ok: false, error: 'exists' }, 409); }
    const token = await newSession(db, acc.id, req);
    const m = await sendMail(env, acc, 'verify', { link: () => verifyLink(env, acc), promo: !!acc.promo_eligible }, { skipLimits: false, ctx: h.ctx });
    return J({ ok: true, token, account: pub(acc), mail: m.ok ? 'sent' : m.error, mode });
  }

  if (p === '/auth/login' && req.method === 'POST') {
    const b = await body(req); const email = normEmail(b.email);
    const L = await limited(h, req, env, 'loginfail', 20, 900e3); if (L.over) return J({ ok: false, error: 'rate' }, 429);
    const acc = emailOk(email) ? await byEmail(db, email) : null;
    if (acc && acc.lock_until && acc.lock_until > now) return J({ ok: false, error: 'locked', wait: Math.ceil((acc.lock_until - now) / 60000) }, 429);
    const okPw = acc && typeof b.password === 'string' && b.password.length <= 128 && eq(await pbkdf2(b.password, acc.pw_salt, acc.pw_iter), acc.pw_hash);
    if (!okPw) {
      await L.hit();
      if (acc) { const f = (acc.fails || 0) + 1; await db.prepare('UPDATE accounts SET fails = ?, lock_until = ? WHERE id = ?').bind(f >= 5 ? 0 : f, f >= 5 ? now + 15 * 60e3 : null, acc.id).run(); }
      return J({ ok: false, error: 'credentials' }, 401);
    }
    if (acc.blocked) return J({ ok: false, error: 'blocked' }, 403);
    await db.prepare('UPDATE accounts SET fails = 0, lock_until = NULL, last_login = ? WHERE id = ?').bind(now, acc.id).run();
    return J({ ok: true, token: await newSession(db, acc.id, req), account: pub(acc), ...(await getMode(db, env)) });
  }

  if (p === '/auth/forgot' && req.method === 'POST') { // antwortet immer gleich (keine Konto-Ausspähung)
    const b = await body(req); const email = normEmail(b.email);
    const L = await limited(h, req, env, 'forgot', 8, 3600e3);
    if (!L.over && emailOk(email)) {
      await L.hit();
      const acc = await byEmail(db, email);
      if (acc && !acc.blocked) await sendMail(env, acc, 'reset', { link: async () => appUrl(env) + '?reset=' + await newAuthToken(db, acc.id, 'reset', RESET_MIN * 60e3) }, { ctx: h.ctx });
    }
    return J({ ok: true });
  }

  if (p === '/auth/reset' && req.method === 'POST') {
    const b = await body(req);
    if (!pwOk(b.password)) return J({ ok: false, error: 'password' }, 400);
    const L = await limited(h, req, env, 'tokfail', 20, 3600e3); if (L.over) return J({ ok: false, error: 'rate' }, 429);
    const r = await useAuthToken(db, b.token, 'reset'); if (r.err) { await L.hit(); return J({ ok: false, error: r.err }, 400); }
    const acc = await byId(db, r.account_id); if (!acc || acc.blocked) return J({ ok: false, error: 'blocked' }, 403);
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    await db.batch([
      db.prepare('UPDATE accounts SET pw_hash = ?, pw_salt = ?, pw_iter = ?, fails = 0, lock_until = NULL, verified = COALESCE(verified, ?) WHERE id = ?').bind(await pbkdf2(b.password, salt, PBKDF2_ITER), salt, PBKDF2_ITER, now, acc.id),
      db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(acc.id), // alle Geräte abmelden
    ]);
    // Reset-Link beweist den Besitz der E-Mail → zählt als Bestätigung
    const fresh = await byId(db, acc.id); const granted = !acc.verified ? await grantPromo(db, fresh) : null;
    const after = await byId(db, acc.id);
    return J({ ok: true, token: await newSession(db, acc.id, req), account: pub(after), granted: granted || null });
  }

  if (p === '/auth/verify' && req.method === 'POST') {
    const b = await body(req);
    const L = await limited(h, req, env, 'tokfail', 20, 3600e3); if (L.over) return J({ ok: false, error: 'rate' }, 429);
    const r = await useAuthToken(db, b.token, 'verify');
    if (r.err) {
      await L.hit();
      if (r.err === 'used' && r.account_id) { const a = await byId(db, r.account_id); if (a && a.verified) return J({ ok: true, already: true, account: pub(a) }); }
      return J({ ok: false, error: r.err }, 400);
    }
    const acc = await byId(db, r.account_id); if (!acc) return J({ ok: false, error: 'invalid' }, 400);
    if (acc.blocked) return J({ ok: false, error: 'blocked' }, 403);
    if (!acc.verified) await db.prepare('UPDATE accounts SET verified = ? WHERE id = ? AND verified IS NULL').bind(now, acc.id).run();
    const granted = await grantPromo(db, { ...acc, verified: now });
    const after = await byId(db, acc.id);
    if (granted) await sendMail(env, after, 'activated', { date: fmtDate(granted, after.lang) }, { skipLimits: true, ctx: h.ctx });
    return J({ ok: true, granted: granted || null, account: pub(after) });
  }

  // ab hier: angemeldet
  const s = await sessionAccount(req, env);
  if (!s) return J({ ok: false, error: 'auth' }, 401);
  const acc = s.acc;
  if (p === '/auth/me' && req.method === 'GET') return J({ ok: true, account: pub(acc), ...(await getMode(db, env)) });
  if (p === '/auth/logout' && req.method === 'POST') { await db.prepare('DELETE FROM sessions WHERE th = ?').bind(s.th).run(); return J({ ok: true }); }
  if (p === '/auth/resend' && req.method === 'POST') {
    if (acc.blocked) return J({ ok: false, error: 'blocked' }, 403);
    if (acc.verified) return J({ ok: true, already: true, account: pub(acc) });
    const m = await sendMail(env, acc, 'verify', { link: () => verifyLink(env, acc), promo: !!acc.promo_eligible }, { ctx: h.ctx });
    return J({ ok: m.ok, error: m.error, wait: m.wait }, m.ok ? 200 : 429);
  }
  if (p === '/auth/trial' && req.method === 'POST') { // erster Teststart eines bestehenden Kontos im Verkaufsmodus – einmalig
    const M = await getMode(db, env);
    if (M.mode === 'sale' && acc.verified && !acc.blocked && !acc.trial_start) await db.prepare('UPDATE accounts SET trial_start = ? WHERE id = ? AND trial_start IS NULL').bind(now, acc.id).run();
    return J({ ok: true, account: pub(await byId(db, acc.id)) });
  }
  if (p === '/auth/lang' && req.method === 'POST') { const b = await body(req); await db.prepare('UPDATE accounts SET lang = ? WHERE id = ?').bind(langOf(b.lang), acc.id).run(); return J({ ok: true }); }
  return J({ ok: false, error: 'not_found' }, 404);
}

/* ---------------- Stripe-Webhook (nur signierte Ereignisse) ---------------- */
async function hmacHex(secret, msg) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
export async function stripeWebhook(req, env, h) {
  const J = (d, s) => h.json(req, env, d, s);
  if (!env.STRIPE_WEBHOOK_SECRET) return J({ ok: false, error: 'not_configured' }, 503);
  const raw = await req.text(); const sig = req.headers.get('Stripe-Signature') || '';
  const parts = {}; sig.split(',').forEach((kv) => { const [k, v] = kv.split('='); (parts[k] = parts[k] || []).push(v); });
  const t = Number((parts.t || [])[0]);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return J({ ok: false, error: 'timestamp' }, 400);
  const exp = await hmacHex(env.STRIPE_WEBHOOK_SECRET, `${t}.${raw}`);
  if (!(parts.v1 || []).some((v) => eq(v, exp))) return J({ ok: false, error: 'signature' }, 400);
  let ev; try { ev = JSON.parse(raw); } catch (e) { return J({ ok: false, error: 'json' }, 400); }
  const db = env.DB; await acctSchema(db);
  if (ev.livemode && env.STRIPE_ALLOW_LIVE !== '1') return J({ ok: true, ignored: 'livemode' });
  if (ev.type !== 'checkout.session.completed' && ev.type !== 'checkout.session.async_payment_succeeded') return J({ ok: true, ignored: ev.type });
  const ses = (ev.data && ev.data.object) || {};
  const first = await db.prepare('INSERT OR IGNORE INTO stripe_events (id, ts, type, livemode, session, status) VALUES (?, ?, ?, ?, ?, ?)').bind(String(ev.id), Date.now(), ev.type, ev.livemode ? 1 : 0, String(ses.id || ''), 'received').run();
  if (!(first.meta && first.meta.changes)) return J({ ok: true, duplicate: true });
  const setStatus = (st, acc) => db.prepare('UPDATE stripe_events SET status = ?, account_id = ? WHERE id = ?').bind(st, acc || null, String(ev.id)).run();
  if (ses.payment_status !== 'paid') { await setStatus('unpaid'); return J({ ok: true, status: 'unpaid' }); }
  const ref = String(ses.client_reference_id || '');
  const acc = /^A[A-Z0-9]{10}$/.test(ref) ? await byId(db, ref) : null;
  if (!acc) { // nicht zuordenbar → für Kundenverwaltung festhalten (nur Hash der E-Mail)
    const em = normEmail(ses.customer_details && ses.customer_details.email);
    await db.prepare('UPDATE stripe_events SET status = ?, email_hash = ? WHERE id = ?').bind('unmatched', em ? await sha('e|' + em) : null, String(ev.id)).run();
    return J({ ok: true, status: 'unmatched' });
  }
  const months = Math.max(1, Math.min(24, Number(env.PAID_MONTHS || 12)));
  const r = await extendLicense(db, acc.id, { months }, 'paid', 'stripe', String(ses.id || ev.id));
  if (r.err === 'duplicate') { await setStatus('duplicate', acc.id); return J({ ok: true, duplicate: true }); }
  await setStatus('granted', acc.id);
  const after = await byId(db, acc.id);
  await sendMail(env, after, 'paid', { date: fmtDate(r.until, after.lang) }, { skipLimits: true, ctx: h.ctx });
  return J({ ok: true, status: 'granted', until: r.until });
}

/* ---------------- Kundenverwaltung (nur mit Admin-Schlüssel) ---------------- */
const FILTERS = {
  verified: 'verified IS NOT NULL', unverified: 'verified IS NULL', blocked: 'blocked IS NOT NULL',
  licensed: 'license_until > :now AND blocked IS NULL', expired: 'license_until IS NOT NULL AND license_until <= :now',
  nolicense: 'license_until IS NULL', promo: "license_kind = 'promo'", paid: "license_kind = 'paid'", manual: "license_kind = 'manual'",
};
function where(url) {
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 80);
  const f = url.searchParams.get('f'); const now = Date.now();
  const w = [], b = [];
  if (q) { w.push('(email LIKE ? OR id = ?)'); b.push('%' + q.replace(/[%_]/g, '') + '%', q.toUpperCase()); }
  if (FILTERS[f]) w.push(FILTERS[f].replace(/:now/g, String(now)));
  return { sql: w.length ? 'WHERE ' + w.join(' AND ') : '', b };
}
const COLS = 'id, email, lang, created, verified, blocked, promo_eligible, trial_start, license_until, license_kind, note, last_login';
export async function handleAdminAccounts(req, env, url, h) {
  const db = env.DB; await acctSchema(db);
  const J = (d, s) => h.json(req, env, d, s);
  const p = url.pathname, now = Date.now();
  if (!strongAdmin(env)) return J({ ok: false, error: 'admin_key_weak', min: 16 }, 403);
  if (p === '/admin/accounts-open' && req.method === 'POST') {
    const b = await body(req); if (typeof b.open !== 'boolean') return J({ ok: false, error: 'invalid' }, 400);
    if (b.open && !env.SMTP_PASS && env.MAIL_DRYRUN !== '1') return J({ ok: false, error: 'mail_not_configured' }, 409);
    await setAccountsOpen(db, b.open); return J({ ok: true, ...(await getMode(db, env)) });
  }
  if (p === '/admin/test/smtp' && req.method === 'GET') { // NUR Testserver: Verbindungsdiagnose 465/587
    if (!env.STAGING) return J({ ok: false, error: 'not_found' }, 404);
    const out = { ok: true, r465: await smtpDiag(env, 465), r587: await smtpDiag(env, 587) };
    if (url.searchParams.get('send') === '1' && env.MAIL_REDIRECT) { // Testmail NUR ans Testpostfach
      for (const port of [465, 587]) {
        const tr = []; const t0 = Date.now();
        try { await smtpOnce(env, env.MAIL_REDIRECT, buildMime({ from: env.SMTP_USER || 'muskel.coach@cimi3.de', fromName: BRAND, to: env.MAIL_REDIRECT, subject: '[TEST] SMTP-Diagnose Port ' + port, text: 'Diagnose', html: '<p>Diagnose</p>' }), connect, port, tr); out['send' + port] = { ok: true, ms: Date.now() - t0, trace: tr }; }
        catch (e) { out['send' + port] = { ok: false, ms: Date.now() - t0, error: String(e && e.message), trace: tr }; }
      }
    }
    return J(out);
  }
  if (p === '/admin/test/clock' && req.method === 'POST') { // NUR Testserver: Zeitpunkte setzen, um Wochen-Szenarien zu prüfen
    if (!env.STAGING) return J({ ok: false, error: 'not_found' }, 404);
    const b = await body(req);
    if (b.sale_since) await db.prepare("INSERT INTO app_settings (key,value) VALUES ('license_sale_since',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(Number(b.sale_since)).run();
    if (b.account_id && 'trial_start' in b) await db.prepare('UPDATE accounts SET trial_start = ? WHERE id = ?').bind(b.trial_start == null ? null : Number(b.trial_start), String(b.account_id)).run();
    if ('accounts_open' in b) await setAccountsOpen(db, !!b.accounts_open);
    return J({ ok: true, ...(await getMode(db, env)) });
  }
  if (p === '/admin/accounts' && req.method === 'GET') {
    const { sql, b } = where(url);
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50)), offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const [list, total, sum, mails, stripe] = await Promise.all([
      db.prepare(`SELECT ${COLS} FROM accounts ${sql} ORDER BY created DESC LIMIT ? OFFSET ?`).bind(...b, limit, offset).all(),
      db.prepare(`SELECT COUNT(*) AS n FROM accounts ${sql}`).bind(...b).first(),
      db.prepare(`SELECT COUNT(*) AS all_n, SUM(verified IS NOT NULL) AS verified, SUM(license_until > ? AND blocked IS NULL) AS licensed, SUM(license_kind='promo') AS promo, SUM(license_kind='paid') AS paid, SUM(blocked IS NOT NULL) AS blocked FROM accounts`).bind(now).first(),
      db.prepare('SELECT SUM(ok = 1) AS ok, SUM(ok = 0) AS fail, SUM(ok = 2) AS queued FROM mail_log WHERE ts > ?').bind(now - D).first(),
      db.prepare("SELECT COUNT(*) AS n FROM stripe_events WHERE status = 'unmatched'").first(),
    ]);
    return J({ ok: true, items: list.results || [], total: total.n || 0, summary: sum, mail24h: mails, stripeUnmatched: stripe.n || 0, ...(await getMode(db, env)), mailConfigured: !!env.SMTP_PASS, adminStrong: true, promoUntil: PROMO_UNTIL });
  }
  if (p === '/admin/accounts.csv' && req.method === 'GET') {
    const { sql, b } = where(url);
    const rows = (await db.prepare(`SELECT ${COLS} FROM accounts ${sql} ORDER BY created DESC LIMIT 20000`).bind(...b).all()).results || [];
    const iso = (v) => (v ? new Date(v).toISOString() : '');
    const cell = (v) => { let s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const head = ['id', 'email', 'sprache', 'registriert', 'bestaetigt', 'gesperrt', 'aktion_berechtigt', 'test_start', 'lizenz_bis', 'lizenz_art', 'notiz', 'letzte_anmeldung'];
    const csv = '﻿' + [head.join(';')].concat(rows.map((r) => [r.id, r.email, r.lang, iso(r.created), iso(r.verified), iso(r.blocked), r.promo_eligible ? 'ja' : 'nein', iso(r.trial_start), iso(r.license_until), r.license_kind || '', r.note || '', iso(r.last_login)].map(cell).join(';'))).join('\r\n');
    return new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="kunden-' + new Date().toISOString().slice(0, 10) + '.csv"', 'Cache-Control': 'no-store', ...h.cors(req, env) } });
  }
  if (p === '/admin/run-reminders' && req.method === 'POST') return J({ ok: true, ...(await reminders(env, h.ctx)) });
  const m = p.match(/^\/admin\/accounts\/(A[A-Z0-9]{10})$/);
  if (m && req.method === 'GET') {
    const acc = await db.prepare(`SELECT ${COLS} FROM accounts WHERE id = ?`).bind(m[1]).first(); if (!acc) return J({ ok: false, error: 'not_found' }, 404);
    const [ev, ml, ss] = await Promise.all([
      db.prepare('SELECT ts, kind, until_before, until_after, actor, ref FROM lic_events WHERE account_id = ? ORDER BY ts DESC LIMIT 50').bind(m[1]).all(),
      db.prepare('SELECT ts, kind, ok, err FROM mail_log WHERE account_id = ? ORDER BY ts DESC LIMIT 30').bind(m[1]).all(),
      db.prepare('SELECT COUNT(*) AS n, MAX(last_seen) AS last FROM sessions WHERE account_id = ? AND expires > ?').bind(m[1], now).first(),
    ]);
    return J({ ok: true, account: acc, events: ev.results || [], mails: ml.results || [], sessions: ss });
  }
  if (m && req.method === 'POST') {
    const b = await body(req); const id = m[1];
    const acc = await byId(db, id); if (!acc) return J({ ok: false, error: 'not_found' }, 404);
    const note = String(b.note || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 200);
    switch (b.action) {
      case 'grant': {
        const months = Math.round(Number(b.months));
        const until = b.until ? Date.parse(b.until + (String(b.until).length === 10 ? 'T23:00:00Z' : '')) : null;
        if (!until && !(months >= 1 && months <= 24)) return J({ ok: false, error: 'months' }, 400);
        if (until && !Number.isFinite(until)) return J({ ok: false, error: 'date' }, 400);
        const r = await extendLicense(db, id, until ? { until } : { months }, 'manual', 'admin', null);
        if (note) await db.prepare('UPDATE accounts SET note = ? WHERE id = ?').bind(note, id).run();
        return J({ ok: !r.err, ...r });
      }
      case 'revoke': await licEvent(db, id, 'revoke', acc.license_until, null, 'admin', null); await db.prepare('UPDATE accounts SET license_until = NULL, license_kind = NULL WHERE id = ?').bind(id).run(); return J({ ok: true });
      case 'block': await db.batch([db.prepare('UPDATE accounts SET blocked = ? WHERE id = ?').bind(now, id), db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(id)]); await licEvent(db, id, 'block', acc.license_until, acc.license_until, 'admin', null); return J({ ok: true });
      case 'unblock': await db.prepare('UPDATE accounts SET blocked = NULL WHERE id = ?').bind(id).run(); await licEvent(db, id, 'unblock', acc.license_until, acc.license_until, 'admin', null); return J({ ok: true });
      case 'verify': {
        if (!acc.verified) await db.prepare('UPDATE accounts SET verified = ? WHERE id = ?').bind(now, id).run();
        const g = await grantPromo(db, { ...acc, verified: now }); return J({ ok: true, granted: g });
      }
      case 'resend': {
        if (acc.verified) return J({ ok: false, error: 'already' }, 400);
        const r = await sendMail(env, acc, 'verify', { link: () => verifyLink(env, acc), promo: !!acc.promo_eligible }, { ctx: h.ctx });
        return J({ ok: r.ok, error: r.error }, r.ok ? 200 : 429);
      }
      case 'note': await db.prepare('UPDATE accounts SET note = ? WHERE id = ?').bind(note || null, id).run(); return J({ ok: true });
      case 'delete': // Kontolöschung (Datenschutz-Anfrage, Testkonten): Konto, Sitzungen, Links und Lizenzverlauf; Mailprotokoll anonymisiert
        await db.batch([
          db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(id), db.prepare('DELETE FROM auth_tokens WHERE account_id = ?').bind(id),
          db.prepare('DELETE FROM lic_events WHERE account_id = ?').bind(id), db.prepare('UPDATE mail_log SET account_id = NULL WHERE account_id = ?').bind(id),
          db.prepare('UPDATE stripe_events SET account_id = NULL WHERE account_id = ?').bind(id), db.prepare('DELETE FROM accounts WHERE id = ?').bind(id),
        ]);
        return J({ ok: true, deleted: id });
    }
    return J({ ok: false, error: 'action' }, 400);
  }
  if (p === '/admin/payments' && req.method === 'GET') {
    const r = await db.prepare('SELECT id, ts, type, livemode, session, account_id, status FROM stripe_events ORDER BY ts DESC LIMIT 100').all();
    return J({ ok: true, items: r.results || [] });
  }
  return null;
}

/* ---------------- tägliche Hinweise zum Lizenzablauf (Cron) ---------------- */
export async function reminders(env, ctx) {
  const db = env.DB; await acctSchema(db);
  const now = Date.now(); const { mode } = await getMode(db, env); let sent = 0, skipped = 0;
  const steps = [['exp30', 30], ['exp7', 7]];
  for (const [kind, days] of steps) {
    const rows = (await db.prepare(`SELECT * FROM accounts WHERE verified IS NOT NULL AND blocked IS NULL AND license_until > ? AND license_until <= ?
      AND NOT EXISTS (SELECT 1 FROM mail_log m WHERE m.account_id = accounts.id AND m.kind = ? || ':' || accounts.license_until AND m.ok >= 1) LIMIT 40`).bind(now, now + days * D, kind).all()).results || [];
    for (const a of rows) {
      if (kind === 'exp30' && a.license_until - now <= 7 * D) { skipped++; continue; } // 7-Tage-Hinweis genügt
      const r = await sendMail(env, { ...a }, 'expiring', { date: fmtDate(a.license_until, a.lang), days: Math.ceil((a.license_until - now) / D), sale: mode === 'sale' }, { skipLimits: true, logKind: kind + ':' + a.license_until, ctx });
      if (r.ok) sent++;
    }
  }
  const ex = (await db.prepare(`SELECT * FROM accounts WHERE verified IS NOT NULL AND blocked IS NULL AND license_until <= ? AND license_until > ?
      AND NOT EXISTS (SELECT 1 FROM mail_log m WHERE m.account_id = accounts.id AND m.kind = 'expired:' || accounts.license_until AND m.ok >= 1) LIMIT 40`).bind(now, now - 3 * D).all()).results || [];
  for (const a of ex) {
    const r = await sendMail(env, { ...a }, 'expired', {}, { skipLimits: true, logKind: 'expired:' + a.license_until, ctx });
    if (r.ok) sent++;
  }
  await db.prepare('DELETE FROM auth_tokens WHERE expires < ?').bind(now - 30 * D).run();
  await db.prepare('DELETE FROM sessions WHERE expires < ?').bind(now).run();
  return { sent, skipped };
}
