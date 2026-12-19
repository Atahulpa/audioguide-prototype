// Audioguide — prototype. Déclencheurs : GPS (ville), QR code (?site=…), photo (reconnaissance locale).
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Langues proposées : celles du pack (texte Wikipédia sourcé) + celles que le modèle sait écrire.
const LANGS = [
  ['fr', 'Français', 'French'], ['en', 'English', 'English'], ['es', 'Español', 'Spanish'],
  ['de', 'Deutsch', 'German'], ['it', 'Italiano', 'Italian'], ['pt', 'Português', 'Portuguese'],
  ['nl', 'Nederlands', 'Dutch'], ['pl', 'Polski', 'Polish'], ['ru', 'Русский', 'Russian'],
  ['uk', 'Українська', 'Ukrainian'], ['tr', 'Türkçe', 'Turkish'], ['ar', 'العربية', 'Arabic'],
  ['he', 'עברית', 'Hebrew'], ['hi', 'हिन्दी', 'Hindi'], ['ja', '日本語', 'Japanese'],
  ['ko', '한국어', 'Korean'], ['zh', '中文', 'Chinese (Simplified)'], ['th', 'ไทย', 'Thai'],
  ['vi', 'Tiếng Việt', 'Vietnamese'], ['id', 'Bahasa Indonesia', 'Indonesian'],
  ['sv', 'Svenska', 'Swedish'], ['el', 'Ελληνικά', 'Greek'],
];
const GEOFENCE_M = 60;

const S = {
  pack: null, items: [], byId: {},
  lang: localStore('lang') || (navigator.language || 'fr').slice(0, 2),
  model: localStore('model') || 'qwen',
  useAI: localStore('useAI') !== '0',
  pos: null, played: new Set(), current: null, embeds: null,
  history: [], walkTimer: null, gpsWatch: null,
};
if (!LANGS.some((l) => l[0] === S.lang)) S.lang = 'fr';

function localStore(k, v) {
  try { if (v === undefined) return localStorage.getItem('ag-' + k); localStorage.setItem('ag-' + k, v); } catch { return null; }
}

// ---------- IA locale (Web Worker) ----------
const worker = new Worker('worker.js', { type: 'module' });
const pending = {};
let reqId = 0;
worker.onmessage = ({ data: m }) => {
  if (m.type === 'progress') {
    const pct = Math.round((m.loaded / m.total) * 100);
    toast(`${m.task === 'llm' ? 'Téléchargement du modèle de récit' : 'Téléchargement de la reconnaissance'} : ${pct} % (${(m.loaded / 1e6).toFixed(0)} / ${(m.total / 1e6).toFixed(0)} Mo)`, true);
  } else if (m.type === 'status') toast(m.text, true);
  else if (m.type === 'ready') { toast(m.task === 'llm' ? `Modèle prêt : ${m.model}` : 'Reconnaissance prête'); if (m.device) $('device').textContent = deviceText(m.device); }
  else if (m.type === 'device') $('device').textContent = deviceText(m.device);
  else if (m.type === 'token') pending[m.id]?.onToken(m.text);
  else if (m.type === 'done') { pending[m.id]?.resolve(m.text); delete pending[m.id]; }
  else if (m.type === 'packEmbeds') pending.pack?.resolve(m.embeds);
  else if (m.type === 'photoEmbed') pending.photo?.resolve(m.vec);
  else if (m.type === 'error') {
    console.warn('IA locale :', m.text);
    const p = pending[m.id] || (m.task === 'embedPack' ? pending.pack : m.task === 'embedPhoto' ? pending.photo : null);
    p?.reject(new Error(m.text));
  }
};
worker.onerror = () => {
  $('device').textContent = 'IA locale indisponible (pas de réseau pour le premier téléchargement ?). Lecture des textes sources.';
  Object.values(pending).forEach((p) => p?.reject(new Error('IA locale indisponible')));
};
worker.postMessage({ type: 'device' });
const deviceText = (d) => d === 'webgpu' ? 'Accélération GPU (WebGPU) disponible : récits rapides.' : 'Pas de WebGPU : le modèle tourne sur le processeur (plus lent).';

function narrateAI(messages, onToken) {
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    pending[id] = { resolve, reject, onToken };
    worker.postMessage({ type: 'narrate', id, model: S.model, messages });
  });
}
const askWorker = (key, msg) => new Promise((resolve, reject) => { pending[key] = { resolve, reject }; worker.postMessage(msg); });

// ---------- Synthèse vocale (voix du système, locale) ----------
const TTS = {
  queue: [], total: 0, spoken: 0, rate: 1, active: false, paused: false,
  voice(lang) {
    const vs = speechSynthesis.getVoices();
    return vs.find((v) => v.lang.toLowerCase().startsWith(lang) && v.localService) || vs.find((v) => v.lang.toLowerCase().startsWith(lang)) || null;
  },
  reset() { speechSynthesis.cancel(); this.queue = []; this.total = 0; this.spoken = 0; this.active = false; this.paused = false; ui.playing(false); ui.progress(0); },
  push(text, lang, final = false) {
    text = text.trim();
    if (text) { this.queue.push({ text, lang }); this.total += text.length; }
    if (final) this.finalized = true;
    if (!this.active && !this.paused) this.next();
  },
  next() {
    const s = this.queue.shift();
    if (!s) { this.active = false; if (this.finalized) { ui.playing(false); ui.label('Terminé'); ui.progress(1); } return; }
    this.active = true;
    const u = new SpeechSynthesisUtterance(s.text);
    const v = this.voice(s.lang);
    if (v) u.voice = v;
    u.lang = v ? v.lang : s.lang;
    u.rate = this.rate;
    u.onend = () => { this.spoken += s.text.length; ui.progress(this.spoken / Math.max(this.total, 1)); this.next(); };
    u.onerror = () => { this.next(); };
    speechSynthesis.speak(u);
    ui.playing(true);
  },
  toggle() {
    if (this.active && !this.paused) { speechSynthesis.pause(); this.paused = true; ui.playing(false); ui.label('En pause'); }
    else if (this.paused) { speechSynthesis.resume(); this.paused = false; ui.playing(true); ui.label('Lecture'); }
    else if (S.current) play(S.current);
  },
};
speechSynthesis.onvoiceschanged = () => {};

const ui = {
  playing(on) { $('play-ic').innerHTML = on ? '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>' : '<path d="M8 5v14l11-7z"/>'; $('play').setAttribute('aria-label', on ? 'Pause' : 'Lecture'); },
  progress(f) { $('p-bar').style.width = `${Math.round(f * 100)}%`; },
  label(t) { $('p-label').textContent = t; },
};

// ---------- Navigation ----------
function show(view, push = true) {
  const cur = document.querySelector('.view:not([hidden])');
  if (push && cur && cur.id !== 'v-' + view) S.history.push(cur.id.slice(2));
  document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== 'v-' + view; });
  $('back').hidden = view === 'home';
  window.scrollTo(0, 0);
}
$('back').onclick = () => { TTS.reset(); show(S.history.pop() || 'home', false); };

function toast(text, sticky = false) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toast.h);
  toast.h = setTimeout(() => { t.hidden = true; }, sticky ? 8000 : 3500);
}

// ---------- Pack ----------
const name = (it, lang = S.lang) => { const n = it.names[lang] || it.names.en || it.names.fr; return n.charAt(0).toUpperCase() + n.slice(1); };
const langName = (code) => (LANGS.find((l) => l[0] === code) || [code, code, code]);

async function loadPack() {
  const r = await fetch('packs/paris/pack.json');
  S.pack = await r.json();
  S.items = S.pack.items;
  S.items.forEach((it) => { S.byId[it.id] = it; it.imgUrl = 'packs/paris/' + it.image; });
  const sites = S.items.filter((i) => i.kind === 'site');
  $('pack-count').textContent = `${sites.length} lieux · ${S.items.length - sites.length} œuvres · ${S.pack.languages.length} langues sourcées`;
  renderArt();
  $('sim').innerHTML += sites.map((s) => `<option value="${esc(s.id)}">${esc(name(s, 'fr'))}</option>`).join('');
}

function card(it, extra = '') {
  const sub = it.kind === 'artwork' ? (it.creators || []).join(', ') : (it.year ? `depuis ${it.year}` : 'Monument historique');
  return `<li><button data-id="${esc(it.id)}"><img src="${esc(it.imgUrl)}" alt="" loading="lazy"><span><b>${esc(name(it))}</b><small>${esc(extra || sub)}</small></span></button></li>`;
}
function bindCards(el) { el.querySelectorAll('button[data-id]').forEach((b) => { b.onclick = () => openItem(S.byId[b.dataset.id], true); }); }
function renderArt() { const el = $('art-list'); el.innerHTML = S.items.filter((i) => i.kind === 'artwork').map((i) => card(i)).join(''); bindCards(el); }

// ---------- Fiche et récit ----------
function sourceText(it) {
  if (it.texts[S.lang]) return [it.texts[S.lang], S.lang];
  if (it.texts.en) return [it.texts.en, 'en'];
  return [it.texts.fr, 'fr'];
}

function openItem(it, autoplay) {
  S.current = it;
  S.openedAt = Date.now();
  TTS.reset();
  $('it-img').src = it.imgUrl;
  $('it-img').alt = name(it);
  $('it-kicker').textContent = it.kind === 'artwork' ? `Musée du Louvre · ${(it.creators || []).join(', ')}` : 'Paris · monument historique';
  $('it-name').textContent = name(it);
  $('it-text').textContent = '';
  $('it-note').textContent = '';
  const keep = new Set([`Wikipédia (${S.lang})`, 'Wikipédia (fr)', 'Wikipédia (en)']);
  const srcs = it.sources.filter((s) => !s.label.startsWith('Wikipédia') || keep.has(s.label));
  const more = it.sources.length - srcs.length;
  $('it-src').innerHTML = srcs.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a></li>`).join('') + (more ? `<li><a href="${esc(it.sources[0].url)}" target="_blank" rel="noopener">+ Wikipédia en ${more} autres langues</a></li>` : '');
  ui.label('Prêt');
  show('item');
  if (autoplay) play(it);
}

function prompt(it) {
  const [text, src] = sourceText(it);
  const target = langName(S.lang)[2];
  return [
    { role: 'system', content: 'You are a friendly tour guide. You only state facts found in the text you are given.' },
    { role: 'user', content: `Rewrite this text as a short spoken tour guide commentary in ${target}, about 120 words, addressed to the visitor. Keep only facts from the text. Write only the commentary, in ${target}.\n\nTitle: ${name(it, src)}\nText:\n${text.slice(0, 1500)}` },
  ];
}

async function play(it) {
  TTS.reset();
  TTS.finalized = false;
  const story = $('it-text');
  story.textContent = '';
  const [text, src] = sourceText(it);
  if (!S.useAI) {
    $('it-note').textContent = src === S.lang ? 'Lecture du texte source (Wikipédia).' : `Pas de texte dans cette langue : lecture en ${langName(src)[1]}. Activez l'IA pour traduire.`;
    story.textContent = text;
    ui.label('Lecture');
    splitSentences(text).forEach((s, i, a) => TTS.push(s, src, i === a.length - 1));
    return;
  }
  $('it-note').textContent = `Récit écrit sur votre téléphone à partir des sources ci-dessous (${langName(S.lang)[1]}).`;
  ui.label('Écriture du récit…');
  let raw = '', shown = '', spokenUpTo = 0;
  // Nettoyage : pas de markdown, pas de phrase d'introduction du type « Voici… : ».
  const tidy = (t) => t.replace(/[*#_`]+/g, '').replace(/^\s*[^\n]{0,160}:\s*\n+/, '').replace(/^\s*(Bonjour|Hello|Hola)[^\n]{0,40}\n+/i, '').replace(/\n{2,}/g, '\n').trimStart();
  const ready = (t) => (/\n/.test(raw) || raw.length > 180); // on attend de savoir si la 1re ligne est une introduction
  try {
    const full = await narrateAI(prompt(it), (tok) => {
      raw += tok;
      if (!ready()) return;
      shown = tidy(raw);
      story.textContent = shown;
      const rest = shown.slice(spokenUpTo);
      const m = rest.match(/^([\s\S]*?[.!?。！？؟])(\s|$)/);
      if (m) { ui.label('Lecture'); TTS.push(m[1], S.lang); spokenUpTo += m[0].length; }
    });
    shown = tidy(full);
    const end = Math.max(...['.', '!', '?', '。', '！', '？', '؟'].map((p) => shown.lastIndexOf(p)));
    if (end > shown.length * 0.5) shown = shown.slice(0, end + 1); // on coupe la phrase inachevée
    story.textContent = shown;
    TTS.push(shown.slice(spokenUpTo), S.lang, true);
    const words = shown.toLowerCase().split(/[\s,.;:!?]+/).filter(Boolean);
    const cjk = /^(ja|zh|ko|th)$/.test(S.lang);
    if (!cjk && words.length < 25) throw new Error('récit trop court');
    if (!cjk && new Set(words).size / words.length < 0.45) throw new Error('récit répétitif');
    if (cjk && /(.{4,})\1{3,}/.test(shown)) throw new Error('récit répétitif');
  } catch (e) {
    TTS.reset();
    $('it-note').textContent = `IA indisponible (${e.message}). Lecture du texte source.`;
    story.textContent = text;
    splitSentences(text).forEach((s, i, a) => TTS.push(s, src, i === a.length - 1));
  }
}
const splitSentences = (t) => t.match(/[^.!?。！？؟]+[.!?。！？؟]*/g) || [t];

$('play').onclick = () => TTS.toggle();
$('rate').onclick = () => {
  const rates = [1, 1.25, 1.5, 0.8];
  TTS.rate = rates[(rates.indexOf(TTS.rate) + 1) % rates.length];
  $('rate').textContent = `${String(TTS.rate).replace('.', ',')}×`;
};
$('report').onclick = () => toast('Merci : le signalement sera envoyé à la relecture (non branché dans le prototype).');

// ---------- Mode ville (GPS) ----------
function dist(a, b) {
  const R = 6371e3, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const fmt = (m) => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`;

function renderCity() {
  const sites = S.items.filter((i) => i.kind === 'site');
  const c = S.pos || S.pack.center;
  const lats = sites.map((s) => s.lat), lons = sites.map((s) => s.lon);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLon = Math.min(...lons), maxLon = Math.max(...lons);
  const k = Math.cos(c.lat * Math.PI / 180);
  const sx = 320 / ((maxLon - minLon) * k), sy = 260 / (maxLat - minLat), sc = Math.min(sx, sy);
  const X = (lon) => 20 + (lon - minLon) * k * sc, Y = (lat) => 280 - (lat - minLat) * sc;
  const mPerUnit = 1 / (sc / 111320);
  let svg = `<rect width="360" height="300" fill="none"/>`;
  svg += sites.map((s) => `<circle cx="${X(s.lon).toFixed(1)}" cy="${Y(s.lat).toFixed(1)}" r="6" fill="${S.played.has(s.id) ? '#9AA6E0' : 'var(--card)'}" stroke="currentColor" stroke-width="2"><title>${esc(name(s))}</title></circle>`).join('');
  if (S.pos) {
    const r = GEOFENCE_M / mPerUnit;
    svg += `<circle cx="${X(S.pos.lon)}" cy="${Y(S.pos.lat)}" r="${Math.max(r, 8)}" fill="#2B4ACB" fill-opacity=".12" stroke="#2B4ACB" stroke-dasharray="3 3"/>`;
    svg += `<circle cx="${X(S.pos.lon)}" cy="${Y(S.pos.lat)}" r="8" fill="#2B4ACB" stroke="#fff" stroke-width="3"/>`;
  }
  $('map').innerHTML = svg;
  const near = sites.map((s) => ({ s, d: dist(c, s) })).sort((a, b) => a.d - b.d).slice(0, 8);
  $('near').innerHTML = near.map(({ s, d }) => card(s, `${fmt(d)}${S.played.has(s.id) ? ' · déjà écouté' : ''}`)).join('');
  bindCards($('near'));
}

function onPosition(p) {
  S.pos = p;
  renderCity();
  if (!$('auto').checked || $('v-city').hidden) return;
  const sites = S.items.filter((i) => i.kind === 'site');
  const hit = sites.map((s) => ({ s, d: dist(p, s) })).filter((x) => x.d <= GEOFENCE_M && !S.played.has(x.s.id)).sort((a, b) => a.d - b.d)[0];
  if (hit) {
    S.played.add(hit.s.id);
    toast(`Vous arrivez devant : ${name(hit.s)}`);
    openItem(hit.s, true);
  }
}

function startGPS() {
  if (S.gpsWatch !== null || !navigator.geolocation) { $('gps-state').textContent = navigator.geolocation ? $('gps-state').textContent : 'GPS indisponible'; return; }
  S.gpsWatch = navigator.geolocation.watchPosition(
    (g) => { if ($('sim').value || S.walkTimer) return; $('gps-state').textContent = `GPS ± ${Math.round(g.coords.accuracy)} m`; onPosition({ lat: g.coords.latitude, lon: g.coords.longitude }); },
    () => { $('gps-state').textContent = 'GPS refusé : utilisez la simulation'; },
    { enableHighAccuracy: true, maximumAge: 5000 },
  );
}

$('go-city').onclick = () => { show('city'); renderCity(); startGPS(); };
$('sim').onchange = () => {
  stopWalk();
  const s = S.byId[$('sim').value];
  if (!s) { $('gps-state').textContent = 'GPS réel'; return; }
  $('gps-state').textContent = 'Position simulée';
  onPosition({ lat: s.lat + 0.0002, lon: s.lon });
};
function stopWalk() { clearInterval(S.walkTimer); S.walkTimer = null; $('walk').textContent = 'Simuler une promenade'; }
$('walk').onclick = () => {
  if (S.walkTimer) return stopWalk();
  const sites = S.items.filter((i) => i.kind === 'site');
  const start = S.pos || S.pack.center;
  const route = sites.map((s) => ({ s, d: dist(start, s) })).sort((a, b) => a.d - b.d).slice(0, 5).map((x) => x.s);
  const pts = [start, ...route];
  let seg = 0, t = 0;
  $('walk').textContent = 'Arrêter la promenade';
  $('gps-state').textContent = 'Promenade simulée';
  S.walkTimer = setInterval(() => {
    if (!$('v-item').hidden && (TTS.active || TTS.queue.length || Date.now() - S.openedAt < 8000)) return; // on attend la fin du récit
    if (!$('v-item').hidden) show('city');
    const a = pts[seg], b = pts[seg + 1];
    if (!b) return stopWalk();
    t += 0.2;
    onPosition({ lat: a.lat + (b.lat - a.lat) * Math.min(t, 1), lon: a.lon + (b.lon - a.lon) * Math.min(t, 1) });
    if (t >= 1) { seg++; t = 0; }
  }, 1200);
};

// ---------- Photo : reconnaissance locale ----------
const idb = {
  db: null,
  open() { return this.db || (this.db = new Promise((res, rej) => { const r = indexedDB.open('audioguide', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); })); },
  async get(k) { try { const db = await this.open(); return await new Promise((res) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(null); }); } catch { return null; } },
  async set(k, v) { try { const db = await this.open(); db.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch { /* stockage indisponible */ } },
};

async function packEmbeds() {
  if (S.embeds) return S.embeds;
  const key = `emb-${S.pack.id}-${S.pack.built}`;
  S.embeds = await idb.get(key);
  if (!S.embeds) {
    S.embeds = await askWorker('pack', { type: 'embedPack', items: S.items.map((i) => ({ id: i.id, url: new URL(i.imgUrl, location.href).href })) });
    idb.set(key, S.embeds);
  }
  return S.embeds;
}

$('photo').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  $('ph-img').src = URL.createObjectURL(f);
  $('ph-res').innerHTML = '';
  $('ph-state').textContent = 'Analyse sur le téléphone… (la photo ne quitte pas l\'appareil)';
  show('photo');
  try {
    const embeds = await packEmbeds();
    const v = await askWorker('photo', { type: 'embedPhoto', blob: f });
    const scored = Object.entries(embeds).map(([id, e]) => ({ it: S.byId[id], s: e.reduce((a, x, i) => a + x * v[i], 0) })).filter((x) => x.it).sort((a, b) => b.s - a.s).slice(0, 3);
    const top = scored[0];
    $('ph-state').textContent = top.s >= 0.8 ? `Reconnu : ${name(top.it)}` : 'Pas sûr. Est-ce l\'un de ceux-ci ?';
    $('ph-res').innerHTML = scored.map((x) => card(x.it, `Ressemblance ${Math.round(x.s * 100)} %`)).join('');
    bindCards($('ph-res'));
    if (top.s >= 0.8) openItem(top.it, true);
  } catch (err) {
    $('ph-state').textContent = `Reconnaissance indisponible : ${err.message}`;
  }
};

// ---------- QR code ----------
$('go-qr').onclick = () => { location.href = 'qr.html'; };

// ---------- Réglages ----------
$('lang').innerHTML = LANGS.map(([c, n]) => `<option value="${c}">${esc(n)}</option>`).join('');
$('lang').value = S.lang;
$('lang').onchange = () => {
  S.lang = $('lang').value; localStore('lang', S.lang);
  document.documentElement.dir = ['ar', 'he'].includes(S.lang) ? 'rtl' : 'ltr';
  renderArt();
  if (!$('v-city').hidden) renderCity();
  if (!$('v-item').hidden && S.current) openItem(S.current, false);
};
$('model').value = S.model;
$('model').onchange = () => { S.model = $('model').value; localStore('model', S.model); };
$('use-ai').checked = S.useAI;
$('use-ai').onchange = () => { S.useAI = $('use-ai').checked; localStore('useAI', S.useAI ? '1' : '0'); };

// ---------- Démarrage ----------
await loadPack();
const qs = new URLSearchParams(location.search);
const site = qs.get('site');
if (site && S.byId[site]) {
  if (qs.get('lang') && LANGS.some((l) => l[0] === qs.get('lang'))) { S.lang = qs.get('lang'); $('lang').value = S.lang; }
  openItem(S.byId[site], false);
  S.history = ['home'];
  toast('QR code scanné : appuyez sur lecture.');
}
// Demande au navigateur de ne pas effacer le pack et les modèles (plusieurs centaines de Mo).
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.__ag = S; // pour les tests
S.test = { narrateAI, prompt };
