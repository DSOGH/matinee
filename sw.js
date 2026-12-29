// Keeps one complete copy of the app so it opens instantly.
// When asked, it compares that copy with the website and swaps in the new one as a set.
// It only stores the app's own files. Your library and settings are kept elsewhere.
const LIVE = 'matinee-live';   // kept from the old name so updates carry over
const CODE = ['./', 'style.css', 'app.js', 'engine.js', 'match.js', 'link.gs', 'manifest.webmanifest'];
const REST = ['vendor/mediabunny.js', 'icons/icon-180.png'];
const grab = async f => {
  const r = await fetch(f + '?u=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error(f + ' ' + r.status);
  // Read it all now: unread downloads hold connections open and can stall the rest.
  return new Response(await r.arrayBuffer(), { headers: { 'content-type': r.headers.get('content-type') || '' } });
};
async function download() {
  const all = await Promise.all([...CODE, ...REST].map(async f => [f, await grab(f)]));
  if (!(await all[0][1].clone().text()).includes('flicks-app')) throw new Error('not the app');
  return all;
}
async function store(all) { const c = await caches.open(LIVE); await Promise.all(all.map(([f, r]) => c.put(f, r))); }

let busy = null;
async function check() {
  const c = await caches.open(LIVE), text = async f => { const r = await c.match(f); return r ? r.text() : null; };
  let maybe = false;
  for (const f of CODE) {
    const r = await fetch(f, { cache: 'no-cache' }); if (!r.ok) return false;
    if (await r.text() !== await text(f)) { maybe = true; break; }
  }
  if (!maybe) return false;
  const all = await download();            // a fresh, matching set
  let differs = false;
  for (const [f, r] of all.slice(0, CODE.length)) if (await r.clone().text() !== await text(f)) differs = true;
  if (differs) await store(all);
  return differs;
}

let told = true;
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil((async () => {
    // Always take the newest set, so the next opening is up to date whatever happens to this one.
    const c = await caches.open(LIVE), old = await c.match('app.js'), was = old && await old.text(), all = await download();
    told = !was || await all.find(([f]) => f === 'app.js')[1].clone().text() === was;
    await store(all);
  })());
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('matinee-') && k !== LIVE) await caches.delete(k);
  await clients.claim();
})()));
self.addEventListener('message', e => {
  if (e.data !== 'check') return;   // asked by versions from before December 29; newer ones check for themselves
  if (!told) { told = true; e.ports[0]?.postMessage('new'); return; }
  busy ||= check().catch(() => false).finally(() => { busy = null; });
  e.waitUntil(busy.then(n => e.ports[0]?.postMessage(n ? 'new' : 'same')));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.searchParams.has('u')) return;   // ?u= means "really ask the website"
  e.respondWith((async () => {
    const c = await caches.open(LIVE);
    const hit = await c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true });
    if (hit) return hit;
    const r = await fetch(e.request);
    if (r.ok && u.pathname.includes('/vendor/')) e.waitUntil(c.put(e.request, r.clone()));
    return r;
  })());
});
