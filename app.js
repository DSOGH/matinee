import { Engine, ByteStore, blobStore, parseSubs, PlayError } from './engine.js';
import { norm, parse as readName, prefixes, alike, place, folders, HOME, ARCS } from './match.js';

const VERSION = 'December 29, 2026 (c)';   // shown in Settings

/* What this page is running, so it can tell when the website has something newer. */
const CODE = ['./', 'style.css', 'app.js', 'engine.js', 'match.js', 'link.gs', 'manifest.webmanifest'], EXTRA = ['vendor/mediabunny.js', 'icons/icon-180.png'];
const running = Promise.all(CODE.map(f => fetch(f).then(r => r.ok ? r.text() : null).catch(() => null)));

/* ================= helpers ================= */
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const ico = n => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const hue = s => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const clock = s => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
const mins = s => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`; };
const gb = n => n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.round(n / 1e6) + ' MB';
const pic = u => /^(https:\/\/|blob:)/.test(u || '') ? esc(u) : '';
const big = u => (u || '').replace('/poster/small/', '/poster/medium/');
const wait = ms => new Promise(r => setTimeout(r, ms));
let tt; const toast = (t, ms = 2600) => { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => e.classList.remove('on'), ms); };
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') { e.target.dispatchEvent(new Event('gone')); e.target.parentElement?.classList.add('noimg'); if (e.target.classList.contains('logo')) e.target.outerHTML = `<h2>${esc(e.target.alt)}</h2>`; } }, true);

/* ================= saved on this phone ================= */
const db = new Promise(r => { try { const q = indexedDB.open('matinee', 1 /* old name kept: renaming it would lose everything saved */); q.onupgradeneeded = () => q.result.createObjectStore('kv'); q.onsuccess = () => r(q.result); q.onerror = () => r(null); } catch { r(null); } });
const get = async k => { const d = await db; return d && new Promise(r => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => r(q.result); q.onerror = () => r(); }); };
const put = async (k, v) => { const d = await db; return d && new Promise(r => { try { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = t.onerror = t.onabort = () => r(); } catch { r(); } }); };

// m: file -> [type, titleId, season, episode, changed, name, year]   type: m movie, s show, x hidden, o other
// p: file -> [position, length, changed, watched]
const S = { link: '', files: {}, subs: [], m: {}, p: {}, meta: {}, tried: {}, guess: {}, art: {}, prefs: {}, synced: 0 };
const KEYS = Object.keys(S);
const later = {}; const save = k => { clearTimeout(later[k]); later[k] = setTimeout(() => put(k, S[k]), 250); };

/* ================= Google Drive ================= */
const VIDEO = /\.(mkv|mp4|m4v|mov|webm|ts|m2ts|mts|avi|wmv|flv|mpg|mpeg)$/i, SUBS = /\.(srt|vtt)$/i;
class LinkError extends Error {}
let tok = null, tokP = null;
async function askLink(a, link = S.link) {
  let r, t;
  try { r = await fetch(`${link}?a=${a}&n=${Date.now()}`, { credentials: 'omit', signal: AbortSignal.timeout?.(30000) }); t = await r.text(); }
  catch { throw new LinkError(navigator.onLine === false ? 'You’re offline.' : 'Google didn’t let the app in. In step 3, check that “Who has access” is set to Anyone.'); }
  try { return JSON.parse(t); } catch { throw new LinkError('That link answered, but not the right way. Check that you pasted the whole script and that “Who has access” is Anyone.'); }
}
function token(fresh) {
  if (tok && !fresh && Date.now() - tok.at < 45 * 6e4) return tok.t;
  return tokP ||= askLink('token').then(d => { if (!d.token) throw new LinkError('The link didn’t return access.'); tok = { t: d.token, at: Date.now() }; return tok.t; }).finally(() => { tokP = null; });
}
const HOSTS = ['https://www.googleapis.com/drive/v3/', 'https://content.googleapis.com/drive/v3/'];
function driveError(status, text) {
  let why = {}; try { why = JSON.parse(text).error || {}; } catch {}
  const code = why.errors?.[0]?.reason || '';
  let msg = why.message || 'Google Drive error ' + status, fatal = status < 500 && status !== 429 && status !== 401 && !/rateLimit/i.test(code);
  if (/accessNotConfigured|SERVICE_DISABLED/.test(code + text)) msg = 'Step 2 was missed: add “Google Drive API” under Services in your script, then deploy again.';
  else if (status === 404) msg = 'This file isn’t in your Drive anymore.';
  else if (/downloadQuota/i.test(code)) msg = 'Google paused downloads of this file for now because it was downloaded a lot. In Google Drive, make a copy of it and play the copy, or try again tomorrow.';
  else if (/abus/i.test(code)) msg = 'Google flagged this file and won’t let apps download it.';
  else if (/cannotDownload|insufficientFilePermissions/i.test(code)) msg = 'The person who shared this file turned off downloads.';
  return Object.assign(new Error(msg), { fatal, status, reason: code || status });
}
async function drive(path, opt = {}, again, host = 0) {
  const t = await token(again);
  const r = await fetch(HOSTS[host] + path, { ...opt, cache: 'no-store', headers: { ...opt.headers, Authorization: 'Bearer ' + t } });
  if (r.ok) return r;
  if (r.status === 401 && !again) return drive(path, opt, true, host);
  throw driveError(r.status, await r.text().catch(() => ''));
}
// Four ways to get a piece of a video. If one fails on this phone, the next try uses another,
// and the one that works is remembered.
let route = 0, shownAt = 0, noRange = false; const WAYS = ['stream', 'piece', 'stream 2', 'piece 2'];
const driveStore = f => new ByteStore(f.size, async (s, e, signal, tries = 0) => {
  const soon = 900 - (Date.now() - shownAt); if (soon > 0) await wait(soon);   // iOS drops requests made the instant an app wakes
  const way = (route + tries) % 4, host = way > 1 ? 1 : 0, path = `files/${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`, good = () => { route = way; };
  const missed = () => { noRange = true; return new Error('Got the whole file instead of a piece'); };
  try {
    if (way % 2 === 0) {
      const r = await drive(path, { headers: { Range: `bytes=${s}-${e - 1}` }, signal }, false, host);
      if (r.status !== 206 && s > 0) { r.body?.cancel().catch(() => {}); throw missed(); }
      return { body: r.body, good };
    }
    const end = Math.min(e, s + (2 << 20)), t = await token(tries > 4);
    const buf = await new Promise((ok, no) => {
      const x = new XMLHttpRequest(); x.open('GET', HOSTS[host] + path); x.responseType = 'arraybuffer'; x.timeout = 40000;
      x.setRequestHeader('Authorization', 'Bearer ' + t); x.setRequestHeader('Range', `bytes=${s}-${end - 1}`);
      x.onload = () => x.status === 206 || (x.status === 200 && s === 0) ? ok(x.response) : x.status === 200 ? no(missed()) : no(driveError(x.status, new TextDecoder().decode(x.response || new ArrayBuffer(0))));
      x.onerror = () => no(new Error('Blocked or dropped')); x.ontimeout = () => no(new Error('Too slow')); x.onabort = () => no(new DOMException('stopped', 'AbortError'));
      signal.addEventListener('abort', () => x.abort(), { once: true }); x.send();
    });
    return { body: new Blob([buf]).stream(), end: s + buf.byteLength, good };
  } catch (x) { if (x.status === 401) tok = null; x.where ||= WAYS[way]; throw x; }
});
async function listAll(q, fields) {
  let out = [], page = '';
  do {
    const u = new URLSearchParams({ q, fields: `nextPageToken,files(${fields})`, pageSize: '1000', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
    if (page) u.set('pageToken', page);
    const d = await (await drive('files?' + u, { signal: AbortSignal.timeout?.(30000) })).json();
    out = out.concat(d.files || []); page = d.nextPageToken || '';
  } while (page && out.length < 20000);
  return out;
}

// Sound, subtitle, speed and fill choices ride along with the watch spots.
const PREF = '~prefs';
function savePrefs() { S.prefs.at = Date.now(); save('prefs'); S.p[PREF] = [S.prefs, 0, S.prefs.at, 0]; mark('p', PREF); }
function takePrefs() { const p = S.p[PREF]; if (p && p[2] > (S.prefs.at || 0) && p[0] && typeof p[0] === 'object') { S.prefs = { ...p[0], at: p[2] }; save('prefs'); } }
let syncing = false;
async function sync(loud) {
  if (!S.link || syncing) return;
  syncing = true;
  try {
    const [files, folders, cloud] = await Promise.all([
      listAll(`trashed=false and (mimeType contains 'video/' or mimeType='application/x-matroska' or mimeType='application/x-subrip' or mimeType='text/vtt' or name contains 'mkv' or name contains 'srt' or name contains 'vtt')`,
        'id,name,size,mimeType,createdTime,parents,videoMediaMetadata(durationMillis,height)'),
      listAll(`trashed=false and mimeType='application/vnd.google-apps.folder'`, 'id,name,parents'),
      askLink('load').catch(() => null),
    ]);
    const fo = Object.fromEntries(folders.map(f => [f.id, f])), next = {}; S.subs = [];
    for (const f of files) {
      if (SUBS.test(f.name)) { S.subs.push({ id: f.id, name: f.name, dir: f.parents?.[0] || '' }); continue; }
      if (!f.size || !(VIDEO.test(f.name) || f.mimeType?.startsWith('video/'))) continue;
      const d1 = fo[f.parents?.[0]], d2 = fo[d1?.parents?.[0]];
      next[f.id] = { id: f.id, name: f.name, size: +f.size, at: Date.parse(f.createdTime) || 0, dir: d1?.id || f.parents?.[0] || '', up: [d1?.name || '', d2?.name || ''], dur: (f.videoMediaMetadata?.durationMillis || 0) / 1000, h: f.videoMediaMetadata?.height || 0 };
    }
    S.files = next; S.synced = Date.now();
    if (cloud) for (const [k, t] of [['m', 4], ['p', 2]]) for (const id in cloud[k] || {}) if (!S[k][id] || cloud[k][id][t] > S[k][id][t]) S[k][id] = cloud[k][id];
    takePrefs();
    ['files', 'subs', 'm', 'p', 'synced'].forEach(save);
    render(); const sorted = await autoMatch(); render(); if (sorted && !loud) toast(`Sorted ${sorted} video${sorted > 1 ? 's' : ''}`, 4000); await fillMeta();
    if (loud) toast('Your library is up to date');
  } catch (e) { if (loud || !Object.keys(S.files).length) toast(e.message, 5000); }
  finally { syncing = false; render(); }
}
// Changes go to the phone right away and to your Google link shortly after.
const dirty = { m: {}, p: {} }; let pushT;
function mark(k, id) { dirty[k][id] = S[k][id]; save(k); if (!S.link || id.startsWith('local:')) return; pushT ||= setTimeout(push, k === 'm' ? 3000 : 25000); }
async function push(now) {
  clearTimeout(pushT); pushT = null;
  if (!S.link) return;
  const b = {}; for (const k of ['m', 'p']) { const e = Object.entries(dirty[k]).filter(([id]) => !id.startsWith('local:')); if (e.length) b[k] = Object.fromEntries(e); dirty[k] = {}; }
  if (!b.m && !b.p) return;
  const body = JSON.stringify(b);
  try { await fetch(S.link, { method: 'POST', body, credentials: 'omit', keepalive: !!now && body.length < 6e4 }); }
  catch { for (const k in b) dirty[k] = { ...b[k], ...dirty[k] }; if (!now) pushT = setTimeout(push, 60000); }
}

/* ================= names -> titles ================= */
// Reading a name can depend on its neighbours, so results are kept until the file list changes.
let readFor = null, readAs = null, near = null;
function parse(f) {
  if (readFor !== S.files) { readFor = S.files; readAs = new Map(); near = {}; for (const x of Object.values(S.files)) for (const p of prefixes(x)) near[p] = (near[p] || 0) + 1; }
  let g = readAs.get(f.id); if (!g) readAs.set(f.id, g = readName(f, k => near[k] || 0));
  return g;
}
const base = id => id.split('~')[0];                       // a fan edit is "tt123~recut"
const variant = (hit, fan) => fan ? { ...hit, id: `${base(hit.id)}~${norm(fan).replace(/ /g, '')}`, name: `${hit.name} ${fan}` } : hit;
const seasonName = (t, s) => (t.id.includes('~') && s && ARCS[norm(t.name)]?.[s - 1]?.[2]) || (s ? 'Season ' + s : 'Specials');
const CINE = 'https://v3-cinemeta.strem.io/';
async function lookup(type, q) {
  q = q.trim(); if (!q) return [];
  const r = await fetch(`${CINE}catalog/${type === 's' ? 'series' : 'movie'}/top/search=${encodeURIComponent(q)}.json`);
  if (!r.ok) throw new Error('The movie database isn’t answering right now.');
  return ((await r.json()).metas || []).filter(x => /^tt\d+$/.test(x.id)).map(x => ({ id: x.id, type, name: x.name, year: parseInt(x.releaseInfo || x.year) || 0, poster: x.poster }));
}
const metaBusy = {};
async function meta(type, id) {
  id = base(id);
  const have = S.meta[id];
  if (!/^tt\d+$/.test(id) || (have && Date.now() - have.at < (type === 's' ? 7 : 60) * 864e5)) return have;
  return metaBusy[id] ||= (async () => {
    try {
      const x = (await (await fetch(`${CINE}meta/${type === 's' ? 'series' : 'movie'}/${id}.json`)).json()).meta;
      if (!x) return have;
      const e = {}; if (type === 's') for (const v of x.videos || []) e[`${v.season}.${v.episode ?? v.number}`] = [v.name || v.title || '', v.thumbnail || '', (v.overview || v.description || '').slice(0, 260)];
      S.meta[id] = { at: Date.now(), name: x.name, year: parseInt(x.releaseInfo || x.year) || 0, poster: x.poster, bg: x.background, logo: x.logo, text: x.description || '', genres: (x.genres || x.genre || []).slice(0, 4), cast: (x.cast || []).slice(0, 6), run: x.runtime || '', rate: x.imdbRating || '', eps: e };
      save('meta'); return S.meta[id];
    } catch { return have; } finally { delete metaBusy[id]; }
  })();
}
async function pool(list, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) await fn(list[i++]); })); }
function assign(f, type, hit, s = 0, e = 0) { S.m[f.id] = [type, hit.id, s, e, Date.now(), hit.name, hit.year || 0]; mark('m', f.id); }
// Finds a title even when it's misspelled: the plain search first, then the start of each word,
// then TVmaze or Wikipedia, which both correct typos.
const askJSON = async u => { try { const r = await fetch(u); return r.ok ? await r.json() : null; } catch { return null; } };
async function find(type, title) {
  const all = new Map(), add = l => l.forEach(h => all.has(h.id) || all.set(h.id, { ...h, n: all.size }));
  const best = () => Math.max(0, ...[...all.values()].map(h => alike(title, h.name)));
  add(await lookup(type, title));
  if (best() < .9) { const w = norm(title).split(' '), short = w.map(x => x.length > 5 ? x.slice(0, Math.ceil(x.length * .6)) : x).join(' '); if (short !== w.join(' ')) add(await lookup(type, short).catch(() => [])); }
  if (best() < .9) {
    const q = encodeURIComponent(title); let names = [];
    if (type === 's') names = ((await askJSON(`https://api.tvmaze.com/search/shows?q=${q}`)) || []).slice(0, 3).map(x => x.show?.name);
    if (!names.length) {
      const wiki = 'https://en.wikipedia.org/w/api.php?format=json&origin=*&', kind = type === 's' ? 'tv series' : 'film';
      names = ((await askJSON(`${wiki}action=opensearch&profile=fuzzy&limit=5&search=${q}`)) || [])[1] || [];
      const s = (await askJSON(`${wiki}action=query&list=search&srinfo=suggestion&srprop=&srlimit=3&srsearch=${q}%20${encodeURIComponent(kind)}`))?.query;
      names = [s?.searchinfo?.suggestion?.replace(new RegExp(` ${kind}$`), ''), ...names, ...(s?.search || []).map(x => x.title)];
    }
    names = [...new Set(names.filter(Boolean).map(x => x.replace(/ \([^)]*\)$/, '')))].filter(x => alike(title, x) >= .6).sort((x, y) => alike(title, y) - alike(title, x)).slice(0, 2);
    for (const x of names) add(await lookup(type, x).catch(() => []));
  }
  return [...all.values()];
}
function choose(g, hits) {
  let top = null;
  for (const h of hits) {
    const like = alike(g.title, h.name), gap = g.year && h.year ? Math.abs(g.year - h.year) : null;
    const score = like - Math.min(h.n, 20) * .008 + (gap === null ? 0 : gap === 0 ? .06 : gap === 1 ? .03 : g.type === 's' ? -.06 : -.22);
    if (!top || score > top.score) top = { h, like, gap, score };
  }
  if (!top || top.like < .62 || top.score < .5) return null;
  const a = norm(g.title), b = norm(top.h.name);
  const sure = !g.edit && ((top.like >= .99 && (top.gap === null || top.gap <= 1 || g.type === 's')) || (top.gap === 0 && (a.startsWith(b) || b.startsWith(a))));
  return { hit: top.h, sure };
}
const keyOf = g => g.type + '|' + norm(g.title) + (g.type === 'm' ? '|' + g.year : '') + (g.edit ? '~' + g.edit : '');
// Puts files under a title. Seasons and episodes come from the names.
async function settle(files, type, hit, fan) {
  const h = variant(hit, type === 's' ? fan : '');
  if (type === 'm') { files.forEach(f => assign(f, 'm', h)); return files.length; }
  const m = await meta('s', hit.id);
  for (const x of place(files.map(f => ({ f, g: parse(f) })), m?.eps, !!fan, h.name)) assign(x.f, 's', h, x.s, x.e);
  return files.length;
}
// Tries the name, then the folder it's in, then a shorter name, then movie instead of show.
async function hunt(g, list) {
  let hits = await find(g.type, g.title), got = choose(g, hits); if (got) return { ...got, type: g.type };
  const strict = (h, title) => { const x = choose({ ...g, title }, h); return x && alike(title, x.hit.name) >= .9 ? { ...x, sure: false, type: g.type } : null; };
  if (g.type === 's' || list.length < 3) for (const d of folders(list[0])) if ((got = strict(await find(g.type, d.title), d.title))) return got;
  const w = g.title.split(' ');
  for (let n = w.length - 1; n >= Math.max(2, w.length - 3); n--) { const t = w.slice(0, n).join(' '); if ((got = strict((await lookup(g.type, t)).map((h, n) => ({ ...h, n })), t))) return got; }
  if (g.type === 's' && list.length === 1) { const x = choose({ ...g, type: 'm' }, await find('m', g.title)); if (x && alike(g.title, x.hit.name) >= .9) return { ...x, sure: false, type: 'm' }; }
  return null;
}
async function autoMatch() {
  const week = Date.now() - 7 * 864e5, groups = {}, known = {}; let n = 0, sorted = 0;
  if (S.tried.v !== 3) { S.tried = { v: 3 }; S.guess = {}; await resort(); }   // the sorter got better, so go over everything once
  for (const f of Object.values(S.files)) {
    const m = S.m[f.id], g = parse(f);
    if (m && !loose(f.id)) { if (m[0] === 's' && g.type === 's' && /^tt/.test(m[1])) (known[keyOf(g)] ||= []).push(m); continue; }
    if (m?.[0] === 'u' || (m && S.tried[f.id] > week)) continue;
    if (!m && g.type === 'm' && (HOME.test(f.name) || (f.dur && f.dur < 480))) { S.m[f.id] = ['o', '', 0, 0, 1, '', 0]; continue; }
    (groups[keyOf(g)] ||= { g, list: [] }).list.push(f);
  }
  save('m');
  await pool(Object.entries(groups), 4, async ([key, { g, list }]) => {
    try {
      // You already have this show, so new episodes just join it.
      const mine = known[key]?.find(m => !!g.edit === m[1].includes('~'));
      if (mine) { await settle(list, 's', { id: base(mine[1]), name: g.edit ? mine[5].replace(new RegExp(` ${g.edit}$`), '') : mine[5], year: mine[6] }, g.edit); sorted += list.length; return; }
      const got = await hunt(g, list);
      if (got) {
        const fan = got.type === 's' ? g.edit : '', h = variant(got.hit, fan);
        await settle(list, got.type, got.hit, fan);
        if (!got.sure) { const id = got.type + '|' + h.id; S.guess[id] = { type: got.type, hit: { id: got.hit.id, name: got.hit.name, year: got.hit.year, poster: got.hit.poster }, fan, ids: [...new Set([...(S.guess[id]?.ids || []), ...list.map(f => f.id)])] }; }
      } else {
        // Nothing fits, so it still gets sorted under its own name, and is looked up again next week.
        const plain = { id: `auto:${g.type}${norm(g.title)}${g.year || ''}`, name: g.title, year: g.year };
        await settle(list, g.type, plain, g.type === 's' ? g.edit : ''); list.forEach(f => { S.tried[f.id] = Date.now(); });
      }
      sorted += list.length;
    } catch (x) { console.warn(x); } finally { if (++n % 6 === 0) render(); }
  });
  carrySpots(); save('tried'); save('guess'); return sorted;
}
// Puts episodes of shows you already have in the right order again. With all=false it only touches
// shows that are clearly mixed up: two different numbers in one spot, or a fan edit under the original.
async function resort(all) {
  const shows = {}; let n = 0;
  for (const f of Object.values(S.files)) { const m = S.m[f.id]; if (m?.[0] === 's') (shows[m[1]] ||= []).push(f); }
  for (const id in shows) {
    const list = shows[id], fans = list.filter(f => parse(f).edit && !id.includes('~') && /^tt/.test(id)), rest = list.filter(f => !fans.includes(f)), m0 = S.m[list[0].id];
    if (fans.length) await settle(fans, 's', { id, name: m0[5], year: m0[6] }, parse(fans[0]).edit), n += fans.length;
    const spots = {}; const mixed = rest.some(f => { const m = S.m[f.id], g = parse(f), k = m[2] + '.' + m[3]; if (g.e === null) return false; const clash = k in spots && spots[k] !== g.s + '.' + g.e; spots[k] = g.s + '.' + g.e; return clash; });
    const todo = rest.filter(f => parse(f).e !== null || parse(f).rest);
    if (todo.length && (all || mixed)) {
      const eps = id.includes('~') ? null : (await meta('s', id))?.eps;
      for (const x of place(todo.map(f => ({ f, g: parse(f) })), eps, id.includes('~'), m0[5])) if (!x.loose && (S.m[x.f.id][2] !== x.s || S.m[x.f.id][3] !== x.e)) { const m = [...S.m[x.f.id]]; m[2] = x.s; m[3] = x.e; m[4] = Date.now(); S.m[x.f.id] = m; mark('m', x.f.id); n++; }
    }
  }
  return n;
}
async function fillMeta() { let n = 0; await pool(titles().filter(t => !S.meta[base(t.id)]), 4, async t => { await meta(t.type, t.id); if (++n % 6 === 0) render(); }); }

/* ================= library ================= */
// Older copies of the same episode step aside: higher version first, then newest upload, then biggest.
const newer1 = (a, b) => (parse(b).ver || 1) - (parse(a).ver || 1) || b.at - a.at || b.size - a.size;
const natural = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
function titles() {
  const by = {};
  for (const f of Object.values(S.files)) {
    const m = S.m[f.id]; if (!m || (m[0] !== 'm' && m[0] !== 's')) continue;
    const t = by[m[1]] ||= { id: m[1], type: m[0], name: m[5], year: m[6], files: [], old: {}, at: 0 };
    t.files.push({ ...f, s: m[2], e: m[3] }); t.at = Math.max(t.at, f.at);
  }
  return Object.values(by).map(t => {
    let x = S.meta[base(t.id)] || {}; const tt = base(t.id), art = artURL[t.id] || {};
    if (tt !== t.id) x = { ...x, name: t.name, logo: '', eps: {} };
    if (t.type === 's') {
      const spot = {}; for (const f of t.files) (spot[`${f.s}.${f.e}`] ||= []).push(f);
      t.files = Object.values(spot).map(l => { if (l.length > 1) { l.sort(newer1); t.old[l[0].id] = l.slice(1); } return l[0]; });
    }
    t.files.sort((a, b) => (a.s || 999) - (b.s || 999) || a.e - b.e || newer1(a, b) || natural(a, b));
    return { genres: [], cast: [], eps: {}, text: '', ...x, ...t, name: x.name || t.name, year: x.year || t.year, logo: x.logo, poster: art.p || x.poster || (/^tt/.test(tt) ? `https://images.metahub.space/poster/small/${tt}/img` : ''), bg: art.b || x.bg || (/^tt/.test(tt) ? `https://images.metahub.space/background/medium/${tt}/img` : art.p || '') };
  });
}
// When a newer copy takes over, it picks up where you were in the old one.
function carrySpots() { for (const t of titles()) for (const id in t.old) if (!S.p[id]) { const p = t.old[id].map(f => S.p[f.id]).filter(Boolean).sort((a, b) => b[2] - a[2])[0]; if (p) { S.p[id] = [...p]; mark('p', id); } } }
const epNum = f => f.s === 0 && f.e >= 100 ? '' : f.e % 1 && Math.abs(f.e % 1 - .1) < .01 ? String(Math.floor(f.e)) : String(+(+f.e).toFixed(1));
const tag = f => f.s === 0 ? 'Special' + (epNum(f) ? ' ' + epNum(f) : '') : `S${f.s} E${epNum(f)}`;
const titleOf = id => titles().find(t => t.id === id);
const loose = id => { const m = S.m[id]; return !m || m[0] === 'u' || (m[1] || '').startsWith('auto:'); };   // no real cover yet
const unmatched = () => Object.values(S.files).filter(f => loose(f.id)).sort((a, b) => b.at - a.at);
const frac = f => { const p = S.p[f.id]; return !p ? 0 : p[3] ? 1 : p[1] ? p[0] / p[1] : 0; };
const epName = (t, f) => t.eps?.[`${f.s}.${f.e}`]?.[0] || parse(f).rest || (parse(f).alt ? 'Alternate cut' : epNum(f) ? `${f.s ? 'Episode' : 'Special'} ${epNum(f)}` : f.name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[[{][^\]}]*[\]}]/g, '').replace(/[._]+/g, ' ').trim());
// What the Play button should start.
function upNext(t) {
  if (t.type === 'm') { const f = t.files.slice().sort((a, b) => (S.p[b.id]?.[2] || 0) - (S.p[a.id]?.[2] || 0))[0]; return { f, on: frac(f) > 0 && frac(f) < 1, at: S.p[f.id]?.[2] || 0 }; }
  let i = -1, at = 0; t.files.forEach((f, k) => { const p = S.p[f.id]; if (p && p[2] > at) { at = p[2]; i = k; } });
  if (i < 0) return { f: t.files.find(f => f.s > 0) || t.files[0], on: false, at: 0 };
  if (frac(t.files[i]) < 1) return { f: t.files[i], on: true, at };
  const cur = t.files[i], n = t.files.slice(i + 1).find(f => f.s !== cur.s || f.e !== cur.e);
  return n ? { f: n, on: true, at } : { f: t.files[0], on: false, at: 0 };
}
const watching = ts => ts.map(t => ({ t, ...upNext(t) })).filter(x => x.on).sort((a, b) => b.at - a.at);

/* ================= pieces ================= */
const poster = (t, bar) => `<button class="poster" data-open="${esc(t.id)}" aria-label="${esc(t.name)}" style="--h:${hue(t.name)}"><span class="alt">${esc(t.name)}</span>${pic(t.poster) ? `<img loading="lazy" decoding="async" src="${pic(big(t.poster))}" alt="">` : ''}${bar ? `<div class="bar"><i style="width:${bar * 100}%"></i></div>` : ''}</button>`;
const rail = (name, items, more) => items ? `<section class="row"><header><h3>${esc(name)}</h3>${more ? `<button data-tab="${more}">See all</button>` : ''}</header><div class="rail">${items}</div></section>` : '';
const still = ({ t, f }) => {
  const p = S.p[f.id], left = p && !p[3] ? p[1] - p[0] : 0, ep = t.type === 's';
  return `<button class="still" data-play="${esc(f.id)}" style="--h:${hue(t.name)}"><img loading="lazy" src="${pic(ep && t.eps?.[`${f.s}.${f.e}`]?.[1] || t.bg)}" alt=""><span class="tag glass">${ico('play')}<b>${esc(t.name)}</b><small>${ep ? `${tag(f)}${left ? ' · ' : ''}` : ''}${left ? mins(left) + ' left' : ep ? ' · Up next' : ''}</small>${left ? `<span class="bar"><i style="width:${frac(f) * 100}%"></i></span>` : ''}</span></button>`;
};
const logo = t => pic(t.logo) ? `<img class="logo" src="${pic(t.logo)}" alt="${esc(t.name)}">` : `<h2>${esc(t.name)}</h2>`;
const facts = (...a) => `<div class="facts">${a.filter(Boolean).map(x => `<span>${esc(x)}</span>`).join('')}</div>`;
const playLabel = (t, n) => (n.on && S.p[n.f.id] && !S.p[n.f.id][3] ? 'Resume' : 'Play') + (t.type === 's' ? ' ' + tag(n.f) : '');
let amb = ''; const ambient = u => { u = pic(u); if (u === amb) return; amb = u; $('#ambient').innerHTML = u ? `<img src="${u}" alt="">` : ''; };

/* ================= screens ================= */
let tab = 'home', genre = '', query = '', pages = {};
const gear = `<button class="glass round" data-go="settings" aria-label="Settings">${ico('gear')}</button>`;
const guesses = () => Object.entries(S.guess).map(([k, g]) => [k, { ...g, ids: g.ids.filter(id => S.files[id] && S.m[id]?.[1] === variant(g.hit, g.fan).id) }]).filter(([, g]) => g.ids.length);
function nudge() {
  const g = guesses().length, n = new Set(unmatched().map(f => keyOf(parse(f)))).size;
  const card = (go, k, b, s) => `<button class="nudge glass" data-go="${go}"><em>${k}</em><div><b>${b}</b><small>${s}</small></div>${ico('chev')}</button>`;
  return (g ? card('review', g, 'Sorted by best guess', 'Take a quick look when you like') : '') + (n ? card('sort', n, 'Without a cover', 'Tap to choose, or add your own') : '');
}
const screens = {
  home() {
    const ts = titles(), on = watching(ts), fresh = ts.slice().sort((a, b) => b.at - a.at);
    if (!ts.length) return `<div class="view"><div class="head"><h1>Flicks</h1>${gear}</div>${nudge()}<div class="empty">${syncing ? '<div class="spinner"></div><b>Looking through your Drive</b>Covers will appear here as they’re found.' : '<b>No movies yet</b>Add videos to your Google Drive and they’ll show up here.<br><button class="solid" data-go="refresh">Check again</button>'}</div></div>`;
    const top = on[0]?.t || fresh.find(t => t.bg) || fresh[0], n = upNext(top);
    ambient(top.poster);
    const count = {}; ts.forEach(t => t.genres.forEach(g => (count[g] ||= []).push(t)));
    const gs = Object.entries(count).filter(([, l]) => l.length > 3).sort((a, b) => b[1].length - a[1].length).slice(0, 5);
    return `<div class="view"><div class="head over"><span class="mark">Flicks</span>${gear}</div>
      <section class="hero"><div class="art"><img src="${pic(top.bg)}" alt=""></div>${logo(top)}
      ${facts(top.type === 's' ? 'Show' : 'Movie', top.genres[0], top.year || '')}
      <div class="acts"><button class="solid" data-play="${esc(n.f.id)}">${ico('play')}${playLabel(top, n)}</button><button class="cap glass" data-open="${esc(top.id)}">Details</button></div></section>
      ${rail('Continue watching', on.slice(0, 15).map(still).join(''))}${nudge()}
      ${rail('Recently added', fresh.slice(0, 18).map(t => poster(t)).join(''))}
      ${rail('Movies', ts.filter(t => t.type === 'm').sort(az).slice(0, 18).map(t => poster(t)).join(''), 'movies')}
      ${rail('Shows', ts.filter(t => t.type === 's').sort(az).slice(0, 18).map(t => poster(t)).join(''), 'shows')}
      ${gs.map(([g, l]) => rail(g, l.slice(0, 18).map(t => poster(t)).join(''))).join('')}</div>`;
  },
  list(type) {
    let ts = titles().filter(t => t.type === type).sort(az);
    const gs = [...new Set(ts.flatMap(t => t.genres))].sort(); if (genre && !gs.includes(genre)) genre = '';
    if (genre) ts = ts.filter(t => t.genres.includes(genre));
    ambient(ts[0]?.poster);
    return `<div class="view"><div class="head"><h1>${type === 'm' ? 'Movies' : 'Shows'}</h1>${gear}</div>
      ${gs.length > 1 ? `<div class="chips"><button data-genre="" class="${genre ? '' : 'on'}">All</button>${gs.map(g => `<button data-genre="${esc(g)}" class="${g === genre ? 'on' : ''}">${esc(g)}</button>`).join('')}</div>` : ''}
      ${ts.length ? `<div class="grid">${ts.map(t => poster(t, t.type === 'm' && frac(t.files[0]) < 1 && frac(t.files[0]))).join('')}</div>` : `<div class="empty"><b>Nothing here yet</b>${type === 'm' ? 'Movies' : 'Shows'} from your Drive will land here.</div>`}${nudge()}</div>`;
  },
  movies: () => screens.list('m'), shows: () => screens.list('s'),
  search: () => `<div class="view"><div class="stick"><label class="field glass">${ico('search')}<input id="q" type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" placeholder="Movies, shows, actors" value="${esc(query)}"><button data-clear aria-label="Clear" ${query ? '' : 'hidden'}>${ico('x')}</button></label></div><div id="hits">${hits()}</div></div>`,
};
const az = (a, b) => a.name.replace(/^(the|a|an) /i, '').localeCompare(b.name.replace(/^(the|a|an) /i, ''), undefined, { numeric: true }) || a.year - b.year;
function hits() {
  const ts = titles(), q = norm(query);
  if (!q) {
    const by = {}; ts.forEach(t => t.genres.forEach(g => (by[g] ||= []).push(t)));
    const used = new Set(), l = Object.entries(by).sort((a, b) => b[1].length - a[1].length).slice(0, 12);
    return l.length ? `<div class="tiles">${l.map(([g, x]) => { const t = x.find(y => !used.has(y.id)) || x[0]; used.add(t.id); return `<button data-q="${esc(g)}" style="--h:${hue(g)}"><img loading="lazy" src="${pic(t.bg)}" alt=""><span>${esc(g)}</span></button>`; }).join('')}</div>` : '';
  }
  const w = q.split(' '), score = t => {
    const n = norm(t.name);
    if (n === q) return 9; if (n.startsWith(q)) return 8; if (w.every(x => (' ' + n).includes(' ' + x))) return 6; if (n.includes(q)) return 5;
    if (t.genres.some(g => norm(g).startsWith(q))) return 3; if (t.cast.some(c => (' ' + norm(c)).includes(' ' + q))) return 3; if (q === String(t.year)) return 2;
    return t.files.some(f => norm(f.name).includes(q)) ? 1 : 0;
  };
  const found = ts.map(t => [score(t), t]).filter(x => x[0]).sort((a, b) => b[0] - a[0] || az(a[1], b[1])).slice(0, 40).map(([, t]) => {
    const who = t.cast.filter(c => (' ' + norm(c)).includes(' ' + q))[0];
    return `<button class="hit" data-open="${esc(t.id)}"><span class="poster" style="--h:${hue(t.name)}"><span class="alt">${esc(t.name)}</span><img src="${pic(t.poster)}" alt=""></span><span><b>${esc(t.name)}</b><small>${esc([t.year, t.type === 's' ? 'Show' : 'Movie', who].filter(Boolean).join(' · '))}</small></span></button>`;
  });
  const eps = q.length > 2 ? ts.filter(t => t.type === 's').flatMap(t => t.files.filter(f => norm(t.eps?.[`${f.s}.${f.e}`]?.[0]).includes(q)).map(f => `<button class="hit" data-play="${esc(f.id)}"><span class="thumb"><img src="${pic(t.eps[`${f.s}.${f.e}`][1])}" alt=""></span><span><b>${esc(epName(t, f))}</b><small>${esc(t.name)} · ${tag(f)}</small></span></button>`)).slice(0, 12) : [];
  const raw = unmatched().filter(f => norm(f.name).includes(q)).slice(0, 8).map(f => `<button class="hit" data-match="${esc(f.id)}"><span><b>${esc(f.name)}</b><small>Needs a cover</small></span></button>`);
  return found.length + eps.length + raw.length ? found.join('') + (eps.length ? `<section class="row"><header><h3>Episodes</h3></header></section>${eps.join('')}` : '') + raw.join('') : `<div class="empty"><b>No match for “${esc(query)}”</b>Try part of the title or an actor’s name.</div>`;
}
let shown = '';
function render(enter) {
  if (!S.link && !local) { $('#bar').hidden = true; if ($('.welcome')) return; $('#page').innerHTML = welcome(); ambient(''); return; }
  $('#bar').hidden = false;
  if (tab === 'search' && !enter && $('#q')) { $('#hits').innerHTML = hits(); return; }
  const h = screens[tab]();
  if (h === shown && !enter) return;
  const rails = enter ? [] : $$('#page .rail').map(r => r.scrollLeft);
  shown = h; $('#page').innerHTML = h;
  if (!enter) { $('#page .view').style.animation = 'none'; $$('#page .rail').forEach((r, i) => { r.scrollLeft = rails[i] || 0; }); }
}
function go(t, focus) {
  if (t === tab && !focus) { scrollTo({ top: 0, behavior: 'smooth' }); return; }
  pages[tab] = scrollY; tab = t; genre = ''; render(true); scrollTo(0, t === 'search' ? 0 : pages[t] || 0); drop();
  if (t === 'search') $('#q').focus();
}

/* ---- the droplet ---- */
const tabs = $('#tabs');
function drop(x) {
  const b = $(`[data-tab="${tab}"]`, tabs), d = $('#drop');
  $$('#bar [data-tab]').forEach(e => e.setAttribute('aria-selected', e.dataset.tab === tab));
  const w = tabs.firstElementChild.nextElementSibling.offsetWidth; d.style.width = w + 'px';
  d.style.opacity = b || x !== undefined ? 1 : 0;
  if (x !== undefined) d.style.transform = `translateX(${Math.max(1, Math.min(tabs.offsetWidth - w - 1, x - w / 2))}px) scale(1.12,1.06)`;
  else if (b) d.style.transform = `translateX(${b.offsetLeft}px)`;
}
{
  let from = null;
  const at = e => e.clientX - tabs.getBoundingClientRect().left;
  tabs.addEventListener('pointerdown', e => { from = e.clientX; tabs.setPointerCapture(e.pointerId); });
  tabs.addEventListener('pointermove', e => { if (from === null) return; if (!tabs.classList.contains('held') && Math.abs(e.clientX - from) < 5) return; tabs.classList.add('held'); drop(at(e)); });
  const end = e => { if (from === null) return; from = null; tabs.classList.remove('held'); if (e.type === 'pointercancel') return drop(); const bs = $$('button', tabs), i = Math.max(0, Math.min(2, Math.floor(at(e) / (tabs.offsetWidth / 3)))); go(bs[i].dataset.tab); drop(); };
  tabs.addEventListener('pointerup', end); tabs.addEventListener('pointercancel', end);
  tabs.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e.target.closest('[data-tab]').dataset.tab); } });
  addEventListener('scroll', () => { tabs.style.setProperty('--ang', (-52 + scrollY / 9) % 360 + 'deg'); }, { passive: true });
}

/* ---- folding and unfolding: stay on the same spot, never reload ---- */
{
  let wide = innerWidth, seen = null, busy = 0;
  const scroller = () => { for (let i = stack.length; i--;) if (stack[i].el.classList.contains('layer')) return stack[i].el; return document.scrollingElement; };
  const remember = () => {
    if (busy || innerWidth !== wide) return;
    const box = scroller(), y = innerHeight * .3;
    if (box.scrollTop < 40) { seen = { box, top: true }; return; }
    let best = null, d = 1e9;
    for (const el of box.querySelectorAll('.hero,.row,.grid>*,.ep,.hit,.line')) { const r = el.getBoundingClientRect(); if (!r.height || r.bottom < 0 || r.top > innerHeight) continue; const k = Math.abs(r.top - y); if (k < d) { d = k; best = el; } }
    seen = best && { box, el: best, at: best.getBoundingClientRect().top / innerHeight };
  };
  let rt; document.addEventListener('scroll', () => { clearTimeout(rt); rt = setTimeout(remember, 120); }, { passive: true, capture: true });
  addEventListener('resize', () => {
    drop();
    if (innerWidth > innerHeight) P.classList.remove('rot');
    if (innerWidth === wide) return;
    wide = innerWidth; clearTimeout(busy);
    const s = seen; if (s?.box.isConnected) requestAnimationFrame(() => { if (s.top) s.box.scrollTop = 0; else if (s.el.isConnected) s.box.scrollTop += s.el.getBoundingClientRect().top - s.at * innerHeight; });
    busy = setTimeout(() => { busy = 0; remember(); }, 500);
  });
}

/* ================= layers (work with the back swipe) ================= */
const stack = [];
function open(cls, html, wire) {
  const el = document.createElement('div'); el.className = cls; el.innerHTML = html;
  if (cls === 'scrim') { el.addEventListener('click', e => { if (e.target === el) back(); }); el.firstElementChild.setAttribute('role', 'dialog'); }
  $('#layers').append(el); stack.push({ el }); history.pushState({ n: stack.length }, ''); document.body.style.overflow = 'hidden';
  wire?.(el); return el;
}
const sheet = (title, sub, body, wire) => open('scrim', `<div class="sheet glass"><header><div><h2>${title}</h2>${sub ? `<p class="sub">${sub}</p>` : ''}</div><button data-back aria-label="Close">${ico('x')}</button></header>${body}</div>`, wire);
let backP = null;
const back = () => { if (!stack.length) return Promise.resolve(); const p = new Promise(r => { backP = r; }); history.back(); return p; };
addEventListener('popstate', e => {
  const n = e.state?.n || 0;
  while (stack.length > n) { const x = stack.pop(); x.gone?.(); if (x.close) x.close(); else { x.el.classList.add('out'); setTimeout(() => x.el.remove(), 280); } }
  if (!stack.length) { document.body.style.overflow = ''; render(); } else stack[stack.length - 1].draw?.();
  backP?.(); backP = null;
});

/* ================= title page ================= */
function openTitle(id) {
  if (!titleOf(id)) return;
  let season = null, full = false;
  const el = open('layer title', '');
  const draw = () => {
    const t = titleOf(id); if (!t) { el.innerHTML = `<div class="tools"><div><button class="glass round" data-back aria-label="Back">${ico('left')}</button></div></div><div class="empty" style="padding-top:40vh"><b>This was moved</b></div>`; return; }
    const n = upNext(t), show = t.type === 's', ss = [...new Set(t.files.map(f => f.s))]; season ??= n.f.s; if (!ss.includes(season)) season = ss[0];
    const p = S.p[n.f.id], left = p && !p[3] ? mins(p[1] - p[0]) + ' left' : '';
    const seen = new Set();
    el.innerHTML = `<div class="wash"><img src="${pic(t.poster)}" alt=""></div>
      <div class="tools"><div><button class="glass round" data-back aria-label="Back">${ico('left')}</button><button class="glass round" data-more aria-label="More">${ico('dots')}</button></div></div>
      <div class="lead"><section class="hero"><div class="art"><img src="${pic(t.bg)}" alt=""></div>${logo(t)}
      ${facts(t.year || '', show ? `${ss.length} season${ss.length > 1 ? 's' : ''}` : t.run, t.rate && `IMDb ${t.rate}`, left)}
      <div class="acts"><button class="solid" data-play="${esc(n.f.id)}">${ico('play')}${playLabel(t, n)}</button>${n.on && p && !p[3] ? `<button class="cap glass" data-play="${esc(n.f.id)}" data-zero>Start over</button>` : ''}</div></section>
      <div class="blurb ${full ? '' : 'cut'}" data-full><p>${esc(t.text)}</p>${t.genres.length || t.cast.length ? `<small>${esc(t.genres.join(', '))}</small>${t.cast.length ? `<small>With ${esc(t.cast.slice(0, 4).join(', '))}</small>` : ''}` : ''}</div></div>
      <div class="side">${show ? `<section class="row">${ss.length > 1 ? `<div class="chips">${ss.map(s => `<button data-season="${s}" class="${s === season ? 'on' : ''}">${esc(seasonName(t, s))}</button>`).join('')}</div>` : `<header><h3>Episodes</h3></header>`}<div class="eps">${t.files.filter(f => f.s === season && !seen.has(f.e) && seen.add(f.e)).map(f => {
        const x = t.eps?.[`${f.s}.${f.e}`] || [], q = S.p[f.id], z = frac(f);
        return `<button class="ep" data-play="${esc(f.id)}"><span class="thumb"><img loading="lazy" src="${pic(x[1] || t.bg)}" alt="">${z > 0 && z < 1 ? `<span class="bar"><i style="width:${z * 100}%"></i></span>` : ''}</span><span><b>${epNum(f) ? epNum(f) + '. ' : ''}${esc(epName(t, f))}</b><small>${z > 0 && z < 1 ? mins(q[1] - q[0]) + ' left' : q?.[1] || f.dur ? mins(q?.[1] || f.dur) : gb(f.size)}</small></span>${z === 1 ? ico('check') : ''}</button>`;
      }).join('')}</div>${Object.keys(t.old).length ? `<p class="olds">${Object.values(t.old).flat().length} older cop${Object.values(t.old).flat().length > 1 ? 'ies' : 'y'} hidden. The newest one plays.</p>` : ''}</section>` : t.files.length > 1 ? `<section class="files"><h3>Versions</h3>${t.files.map(f => `<button class="line" data-play="${esc(f.id)}"><span>${esc(f.name)}<small>${gb(f.size)}${f.h ? ` · ${f.h}p` : ''}</small></span>${ico('play')}</button>`).join('')}</section>` : ''}</div>`;
    el.classList.toggle('split', show || t.files.length > 1);
  };
  Object.assign(stack[stack.length - 1], { draw, id }); draw();
  const t = titleOf(id); meta(t.type, id).then(() => { if (el.isConnected) draw(); });
  el.addEventListener('click', async e => {
    const s = e.target.closest('[data-season]'); if (s) { season = +s.dataset.season; const y = el.scrollTop; draw(); el.scrollTop = y; return; }
    if (e.target.closest('[data-full]')) { full = !full; $('.blurb', el).classList.toggle('cut', !full); return; }
    if (e.target.closest('[data-more]')) more(titleOf(id));
  });
}
// Your own pictures. Kept on this phone, shrunk so they stay small.
const artURL = {};
function useArt() {
  for (const id in artURL) for (const k in artURL[id]) URL.revokeObjectURL(artURL[id][k]);
  for (const id in artURL) delete artURL[id];
  for (const id in S.art) for (const k in S.art[id]) try {
    const b = atob(S.art[id][k].split(',')[1]), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
    (artURL[id] ||= {})[k] = URL.createObjectURL(new Blob([u], { type: 'image/jpeg' }));
  } catch {}
}
function pickPhoto() {
  return new Promise(done => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.id = 'photo'; i.style.display = 'none'; document.body.append(i);
    i.onchange = () => { const f = i.files[0]; i.remove(); done(f || null); }; i.oncancel = () => { i.remove(); done(null); }; i.click();
  });
}
async function shrink(file, w, h) {
  const u = URL.createObjectURL(file), im = new Image();
  try {
    await new Promise((ok, no) => { im.onload = ok; im.onerror = no; im.src = u; });
    const k = Math.max(w / im.naturalWidth, h / im.naturalHeight), c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(im, (w - im.naturalWidth * k) / 2, (h - im.naturalHeight * k) / 2, im.naturalWidth * k, im.naturalHeight * k);
    return c.toDataURL('image/jpeg', .84);
  } finally { URL.revokeObjectURL(u); }
}
function artSheet(id) {
  sheet('Change the cover', esc(titleOf(id)?.name), '<div class="opts"></div>', el => {
    const draw = () => {
      const t = titleOf(id), a = S.art[id] || {}, im = u => pic(u) ? `<img src="${pic(u)}" alt="">` : '';
      $('.opts', el).innerHTML = `<div class="arts"><button data-k="p"><span class="poster" style="--h:${hue(t.name)}"><span class="alt">${esc(t.name)}</span>${im(big(t.poster))}</span>Cover</button><button data-k="b"><span class="poster wide" style="--h:${hue(t.name)}">${im(t.bg)}</span>Background</button></div>
        <button class="line" data-k="p"><span>Choose a cover<small>Tall pictures work best</small></span>${ico('chev')}</button><button class="line" data-k="b"><span>Choose a background<small>Wide pictures work best</small></span>${ico('chev')}</button>
        ${a.p || a.b ? '<button class="line danger" data-k="x"><span>Go back to the original</span></button>' : ''}`;
    };
    draw();
    el.addEventListener('click', async e => {
      const k = e.target.closest('[data-k]')?.dataset.k; if (!k) return;
      if (k === 'x') delete S.art[id];
      else {
        const f = await pickPhoto(); if (!f) return;
        try { (S.art[id] ||= {})[k] = await (k === 'p' ? shrink(f, 600, 900) : shrink(f, 1280, 720)); } catch { toast('Couldn’t open that picture. Try another.'); return; }
      }
      save('art'); useArt(); draw(); render(); for (const x of stack) if (x.id === id) x.draw?.();
      toast(k === 'x' ? 'Original cover is back' : 'Saved');
    });
  });
}
function more(t) {
  const n = upNext(t), done = frac(n.f) === 1 || (t.type === 'm' && frac(t.files[0]) === 1);
  sheet(esc(t.name), '', `<button class="line" data-a="seen"><span>${done ? 'Mark as not watched' : t.type === 's' ? `Mark ${tag(n.f)} as watched` : 'Mark as watched'}</span>${ico('check')}</button>
    ${t.type === 's' ? `<button class="line" data-a="all"><span>Mark every episode as watched</span>${ico('check')}</button>` : ''}
    <button class="line" data-a="art"><span>Change the cover<small>Use your own picture</small></span>${ico('chev')}</button>
    <button class="line" data-a="fix"><span>${t.type === 's' ? 'Wrong show? Choose another' : 'Wrong movie? Choose another'}</span>${ico('chev')}</button>
    <button class="line danger" data-a="hide"><span>Hide from Flicks<small>The file stays in your Drive</small></span></button>`, el => el.addEventListener('click', async e => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
    const setP = (f, w) => { const p = S.p[f.id]; S.p[f.id] = [0, p?.[1] || f.dur || 0, Date.now(), w]; mark('p', f.id); };
    if (a === 'seen') setP(t.type === 's' ? n.f : t.files[0], done ? 0 : 1);
    if (a === 'all') { const now = Date.now(); t.files.forEach((f, i) => { setP(f, 1); S.p[f.id][2] = now + i; }); }
    if (a === 'hide') { [...t.files, ...Object.values(t.old).flat()].forEach(f => { S.m[f.id] = ['x', '', 0, 0, Date.now(), '', 0]; mark('m', f.id); }); await back(); await back(); toast('Hidden. Bring it back in Settings.'); return; }
    await back(); if (a === 'art') artSheet(t.id); if (a === 'fix') matchSheet(t.type === 's' ? n.f.id : t.files[0].id, t);
  }));
}

/* ================= choosing what a file is ================= */
function sortPage() {
  const el = open('layer', ''), draw = () => {
    const by = {}; for (const f of unmatched()) (by[keyOf(parse(f))] ||= []).push(f);
    const u = Object.values(by), o = Object.values(S.files).filter(f => S.m[f.id]?.[0] === 'o');
    const li = f => `<button class="line" data-match="${esc(f.id)}"><span>${esc(f.name)}<small>${esc([f.up?.[0], gb(f.size)].filter(Boolean).join(' · '))}</small></span>${ico('chev')}</button>`;
    el.innerHTML = `<div class="tools"><div><button class="glass round" data-back aria-label="Back">${ico('left')}</button></div></div>
      <div class="setup"><h1>Choose covers</h1><p>${u.length ? 'No match turned up for these, so they’re under their own names. Tap one to pick a cover.' : 'Everything has a cover.'}</p>${u.map(l => l.length === 1 ? li(l[0]) : `<button class="line" data-match="${esc(l[0].id)}"><span>${esc(parse(l[0]).title)}<small>${l.length} videos</small></span>${ico('chev')}</button>`).join('')}
      ${o.length ? `<h3 style="margin:34px 0 4px">Clips and home videos</h3>${o.slice(0, 100).map(li).join('')}` : ''}</div>`;
  };
  stack[stack.length - 1].draw = draw; draw();
}
// Best guesses are already sorted. This is where you can check them, one tick per movie or show.
function review() {
  let list = guesses(); if (!list.length) return;
  const off = new Set(), files = g => g.ids.map(id => S.files[id]).filter(Boolean);
  const about = g => {
    const fs = files(g); if (g.type === 'm') return fs.length > 1 ? `Movie · ${fs.length} files` : 'Movie';
    const h = variant(g.hit, g.fan), at = place(fs.map(f => ({ f, g: parse(f) })), S.meta[base(h.id)]?.eps, !!g.fan, h.name).filter(x => x.ok), ss = [...new Set(at.map(x => x.s))].sort((a, b) => a - b);
    const where = ss.length === 1 ? seasonName(h, ss[0]) : ss.length ? (h.id.includes('~') && ARCS[norm(h.name)] ? ss.map(s => seasonName(h, s)).join(', ') : `${ss.length} seasons`) : '';
    return [`${fs.length} episode${fs.length > 1 ? 's' : ''}`, where].filter(Boolean).join(' · ');
  };
  const el = sheet('Are these right?', 'These are already sorted, but the names weren’t exact. Untick any that are wrong, or tap one to change it.', '<div class="opts"></div>');
  const draw = () => {
    list = guesses(); if (!list.length) { if (stack[stack.length - 1]?.el === el) back(); return; }
    const n = list.filter(([k]) => !off.has(k)).length;
    $('.opts', el).innerHTML = list.map(([k, g]) => { const h = variant(g.hit, g.fan); return `<div class="guess ${off.has(k) ? 'no' : ''}"><button class="who" data-fix="${esc(k)}"><span class="poster" style="--h:${hue(h.name)}"><span class="alt">${esc(h.name)}</span>${pic(g.hit.poster) ? `<img src="${pic(g.hit.poster)}" alt="">` : ''}</span><span><b>${esc(h.name)}</b><small>${esc([g.hit.year || '', about(g)].filter(Boolean).join(' · '))}</small><small class="file">${esc(files(g)[0]?.name)}</small></span></button><button class="tickbox" role="checkbox" aria-checked="${!off.has(k)}" data-tick="${esc(k)}" aria-label="${esc(h.name)} is right">${ico('check')}</button></div>`; }).join('')
      + `<div class="foot"><button class="solid" data-yes>${n === list.length ? (n === 1 ? 'Yes, it’s right' : 'Yes, all right') : `Undo ${list.length - n}, keep ${n}`}</button></div>`;
  };
  stack[stack.length - 1].draw = draw; draw();
  el.addEventListener('click', async e => {
    const q = a => e.target.closest(`[data-${a}]`); let b;
    if (b = q('tick')) { const k = b.dataset.tick; off.has(k) ? off.delete(k) : off.add(k); const y = el.firstElementChild.scrollTop; draw(); el.firstElementChild.scrollTop = y; }
    else if (b = q('fix')) { const g = S.guess[b.dataset.fix]; if (g) matchSheet(g.ids[0], null, g.ids); }
    else if (b = q('yes')) {
      let undone = 0;
      for (const [k, g] of list) {
        if (off.has(k)) { const l = files(g), p = parse(l[0]); undone++; await settle(l, g.type, { id: `auto:${g.type}${norm(p.title)}${p.year || ''}`, name: p.title, year: p.year }, g.fan); l.forEach(f => { S.tried[f.id] = 1e15; }); }
        delete S.guess[k];
      }
      save('guess'); save('tried'); await back(); render();
      toast(undone ? 'Fixed. Pick the right ones under Without a cover.' : 'Great, all set', 3500);
    }
  });
}
function matchSheet(fid, from, group) {
  const f = S.files[fid]; if (!f) return;
  const g = parse(f), cur = S.m[fid]; let type = from?.type || g.type, s = cur?.[2] || g.s || 1, e = cur?.[3] || g.e || 1, seq = 0, res = [];
  // Files that clearly belong with this one move together.
  const mates = Object.values(S.files).filter(x => { if (x.id === fid) return false; if (group) return group.includes(x.id); if (from) return S.m[x.id]?.[1] === from.id; if (!loose(x.id) && S.m[x.id][0] !== 'o') return false; const h = parse(x); return h.type === 's' && keyOf(h) === keyOf(g); });
  let all = mates.length > 0, auto = g.e !== null || !!g.rest, fan = !!g.edit;
  const sw = (k, on, t, sub) => `<button class="line" role="switch" aria-checked="${on}" data-sw="${k}"><span>${t}${sub ? `<small>${sub}</small>` : ''}</span><i class="toggle"></i></button>`;
  sheet('What is this?', esc(f.name) + (mates.length && group ? ` and ${mates.length} more` : ''), `<div class="seg"><button data-type="m">Movie</button><button data-type="s">Show</button></div>
    <label class="field">${ico('search')}<input id="mq" type="search" enterkeyhint="search" autocomplete="off" autocorrect="off" value="${esc(g.title)}" aria-label="Title"></label>
    <div id="mshow"></div><div id="mres"></div>
    <h3>Not listed?</h3><button class="line" data-own><span>Use this name without a cover</span></button><button class="line" data-hide><span>Hide ${mates.length && group ? 'these videos' : 'this video'}</span></button>`, el => {
    const box = $('#mres', el), inp = $('#mq', el);
    const head = () => {
      $$('[data-type]', el).forEach(b => b.classList.toggle('on', b.dataset.type === type));
      $('#mshow', el).innerHTML = type !== 's' ? '' : `<div style="height:8px"></div>${mates.length ? sw('all', all, `Include ${mates.length} other episode${mates.length > 1 ? 's' : ''}`) : ''}
        ${g.edit ? sw('fan', fan, 'Fan edit with its own numbering', 'Keeps it apart from the original show') : ''}
        ${sw('auto', auto, 'Set season and episode from the name', g.e !== null && !auto ? 'Off: use the numbers below for this file' : '')}
        ${auto ? '' : [['Season', s, 's'], ['Episode', e, 'e']].map(([n, v, k]) => `<div class="step"><span>${n}</span><button data-n="${k}-" aria-label="${n} down">−</button><output>${v}</output><button data-n="${k}+" aria-label="${n} up">+</button></div>`).join('')}`;
    };
    const look = async () => {
      const me = ++seq; box.innerHTML = '<div class="spinner"></div>';
      try {
        const r = await find(type, inp.value.trim()); if (me !== seq) return;
        res = r.map(h => [alike(inp.value, h.name) - h.n * .02, h]).sort((x, y) => y[0] - x[0]).map(x => x[1]).slice(0, 18);
        box.innerHTML = res.length ? `<div class="grid">${res.map((x, i) => `<button class="pick" data-i="${i}"><span class="poster" style="--h:${hue(x.name)}"><span class="alt">${esc(x.name)}</span><img src="${pic(x.poster)}" alt=""></span>${esc(x.name)}<br><small>${x.year || ''}</small></button>`).join('')}</div>` : '<p class="sub" style="padding:18px 2px">Nothing found. Try a shorter title.</p>';
      } catch { if (me === seq) box.innerHTML = `<p class="sub" style="padding:18px 2px">${navigator.onLine === false ? 'You’re offline.' : 'Couldn’t reach the movie database. Try again in a moment.'}</p>`; }
    };
    const done = async hit => {
      seq++; box.innerHTML = '<div class="spinner"></div>';
      const more = type === 's' ? all : !!(group || from?.type === 'm'), edit = type === 's' && fan && /^tt/.test(hit.id) ? g.edit : '', h = variant(hit, edit);
      if (type === 'm') [f, ...(more ? mates : [])].forEach(x => assign(x, 'm', h));
      else {
        const set = [...(auto ? [f] : []), ...(more ? mates : [])], old = Object.fromEntries(set.map(x => [x.id, S.m[x.id]]));
        if (!auto) assign(f, 's', h, s, e);
        const eps = /^tt/.test(hit.id) ? (await meta('s', hit.id))?.eps : null;
        for (const x of place(set.map(x => ({ f: x, g: parse(x) })), eps, !!edit, h.name)) {
          const was = old[x.f.id];
          if (x.loose && was?.[0] === 's') assign(x.f, 's', h, was[2], was[3]); else assign(x.f, 's', h, x.s, x.e);
        }
      }
      for (const k in S.guess) { S.guess[k].ids = S.guess[k].ids.filter(id => id !== fid && !(more && mates.some(x => x.id === id))); if (!S.guess[k].ids.length) delete S.guess[k]; }
      save('guess'); if (type === 'm') await Promise.race([meta(type, hit.id), wait(1500)]);
      render(); await back(); if (from) { await back(); openTitle(h.id); }
      toast(`Saved as ${h.name}`);
    };
    let t; inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(look, 450); });
    inp.addEventListener('keydown', k => { if (k.key === 'Enter') { inp.blur(); clearTimeout(t); look(); } });
    el.addEventListener('click', async c => {
      const q = x => c.target.closest(`[data-${x}]`); let b;
      if (b = q('type')) { type = b.dataset.type; head(); look(); }
      else if (b = q('n')) { const [k, d] = b.dataset.n; if (k === 's') s = Math.max(0, s + (d === '+' ? 1 : -1)); else e = Math.max(0, e + (d === '+' ? 1 : -1)); head(); }
      else if (b = q('sw')) { const k = b.dataset.sw; if (k === 'all') all = !all; else if (k === 'fan') fan = !fan; else auto = !auto; head(); }
      else if (b = q('i')) { if (res[b.dataset.i]) done(res[b.dataset.i]); }
      else if (q('own')) { const n = inp.value.trim() || g.title; done({ id: 'own:' + type + norm(n), name: n, year: g.year }); }
      else if (q('hide')) { [f, ...(group ? mates : [])].forEach(x => { S.m[x.id] = ['x', '', 0, 0, Date.now(), '', 0]; mark('m', x.id); }); for (const k in S.guess) { S.guess[k].ids = S.guess[k].ids.filter(id => S.m[id]?.[0] !== 'x'); if (!S.guess[k].ids.length) delete S.guess[k]; } save('guess'); await back(); toast('Hidden. Bring it back in Settings.'); }
    });
    head(); look();
  });
}

/* ================= first run and settings ================= */
const welcome = () => `<div class="beam" aria-hidden="true"><i></i></div><div class="welcome"><div class="lens glass">${ico('play')}</div>
  <h1>Your movies, on the big little screen</h1><p>Flicks plays the videos in your Google Drive, MKV included, and remembers your spot in every one.</p>
  <button class="solid" data-go="setup">Connect Google Drive</button><button class="cap glass" data-go="file">Play a video on this phone</button>
  <button class="quiet" data-go="relink">I already have a link</button></div>`;
let script = ''; fetch('link.gs').then(r => r.ok ? r.text() : '').then(t => { script = t; }).catch(() => {});
function setup() {
  open('layer', `<div class="tools"><div><button class="glass round" data-back aria-label="Back">${ico('left')}</button></div></div><div class="setup"><h1>Connect Google Drive</h1>
    <p>You make a tiny private link in your own Google account, once. It takes about 3 minutes and is easiest on a computer: open this page there too.</p><ol>
    <li class="glass"><b>Paste the script</b><p>Open Google Apps Script and tap <q>New project</q>. Delete what’s in the box and paste this in, then save.</p>
      <button class="solid" data-copy>${ico('copy')}Copy script</button> <a class="cap glass" href="https://script.google.com/home" target="_blank" rel="noopener">Open Apps Script</a></li>
    <li class="glass"><b>Add Drive</b><p>On the left, tap <q>+</q> next to <q>Services</q>, choose <q>Google Drive API</q>, then <q>Add</q>.</p></li>
    <li class="glass"><b>Deploy it</b><p>Tap <q>Deploy</q>, <q>New deployment</q>, then the gear and <q>Web app</q>. Set <q>Execute as</q> to <q>Me</q> and <q>Who has access</q> to <q>Anyone</q>. Tap <q>Deploy</q> and allow access.</p><p style="margin-top:8px">Google will say it hasn’t verified the app. That’s because you just made it. Tap <q>Advanced</q>, then <q>Go to</q> your project.</p></li>
    <li class="glass"><b>Paste your link</b><p>Copy the <q>Web app URL</q> and paste it here. Treat it like a password: anyone who has it can view your Drive files.</p>
      <label class="field"><input id="link" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://script.google.com/…" aria-label="Web app URL"></label><p class="bad" role="alert" hidden></p>
      <button class="solid" data-connect>Connect</button></li></ol></div>`, el => el.addEventListener('click', async e => {
    if (e.target.closest('[data-copy]')) { try { if (!script) script = await (await fetch('link.gs')).text(); await navigator.clipboard.writeText(script); toast('Script copied'); } catch { toast('Couldn’t copy. Try again.'); } }
    const b = e.target.closest('[data-connect]'); if (!b) return;
    const bad = $('.bad', el), fail = m => { bad.textContent = m; bad.hidden = false; b.disabled = false; b.textContent = 'Connect'; };
    bad.hidden = true;
    const link = ($('#link', el).value.match(/https:\/\/script\.google\.com\/(?:a\/[^/\s]+\/)?macros\/(?:u\/\d+\/)?s\/[\w-]+\/exec/) || [])[0];
    if (!link) return fail('That doesn’t look right. The link starts with script.google.com and ends in /exec.');
    b.disabled = true; b.textContent = 'Connecting…';
    try {
      const d = await askLink('token', link); if (!d.token) throw new LinkError('The link didn’t return access.');
      tok = { t: d.token, at: Date.now() };
      await drive('files?pageSize=1&fields=files(id)');
      S.link = link; await put('link', link); navigator.storage?.persist?.().catch(() => {});
      while (stack.length) await back();
      tab = 'home'; sync(); render(true); drop(); scrollTo(0, 0);
    } catch (x) { tok = null; fail(x.message); }
  }));
}
function settings() {
  const hid = Object.values(S.files).filter(f => S.m[f.id]?.[0] === 'x');
  sheet('Settings', S.synced ? `${Object.keys(S.files).length} videos in your Drive` : '', `
    <button class="line" data-a="update"><span>Check for an app update<small>You have the ${VERSION} version</small></span>${ico('chev')}</button>
    <button class="line" data-a="refresh"><span>Check Drive for new videos</span>${ico('chev')}</button>
    <button class="line" data-a="tidy"><span>Sort everything again<small>Covers, seasons, order and newest copies</small></span>${ico('chev')}</button>
    <button class="line" data-a="sort"><span>Choose covers</span>${ico('chev')}</button>
    ${hid.length ? `<button class="line" data-a="unhide"><span>Bring back ${hid.length} hidden video${hid.length > 1 ? 's' : ''}</span>${ico('chev')}</button>` : ''}
    <button class="line" data-a="file"><span>Play a video on this phone</span>${ico('chev')}</button>
    ${S.link ? `<button class="line" data-a="copy"><span>Copy my link for another device<small>Keep it private</small></span>${ico('copy')}</button><button class="line danger" data-a="off"><span>Disconnect Google Drive</span></button>` : `<button class="line" data-a="setup"><span>Connect Google Drive</span>${ico('chev')}</button>`}`, el => {
    let sure = false;
    el.addEventListener('click', async e => {
      const b = e.target.closest('[data-a]'), a = b?.dataset.a; if (!a) return;
      if (a === 'copy') { push(); await navigator.clipboard.writeText(S.link).then(() => toast('Link copied'), () => toast('Couldn’t copy')); return; }
      if (a === 'off' && !sure) { sure = true; $('span', b).innerHTML = 'Tap again to disconnect<small>Your covers and spots stay saved in your link</small>'; return; }
      if (a === 'update') {
        const t = $('small', b); t.textContent = 'Checking…'; const n = await checkUpdate(true);
        t.textContent = n === 'new' ? 'Found one. Updating…' : n === 'same' ? `You’re up to date (${VERSION})` : 'Couldn’t check. Try again in a minute.';
        if (n === 'new') { await wait(500); applyUpdate(true); } return;
      }
      if (a === 'file') { pickFile(); return; }
      await back();
      if (a === 'refresh') { S.tried = { v: 3 }; toast('Checking your Drive'); sync(true); }
      if (a === 'tidy') { toast('Sorting everything…', 60000); S.tried = { v: 3 }; for (const id in S.m) if (S.m[id][0] === 'u') delete S.m[id]; const moved = await resort(true); await sync(); render(); toast(moved ? `Done. Moved ${moved} episode${moved > 1 ? 's' : ''}.` : 'Done. Everything is in order.', 4000); }
      if (a === 'sort') sortPage(); if (a === 'setup') setup();
      if (a === 'unhide') { hid.forEach(f => { S.m[f.id] = ['o', '', 0, 0, Date.now(), '', 0]; mark('m', f.id); }); sortPage(); }
      if (a === 'off') { await push(); for (const k of KEYS) { S[k] = Array.isArray(S[k]) ? [] : typeof S[k] === 'object' ? {} : typeof S[k] === 'number' ? 0 : ''; await put(k, S[k]); } useArt(); tok = null; shown = ''; render(true); }
    });
  });
}
let local = false;
function pickFile() {
  const i = document.createElement('input'); i.type = 'file'; i.accept = 'video/*,.mkv,.webm,.ts,.m2ts'; i.style.display = 'none'; document.body.append(i);
  i.onchange = () => { const f = i.files[0]; i.remove(); if (f) play({ id: `local:${f.name}:${f.size}`, name: f.name, size: f.size, blob: f }); };
  i.click();
}

/* ================= whole screen on iPhone Duo =================
   iOS lays Home Screen apps out beside the Duo's status strip (84 points), which leaves movies a
   black bar on that side. While a movie is open we ask for the full screen size instead. It is
   checked after asking, and put back if iOS doesn't go along. Newer iOS versions that already give
   the full width don't match any size below, so nothing happens there.
   iOS ignores taps in the strip, so buttons stay out of it and only the picture goes under. */
const Edge = (() => {
  const tag = $('meta[name=viewport]'), usual = tag.content, root = document.documentElement;
  const app = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  let on = false, want = false, sig = '', t, quiet = 0;
  const size = () => {
    if (!app || Math.round(devicePixelRatio) !== 3 || Math.abs((visualViewport?.scale || 1) - 1) > .02) return null;
    const w = Math.round(innerWidth), h = Math.round(innerHeight), near = (a, b) => Math.abs(a - b) <= 3;
    if (near(w, 382) && h > 590 && h < 690) return [466, 678];
    if (near(w, 594) && h > 380 && h < 480 && screen.orientation?.type !== 'landscape-primary') return [678, 466];
    if (near(w, 867) && h > 575 && h < 680) return [951, 669];
    return null;
  };
  const now = () => `${Math.round(innerWidth)}x${Math.round(innerHeight)} ${screen.orientation?.type || ''}`;
  const undo = () => { if (!on) return; on = false; quiet = Date.now() + 250; tag.content = usual; root.classList.remove('edge'); for (const k of ['--sr', '--ew', '--eh']) root.style.removeProperty(k); turnVars(); };
  const fit = async () => {
    if (!want || on) return;
    const s = size(); if (!s) return;
    on = true; quiet = Date.now() + 900;
    tag.content = `width=${s[0]}, height=${s[1]}, initial-scale=1, minimum-scale=1, maximum-scale=1, viewport-fit=cover`;
    for (let i = 0; i < 8; i++) { await wait(60); if (!on) return; if (Math.abs(root.getBoundingClientRect().width - s[0]) < 3) break; }
    if (!on) return;
    if (Math.abs(root.getBoundingClientRect().width - s[0]) >= 3) { undo(); return; }
    root.style.setProperty('--sr', 'max(84px, env(safe-area-inset-right, 0px))'); root.style.setProperty('--ew', s[0] + 'px'); root.style.setProperty('--eh', s[1] + 'px');
    root.classList.add('edge'); scrollTo(0, scrollY); turnVars(); sig = now(); quiet = Date.now() + 150;
    setTimeout(() => { if (on && now() !== sig) again(true); }, 500);   // folded again while we were asking
  };
  // Folding, turning or coming back: go to the normal size, let it settle, then ask again.
  const again = force => { if (!want || (!force && (Date.now() < quiet || (on && now() === sig)))) return; undo(); clearTimeout(t); t = setTimeout(fit, 550); };
  addEventListener('resize', () => again()); visualViewport?.addEventListener('resize', () => again());
  addEventListener('orientationchange', () => again(true)); addEventListener('pageshow', e => e.persisted && again(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) again(true); });
  return { open() { if (want) return; want = true; clearTimeout(t); t = setTimeout(fit, 350); }, close() { want = false; clearTimeout(t); undo(); } };
})();

/* ================= player ================= */
const P = $('#player'), V = $('#video'); let E = null, now = null, hudT, noteT;
function turnVars() { const cs = getComputedStyle(document.documentElement); for (const [k, v] of [['--rt', '--st'], ['--rb', '--sb'], ['--rr', '--sr'], ['--rl', '--sl']]) $('#player').style.setProperty(k, cs.getPropertyValue(v)); }
const touchHud = keep => { P.classList.add('show'); clearTimeout(hudT); if (!keep) hudT = setTimeout(() => { if (!V.paused && !scrubbing) P.classList.remove('show'); }, 3200); };
const note = (t, ms) => { $('#pnote').textContent = t; clearTimeout(noteT); if (ms) noteT = setTimeout(() => { $('#pnote').textContent = ''; }, ms); };
function play(f, zero) {
  if (!Engine.supported) return toast('Update to iOS 17.1 or later to play videos here', 5000);
  E?.destroy(); savePos();
  const t = S.m[f.id] ? titleOf(S.m[f.id][1]) : null; let next = null;
  if (t?.type === 's') { let i = t.files.findIndex(x => x.id === f.id); if (i < 0) i = Math.max(0, t.files.findIndex(x => t.old[x.id]?.some(y => y.id === f.id))); const c = t.files[i]; f = c; next = t.files.slice(i + 1).find(x => x.s !== c.s || x.e !== c.e) || null; }
  now = { f, t, next, last: 0 };
  if (P.hidden) { P.hidden = false; const el = P; stack.push({ el, close: shut }); history.pushState({ n: stack.length }, ''); document.body.style.overflow = 'hidden'; }
  Edge.open();
  const name = t ? t.name : parse(f).title, sub = t?.type === 's' ? `${tag(f)} · ${epName(t, f)}` : t?.year || '';
  $('#ptitle').textContent = name; $('#psub').textContent = sub; $('#pnext').hidden = !next; $('#cues').innerHTML = ''; note('');
  P.classList.add('busy'); P.classList.toggle('fill', !!S.prefs.fill); touchHud(true); tick();
  const e = E = new Engine(V); e.prime(); V.playbackRate = S.prefs.speed || 1;
  const p = S.p[f.id], start = zero || !p || p[3] ? 0 : Math.max(0, p[0] - 3);
  e.addEventListener('error', x => { if (E === e) failed(x.detail); });
  e.addEventListener('note', x => note(x.detail, 3500));
  e.addEventListener('ready', () => { if (E === e) { pickSub(e); touchHud(); } });
  e.open(f.blob ? blobStore(f.blob) : driveStore(f), { start, audioLang: S.prefs.audio || '' });
  if (!f.blob) sideSubs(f, e);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t?.type === 's' ? epName(t, f) : name, artist: t?.type === 's' ? name : '', artwork: pic(t?.poster) ? [{ src: big(t.poster), sizes: '500x750' }] : [] });
    const h = { play: () => V.play(), pause: () => V.pause(), seekbackward: () => hop(-10), seekforward: () => hop(10), seekto: x => { V.currentTime = x.seekTime; }, nexttrack: next ? () => play(next) : null };
    for (const k in h) try { navigator.mediaSession.setActionHandler(k, h[k]); } catch {}
  }
}
// Subtitle files sitting next to the video in Drive.
async function sideSubs(f, e) {
  const base = f.name.replace(/\.[^.]+$/, '').toLowerCase(), solo = Object.values(S.files).filter(x => x.dir === f.dir).length === 1;
  for (const s of S.subs.filter(s => s.dir === f.dir && (solo || s.name.toLowerCase().startsWith(base))).slice(0, 6)) try {
    const list = parseSubs(await (await drive(`files/${encodeURIComponent(s.id)}?alt=media&supportsAllDrives=true`)).arrayBuffer());
    const tag = s.name.toLowerCase().replace(/\.(srt|vtt)$/, '').replace(base, '').replace(/^[._ -]+/, '');
    if (E !== e || !list.length) continue;
    const add = () => { e.subs.push({ id: s.id, lang: tag.slice(0, 3) || 'eng', name: tag.length > 3 ? tag : '', list }); pickSub(e); };
    if (e.sb) add(); else e.addEventListener('ready', add, { once: true });
  } catch {}
}
const two = l => ({ eng: 'en', spa: 'es', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', ita: 'it', por: 'pt', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', rus: 'ru', ara: 'ar', hin: 'hi', dut: 'nl', nld: 'nl', swe: 'sv', pol: 'pl', tur: 'tr' }[l] || (l || '').split('-')[0]);
const lang = l => { try { return !l || /^(und|mis|zxx)$/.test(l) ? '' : new Intl.DisplayNames(['en'], { type: 'language' }).of(two(l)); } catch { return ''; } };
function pickSub(e) { if (e.sub) return; const w = S.prefs.sub; e.sub = w ? e.subs.find(s => two(s.lang) === w && !s.forced) || null : e.subs.find(s => s.forced && two(s.lang) === two(e.a?.lang)) || null; }
function failed(e) {
  console.warn(e); P.classList.remove('busy', 'playing'); touchHud(true);
  if (noRange && navigator.serviceWorker?.controller && !localStorage.getItem('nosw')) {   // the app's own offline helper is in the way
    localStorage.setItem('nosw', '1'); note('Fixing the connection. Flicks will reopen, then press play again.');
    navigator.serviceWorker.getRegistration().then(r => r?.unregister()).finally(() => setTimeout(() => location.reload(), 1800)); return;
  }
  const plain = e instanceof PlayError || e.fatal || e instanceof LinkError;
  note(plain ? e.message : navigator.onLine === false ? 'You’re offline. Tap play to try again.' : e.net ? 'Google Drive isn’t answering. Tap play to try again.' : 'Something went wrong with this video. Tap play to try again.');
  const why = [e.net ? 'Drive' : 'Player', e.where, e.reason || e.status, e.name !== 'Error' && e.name, !plain && e.message, E?.vcodec, E?.a?.codec, VERSION.replace('December ', '12/').replace(', 2026', '')].filter(Boolean).join(' · ');
  $('#pnote').insertAdjacentHTML('beforeend', `<small>${esc(why)}</small>`);
  if (!plain) now.lost = true;
}
function savePos() {
  if (!now || !E || !isFinite(V.duration) || !V.duration || E.startAt || V.currentTime < 5) return;
  const t = V.currentTime, d = V.duration, w = V.ended || d - t < Math.max(45, Math.min(d * .05, 420)) ? 1 : 0;
  S.p[now.f.id] = [Math.round(t), Math.round(d), Date.now(), w]; mark('p', now.f.id);
}
function shut() { Edge.close(); savePos(); push(); E?.destroy(); E = null; now = null; P.hidden = true; P.classList.remove('rot', 'show', 'playing', 'busy'); if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {}); if ('mediaSession' in navigator) navigator.mediaSession.metadata = null; }
const hop = n => { if (!E?.sb) return; V.currentTime = Math.max(0, Math.min((V.duration || 0) - 1, V.currentTime + n)); touchHud(); tick(); };
let scrubbing = false, scrubTo = 0;
function tick() {
  const d = isFinite(V.duration) && V.duration || E?.duration || 0, t = scrubbing ? scrubTo : E?.startAt || V.currentTime, k = d ? t / d * 100 : 0, s = $('#scrub');
  $('.pos', s).style.width = k + '%'; $('.buf', s).style.width = (d && E?.pumped ? Math.min(100, Math.max(E.pumped, t) / d * 100) : 0) + '%'; $('b', s).style.left = k + '%'; $('b', s).textContent = clock(t);
  $('#tnow').textContent = clock(t); $('#tleft').textContent = '-' + clock(d - t);
  s.setAttribute('aria-valuemax', Math.round(d)); s.setAttribute('aria-valuenow', Math.round(t)); s.setAttribute('aria-valuetext', `${clock(t)} of ${clock(d)}`);
}
V.addEventListener('timeupdate', () => { tick(); if (now && Date.now() - now.last > 5000 && !V.paused) { now.last = Date.now(); savePos(); } if (now?.next && V.duration - V.currentTime < 25 && V.duration > 300 && !now.near) { now.near = true; touchHud(true); } });
V.addEventListener('play', () => { P.classList.add('playing'); touchHud(); });
V.addEventListener('pause', () => { P.classList.remove('playing'); savePos(); touchHud(true); });
for (const n of ['waiting', 'seeking']) V.addEventListener(n, () => { if (E) P.classList.add('busy'); });
for (const n of ['playing', 'canplay', 'seeked']) V.addEventListener(n, () => { if (V.readyState > 2) { P.classList.remove('busy'); if (n === 'playing') note(''); } });
V.addEventListener('ended', () => { savePos(); if (now?.next) play(now.next); else back(); });
V.addEventListener('error', async () => { const e = E, x = V.error; if (!e || !x || !V.getAttribute('src') || e.mending) return; if (!(await e.recover(x)) && E === e) failed(Object.assign(new PlayError('decode', 'This video can’t be played on this device.'), { reason: x.message || 'code ' + x.code })); });
let lastCue = ''; const cueLoop = () => { if (E?.sub || lastCue) { const h = E?.cue(V.currentTime) || ''; if (h !== lastCue) $('#cues').innerHTML = lastCue = h; } }; setInterval(cueLoop, 100);

const acts = {
  close: () => back(), back: () => hop(-10), fwd: () => hop(10), next: () => now?.next && play(now.next),
  play() { if (now?.lost) { now.lost = false; note(''); P.classList.add('busy'); tok = null; if (E.sb && E.level < 2 && !E.sbError) E.retry(); else { play(now.f); return; } } V.paused ? V.play().catch(() => {}) : V.pause(); },
  rotate() { turnVars(); P.classList.toggle('rot'); touchHud(); },
  async pip() { try { if (V.webkitSetPresentationMode) V.webkitSetPresentationMode(V.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture'); else if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await V.requestPictureInPicture(); } catch { note('Picture in picture isn’t available here', 2500); } },
  options() {
    if (!E) return;
    const CH = { 1: 'Mono', 2: 'Stereo', 6: '5.1', 8: '7.1' };
    const line = (k, v, on, a, b) => `<button class="line" data-k="${k}" data-v="${esc(v)}" ${on ? 'aria-current="true"' : ''}><span>${esc(a)}${b ? `<small>${esc(b)}</small>` : ''}</span>${on ? ico('check').replace('<svg', '<svg class="tick"') : ''}</button>`;
    const draw = el => {
      $('.opts', el).innerHTML = `<h3>Sound</h3>${E.audio.map((a, i) => line('audio', i, a === E.a, lang(a.lang) || `Track ${i + 1}`, [a.commentary && 'Commentary', a.name, CH[a.ch]].filter(Boolean).join(' · '))).join('') || '<p class="sub">No sound in this file</p>'}
        <h3>Subtitles</h3>${line('sub', '', !E.sub, 'Off')}${E.subs.map(s => line('sub', s.id, s === E.sub, lang(s.lang) || s.lang || 'Subtitles', [s.name, s.forced && 'Forced'].filter(Boolean).join(' · '))).join('')}${!E.subs.length && E.mkv?.pictures ? '<p class="sub">This file only has picture subtitles, which can’t be shown. Put an .srt file with the same name next to it in Drive.</p>' : ''}
        <h3>Speed</h3><div class="seg">${[0.75, 1, 1.25, 1.5, 2].map(x => `<button data-k="speed" data-v="${x}" class="${V.playbackRate === x ? 'on' : ''}">${x}×</button>`).join('')}</div>
        <button class="line" role="switch" aria-checked="${P.classList.contains('fill')}" data-k="fill"><span>Fill the screen<small>Crops the edges to remove black bars</small></span><i class="toggle"></i></button>`;
    };
    sheet('Playback', '', '<div class="opts"></div>', el => {
      draw(el);
      el.addEventListener('click', e => {
        const b = e.target.closest('[data-k]'); if (!b || !E) return; const { k, v } = b.dataset;
        if (k === 'audio') { E.setAudio(+v); S.prefs.audio = E.audio[v].lang; }
        if (k === 'sub') { E.sub = E.subs.find(s => s.id === v) || null; S.prefs.sub = E.sub ? two(E.sub.lang) : ''; }
        if (k === 'speed') { V.playbackRate = V.defaultPlaybackRate = S.prefs.speed = +v; }
        if (k === 'fill') S.prefs.fill = P.classList.toggle('fill');
        savePrefs(); setTimeout(() => el.isConnected && E && draw(el), 30); draw(el);
      });
    });
  },
};
// Tap shows controls; double tap on a side skips.
let tapAt = 0, tapX = 0, tapT;
P.addEventListener('click', e => {
  const b = e.target.closest('[data-p]'); if (b) { acts[b.dataset.p](); return; }
  if (e.target.closest('#scrub,.scrubbar')) return;
  const box = P.getBoundingClientRect(), r = P.classList.contains('rot'), x = r ? e.clientY / box.height : e.clientX / box.width, t = Date.now();
  if (t - tapAt < 320 && Math.abs(x - tapX) < .2 && (x < .36 || x > .64)) { clearTimeout(tapT); hop(x < .5 ? -10 : 10); note(x < .5 ? 'Back 10 seconds' : 'Forward 10 seconds', 700); tapAt = t; return; }
  tapAt = t; tapX = x; clearTimeout(tapT);
  tapT = setTimeout(() => { if (P.classList.contains('show') && !V.paused) { P.classList.remove('show'); clearTimeout(hudT); } else touchHud(V.paused); }, P.classList.contains('show') ? 220 : 0);
});
{
  const s = $('#scrub'), at = e => { const r = s.getBoundingClientRect(), k = P.classList.contains('rot') ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width; return Math.max(0, Math.min(1, k)) * ((V.duration || E?.duration || 1) - .5); };
  s.addEventListener('pointerdown', e => { if (!E?.sb) return; scrubbing = true; s.setPointerCapture(e.pointerId); s.classList.add('on'); scrubTo = at(e); tick(); touchHud(true); });
  s.addEventListener('pointermove', e => { if (scrubbing) { scrubTo = at(e); tick(); } });
  const end = e => { if (!scrubbing) return; scrubbing = false; s.classList.remove('on'); if (e.type === 'pointerup') { E.startAt = 0; V.currentTime = scrubTo; } tick(); touchHud(V.paused); };
  s.addEventListener('pointerup', end); s.addEventListener('pointercancel', end);
}
addEventListener('keydown', e => {
  if (P.hidden || e.target.matches('input') || $('.scrim')) return;
  const k = { ' ': 'play', ArrowLeft: 'back', ArrowRight: 'fwd', Escape: 'close' }[e.key]; if (k) { e.preventDefault(); acts[k](); }
});

/* ================= taps ================= */
document.addEventListener('click', e => {
  const q = a => e.target.closest(`[data-${a}]`); let b;
  if (e.target.closest('#tabs')) return;
  if (q('back')) back();
  else if (b = q('play')) { if (S.files[b.dataset.play]) play(S.files[b.dataset.play], b.hasAttribute('data-zero')); }
  else if (b = q('open')) openTitle(b.dataset.open);
  else if (b = q('match')) matchSheet(b.dataset.match);
  else if (b = q('tab')) go(b.dataset.tab);
  else if (b = q('genre')) { genre = b.dataset.genre; const x = $('.chips').scrollLeft; render(true); $('#page .view').style.animation = 'none'; $('.chips').scrollLeft = x; }
  else if (b = q('q')) { query = b.dataset.q; render(true); }
  else if (q('clear')) { query = ''; render(true); $('#q').focus(); }
  else if (b = q('go')) ({ settings, setup, relink: () => { setup(); const i = $('#link'); i.scrollIntoView({ block: 'center' }); i.focus({ preventScroll: true }); }, sort: sortPage, review, file: pickFile, refresh: () => { sync(true); render(); } })[b.dataset.go]?.();
});
document.addEventListener('input', e => { if (e.target.id !== 'q') return; query = e.target.value; $('[data-clear]').hidden = !query; $('#hits').innerHTML = hits(); });
document.addEventListener('keydown', e => { if (e.target.id === 'q' && e.key === 'Enter') e.target.blur(); });
const fresh = () => { checkUpdate(); if (S.link && !E && Date.now() - S.synced > 10 * 6e4) sync(); };
document.addEventListener('visibilitychange', () => { if (document.hidden) { savePos(); push(true); } else { shownAt = Date.now(); setTimeout(fresh, 1200); } });
addEventListener('online', fresh);
setInterval(() => { if (!document.hidden) fresh(); }, 10 * 6e4);
addEventListener('pagehide', () => { savePos(); push(true); });

/* ================= updates =================
   A new version loads itself. Covers, spots and settings live in the phone's
   database, which updates never touch, and it waits until nothing is playing. */
let newer = false, touched = 0, applyT, looking = null;
for (const n of ['pointerdown', 'keydown']) addEventListener(n, () => { touched = Date.now(); }, { passive: true, capture: true });
// Compares the website with what's running, saves the new files as one set, then reloads.
function checkUpdate(ask) {
  if (newer) { if (!ask) applyUpdate(); return Promise.resolve('new'); }
  return looking ||= (async () => {
    try {
      const mine = await running, live = f => fetch(`${f}?u=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout?.(20000) }).then(async r => { if (!r.ok) throw 0; return new Response(await r.arrayBuffer(), { headers: { 'content-type': r.headers.get('content-type') || '' } }); });
      const got = await Promise.all(CODE.map(live)), text = await Promise.all(got.map(r => r.clone().text()));
      if (!text[0].includes('flicks-app')) return 'fail';
      if (text.every((t, i) => t === mine[i])) return 'same';
      // If a reload already tried this exact version and it didn't stick, don't go round in circles.
      const sig = text.map(t => t.length).join(), tries = JSON.parse(sessionStorage.getItem('tried') || '{}');
      if ((tries[sig] || 0) >= 2 && !ask) return 'fail';
      tries[sig] = (tries[sig] || 0) + 1; sessionStorage.setItem('tried', JSON.stringify(tries));
      const extra = await Promise.all(EXTRA.map(live)), c = await caches.open('matinee-live');
      await Promise.all([...CODE.map((f, i) => c.put(f, got[i])), ...EXTRA.map((f, i) => c.put(f, extra[i]))]);
      newer = true; if (!ask) applyUpdate(); return 'new';
    } catch { return 'fail'; } finally { looking = null; }
  })();
}
async function applyUpdate(asked) {
  clearTimeout(applyT);
  const quiet = P.hidden && !$('.scrim') && !$('#link') && document.activeElement?.tagName !== 'INPUT' && Date.now() - touched > 3000;
  if (!quiet && !(asked && P.hidden)) { applyT = setTimeout(applyUpdate, 2000); return; }
  const top = stack[stack.length - 1];
  try { sessionStorage.setItem('ui', JSON.stringify({ tab, genre, query, y: scrollY, title: top?.id || '', ty: top?.el.scrollTop || 0 })); } catch {}
  for (const k of KEYS) { clearTimeout(later[k]); await Promise.race([put(k, S[k]), wait(1500)]); }
  await Promise.race([push(true), wait(2500)]);
  location.reload();
}

/* ================= start ================= */
history.replaceState({ n: 0 }, ''); history.scrollRestoration = 'manual';
for (const k of KEYS) { const v = await get(k); if (v !== undefined && v !== null && typeof v === typeof S[k]) S[k] = v; }
useArt();
let was = null; try { was = JSON.parse(sessionStorage.getItem('ui')); sessionStorage.removeItem('ui'); } catch {}
if (was && screens[was.tab]) ({ tab, genre, query } = was);
if (S.link && !S.prefs.at && Object.keys(S.prefs).length) savePrefs();
render(true); drop(); requestAnimationFrame(() => drop());
if (was) { scrollTo(0, was.y); if (was.title) { openTitle(was.title); if (stack.length) stack[stack.length - 1].el.scrollTop = was.ty; } toast('Flicks was updated', 6000); }
sync();
if ('serviceWorker' in navigator && isSecureContext && !localStorage.getItem('nosw')) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
if (isSecureContext && self.caches) for (const s of [2, 25, 90]) setTimeout(() => checkUpdate(), s * 1000);
