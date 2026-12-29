// Matinee playback engine.
// iPhones can't open MKV, so this reads the file from Google Drive piece by piece,
// lifts the original video and audio out of the MKV untouched, and hands them to
// Safari as fragmented MP4. Nothing is re-encoded unless the audio is DTS/TrueHD.
import * as MB from 'mediabunny';

const MS = self.ManagedMediaSource || self.MediaSource;
const CHUNK = 1 << 19;          // 512 KB
const MAX_CHUNKS = 160;         // 80 MB kept in memory
const LONG = 48, SHORT = 4;     // chunks per request: streaming / one-off
const AHEAD_CHUNKS = 16;
const AHEAD_SECONDS = 40, AHEAD_BYTES = 70e6;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class PlayError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* ---------- bytes: ranged, cached, resumable ---------- */
export class ByteStore {
  constructor(size, open) {
    this.size = size; this.open = open;
    this.chunks = new Map(); this.streams = new Set(); this.waiters = new Set();
    this.last = -9; this.seq = 0; this.tick = 0; this.error = null; this.closed = false;
  }
  chunkLen(i) { return Math.min(CHUNK, this.size - i * CHUNK); }
  full(i) { const c = this.chunks.get(i); return !!c && c.got >= this.chunkLen(i); }
  has(s, e) {
    for (let i = Math.floor(s / CHUNK); i * CHUNK < e; i++) {
      const c = this.chunks.get(i);
      if (!c || c.got < Math.min(e - i * CHUNK, this.chunkLen(i))) return false;
    }
    return true;
  }
  covered(i) {
    if (this.full(i)) return true;
    for (const s of this.streams) if (s.cur <= i && i < s.to && i - s.cur <= 8) return true;
    return false;
  }
  async read(s, e, quiet = false) {
    e = Math.min(e, this.size);
    if (e <= s) return new Uint8Array(0);
    const a = Math.floor(s / CHUNK), b = Math.floor((e - 1) / CHUNK);
    if (!quiet && a !== this.last) {
      this.seq = a > this.last && a - this.last <= 3 ? this.seq + 1 : 0;
      this.last = a;
    }
    const want = () => {
      for (let i = a; i <= b; i++) if (!this.covered(i)) this.start(i, Math.max(b - i + 1, this.seq > 1 ? LONG : SHORT));
      if (!quiet && this.seq > 1) {
        for (let j = b + 1; j <= b + AHEAD_CHUNKS && j * CHUNK < this.size; j++)
          if (!this.covered(j)) {
            let near = false;
            for (const st of this.streams) if (st.cur <= j && j < st.to) near = true;
            if (!near) this.start(j, LONG);
            break;
          }
      }
    };
    want();
    while (!this.has(s, e)) {
      if (this.closed) throw new DOMException('closed', 'AbortError');
      if (this.error) { const err = this.error; this.error = null; throw err; }
      await new Promise(r => this.waiters.add(r));
      if (!this.has(s, e)) want();
    }
    const out = new Uint8Array(e - s);
    for (let i = a; i <= b; i++) {
      const c = this.chunks.get(i), o = i * CHUNK;
      c.used = ++this.tick;
      const from = Math.max(s, o), to = Math.min(e, o + CHUNK);
      out.set(c.buf.subarray(from - o, to - o), from - s);
    }
    return out;
  }
  wake() { const w = [...this.waiters]; this.waiters.clear(); w.forEach(f => f()); }
  evict() {
    if (this.chunks.size <= MAX_CHUNKS) return;
    const old = [...this.chunks].filter(([i]) => this.full(i)).sort((x, y) => x[1].used - y[1].used);
    for (const [i] of old.slice(0, this.chunks.size - MAX_CHUNKS)) this.chunks.delete(i);
  }
  async start(i, n) {
    const st = { cur: i, to: Math.min(i + n, Math.ceil(this.size / CHUNK)), ctl: new AbortController() };
    this.streams.add(st);
    let tries = 0;
    try {
      while (st.cur < st.to && !st.ctl.signal.aborted) {
        const have = this.chunks.get(st.cur)?.got || 0;
        let pos = st.cur * CHUNK + have;
        const end = Math.min(st.to * CHUNK, this.size);
        // Phones sometimes leave a request hanging after sleep, so give up on silence and ask again.
        const one = new AbortController(), stop = () => one.abort(); let quiet, hung = false;
        const alarm = () => { clearTimeout(quiet); quiet = setTimeout(() => { hung = true; one.abort(); }, 15000); };
        st.ctl.signal.addEventListener('abort', stop); alarm();
        try {
          const got = await this.open(pos, end, one.signal, tries), body = got.body || got, part = got.end || end;
          const rd = body.getReader(); let first = true;
          for (;;) {
            const { done, value } = await rd.read();
            if (done) break;
            alarm(); tries = 0; if (first) { first = false; got.good?.(); }
            let v = value;
            while (v.length) {
              const k = Math.floor(pos / CHUNK), off = pos - k * CHUNK;
              let c = this.chunks.get(k);
              if (k !== st.cur) {
                st.cur = k;
                if (k >= st.to || (c && c.got > 0)) { st.ctl.abort(); rd.cancel().catch(() => {}); return; }
              }
              if (!c) { c = { buf: new Uint8Array(this.chunkLen(k)), got: 0, used: ++this.tick }; this.chunks.set(k, c); this.evict(); }
              const take = Math.min(v.length, c.buf.length - off);
              if (off <= c.got) { c.buf.set(v.subarray(0, take), off); c.got = Math.max(c.got, off + take); }
              pos += take; v = v.subarray(take);
            }
            this.wake();
          }
          if (pos >= end) { st.cur = st.to; break; }
          if (pos < part) throw new Error('The connection ended early');
        } catch (x) {
          if (st.ctl.signal.aborted) return;
          const err = hung ? new Error('No data for 15 seconds') : x instanceof Error ? x : new Error(String(x?.message || x));
          if (err.fatal || ++tries > 7) { err.net = true; this.error = err; return; }
          await sleep(Math.min(250 * 2 ** tries, 5000));
        } finally { clearTimeout(quiet); st.ctl.signal.removeEventListener('abort', stop); }
      }
    } finally { this.streams.delete(st); this.wake(); }
  }
  // Drop downloads that no longer matter after a jump.
  halt() { for (const s of this.streams) s.ctl.abort(); this.streams.clear(); this.last = -9; this.seq = 0; this.wake(); }
  close() { this.closed = true; this.halt(); this.chunks.clear(); this.wake(); }
}
export const blobStore = b => new ByteStore(b.size, async (s, e) => b.slice(s, e).stream());

/* ---------- subtitles ---------- */
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const cueHTML = t => esc(t.replace(/\{\\[^}]*\}/g, '').replace(/<\/?(?:font|c|v|u|span)[^>]*>/gi, '').trim())
  .replace(/&lt;(\/?)(i|b)&gt;/gi, '<$1$2>').replace(/\r?\n/g, '<br>');
export function parseSubs(buf) {
  let t;
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { t = new TextDecoder('windows-1252').decode(buf); }
  const sec = s => s.trim().replace(',', '.').split(':').reduce((a, x) => a * 60 + parseFloat(x), 0);
  const out = [];
  for (const block of t.replace(/\r/g, '').replace(/^\uFEFF/, '').split(/\n\s*\n/)) {
    const m = block.match(/((?:\d+:)?\d+:\d+[.,]\d+)\s*-->\s*((?:\d+:)?\d+:\d+[.,]\d+)[^\n]*\n([\s\S]+)/);
    if (m) out.push({ s: sec(m[1]), e: sec(m[2]), h: cueHTML(m[3]) });
  }
  return out.sort((a, b) => a.s - b.s);
}

// Small MKV reader used only for the text subtitles inside the file.
class MkvSubs {
  constructor(store) { this.store = store; this.tracks = []; this.cues = []; this.scale = 1e6; this.run = 0; }
  static vint(b, p, keep) {
    let len = 1, m = 0x80;
    while (len <= 8 && !(b[p] & m)) { len++; m >>= 1; }
    if (len > 8) return null;
    let v = keep ? b[p] : b[p] & (m - 1), ones = (b[p] & (m - 1)) === m - 1;
    for (let i = 1; i < len; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 255) ones = false; }
    return { v, len, unknown: ones };
  }
  async head(pos) {
    if (pos >= this.store.size - 2) return null;
    const b = await this.store.read(pos, pos + 12, true);
    const id = MkvSubs.vint(b, 0, true); if (!id) return null;
    const sz = MkvSubs.vint(b, id.len, false); if (!sz) return null;
    const data = pos + id.len + sz.len;
    return { id: id.v, data, size: sz.v, unknown: sz.unknown, end: data + sz.v };
  }
  static *kids(b, p = 0, end = b.length) {
    while (p < end - 1) {
      const id = MkvSubs.vint(b, p, true), sz = id && MkvSubs.vint(b, p + id.len, false);
      if (!sz) return;
      const s = p + id.len + sz.len;
      yield { id: id.v, b: b.subarray(s, Math.min(s + sz.v, end)) };
      p = s + sz.v;
    }
  }
  static num(b) { let n = 0; for (const x of b) n = n * 256 + x; return n; }
  static str(b) { return new TextDecoder().decode(b).replace(/\0+$/, ''); }
  async init() {
    const K = MkvSubs, h = await this.head(0);
    if (!h || h.id !== 0x1A45DFA3) return false;
    const seg = await this.head(h.end);
    if (!seg || seg.id !== 0x18538067) return false;
    this.base = seg.data;
    let pos = seg.data, cuesAt = 0;
    for (let n = 0; n < 60; n++) {
      const x = await this.head(pos);
      if (!x) break;
      if (x.id === 0x1F43B675) { this.first = pos; break; }
      if ([0x114D9B74, 0x1549A966, 0x1654AE6B, 0x1C53BB6B].includes(x.id) && x.size < 3e7) {
        const b = await this.store.read(x.data, x.end, true);
        if (x.id === 0x114D9B74) for (const s of K.kids(b)) {
          let id = 0, at = 0;
          for (const f of K.kids(s.b)) { if (f.id === 0x53AB) id = K.num(f.b); if (f.id === 0x53AC) at = K.num(f.b); }
          if (id === 0x1C53BB6B) cuesAt = this.base + at;
        }
        if (x.id === 0x1549A966) for (const f of K.kids(b)) if (f.id === 0x2AD7B1) this.scale = K.num(f.b);
        if (x.id === 0x1654AE6B) this.readTracks(b);
        if (x.id === 0x1C53BB6B) { this.readCues(b); cuesAt = 0; }
      }
      pos = x.end;
    }
    if (this.tracks.length && cuesAt) {
      const x = await this.head(cuesAt);
      if (x?.id === 0x1C53BB6B && x.size < 3e7) this.readCues(await this.store.read(x.data, x.end, true));
    }
    return true;
  }
  readTracks(b) {
    const K = MkvSubs;
    for (const e of K.kids(b)) {
      if (e.id !== 0xAE) continue;
      const t = { list: [], keys: new Set(), lang: 'eng', name: '' }; let type = 0;
      for (const f of K.kids(e.b)) {
        if (f.id === 0xD7) t.num = K.num(f.b);
        else if (f.id === 0x83) type = K.num(f.b);
        else if (f.id === 0x86) t.codec = K.str(f.b);
        else if (f.id === 0x22B59C) t.lang = K.str(f.b);
        else if (f.id === 0x22B59D) t.bcp = K.str(f.b);
        else if (f.id === 0x536E) t.name = K.str(f.b);
        else if (f.id === 0x55AA) t.forced = K.num(f.b) === 1;
        else if (f.id === 0x6D80) for (const c of K.kids(f.b)) for (const d of K.kids(c.b)) if (d.id === 0x5034) {
          t.comp = 0;
          for (const g of K.kids(d.b)) { if (g.id === 0x4254) t.comp = K.num(g.b); if (g.id === 0x4255) t.strip = g.b.slice(); }
        }
      }
      if (type === 0x11 && /^S_TEXT\/(UTF8|ASCII|ASS|SSA|WEBVTT)|^S_(ASS|SSA)/.test(t.codec || '')) this.tracks.push(t);
      else if (type === 0x11) this.pictures = true;
    }
  }
  readCues(b) {
    const K = MkvSubs;
    for (const c of K.kids(b)) {
      if (c.id !== 0xBB) continue;
      let t = 0, at = null;
      for (const f of K.kids(c.b)) {
        if (f.id === 0xB3) t = K.num(f.b) * this.scale / 1e9;
        if (f.id === 0xB7 && at === null) for (const g of K.kids(f.b)) if (g.id === 0xF1) at = this.base + K.num(g.b);
      }
      if (at !== null) this.cues.push([t, at]);
    }
    this.cues.sort((x, y) => x[0] - y[0]);
  }
  async payload(t, b) {
    if (t.comp === 0) {
      const s = new Blob([b]).stream().pipeThrough(new DecompressionStream('deflate'));
      return new Uint8Array(await new Response(s).arrayBuffer());
    }
    if (t.comp === 3 && t.strip) { const o = new Uint8Array(t.strip.length + b.length); o.set(t.strip); o.set(b, t.strip.length); return o; }
    return b;
  }
  stop() { this.run++; }
  // Follows along behind the video download, so it never fetches extra data.
  async walk(from, reached) {
    const K = MkvSubs, me = ++this.run;
    if (!this.tracks.length) return;
    let pos = this.first, ct = 0;
    for (const [t, at] of this.cues) { if (t > from) break; pos = at; }
    if (!pos) return;
    while (me === this.run) {
      const x = await this.head(pos);
      if (!x || me !== this.run) return;
      if (x.id === 0x1F43B675) { pos = x.data; continue; }
      if (x.id === 0xE7) {
        ct = K.num(await this.store.read(x.data, x.end, true)) * this.scale / 1e9;
        while (me === this.run && ct > reached() - 0.5 && reached() !== Infinity) await sleep(400);
      } else if (x.id === 0xA0 || x.id === 0xA3) {
        let at = x.data;
        if (x.id === 0xA0) { const y = await this.head(at); at = y?.id === 0xA1 ? y.data : -1; }
        const num = at < 0 ? null : K.vint(await this.store.read(at, at + 8, true), 0, false)?.v;
        const t = num === null ? null : this.tracks.find(k => k.num === num);
        if (t && x.size < 2e6) {
          const b = await this.store.read(x.data, x.end, true);
          let blk = b, dur = 0;
          if (x.id === 0xA0) for (const f of K.kids(b)) { if (f.id === 0xA1) blk = f.b; if (f.id === 0x9B) dur = K.num(f.b) * this.scale / 1e9; }
          const n = K.vint(blk, 0, false).len;
          const s = ct + ((blk[n] << 24 >> 16) | blk[n + 1]) * this.scale / 1e9;
          try { this.add(t, s, dur, K.str(await this.payload(t, blk.subarray(n + 3)))); } catch {}
        }
      }
      if (x.unknown) return;
      pos = x.end;
    }
  }
  add(t, s, dur, text) {
    if (/ASS|SSA/.test(t.codec)) {
      text = text.split(',').slice(8).join(',').replace(/\\N/gi, '\n').replace(/\\h/g, ' ');
      if (/\{[^}]*\\p[1-9]/.test(text)) return;   // vector drawings, not words
    }
    const key = s.toFixed(2) + text;
    const h = cueHTML(text);
    if (!h || t.keys.has(key)) return;
    t.keys.add(key);
    let i = t.list.length; while (i && t.list[i - 1].s > s) i--;
    t.list.splice(i, 0, { s, e: s + (dur || 4), h });
  }
}

/* ---------- audio that Safari can't play: decode, fold to stereo ---------- */
const loaded = {};
const decoders = {
  dts: () => import('./vendor/dts.js').then(m => m.registerDtsDecoder()),
  truehd: () => import('./vendor/truehd.js').then(m => m.registerTrueHdDecoder()),
  ac3: () => import('./vendor/ac3.js').then(m => m.registerAc3Decoder()),
};
async function readyToConvert(track) {
  let k = await track.getCodec(); if (k === 'eac3') k = 'ac3';
  if (decoders[k] && !loaded[k]) { await decoders[k](); loaded[k] = true; }
  if (!loaded.enc) {
    if (!(await MB.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 192000 }).catch(() => false)))
      (await import('./vendor/aac-encoder.js')).registerAacEncoder();
    loaded.enc = true;
  }
  return track.canDecode();
}
function toStereo(s) {
  const n = s.numberOfFrames, c = s.numberOfChannels, ts = s.timestamp, ch = [];
  for (let i = 0; i < c; i++) { ch[i] = new Float32Array(n); s.copyTo(ch[i], { planeIndex: i, format: 'f32-planar' }); }
  s.close();
  const out = new Float32Array(n * 2), L = out.subarray(0, n), R = out.subarray(n);
  if (c === 1) { L.set(ch[0]); R.set(ch[0]); }
  else if (c === 2) { L.set(ch[0]); R.set(ch[1]); }
  else {
    // FL FR FC LFE then left/right pairs. The centre carries the dialogue.
    const pairs = []; const from = c >= 6 ? 4 : c === 5 ? 3 : 2;
    const mid = c === 4 ? null : ch[2];
    for (let i = from; i < c; i += 2) pairs.push([ch[i], ch[i + 1] || ch[i]]);
    const g = 1 / (1 + 0.55 + 0.25 * pairs.length);
    for (let i = 0; i < n; i++) {
      const m = mid ? mid[i] * 0.85 : 0;
      let l = ch[0][i] + m, r = ch[1][i] + m;
      for (const p of pairs) { l += p[0][i] * 0.6; r += p[1][i] * 0.6; }
      l *= g * 1.3; r *= g * 1.3;
      L[i] = l > 1 ? 1 : l < -1 ? -1 : l; R[i] = r > 1 ? 1 : r < -1 ? -1 : r;
    }
  }
  return new MB.AudioSample({ data: out, format: 'f32-planar', numberOfChannels: 2, sampleRate: s.sampleRate, timestamp: ts });
}

/* ---------- the engine ---------- */
export class Engine extends EventTarget {
  constructor(video) {
    super();
    this.v = video; this.sid = 0; this.pumped = 0; this.base = 0; this.q = Promise.resolve();
    this.audio = []; this.subs = []; this.sub = null; this.dead = false; this.level = 0;
    this.onSeeking = () => this.seeked();
    video.addEventListener('seeking', this.onSeeking);
    this.dog = setInterval(() => this.watch(), 700);
  }
  static get supported() { return !!MS; }
  emit(n, d) { this.dispatchEvent(new CustomEvent(n, { detail: d })); }

  // Must be called straight from the tap, or iOS refuses to start with sound.
  prime() {
    const v = this.v;
    v.disableRemotePlayback = true;
    this.ms = new MS();
    this.opened = new Promise(r => this.ms.addEventListener('sourceopen', r, { once: true }));
    this.url = URL.createObjectURL(this.ms);
    v.src = this.url;
    v.play().catch(() => {});
  }

  async open(store, { start = 0, audioLang = '', extraSubs = [] } = {}) {
    this.store = store; this.startAt = start;
    try {
      this.input = new MB.Input({
        formats: MB.ALL_FORMATS,
        source: new MB.CustomSource({ getSize: () => store.size, read: (s, e) => store.read(s, e), handleUnhandledError: () => {} }),
      });
      if (!(await this.input.canRead())) throw new PlayError('container', 'This kind of video file isn’t supported. MKV, MP4, MOV, WebM and TS files work.');
      const vt = this.vt = await this.input.getPrimaryVideoTrack();
      if (!vt) throw new PlayError('novideo', 'There’s no video in this file.');
      this.vcfg = await vt.getDecoderConfig();
      if (!this.vcfg) throw new PlayError('codec', 'This video uses an older format that iPhone can’t play.');
      this.vcodec = this.vcfg.codec.replace(/^hev1/, 'hvc1').replace(/^avc3/, 'avc1');
      if (!MS.isTypeSupported(`video/mp4; codecs="${this.vcodec}"`)) {
        const n = { hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', avc: '10-bit H.264', vp8: 'VP8', prores: 'ProRes' }[await vt.getCodec()] || 'this format';
        throw new PlayError('codec', `This video is in ${n}, which this device can’t play.`);
      }
      const ats = await this.input.getAudioTracks();
      this.audio = [];
      for (const t of ats) {
        const codec = await t.getCodec(), cs = await t.getCodecParameterString().catch(() => null);
        const disp = await t.getDisposition();
        this.audio.push({
          t, codec, cs, lang: await t.getLanguageCode(), name: await t.getName(), ch: await t.getNumberOfChannels().catch(() => 2),
          def: disp.default, commentary: disp.commentary || /comment/i.test(await t.getName() || ''),
          native: !!codec && !!cs && !codec.startsWith('pcm') && MS.isTypeSupported(`video/mp4; codecs="${this.vcodec},${cs}"`),
        });
      }
      const pool = this.audio.filter(a => !a.commentary && a.codec), first = pool.find(a => a.lang === audioLang) || pool.find(a => a.def) || pool[0] || this.audio[0];
      this.a = first ? pool.find(a => a.lang === first.lang && a.native) || first : null;
      this.duration = await this.input.getDurationFromMetadata().catch(() => null) || await this.input.computeDuration();

      this.subs = extraSubs.map((x, i) => ({ id: 'x' + i, ...x }));
      this.mkv = new MkvSubs(store);
      const ok = await this.mkv.init().catch(() => false);
      if (ok) this.mkv.tracks.forEach(t => this.subs.push({ id: 'm' + t.num, lang: t.bcp || t.lang, name: t.name, forced: t.forced, list: t.list }));
      if (this.dead) return;

      await this.opened;
      if (this.dead) return;
      await this.pickAudio(this.a);
      this.sb = this.ms.addSourceBuffer(this.mime);
      this.sb.addEventListener('error', () => { this.sbError = true; });
      this.ms.duration = this.duration;
      if (this.startAt > this.duration - 5) this.startAt = 0;
      this.run(this.startAt);
      this.emit('ready');
    } catch (e) { if (!this.dead) this.emit('error', e); }
  }

  async pickAudio(a) {
    this.a = a; this.convert = false;
    const asIs = a?.native && !this.level;
    let cs = asIs ? a.cs : null;
    if (a && !asIs) {
      this.emit('note', 'Preparing sound…');
      const ok = a.codec && await readyToConvert(a.t).catch(e => (console.warn(e), false));
      if (ok) { this.convert = true; cs = 'mp4a.40.2'; }
      else { this.a = null; this.emit('note', 'This sound format isn’t supported, so the video is silent'); }
    }
    this.mime = `video/mp4; codecs="${this.vcodec}${cs ? ',' + cs : ''}"`;
  }
  async setAudio(i) {
    const a = this.audio[i]; if (!a || a === this.a) return;
    const at = this.v.currentTime;
    this.sid++;
    await this.pickAudio(a);
    await this.op(() => { if (this.sb.changeType) this.reset(); this.sb.changeType?.(this.mime); });
    this.run(at);
  }

  // If Safari chokes on the file as it is, rebuild with converted sound, then without sound.
  async recover(why) {
    if (this.dead || !this.duration) return false;
    if (this.mending) return true;
    const a = this.a; this.level = a && !this.convert && !this.level ? 1 : 2;
    if (this.tried === this.level || (this.level === 2 && !a)) return false;
    this.tried = this.level; this.mending = true; console.warn('recovering', this.level, why);
    try {
      const at = this.startAt || this.v.currentTime || this.base || 0;
      this.sid++; this.out?.cancel().catch(() => {}); this.mkv?.stop(); this.sb = null; this.q = Promise.resolve();
      const old = this.url; this.emit('note', this.level === 1 ? 'Trying another way to play this…' : 'Safari can’t play this sound, so it’s off');
      this.prime(); if (old) URL.revokeObjectURL(old);
      await this.opened; await this.pickAudio(this.level === 2 ? null : a);
      if (this.dead) return true;
      this.sbError = false; this.sb = this.ms.addSourceBuffer(this.mime); this.sb.addEventListener('error', () => { this.sbError = true; });
      this.ms.duration = this.duration; this.startAt = at; this.run(at); return true;
    } catch (x) { console.warn(x); return false; } finally { this.mending = false; }
  }

  // Everything that touches the SourceBuffer goes through one queue.
  op(fn) {
    const p = this.q.then(async () => {
      if (this.dead) return;
      const idle = () => this.sb?.updating ? new Promise(r => this.sb.addEventListener('updateend', r, { once: true })) : null;
      await idle(); const r = await fn(); await idle(); return r;
    });
    this.q = p.catch(() => {});
    return p;
  }
  reset() { if (this.ms.readyState === 'open') this.sb.abort(); }
  bufferedAt(t) {
    const b = this.v.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) - 0.05 <= t && t < b.end(i)) return b.end(i);
    return 0;
  }
  async append(id, parts) {
    let len = 0; for (const p of parts) len += p.length;
    const data = new Uint8Array(len); len = 0; for (const p of parts) { data.set(p, len); len += p.length; }
    for (let n = 0; id === this.sid && !this.dead; n++) {
      try { await this.op(() => { if (id === this.sid) this.sb.appendBuffer(data); }); break; }
      catch (e) {
        if (e.name !== 'QuotaExceededError') throw e;
        const cut = this.v.currentTime - 6;
        await this.op(() => { if (cut > 1 && this.v.buffered.length && this.v.buffered.start(0) < cut) this.sb.remove(0, cut); });
        await sleep(n ? 1000 : 50);
      }
    }
    if (this.sbError) throw new PlayError('decode', 'Safari couldn’t read part of this video.');
    this.sent.push([this.pumped, data.length]);
  }
  async room(id) {
    for (;;) {
      if (id !== this.sid || this.dead) return false;
      const now = this.v.currentTime, ahead = this.pumped - now;
      while (this.sent.length && this.sent[0][0] < now) this.sent.shift();
      const bytes = this.sent.reduce((n, x) => n + x[1], 0);
      if (ahead < 5 || (ahead < AHEAD_SECONDS && bytes < AHEAD_BYTES && (this.ms.streaming !== false || ahead < 12))) return true;
      const b = this.v.buffered;
      if (b.length && b.start(0) < now - 60) this.op(() => this.sb.remove(0, now - 25)).catch(() => {});
      await sleep(400);
    }
  }

  async run(t) {
    const id = ++this.sid, live = () => id === this.sid && !this.dead;
    this.out?.cancel().catch(() => {});
    this.store.halt(); this.mkv?.stop();
    this.sent = []; this.sbError = false; this.pumped = t; this.base = t;
    let vi, ai, ap = null;
    try {
      const vs = new MB.EncodedPacketSink(this.vt);
      const key = await vs.getKeyPacket(t, { verifyKeyPackets: false }) || await vs.getFirstKeyPacket();
      if (!live()) return;
      if (!key) throw new PlayError('novideo', 'There’s no video in this file.');
      const K = this.base = key.timestamp;
      await this.op(() => { if (!live()) return; this.reset(); if (this.v.buffered.length) this.sb.remove(0, Infinity); });
      await this.op(() => { if (!live()) return; this.reset(); this.sb.timestampOffset = K; });
      if (!live()) return;

      const wait = []; let parts = [];
      const out = this.out = new MB.Output({
        target: new MB.NullTarget(),
        format: new MB.Mp4OutputFormat({
          fastStart: 'fragmented', minimumFragmentDuration: 0.8,
          onFtyp: d => parts.push(d.slice()), onMoov: d => { parts.push(d.slice()); wait.push(parts); parts = []; },
          onMoof: d => parts.push(d.slice()), onMdat: d => { parts.push(d.slice()); wait.push(parts); parts = []; },
        }),
      });
      const drain = async () => { while (wait.length && live()) await this.append(id, wait.shift()); };

      const vsrc = new MB.EncodedVideoPacketSource(await this.vt.getCodec());
      out.addVideoTrack(vsrc);
      let asrc = null, acfg = null;
      const a = this.a;
      if (a) {
        if (this.convert) { asrc = new MB.AudioSampleSource({ codec: 'aac', bitrate: 192000 }); ai = new MB.AudioSampleSink(a.t).samples(K); }
        else {
          asrc = new MB.EncodedAudioPacketSource(a.codec); acfg = await a.t.getDecoderConfig();
          const as = new MB.EncodedPacketSink(a.t);
          const p0 = await as.getPacket(K) || await as.getFirstPacket();
          ai = p0 ? as.packets(p0) : null;
        }
        if (ai) out.addAudioTrack(asrc);
      }
      await out.start();
      vi = vs.packets(key);
      this.mkv?.walk(K, () => this.ended === id ? Infinity : this.pumped).catch(() => {});

      const nextV = async () => { for (;;) { const r = await vi.next(); if (r.done) return null; if (r.value.timestamp >= K - 1e-4) return r.value; } };
      const nextA = async () => {
        if (!ai) return null;
        for (;;) {
          const r = await ai.next(); if (r.done) return null;
          if (r.value.timestamp >= K - 1e-4) return r.value;
          r.value.close?.();
        }
      };
      let vp = await nextV(), v1 = true, a1 = true;
      ap = await nextA();
      while ((vp || ap) && live()) {
        if (vp && (!ap || vp.timestamp <= ap.timestamp + 0.2)) {
          const ts = vp.timestamp;
          await vsrc.add(vp.clone({ timestamp: Math.max(0, ts - K) }), v1 ? { decoderConfig: this.vcfg } : undefined); v1 = false;
          if (ts > this.pumped) this.pumped = ts;
          vp = await nextV(); if (!vp) vsrc.close();
        } else {
          if (this.convert) { ap = toStereo(ap); ap.setTimestamp(Math.max(0, ap.timestamp - K)); await asrc.add(ap); ap.close(); }
          else { await asrc.add(ap.clone({ timestamp: Math.max(0, ap.timestamp - K) }), a1 ? { decoderConfig: acfg } : undefined); a1 = false; }
          ap = await nextA(); if (!ap) asrc.close();
        }
        if (wait.length) { await drain(); if (!(await this.room(id))) break; }
      }
      if (!live()) return;
      await out.finalize(); await drain();
      if (live()) { this.ended = id; await this.op(() => { if (live() && this.ms.readyState === 'open') this.ms.endOfStream(); }); }
    } catch (e) {
      if (live() && e.name !== 'AbortError' && !(e instanceof MB.InputDisposedError)) { if (e.net || (e instanceof PlayError && e.code !== 'decode') || !(await this.recover(e))) this.emit('error', e); }
    } finally { if (this.convert) try { ap?.close(); } catch {} vi?.return?.().catch?.(() => {}); ai?.return?.().catch?.(() => {}); }
  }

  seeked() {
    if (!this.sb || this.dead) return;
    const t = this.v.currentTime;
    if (this.bufferedAt(t)) return;
    if (t >= this.base - 0.1 && t <= this.pumped + 4) return;   // already on its way
    clearTimeout(this.sk); this.sk = setTimeout(() => this.run(this.v.currentTime), 60);
  }
  // Jumps to the resume point once Safari knows the length, and gets past small gaps.
  watch() {
    const v = this.v;
    if (!this.sb || this.dead || !v.buffered.length) return;
    if (this.startAt && v.readyState >= 1) { const s = this.startAt; this.startAt = 0; if (Math.abs(v.currentTime - s) > 1) { v.currentTime = s; return; } }
    const t = v.currentTime;
    if (v.readyState >= 3 || this.bufferedAt(t)) { this.stuck = 0; return; }
    for (let i = 0; i < v.buffered.length; i++) { const s = v.buffered.start(i); if (s > t && s - t < 1.5) { v.currentTime = s + 0.02; return; } }
    if (this.pumped > t + 3 && (this.stuck = (this.stuck || 0) + 1) > 5) { this.stuck = 0; this.run(t); }
  }
  retry() { this.store.error = null; if (this.sb) this.run(this.v.currentTime || this.startAt); }
  cue(t) {
    const l = this.sub?.list; if (!l) return '';
    let out = '';
    for (const c of l) { if (c.s > t) break; if (c.e > t) out += (out ? '<br>' : '') + c.h; }
    return out;
  }
  destroy() {
    this.dead = true; this.sid++; clearInterval(this.dog); clearTimeout(this.sk);
    this.v.removeEventListener('seeking', this.onSeeking);
    this.mkv?.stop(); this.out?.cancel().catch(() => {}); this.store?.close();
    try { this.input?.dispose(); } catch {}
    this.v.pause(); this.v.removeAttribute('src'); this.v.load();
    if (this.url) URL.revokeObjectURL(this.url);
  }
}
