// Works out what a video is from its file name. No network here, so it's easy to test.
export const norm = s => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/['’]/g, '').replace(/[^a-z0-9\u0080-\uffff]+/g, ' ').trim();

const JUNK = /\b(2160p|1440p|1080[pi]|720p|480[pi]|576[pi]|4k|uhd|hdr\d*|sdr|dv|dovi|blu ?ray|bdmv|b[dr] ?rip|web ?-?dl|web ?-?rip|web(?= ?(?:[hx] ?26|\d{3,4}p))|hdtv|dvd ?rip|dvd|remux|[hx] ?26[45]|hevc|avc|av1|10 ?bit|\d\dmm|aac\d*|flac|opus|e?ac3|ddp?\d*|dts|truehd|atmos|proper|repack|extended|uncut|unrated|uncensored|remastered|imax|multi|dual ?audio|complete (?:series|season|collection)|criterion|theatrical|directors cut|(?:eng(?:lish)?|jap(?:anese)?)[ -]?(?:dub(?:bed)?|sub(?:bed|s)?|audio)|dubbed|subbed|nf|amzn|dsnp|hmax|atvp|v\d)\b/i;
export const HOME = /^(img|vid|mvi|dsc|pxl|gx|gh|gopr|dji|mov|screen ?rec|rpreplay|whatsapp|trim|snapchat|video|fullsizerender|copy of img)[\s_.-]?[\d_]|^\d{8}[_ ]|^(rpreplay|screen ?recording|trim\.)/i;
const EDIT = /\b(re-?cut|fan[ -]?edit(?:ed)?|fan[ -]?cut)\b/i;
const PLAIN = /^(my drive|movies?|films?|videos?|tv|tv shows?|shows?|series|anime|cartoons?|media|downloads?|new folder|untitled folder|season packs?|)$/i;
const SEASON = /^(?:season|series|s)\s*0?(\d{1,2})\b|\b(?:season|s)\s*0?(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th) season\b/i;

// Fan edits number their episodes their own way. Known ones are split into their arcs.
export const ARCS = { 'dragon ball z recut': [[1, 16, 'Saiyan'], [17, 50, 'Freeza'], [51, 87, 'Cell'], [88, 128, 'Buu']] };

function cut(s) {
  let year = 0; s = s.replace(/^(www \S+ \S+)\s*-\s*/i, '');
  const ys = [...s.matchAll(/(?:^|[([ ])((?:19|20)\d\d)(?=[)\] ]|$)/g)].filter(m => m.index > 0);
  if (ys.length) { const m = ys[ys.length - 1]; year = +m[1]; s = s.slice(0, m.index); }
  const j = s.search(JUNK); if (j > 0) s = s.slice(0, j);
  s = s.replace(/[[({][^\])}]*$/, '').replace(/[[(]\s*[\])]/g, '').replace(/^[\s\-–:,]+|[\s\-–:,(]+$/g, '').replace(/\s+/g, ' ').trim();
  return { title: s, year };
}
const isYear = n => /^(19|20)\d\d$/.test(n);

// siblings(prefix, dir): how many numbered files share this start, or sit in this folder.
export function parse(f, siblings = () => 0) {
  const tidy = s => String(s || '').replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  let n = f.name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/(\s-\s*0*\d{1,3})\.5\b/, '$1½');
  const raw = tidy(n);
  n = tidy(n).replace(/\[(S\d{1,2} ?E\d{1,3}|\d{1,3})(?:v\d)?\]/gi, ' - $1 ').replace(/[[{][^\]}]*[\]}]/g, ' ').replace(/\(([^)]*)\)/g, (all, x) => JUNK.test(x) ? ((x.match(/(19|20)\d\d(?!p)/) || [''])[0] && ` (${x.match(/(19|20)\d\d(?!p)/)[0]}) `) : all).replace(/\s+/g, ' ').trim() || raw;
  const [d1, d2] = (f.up || ['', '']).map(tidy), sd = SEASON.exec(d1), dirS = sd ? +(sd[1] || sd[2] || sd[3]) : /^specials?$/i.test(d1) ? 0 : null;
  const junkAhead = `(?=\\s*(?:$|-|\\(|:|${JUNK.source}))`;
  // V3 beats V2, and a repack beats the first try. An alternate cut isn't the same episode.
  const ver = +(/(?:^|[\s[(\d])v(\d)(?=[\s\])]|$)/i.exec(raw)?.[1] || 1) + (/\b(repack|proper|rerip)\b/i.test(raw) ? .5 : 0), alt = /\balt(ernate|ernative)?\b/i.test(raw);
  let m, t = null, s = null, e = null, rest = '';
  const take = (title, S, E, after) => { t = title; s = S; e = E; rest = after || ''; };
  if (m = /^(.*?)[\s\-(]*\bS(\d{1,2})\s?[-x]?\s?EP?\s?(\d{1,3})(.*)$/i.exec(n)) take(m[1], +m[2], +m[3], m[4]);
  else if (m = /^(.*?)[\s\-(]*\b(\d{1,2})x(\d{2,3})\b(.*)$/i.exec(n)) take(m[1], +m[2], +m[3], m[4]);
  else if (m = /^(.*?)[\s\-(]*\bseason (\d{1,2})\b.*?\bep(?:isode)?\s?(\d{1,3})\b(.*)$/i.exec(n)) take(m[1], +m[2], +m[3], m[4]);
  else if (m = /^(.*?)[\s\-(]*\b(\d{1,2})(?:st|nd|rd|th) season\s*(?:-|ep(?:isode)?)?\s*(\d{1,3})\b(.*)$/i.exec(n)) take(m[1], +m[2], +m[3], m[4]);
  else if (m = /^(.*?)[\s\-(]*\b(?:S|season )(\d{1,2})\s*-?\s+(\d{1,3})\b(.*)$/i.exec(n)) take(m[1], +m[2], +m[3], m[4]);
  else if (m = /^(.*?)[\s\-(]*(?:\b(?:ep|episode|e)\s?|#)(\d{1,4})\b(.*)$/i.exec(n)) take(m[1], dirS, +m[2], m[3]);
  else if ((m = new RegExp(`^(.+?)\\s+-\\s*(\\d{1,4})(½)?(?:\\s?v\\d)?${junkAhead}(.*)$`, 'i').exec(n)) && !isYear(m[2]) && (m[2].length > 1 || dirS !== null || siblings(norm(m[1])) >= 6))
    take(m[1], dirS, +m[2] + (m[3] ? .5 : 0), n.slice(m[0].length - m[m.length - 1].length));
  else if ((m = /^0*(\d{1,3})\b(?!\s*(?:p|years|days)\b)[\s\-–)]*(.*)$/i.exec(n)) && (dirS !== null || (!PLAIN.test(d1) && siblings('#' + f.dir) >= 3))) take('', dirS, +m[1], m[2]);
  else if ((m = new RegExp(`^(.+?)\\s+(0\\d{3}|\\d{1,3})(?:\\s?v\\d)?${junkAhead}(.*)$`, 'i').exec(n)) && (/^0\d/.test(m[2]) || dirS !== null || siblings(norm(m[1])) >= 6)) take(m[1], dirS, +m[2], n.slice(m[0].length - m[m.length - 1].length));
  else if (dirS !== null) take('', dirS, null, n);

  if (t !== null) {
    let r = cut(t);
    if (!r.title) { const up = [d1, d2].find(x => x && !PLAIN.test(x) && !/^(season|series|s)\s*\d|^specials?$/i.test(x)) || ''; r = cut(up.replace(/[[{][^\]}]*[\]}]/g, ' ').replace(/\s*-?\s*\b(season|s)\s*\d.*$/i, '')); }
    if (r.title) return { type: 's', ...edit(r), s, e: alt && e !== null && e % 1 === 0 ? e + .1 : e, rest: cut(rest).title.replace(/^alt(ernate|ernative)?( cut)?$/i, ''), ver, alt };
  }
  const r = cut(n); if (!r.year) r.year = cut(raw).year;
  return { type: 'm', ...edit({ title: r.title || raw, year: r.year }), s: null, e: null, rest: '', ver, alt };
}
// Folder names worth trying as a title.
export const folders = f => (f.up || []).map(x => String(x || '').replace(/[._]+/g, ' ').trim()).filter(x => x && !PLAIN.test(x) && !SEASON.test(x) && !/^specials?$/i.test(x)).map(x => cut(x.replace(/[[{][^\]}]*[\]}]/g, ' '))).filter(x => x.title);
function edit(r) {
  const m = EDIT.exec(r.title); if (!m || !m.index) return { ...r, edit: '' };
  return { ...r, title: r.title.slice(0, m.index).replace(/[\s\-–:,(]+$/, ''), edit: /re/i.test(m[1]) ? 'Recut' : 'Fan Edit' };
}
// Looser reading of a name, used to count how many files belong together.
export function prefixes(f) {
  const n = f.name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ').replace(/[[{][^\]}]*[\]}]/g, ' ').trim(), out = [];
  const m = /^(.+?)[\s-]+\d{1,3}\b/.exec(n); if (m) out.push(norm(m[1]));
  if (/^\d{1,3}\b/.test(n)) out.push('#' + f.dir);
  return out;
}

/* ---- how alike two titles are, forgiving typos ---- */
function edits(a, b) {
  let p2 = [], p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const c = [i];
    for (let j = 1; j <= b.length; j++) {
      c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) c[j] = Math.min(c[j], p2[j - 2] + 1);
    }
    p2 = p; p = c;
  }
  return p[b.length];
}
const ratio = (a, b) => 1 - edits(a, b) / Math.max(a.length, b.length, 1);
const ROMAN = { ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9' };
const words = s => norm(s).replace(/^(the|a|an) (?=.)/, '').split(' ').map(w => ROMAN[w] || w);
export function alike(a, b) {
  const A = words(a), B = words(b), x = A.join(' '), y = B.join(' ');
  if (x === y) return 1;
  if (A.join('') === B.join('')) return .99;
  const nums = l => l.filter(w => /^\d+$/.test(w)).sort().join();
  let r = Math.max(ratio(x, y), ratio(A.join(''), B.join('')));
  const [lo, hi] = A.length <= B.length ? [A, B] : [B, A], left = [...hi];
  if (lo.join('').length > 2 && lo.every(w => { const i = left.findIndex(v => v === w || (w.length > 3 && ratio(v, w) >= .74)); if (i < 0) return false; left.splice(i, 1); return true; })) r = Math.max(r, Math.max(.6, .92 - .07 * left.length));
  return nums(A) === nums(B) ? r : Math.min(r, .55);
}

/* ---- which season and episode each file is ---- */
// eps: { "season.episode": [name] } from the database. items: [{ f, g }] with g from parse().
function placeNumbered(items, eps, fan, name) {
  if (fan) {
    const arcs = ARCS[norm(name)];
    return items.map(({ f, g }) => {
      if (g.e === null) return { f, ok: false };
      if (g.s === 0) return { f, ok: true, s: 0, e: g.e };
      const whole = Math.floor(g.e), i = arcs ? arcs.findIndex(a => whole >= a[0] && whole <= a[1]) : -1;   // 5.5 goes right after 5
      return { f, ok: true, s: i >= 0 ? i + 1 : g.s ?? 1, e: g.e };
    });
  }
  const has = eps || {}, last = {}, list = Object.entries(has).map(([k, v]) => [...k.split('.').map(Number), v[0]]);
  for (const [s, e] of list) if (s > 0) last[s] = Math.max(last[s] || 0, e);
  const seasons = Object.keys(last).map(Number).sort((a, b) => a - b);
  const straight = n => { for (const s of seasons) { if (n <= last[s]) return [s, n]; n -= last[s]; } return null; };
  const named = (g) => {
    if (norm(g.rest).length < 4) return null;
    let best = null, top = .85;
    for (const [s, e, t] of list) { if (!t || /^(episode|chapter|part) \w+$/i.test(t) || (g.s !== null && s !== g.s)) continue; const r = Math.max(alike(t, g.rest) === 1 ? 1.01 : 0, ratio(norm(t), norm(g.rest))); if (r > top) { top = r; best = [s, e]; } }
    return best;
  };
  return items.map(({ f, g }) => {
    let at = null;
    if (g.s !== null && g.e !== null) {
      if (!list.length || has[`${g.s}.${g.e}`]) at = [g.s, g.e];
      else { const n = straight(g.e); at = named(g) || (n && (g.s === 1 || n[0] === g.s) ? n : [g.s, g.e]); }
    } else if (g.e !== null) at = g.e % 1 && !g.alt ? [0, g.e] : named(g) || (g.e > 0 && straight(g.e)) || [g.e ? 1 : 0, g.e];
    else at = named(g);
    return at ? { f, ok: true, s: at[0], e: at[1] } : { f, ok: false };
  });
}

// Everything gets a place. Files without a number follow name order: as the season's episodes if the
// count fits, otherwise at the end under Specials.
export function place(items, eps, fan, name) {
  const out = placeNumbered(items.map(({ f, g }) => ({ f, g: g.alt && !fan && g.e !== null ? { ...g, e: Math.floor(g.e) } : g })), eps, fan, name);
  items.forEach(({ g }, i) => { if (g.alt && !fan && out[i].ok && g.e !== null) out[i].e += .1; });
  const left = out.map((x, i) => [x, items[i].g]).filter(([x]) => !x.ok).sort((a, b) => a[0].f.name.localeCompare(b[0].f.name, undefined, { numeric: true })), bySeason = {};
  for (const [x, g] of left) (bySeason[g.s ?? 1] ||= []).push(x);
  let extra = 0;
  for (const s in bySeason) {
    const l = bySeason[s], taken = out.some(x => x.ok && x.s === +s), size = Object.keys(eps || {}).filter(k => k.startsWith(s + '.')).length;
    const fits = !fan && +s > 0 && !taken && l.length > 1 && (!size || l.length <= size);
    l.forEach((x, i) => Object.assign(x, { ok: true, loose: true, s: fits ? +s : 0, e: fits ? i + 1 : 100 + extra++ }));
  }
  return out;
}
