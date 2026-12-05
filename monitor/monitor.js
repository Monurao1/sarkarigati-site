// Source monitor for Hostinger Node app: polls official sites + aggregators + news RSS,
// pushes Telegram alerts instantly, serves a private dashboard at /dash/<token>.
// Zero dependencies (Node >= 18). Env: TELEGRAM_TOKEN, TELEGRAM_CHAT, optional DASH_TOKEN, INTERVAL_SEC, STATE_DIR, MONITOR=0 to disable.
const fs = require('fs'), path = require('path'), os = require('os'), https = require('https'), http = require('http'), zlib = require('zlib'), crypto = require('crypto');

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'sources.json'), 'utf8'));
const KW = cfg.keywords.map(k => k.toLowerCase());
const TOKEN = process.env.TELEGRAM_TOKEN || '', CHAT = process.env.TELEGRAM_CHAT || '';
const INTERVAL = Math.max(30, +(process.env.INTERVAL_SEC || 120)) * 1000;
const DASH = process.env.DASH_TOKEN || (TOKEN ? crypto.createHash('sha256').update(TOKEN).digest('hex').slice(0, 20) : '');
const SITE = process.env.SITE_URL || 'https://sarkarigati.brandzivio.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function pickDir() {
  for (const d of [process.env.STATE_DIR, path.join(os.homedir(), 'sg-state'), path.join(__dirname, '..', 'state')]) {
    if (!d) continue;
    try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return d; } catch (e) { }
  }
  return os.tmpdir();
}
const DIR = pickDir(), FILE = path.join(DIR, 'state.json');
let S = { src: {}, alerts: [], sent: [], lastStartMsg: 0, lastDigest: 0, cycles: 0 };
try { S = Object.assign(S, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { }
if (S.v !== 4) { S = { src: {}, alerts: [], sent: [], lastStartMsg: S.lastStartMsg || 0, lastDigest: S.lastDigest || 0, cycles: 0, v: 4 }; }
let RT = { started: Date.now(), lastCycle: 0, lastDur: 0, running: false, ok: 0, total: 0, errors: {} };
function save() { try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(S)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { } }

// ---------- fetching ----------
function get(url, hops = 0, extra = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch (e) { return reject(new Error('bad url')); }
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(u, { headers: { ...extra, 'User-Agent': UA, 'Accept': 'text/html,application/xml,*/*', 'Accept-Encoding': 'gzip, deflate', 'Accept-Language': 'en-IN,en;q=0.9,hi;q=0.8' }, rejectUnauthorized: false, minVersion: 'TLSv1', ciphers: 'DEFAULT:@SECLEVEL=0', secureOptions: require('constants').SSL_OP_LEGACY_SERVER_CONNECT, timeout: 20000 }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) { res.resume(); return resolve(get(new URL(res.headers.location, u).href, hops + 1, extra)); }
      if (res.statusCode >= 400) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const enc = res.headers['content-encoding']; let s = res;
      if (enc === 'gzip') s = res.pipe(zlib.createGunzip()); else if (enc === 'deflate') s = res.pipe(zlib.createInflate());
      const chunks = []; let n = 0;
      s.on('data', c => { n += c.length; if (n < 6e6) chunks.push(c); }); s.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); s.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', e => reject(new Error(e.code || e.message)));
  });
}
const dec = s => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
function links(html, base) {
  const out = {}; const re = /<a\b[^>]*?href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi; let m;
  while ((m = re.exec(html))) {
    let h; try { h = new URL(m[1].replace(/&amp;/g, '&'), base).href; } catch (e) { continue; }
    if (!/^https?:/.test(h)) continue;
    const t = dec(m[2]);
    if (t.length > 6 || /\.pdf($|\?)/i.test(h)) { let k = stable(h) + '#' + t.slice(0, 60), n = 1, k0 = k; while (out[k]) k = k0 + '#' + (++n); out[k] = [t.slice(0, 160) || h.split('/').pop(), h]; }
  }
  return out;
}
function rss(xml) {
  const out = {}; const re = /<item>([\s\S]*?)<\/item>/g; let m;
  while ((m = re.exec(xml))) {
    const t = (/<title>([\s\S]*?)<\/title>/.exec(m[1]) || [])[1], l = (/<link>([\s\S]*?)<\/link>/.exec(m[1]) || [])[1];
    if (t && l) { const lu = dec(l.replace(/<!\[CDATA\[|\]\]>/g, '')); out[lu] = [dec(t.replace(/<!\[CDATA\[|\]\]>/g, '')).slice(0, 160), lu]; }
  }
  return out;
}
const VOL = /token|sid$|session|csrf|nonce|^_|timestamp|^t$|^ts$|rand|^v$/i;
function stable(h) { try { const u = new URL(h); u.hash = ''; u.hostname = u.hostname.replace(/^www\./, ''); for (const [k, v] of [...u.searchParams]) if (VOL.test(k) || v.length > 40 || (v.length >= 10 && /[a-z]/.test(v) && /[A-Z]/.test(v) && /[0-9+\/=]/.test(v))) u.searchParams.delete(k); let r = u.href; if (r.endsWith('/') && u.pathname !== '/') r = r.slice(0, -1); return r; } catch (e) { return h; } }
const relevant = t => { t = (t || '').toLowerCase(); return KW.some(k => t.includes(k)) || /\.pdf($|\?)/.test(t); };

// ---------- classify / dedupe ----------
function classify(t) {
  t = t.toLowerCase();
  if (/admit card|hall ticket|call letter|एडमिट|प्रवेश पत्र/.test(t)) return '🎫 ADMIT CARD';
  if (/answer key|उत्तर कुंजी/.test(t)) return '🔑 ANSWER KEY';
  if (/result|merit list|cut off|cutoff|परिणाम/.test(t)) return '📊 RESULT';
  if (/apply|online form|registration|notification|recruitment|vacancy|advertisement|bharti|भर्ती|अधिसूचना|आवेदन|corrigendum|extension|last date/.test(t)) return '📝 FORM / VACANCY';
  if (/yuva|youth|rozgar|berozgari|bhatta|skill|internship|apprentice|startup|mudra|laptop|tablet|free coaching|scholarship|student|युवा|रोजगार|बेरोजगारी|भत्ता|प्रशिक्षण|छात्र|लैपटॉप|स्टार्टअप/.test(t) && /yojana|scheme|योजना|scholarship|internship|loan|training|coaching|भत्ता|प्रशिक्षण/.test(t)) return '🏛 YOJANA (YOUTH)';
  if (/yojana|scheme|योजना/.test(t)) return '🏛 YOJANA';
  return '📌 UPDATE';
}
const STOP = new Set('the of for and in to a recruitment notification online apply 2024 2025 2026 2027 vacancy result admit card released out link download check how new date'.split(' '));
const words = t => new Set((t.toLowerCase().match(/[a-z0-9]{3,}|[ऀ-ॿ]{2,}/g) || []).filter(w => !STOP.has(w)));
function similar(a, b) { if (!a.size || !b.size) return false; let i = 0; for (const w of a) if (b.has(w)) i++; return i >= 3 && i / Math.min(a.size, b.size) >= 0.7 || (i >= 2 && i / Math.max(a.size, b.size) >= 0.8); }

// ---------- telegram ----------
async function tg(text) {
  if (!TOKEN || !CHAT) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: CHAT, text: text.slice(0, 4000), disable_web_page_preview: true }) });
    return r.ok;
  } catch (e) { return false; }
}
const ist = ts => new Date(ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });


// ---------- YouTube gap check (no API key: public search page) ----------
const GC = new Map();
const GSTOP = new Set('the for and 2025 2026 2027 online apply recruitment notification out released check download direct link posts vacancy'.split(' '));
async function ytGap(title) {
  const q = title.replace(/\s[-|–—]\s[^-|–—]{3,40}$/, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 70);
  const ws = (q.toLowerCase().match(/[a-z0-9]{3,}|[\u0900-\u097f]{2,}/g) || []).filter(w => !GSTOP.has(w));
  if (ws.length < 2) return { st: 'NA' };
  const c = GC.get(q); if (c && Date.now() - c.ts < 6 * 3600e3) return c.v;
  let v = { st: 'NA' };
  const num = t => +((t || '').replace(/[^0-9]/g, '') || 0);
  const search = async qq => {
    const html = await get('https://www.youtube.com/results?hl=en&gl=IN&search_query=' + encodeURIComponent(qq), 0, { Cookie: 'CONSENT=YES+1; SOCS=CAI', 'Accept-Language': 'en-IN,en;q=0.9' });
    const m = /ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/.exec(html); if (!m) throw new Error('no data');
    const vids = []; (function walk(o) { if (!o || typeof o !== 'object') return; if (o.videoRenderer) vids.push(o.videoRenderer); for (const k in o) walk(o[k]); })(JSON.parse(m[1]));
    return vids.slice(0, 20).map(r => ({ id: r.videoId, t: ((r.title && r.title.runs && r.title.runs[0] && r.title.runs[0].text) || '').toLowerCase(), vw: (r.viewCountText && (r.viewCountText.simpleText || '')) || '', age: (r.publishedTimeText && r.publishedTimeText.simpleText) || '' }));
  };
  try {
    const all = new Map();
    let sug = [];
    try { const sr = await get('https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=en&gl=IN&q=' + encodeURIComponent(ws.slice(0, 3).join(' ')), 0); sug = (JSON.parse(sr)[1] || []).filter(x => ws.slice(0, 2).every(w => x.toLowerCase().includes(w))).slice(0, 2); } catch (e) { }
    for (const qq of [q + ' 2026', ws.slice(0, 4).join(' '), ...sug]) { try { for (const x of await search(qq)) all.set(x.id, x); } catch (e) { if (!all.size) throw e; } }
    const key = ws.slice(0, 5), need = Math.max(2, Math.ceil(key.length * 0.5));
    const rel = [...all.values()].filter(x => key.filter(w => x.t.includes(w)).length >= need).sort((a, b) => num(b.vw) - num(a.vw));
    const big = rel[0] ? num(rel[0].vw) : 0;
    const st = rel.length <= 1 ? 'OPEN' : rel.length <= 5 && big < 50000 ? 'THIN' : 'CROWDED';
    v = { st, n: rel.length, top: rel[0] ? rel[0].vw + ', ' + rel[0].age : '' };
  } catch (e) { v = { st: 'NA', err: e.message }; }
  GC.set(q, { ts: Date.now(), v }); return v;
}
const SEP = '━━━━━━━━━━━━━━';
function advice(g) {
  if (!g || g.st === 'NA') return '⚪ YouTube check nahi ho paaya\n👉 Khud YouTube par search karke dekho';
  const top = g.top ? `\n   Sabse bada video: ${g.top}` : '';
  if (g.st === 'OPEN') return `🟢 GREEN = KHALI JAGAH\n   YouTube par abhi sirf ${g.n} milta-julta video hai${top}\n\n👉 VIDEO BANAO, JALDI.\n   Pehle aaoge to views tumhe milenge.`;
  if (g.st === 'THIN') return `🟡 YELLOW = THODA COMPETITION\n   ${g.n} videos pehle se hain${top}\n\n👉 BANA SAKTE HO agar jaldi aao\n   ya alag angle lo (step-by-step, form kaise bhare, saaf Hindi).`;
  return `🔴 RED = BHEED\n   ${g.n}+ videos pehle se hain${top}\n\n👉 ABHI SKIP KARO.\n   Sirf tab banao jab naya angle ho ya bahut bada exam ho.`;
}
const gapShort = g => !g || g.st === 'NA' ? '⚪ gap?' : (g.st === 'OPEN' ? '🟢' : g.st === 'THIN' ? '🟡' : '🔴') + ' ' + g.st + ' (' + g.n + ' videos)';
function fmt(it) {
  const head = it.kind === 'official' ? '🏛 OFFICIAL SITE PAR NAYA UPDATE' : '📰 NEWS SIGNAL (pehle official site par confirm karo)';
  return `${head}\n${SEP}\n${it.type}\n\n${it.title}\n\n📍 Source: ${it.srcName}\n🔗 ${it.url}\n\n📺 YouTube competition:\n${advice(it.g)}\n${SEP}`;
}

// ---------- what is worth a push? ----------
const NAV = /^(login|log in|register|registration|sign ?in|sign ?up|apply|apply now|apply online|home|contact( us)?|about( us)?|gallery|faq|sitemap|click here|know more|read more|more|download|downloads|advertisements?|current advertisements?|careers?|jobs?|browse job|companies|job detail|coming soon|error 404|submit resume|browse candidates|norms & formats|what'?s new|notifications?|news|news notifications?|results?|admit cards?|answer keys?|syllabus|privacy policy|disclaimer|help|feedback|rti|tenders?|short ad\.?|english ad|hindi ad|addendum|corrigendum|advertisement)$/i;
const NAVX = /unblock|helpdesk|contact us|privacy|disclaimer|sitemap|\bfaq\b|feedback|click here|terms (and|&) conditions|site map|screen reader|accessibility/i;
function realAnnouncement(t) { t = (t || '').trim(); if (NAV.test(t) || NAVX.test(t)) return false; const words = t.split(/\s+/).length; return (/\d/.test(t) && words >= 3) || words >= 5 || /\.pdf/i.test(t); }
const JUNK = /high court|supreme court|pronouncement|judgment|judgement|cause list|\btender|quotation|\bgem bid|auction|\b(us|usa|uk|canada|australia|stockton|california|texas|fundraiser)\b|[؀-ۿ]/i;
let COV = [], covT = 0;
function covered(t) {
  if (Date.now() - covT > 600e3) { covT = Date.now(); try { COV = JSON.parse(fs.readFileSync(path.join(__dirname, 'covered.json'), 'utf8')).map(s => s.toLowerCase()); } catch (e) { COV = []; } }
  t = t.toLowerCase(); return COV.some(c => t.includes(c));
}
const BIG = /\b(ssc|upsc|rrb|rrc|railway|ntpc|group d|alp|ibps|sbi|rbi|nabard|po|clerk|nda|cds|police|constable|tet|ctet|uptet|upsssc|bpsc|bssc|uppsc|mppsc|rpsc|hssc|jssc|psc|army|agniveer|navy|air force|cuet|neet|jee|ugc net|nta|pm kisan|vishwakarma|internship|scholarship|rozgar|yojana)\b/i;

// ---------- cycle ----------
const ALL = [...cfg.official.map(s => ({ ...s, kind: 'official' })), ...cfg.aggregators.map(s => ({ ...s, kind: 'aggregator' })), ...cfg.alerts.map(s => ({ ...s, kind: 'alert' }))];
let ACTIVE = ALL;
function setOnly(ids) { const set = new Set(ids); ACTIVE = ALL.filter(s => set.has(s.id)); }
async function checkOne(s) {
  const st = S.src[s.id], rec = { s, new: [], ok: false, err: null };
  try {
    const body = await get(s.url);
    const cur = s.kind === 'alert' ? rss(body) : links(body, s.url);
    const n = Object.keys(cur).length; if (!n && s.kind !== 'alert') throw new Error('zero links (JS site or layout changed)');
    rec.ok = true;
    if (st && st.links) for (const [k, [t, u]] of Object.entries(cur)) if (!(k in st.links) && (relevant(t) || (s.kind === 'official' && relevant(u)))) rec.new.push({ url: u, title: t });
    const flat = {}; for (const [k, v] of Object.entries(cur)) flat[k] = v[0];
    if (rec.new.length >= 8 && rec.new.length > 0.25 * n) { rec.layout = rec.new.length; rec.new = []; }
    const merged = Object.assign({}, st && st.links, flat);
    const keys = Object.keys(merged); if (keys.length > 4000) for (const k of keys.slice(0, keys.length - 4000)) delete merged[k];
    S.src[s.id] = { links: merged, n, lastOk: Date.now(), fails: 0, err: null };
  } catch (e) {
    rec.err = e.message;
    S.src[s.id] = Object.assign(st || { links: null }, { fails: ((st && st.fails) || 0) + 1, err: e.message, n: (st && st.n) || 0 });
  }
  return rec;
}
const ME = crypto.randomBytes(6).toString('hex'), LOCK = path.join(DIR, 'lock.json');
function haveLock() {
  try { const l = JSON.parse(fs.readFileSync(LOCK, 'utf8')); if (l.id !== ME && Date.now() - l.ts < 3 * INTERVAL) return false; } catch (e) { }
  try { fs.writeFileSync(LOCK, JSON.stringify({ id: ME, ts: Date.now() })); } catch (e) { } return true;
}
async function cycle() {
  if (RT.running) return; if (!haveLock()) return; RT.running = true; const t0 = Date.now();
  try { const f = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (f.v === 4 && f.cycles > S.cycles) S = f; } catch (e) { }
  try {
    const res = []; let i = 0;
    await Promise.all(Array.from({ length: 16 }, async () => { while (i < ACTIVE.length) { const s = ACTIVE[i++]; res.push(await checkOne(s)); } }));
    RT.ok = res.filter(r => r.ok).length; RT.total = res.length; RT.errors = {};
    res.filter(r => !r.ok).forEach(r => RT.errors[r.s.id] = r.err);
    // gather new items, official first, dedupe
    const now = Date.now(); S.sent = S.sent.filter(x => now - x.ts < 48 * 3600e3);
    const items = []; res.sort((a, b) => (a.s.kind === 'official' ? 0 : 1) - (b.s.kind === 'official' ? 0 : 1));
    for (const r of res) for (const n of r.new) {
      const w = words(n.title); const tk = r.s.id + '|' + n.title.toLowerCase(); const ty = classify(n.title);
      const dup = S.sent.find(x => x.url === n.url || x.tk === tk || similar(w, new Set(x.w)) || (x.ty === ty && (() => { const xs = new Set(x.w); const sh = [...w].filter(z => xs.has(z)).length; return sh >= 3 && sh / Math.min(w.size, xs.size) >= 0.5; })()));
      if (dup) { const a = S.alerts.find(x => x.url === dup.url); if (a && !a.also.includes(r.s.name)) a.also.push(r.s.name); continue; }
      const it = { ts: now, type: classify(n.title), src: r.s.id, srcName: r.s.name, kind: r.s.kind, title: n.title, url: n.url, also: [] };
      S.sent.push({ ts: now, url: n.url, w: [...w], tk, ty }); items.push(it); S.alerts.unshift(it);
    }
    S.alerts = S.alerts.slice(0, 600);
    const worth = x => !JUNK.test(x.title) && !covered(x.title) && (x.kind === 'official' ? realAnnouncement(x.title) && (!x.type.includes('UPDATE') || BIG.test(x.title)) : (BIG.test(x.title) && !x.type.includes('UPDATE')));
    const warm = (RT.runs = (RT.runs || 0) + 1) <= 2;
    for (const x of items) x.quiet = warm || !worth(x);
    const off = items.filter(x => !x.quiet && x.kind === 'official'), oth = items.filter(x => !x.quiet && x.kind !== 'official');
    const rank = { OPEN: 0, THIN: 1, NA: 2, CROWDED: 3 };
    if (off.length <= 15) for (const it of off.slice(0, 8)) { it.g = await ytGap(it.title); it.gap = gapShort(it.g); }
    for (const it of oth.slice(0, 8)) { it.g = await ytGap(it.title); it.gap = gapShort(it.g); }
    const toSend = [...off.slice(0, 8), ...oth.slice(0, 8)].sort((x, y) => (rank[(x.g || { st: 'NA' }).st] - rank[(y.g || { st: 'NA' }).st]) || (x.kind === 'official' ? -1 : 1));
    if (off.length > 15) await tg(`⚠️ ${off.length} official changes ek saath: shayad site ka layout badla hai, asli khabar nahi.
Dashboard: ${SITE}/dash/${DASH}`);
    else if (!warm) {
      const red = toSend.filter(x => x.g && x.g.st === 'CROWDED'), full = toSend.filter(x => !red.includes(x));
      for (const it of full) await tg(fmt(it));
      if (red.length) await tg(`🔴 BHEED WALE UPDATES (${red.length}) - inpar abhi video SKIP\n${SEP}\n` + red.map(x => `• ${x.type.replace(/^\S+\s/, '')}: ${x.title.slice(0, 90)}\n  ${x.srcName}\n  ${x.url}`).join('\n\n') + `\n${SEP}\nYouTube par pehle se bahut videos hain. Naya angle ho tabhi banao.`);
      toSend.length = 0; toSend.push(...full, ...red); const rest = off.length + oth.length - toSend.length; if (rest > 0) await tg(`➕ ${rest} aur updates hain, subah ke digest mein dikhenge.`); }
    // daily health digest
    if (process.env.HELPER !== '1' && now - S.lastDigest > 24 * 3600e3 && S.cycles > 0) {
      S.lastDigest = now; const down = ALL.filter(s => (S.src[s.id] || {}).fails >= 3).map(s => `${s.id} (${S.src[s.id].err})`);
      await tg(`🩺 Daily health: ${RT.ok}/${RT.total} sources OK. Down ${down.length}: ${down.slice(0, 40).join(', ') || 'none'}`);
    }
    if (!warm) await morning();
    S.cycles++; RT.lastCycle = Date.now(); RT.lastDur = Date.now() - t0; save();
  } catch (e) { console.error('cycle error', e); }
  RT.running = false;
}

async function morning() {
  if (process.env.HELPER === '1') return;
  const ist = new Date(Date.now() + 5.5 * 3600e3), day = ist.toISOString().slice(0, 10), mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  if (S.lastMorning === day || mins < 450 || S.cycles < 2) return; S.lastMorning = day;
  const since = Date.now() - 24 * 3600e3, a = S.alerts.filter(x => x.ts >= since && (x.kind !== 'official' || realAnnouncement(x.title)));
  const grp = {}; for (const x of a) (grp[x.type] = grp[x.type] || []).push(x);
  const order = ['🎫 ADMIT CARD', '📝 FORM / VACANCY', '📊 RESULT', '🔑 ANSWER KEY', '🏛 YOJANA (YOUTH)', '🏛 YOJANA', '📌 UPDATE'];
  const lines = [`☀️ Subah ka digest (pichhle 24 ghante): ${a.length} naye items`, `Sources OK ${RT.ok}/${RT.total}`, ''];
  for (const t of order) if (grp[t]) { lines.push(`${t} (${grp[t].length})`); for (const x of grp[t].filter(y => y.kind === 'official').slice(0, 8).concat(grp[t].filter(y => y.kind !== 'official').slice(0, 4))) lines.push(` - ${x.title.slice(0, 90)}${x.gap ? '\n   ' + x.gap : ''}\n   ${x.url}`); }
  if (!a.length) lines.push('Koi naya item nahi mila. Manual topics ya viewer-doubts par video socho.');
  lines.push('', `Dashboard: ${SITE}/dash/${DASH}`);
  await tg(lines.join('\n')); save();
}
let timer = null;
function start() {
  if (process.env.MONITOR === '0' || timer) return;
  const loop = async () => { await cycle(); timer = setTimeout(loop, INTERVAL); }; timer = setTimeout(loop, 3000);
  if (TOKEN && Date.now() - S.lastStartMsg > 6 * 3600e3) { S.lastStartMsg = Date.now(); setTimeout(() => tg(`✅ SarkariGati monitor live on server (${ALL.length} sources, every ${INTERVAL / 1000}s).\nDashboard: ${SITE}/dash/${DASH}`), 5000); }
}

// ---------- http ----------
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function handle(req, res) {
  const p = req.url.split('?')[0];
  if (p === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ up: Math.round((Date.now() - RT.started) / 1000), lastCycle: RT.lastCycle, ok: RT.ok, total: RT.total, cycles: S.cycles, errors: RT.errors, fails: Object.fromEntries(ALL.filter(x => (S.src[x.id] || {}).fails >= 1).map(x => [x.id, S.src[x.id].fails])) })); return true; }
  if (!DASH || !p.startsWith('/dash/' + DASH)) return false;
  if (p.endsWith('/gap')) { const q = decodeURIComponent((req.url.split('q=')[1] || '').split('&')[0]); ytGap(q || 'test').then(v => { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(advice(v)); }); return true; }
  const down = ALL.filter(s => (S.src[s.id] || {}).fails >= 1);
  if (p.endsWith('/data')) { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ rt: RT, alerts: S.alerts, down: down.map(s => ({ id: s.id, err: S.src[s.id].err })) })); return true; }
  const rows = S.alerts.slice(0, 200).map(a => `<tr><td>${esc(ist(a.ts))}</td><td>${esc(a.type)}</td><td>${esc(a.srcName)}${a.kind !== 'official' ? ' <i>(signal)</i>' : ''}</td><td><a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title)}</a>${a.also.length ? '<br><small>also: ' + esc(a.also.join(', ')) + '</small>' : ''}</td></tr>`).join('');
  const bad = down.map(s => `<li>${esc(s.name)} - ${esc(S.src[s.id].err)} (x${S.src[s.id].fails})</li>`).join('');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
  res.end(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><meta http-equiv=refresh content=30><meta name=robots content=noindex><title>Monitor</title><style>body{font:14px system-ui;margin:16px;background:#fafafa}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;vertical-align:top}a{color:#0645ad}</style>
<h2>SarkariGati monitor</h2><p>Last cycle: ${RT.lastCycle ? esc(ist(RT.lastCycle)) : 'not yet'} (${Math.round(RT.lastDur / 1000)}s) &middot; sources OK ${RT.ok}/${RT.total || ALL.length} &middot; cycles ${S.cycles} &middot; every ${INTERVAL / 1000}s</p>
<h3>Latest alerts (${S.alerts.length})</h3><table><tr><th>Time (IST)</th><th>Type</th><th>Source</th><th>Title</th></tr>${rows || '<tr><td colspan=4>No new items yet</td></tr>'}</table>
<h3>Sources failing now (${down.length})</h3><ul>${bad || '<li>none</li>'}</ul>`);
  return true;
}
module.exports = { fmt, ytGap, start, handle, cycle, setOnly, ALL, S, RT, DASH, FILE, __get: get };
