/* Dr. Muskel Coach – Umzug der Gerätedaten (alte Adresse → drmuskelcoach.com, oder neues Gerät)
 * Packt alle App-Daten dieses Browsers ein (localStorage mit mc_- und dmc_-Schlüsseln + IndexedDB mit Fotos und Ernährungstagebuch),
 * lädt sie komprimiert ins eigene Konto (Cloudflare, nur mit Anmeldung) und packt sie auf der neuen Adresse wieder aus.
 * Das Paket wird serverseitig spätestens nach 60 Tagen gelöscht. */
(function (G) {
  'use strict';
  const API = () => String(G.MC_API || 'https://muskel-coach-server.cimi80.workers.dev').replace(/\/$/, '');
  const LS_RE = /^(mc_|dmc_)/;
  // nicht mitnehmen: Sitzung (die neue Adresse bekommt eine eigene), Installationsstatus, Entwickler-/Testschalter, Caches
  const LS_SKIP = ['mc_acct', 'mc_api_test', 'mc_dev_api', 'mc_installed', 'mc_inst_pop', 'mc_move_done', 'mc_move_ask'];
  const IDB_KEEP = ['mc_meta', 'mc_photos', 'dmc-food-personal', 'dmc-fs-ref'];
  const PART = 900000, MAXPARTS = 40;

  /* ---------- Werte kodieren (Blob/Date/Binärdaten JSON-tauglich machen) ---------- */
  const b64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  async function enc(v) {
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Date) return { __mcD: v.toISOString() };
    if (typeof Blob !== 'undefined' && v instanceof Blob) return { __mcB: b64(await v.arrayBuffer()), t: v.type || '' };
    if (v instanceof ArrayBuffer) return { __mcAB: b64(v) };
    if (ArrayBuffer.isView(v)) return { __mcTA: v.constructor.name, b: b64(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)) };
    if (Array.isArray(v)) { const o = []; for (const x of v) o.push(await enc(x)); return o; }
    const o = {}; for (const k of Object.keys(v)) o[k] = await enc(v[k]); return o;
  }
  function dec(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(dec);
    if ('__mcD' in v) return new Date(v.__mcD);
    if ('__mcB' in v) return new Blob([unb64(v.__mcB)], { type: v.t || '' });
    if ('__mcAB' in v) return unb64(v.__mcAB).buffer;
    if ('__mcTA' in v) { const C = G[v.__mcTA] || Uint8Array; const u = unb64(v.b); return new C(u.buffer); }
    const o = {}; for (const k of Object.keys(v)) o[k] = dec(v[k]); return o;
  }

  /* ---------- IndexedDB ---------- */
  const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  async function dbNames() {
    try { if (indexedDB.databases) return (await indexedDB.databases()).map((d) => d.name).filter((n) => IDB_KEEP.includes(n)); } catch (e) {}
    return IDB_KEEP.slice(); // ältere Browser: bekannte Namen versuchen
  }
  function openExisting(name) {
    return new Promise((res) => {
      let created = false;
      const r = indexedDB.open(name);
      r.onupgradeneeded = () => { created = true; }; // gab es nicht → leer, wieder löschen
      r.onsuccess = () => { const db = r.result; if (created) { db.close(); try { indexedDB.deleteDatabase(name); } catch (e) {} res(null); } else res(db); };
      r.onerror = () => res(null);
    });
  }
  async function dumpDb(name) {
    const db = await openExisting(name); if (!db) return null;
    const out = { name, version: db.version, stores: [] };
    for (const sn of Array.from(db.objectStoreNames)) {
      const tx = db.transaction(sn, 'readonly'), st = tx.objectStore(sn);
      const info = { name: sn, keyPath: st.keyPath, autoIncrement: st.autoIncrement, indexes: [], rows: [] };
      for (const ix of Array.from(st.indexNames)) { const i = st.index(ix); info.indexes.push({ name: ix, keyPath: i.keyPath, unique: i.unique, multiEntry: i.multiEntry }); }
      const raw = await new Promise((res, rej) => { const rows = []; const c = st.openCursor(); c.onsuccess = () => { const cur = c.result; if (cur) { rows.push([cur.primaryKey, cur.value]); cur.continue(); } else res(rows); }; c.onerror = () => rej(c.error); });
      for (const [k, v] of raw) info.rows.push([await enc(k), await enc(v)]);
      out.stores.push(info);
    }
    db.close(); return out;
  }
  async function restoreDb(d) {
    const cur = await new Promise((res) => { const r = indexedDB.open(d.name); r.onsuccess = () => { const v = r.result.version; r.result.close(); res(v); }; r.onerror = () => res(1); r.onupgradeneeded = () => {}; });
    const ver = Math.max(cur + 1, d.version || 1);
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open(d.name, ver);
      r.onupgradeneeded = () => {
        const db = r.result, tx = r.transaction;
        for (const s of d.stores) {
          const st = db.objectStoreNames.contains(s.name) ? tx.objectStore(s.name) : db.createObjectStore(s.name, { keyPath: s.keyPath === null ? undefined : s.keyPath, autoIncrement: !!s.autoIncrement });
          for (const ix of s.indexes) if (!st.indexNames.contains(ix.name)) st.createIndex(ix.name, ix.keyPath, { unique: !!ix.unique, multiEntry: !!ix.multiEntry });
        }
      };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    for (const s of d.stores) {
      const tx = db.transaction(s.name, 'readwrite'), st = tx.objectStore(s.name);
      st.clear();
      for (const [k, v] of s.rows) { if (st.keyPath === null) st.put(dec(v), dec(k)); else st.put(dec(v)); }
      await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
    }
    db.close();
  }

  /* ---------- Paket bauen / auspacken ---------- */
  function hasData() {
    try { for (const k of ['mc_log', 'mc_plan', 'mc_prof', 'mc_body']) { const v = localStorage.getItem(k); if (v && v !== '[]' && v !== '{}' && v !== 'null') return true; } } catch (e) {}
    return false;
  }
  async function snapshot() {
    const ls = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (LS_RE.test(k) && !LS_SKIP.includes(k)) ls[k] = localStorage.getItem(k); }
    const idb = [];
    for (const n of await dbNames()) { try { const d = await dumpDb(n); if (d) idb.push(d); } catch (e) {} }
    return { app: 'muskel-coach', v: 1, ts: Date.now(), from: location.origin, ls, idb };
  }
  async function restore(snap) {
    if (!snap || snap.app !== 'muskel-coach') throw new Error('format');
    for (const [k, v] of Object.entries(snap.ls || {})) { if (LS_RE.test(k) && !LS_SKIP.includes(k)) { try { localStorage.setItem(k, v); } catch (e) {} } }
    for (const d of (snap.idb || [])) { if (IDB_KEEP.includes(d.name)) await restoreDb(d); }
    try { localStorage.setItem('mc_move_done', String(Date.now())); } catch (e) {}
  }

  /* ---------- Komprimieren ---------- */
  async function gz(text) {
    if (typeof CompressionStream === 'undefined') return 'J' + btoa(unescape(encodeURIComponent(text)));
    const s = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
    return 'G' + b64(await new Response(s).arrayBuffer());
  }
  async function ungz(data) {
    if (data[0] === 'J') return decodeURIComponent(escape(atob(data.slice(1))));
    const s = new Blob([unb64(data.slice(1))]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(s).text();
  }
  async function hashOf(text) { try { const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)); return b64(h).slice(0, 22); } catch (e) { return ''; } }

  /* ---------- Server ---------- */
  async function call(method, path, body, token) {
    const h = { 'Content-Type': 'application/json' }; if (token) h.Authorization = 'Bearer ' + token;
    for (let a = 0; a < 3; a++) {
      try {
        const r = await fetch(API() + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
        const j = await r.json().catch(() => ({})); j._st = r.status;
        if (r.status >= 500 && a < 2) { await new Promise((z) => setTimeout(z, 1200 * (a + 1))); continue; }
        return j;
      } catch (e) { if (a === 2) return { ok: false, error: 'net', _st: 0 }; await new Promise((z) => setTimeout(z, 1500 * (a + 1))); }
    }
  }
  async function upload(token, onProgress) {
    const snap = await snapshot(); const text = JSON.stringify(snap); const data = await gz(text); const hash = await hashOf(text);
    const n = Math.ceil(data.length / PART) || 1;
    if (n > MAXPARTS) return { ok: false, error: 'too_big', size: data.length };
    for (let i = 0; i < n; i++) {
      const j = await call('POST', '/move/put', { i, n, data: data.slice(i * PART, (i + 1) * PART), ts: snap.ts, hash }, token);
      if (!j || !j.ok) return { ok: false, error: (j && j.error) || 'server', status: j && j._st };
      if (onProgress) onProgress((i + 1) / n);
    }
    return { ok: true, size: data.length, ts: snap.ts };
  }
  async function meta(token) { return call('GET', '/move/meta', null, token); }
  async function download(token, onProgress) {
    const m = await meta(token); if (!m || !m.ok) return { ok: false, error: (m && m.error) || 'server', status: m && m._st };
    if (!m.has) return { ok: false, error: 'none' };
    let data = '';
    for (let i = 0; i < m.parts; i++) {
      const j = await call('GET', '/move/part?i=' + i, null, token);
      if (!j || !j.ok) return { ok: false, error: (j && j.error) || 'server' };
      data += j.data; if (onProgress) onProgress((i + 1) / m.parts);
    }
    return { ok: true, snap: JSON.parse(await ungz(data)), ts: m.ts };
  }
  const handoff = (token) => call('POST', '/move/handoff', null, token);
  const claim = (code) => call('POST', '/move/claim', { code });
  const done = (token) => call('POST', '/move/done', null, token);
  // Konto-Eintrag wie in der App (ACCT.fromPub) aus /auth/me bauen
  async function accountFor(token) {
    const j = await call('GET', '/auth/me', null, token); if (!j || !j.ok || !j.account) return null;
    const p = j.account;
    const a = { t: token, id: p.id, e: p.email, v: p.verified ? 1 : 0, b: p.blocked ? 1 : 0, lu: p.license_until || 0, lk: p.license_kind || '', ts: p.trial_start || 0, pr: p.promo ? 1 : 0, at: Date.now() };
    try { if (j.mode) localStorage.setItem('mc_lic', JSON.stringify({ mode: j.mode, sale_since: +j.sale_since || 0, accounts: !!j.accounts, at: Date.now() })); } catch (e) {}
    return a;
  }
  async function login(email, password) { return call('POST', '/auth/login', { email, password }); }
  async function register(email, password, lang) { return call('POST', '/auth/register', { email, password, lang: lang || 'de', website: '' }); }

  G.MC_MOVE = { snapshot, restore, upload, download, meta, handoff, claim, done, accountFor, login, register, hasData, _enc: enc, _dec: dec, _gz: gz, _ungz: ungz };
})(typeof window !== 'undefined' ? window : globalThis);
