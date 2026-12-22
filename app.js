'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const fmt = s => isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const icon = d => `<svg viewBox="0 0 24 24"><path d="${d}"/></svg>`;
const I = {
  play: icon('M7 4v16l13-8z'), pause: icon('M6 4h4v16H6zM14 4h4v16h-4z'),
  next: icon('M5 5v14l11-7zM17 5h2v14h-2z'), prev: icon('M19 5v14L8 12zM5 5h2v14H5z'),
  shuffle: icon('M17 3l4 4-4 4V8h-1.5l-7 9H3v-2h4.500l7-9H17zM3 7h5.500l2.200 2.800-1.300 1.600L7.500 9H3zm12.500 8H17v-2l4 4-4 4v-3h-2.500l-2.200-2.800 1.300-1.600z'),
  repeat: icon('M7 6h10v3l4-4-4-4v3H5v7h2zm10 12H7v-3l-4 4 4 4v-3h12v-7h-2z'),
};
const NOCOVER = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#2e2e35"/><g fill="#8a8a94"><circle cx="40" cy="66" r="10"/><path d="M46 66V28l24-6v10l-20 5v29z"/></g></svg>');

/* ---------- Banco de dados local (fica no iPhone) ---------- */
let db;
const openDB = () => new Promise((ok, no) => {
  const r = indexedDB.open('toca', 1);
  r.onupgradeneeded = () => ['tracks', 'audio', 'covers', 'playlists'].forEach(s => r.result.createObjectStore(s, { keyPath: 'id' }));
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const tx = (stores, mode, fn) => new Promise((ok, no) => {
  const t = db.transaction(stores, mode);
  const req = fn(n => t.objectStore(n));
  t.oncomplete = () => ok(req && req.result);
  t.onerror = t.onabort = () => no(t.error);
});
const all = s => tx(s, 'readonly', o => o(s).getAll());
const get = (s, id) => tx(s, 'readonly', o => o(s).get(id));
const put = (s, v) => tx(s, 'readwrite', o => o(s).put(v));

let tracks = [], playlists = [];
const covers = new Map(); // id -> URL
const byId = id => tracks.find(t => t.id === id);
const coverOf = t => (t && covers.get(t.coverId)) || NOCOVER;

async function load() {
  tracks = await all('tracks');
  playlists = await all('playlists');
  for (const c of await all('covers')) if (!covers.has(c.id)) covers.set(c.id, URL.createObjectURL(c.blob));
}

/* ---------- Importação ---------- */
async function shrink(blob) {
  try {
    const url = URL.createObjectURL(blob), img = new Image();
    img.src = url; await img.decode(); URL.revokeObjectURL(url);
    const k = Math.min(1, 600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(ok => c.toBlob(b => ok(b || blob), 'image/jpeg', .86));
  } catch (e) { return null; }
}
async function saveCover(blob) {
  const small = await shrink(blob);
  if (!small) return '';
  const id = uid();
  await put('covers', { id, blob: small });
  covers.set(id, URL.createObjectURL(small));
  return id;
}
const durationOf = blob => new Promise(ok => {
  const a = new Audio(), url = URL.createObjectURL(blob);
  const done = d => { clearTimeout(timer); a.onloadedmetadata = a.onerror = null; a.removeAttribute('src'); URL.revokeObjectURL(url); ok(isFinite(d) ? d : 0); };
  const timer = setTimeout(() => done(0), 2500);
  a.preload = 'metadata';
  a.onloadedmetadata = () => done(a.duration);
  a.onerror = () => done(0);
  a.src = url;
});
const typeFor = f => ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff' })[f.name.split('.').pop().toLowerCase()];

async function importFiles(files) {
  const status = $('#status');
  status.hidden = false;
  let added = 0, dup = 0, bad = 0, full = false;
  const albumCovers = new Map();
  for (const [i, file] of files.entries()) {
    status.textContent = `Adicionando ${i + 1} de ${files.length}: ${file.name}`;
    const type = typeFor(file) || (file.type.startsWith('audio/') ? file.type : '');
    if (!type) { bad++; continue; }
    if (tracks.some(t => t.fileName === file.name && t.size === file.size)) { dup++; continue; }
    try {
      const m = await Meta.parse(file);
      const blob = new Blob([await file.arrayBuffer()], { type });
      const key = m.album && norm(m.album + '|' + (m.albumArtist || m.artist));
      let coverId = '';
      if (m.cover) coverId = (key && albumCovers.get(key)) || await saveCover(m.cover);
      if (key && coverId) albumCovers.set(key, coverId);
      delete m.cover;
      const t = { ...m, id: uid(), coverId, fileName: file.name, size: file.size, duration: await durationOf(blob), liked: false, addedAt: Date.now() + i };
      await tx(['tracks', 'audio'], 'readwrite', o => { o('audio').put({ id: t.id, blob }); o('tracks').put(t); });
      tracks.push(t); added++;
      if (added % 5 === 1) render();
    } catch (e) {
      console.error(e);
      if (e && e.name === 'QuotaExceededError') { full = true; break; }
      bad++;
    }
  }
  status.hidden = true;
  render();
  toast([`${added} adicionada(s)`, dup && `${dup} repetida(s)`, bad && `${bad} não suportada(s)`, full && 'sem espaço no iPhone'].filter(Boolean).join(' · '));
  if (navigator.onLine) fetchCovers();
}

/* Capa que falta: procura no catálogo da Apple quando há internet. Só aceita se artista e título baterem. */
async function fetchCovers(only) {
  const list = only ? [only] : tracks.filter(t => !t.coverId && !t.searched && t.artist !== 'Artista desconhecido');
  const simple = s => norm(s).replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^a-z0-9]/g, '');
  let found = false;
  for (const t of list) {
    try {
      const q = encodeURIComponent(`${t.artist} ${t.title}`);
      const r = await fetch(`https://itunes.apple.com/search?term=${q}&media=music&entity=song&limit=8&country=BR`);
      if (!r.ok) break;
      const hit = (await r.json()).results.find(x => {
        const a = simple(x.artistName || ''), b = simple(t.artist), c = simple(x.trackName || ''), d = simple(t.title);
        return a && b && c && d && (a.includes(b) || b.includes(a)) && (c === d);
      });
      t.searched = true;
      if (hit) {
        const img = await (await fetch(hit.artworkUrl100.replace('100x100', '600x600'))).blob();
        t.coverId = await saveCover(img);
        if (!t.album) t.album = hit.collectionName || '';
        found = true;
      }
      await put('tracks', t);
    } catch (e) { break; }
  }
  if (found) { render(); if (current) showTrack(); }
  return found;
}

/* ---------- Telas ---------- */
let tab = 'songs', detail = null, shown = [];
const sortName = (a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' });
const albumKey = t => norm(t.album + '|' + (t.albumArtist || t.artist));
const songRow = (t, i) => `<div class="row ${current && current.id === t.id ? 'now' : ''}" data-i="${i}">
  <img src="${coverOf(t)}" alt="" loading="lazy"><div class="txt"><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div>
  <button class="dots" data-menu="${t.id}" aria-label="Opções">⋯</button></div>`;

function groups(kind) {
  const m = new Map();
  for (const t of tracks) {
    if (kind === 'albums' && !t.album) continue;
    const k = kind === 'albums' ? albumKey(t) : norm(t.artist);
    if (!m.has(k)) m.set(k, { key: k, name: kind === 'albums' ? t.album : t.artist, sub: t.albumArtist || t.artist, list: [] });
    m.get(k).list.push(t);
  }
  return [...m.values()].sort((a, b) => sortName(a.name, b.name));
}
function detailTracks() {
  const { kind, key } = detail;
  if (kind === 'albums') return (groups(kind).find(g => g.key === key)?.list || []).sort((a, b) => a.track - b.track || sortName(a.title, b.title));
  if (kind === 'artists') return (groups(kind).find(g => g.key === key)?.list || []).sort((a, b) => sortName(a.title, b.title));
  if (key === 'liked') return tracks.filter(t => t.liked);
  return (playlists.find(p => p.id === key)?.trackIds || []).map(byId).filter(Boolean);
}
const detailName = () => detail.kind !== 'playlists' ? groups(detail.kind).find(g => g.key === detail.key)?.name
  : detail.key === 'liked' ? 'Curtidas' : playlists.find(p => p.id === detail.key)?.name;

function render() {
  const view = $('#view'), q = norm($('#search').value.trim());
  if (detail && !detailName()) detail = null;
  const listHTML = (list) => {
    shown = list;
    return list.length ? `<div class="actions"><span>${list.length} música(s)</span><button class="pill" data-shuffle>Aleatório</button></div>` + list.map(songRow).join('') : '';
  };
  let html = '';
  if (q) html = listHTML(tracks.filter(t => norm(`${t.title} ${t.artist} ${t.album}`).includes(q)).sort((a, b) => sortName(a.title, b.title))) || '<p class="empty">Nada encontrado.</p>';
  else if (detail) html = `<button class="back" data-back>‹ Voltar</button><h2>${esc(detailName())}</h2>` + (listHTML(detailTracks()) || '<p class="empty">Ainda vazia. Toque em ⋯ numa música para colocar aqui.</p>');
  else if (!tracks.length) html = '<div class="empty"><b>Nenhuma música ainda</b>Toque em “+ Adicionar” e escolha os arquivos no app Arquivos.</div>';
  else if (tab === 'songs') html = listHTML([...tracks].sort((a, b) => sortName(a.title, b.title)));
  else if (tab === 'albums') html = `<div class="grid">${groups('albums').map(g => `<button data-open="${esc(g.key)}"><img src="${coverOf(g.list.find(t => t.coverId))}" alt=""><div class="txt"><b>${esc(g.name)}</b><span>${esc(g.sub)}</span></div></button>`).join('')}</div>` ;
  else if (tab === 'artists') html = groups('artists').map(g => `<button class="row round" data-open="${esc(g.key)}"><img src="${coverOf(g.list.find(t => t.coverId))}" alt=""><div class="txt"><b>${esc(g.name)}</b><span>${g.list.length} música(s)</span></div></button>`).join('');
  else html = `<button class="row" data-newpl><div class="ph">+</div><div class="txt"><b>Nova playlist</b></div></button>
    <button class="row" data-open="liked"><div class="ph">♥</div><div class="txt"><b>Curtidas</b><span>${tracks.filter(t => t.liked).length} música(s)</span></div></button>` +
    playlists.map(p => `<div class="row" data-open="${p.id}"><div class="ph">♫</div><div class="txt"><b>${esc(p.name)}</b><span>${p.trackIds.length} música(s)</span></div><button class="dots" data-plmenu="${p.id}">⋯</button></div>`).join('');
  view.innerHTML = html;
  $('#heading').textContent = 'Sua biblioteca';
}

$('#view').addEventListener('click', e => {
  const el = s => e.target.closest(s);
  if (el('[data-menu]')) return trackMenu(byId(el('[data-menu]').dataset.menu));
  if (el('[data-plmenu]')) return playlistMenu(playlists.find(p => p.id === el('[data-plmenu]').dataset.plmenu));
  if (el('[data-back]')) { detail = null; return render(); }
  if (el('[data-newpl]')) return newPlaylist();
  if (el('[data-open]')) { detail = { kind: tab, key: el('[data-open]').dataset.open }; scrollTo(0, 0); return render(); }
  if (el('[data-shuffle]')) { shuffle = true; $('#shuffle').classList.add('on'); return startQueue(shown, Math.floor(Math.random() * shown.length)); }
  if (el('[data-i]')) startQueue(shown, +el('[data-i]').dataset.i);
});
$('#tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  tab = b.dataset.tab; detail = null; $('#search').value = '';
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b));
  render();
});
$('#search').addEventListener('input', render);
$('#add').onclick = () => $('#files').click();
$('#files').onchange = async e => {
  const f = [...e.target.files]; e.target.value = '';
  if (!f.length) return;
  navigator.storage?.persist?.();
  await importFiles(f);
};

/* ---------- Menus ---------- */
function sheet(html, handlers = {}) {
  const s = $('#sheet');
  s.hidden = false;
  s.firstChild.innerHTML = html + '<button data-a="cancel">Cancelar</button>';
  s.onclick = e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (e.target === s || a === 'cancel') s.hidden = true;
    else if (a) { s.hidden = true; handlers[a](); }
  };
}
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 4000);
}
function newPlaylist(first) {
  sheet('<h2>Nova playlist</h2><input id="plName" placeholder="Nome"><button class="pill" data-a="ok">Criar</button>', {
    ok: async () => {
      const name = $('#plName').value.trim(); if (!name) return;
      const p = { id: uid(), name, trackIds: first ? [first.id] : [] };
      await put('playlists', p); playlists.push(p); render();
    },
  });
}
function playlistMenu(p) {
  sheet(`<h2>${esc(p.name)}</h2><button class="danger" data-a="del">Apagar playlist</button>`, {
    del: async () => { await tx('playlists', 'readwrite', o => o('playlists').delete(p.id)); playlists = playlists.filter(x => x !== p); render(); },
  });
}
function trackMenu(t) {
  const h = {
    next: () => { if (!current) return startQueue([t], 0); queue.splice(pos + 1, 0, t.id); toast('Vai tocar em seguida'); },
    pl: () => addToPlaylist(t),
    edit: () => editTrack(t),
    cover: () => { coverTarget = t; $('#coverFile').click(); },
    web: async () => { toast('Procurando capa…'); toast(await fetchCovers(t) ? 'Capa adicionada' : 'Capa não encontrada. Confira o nome e o artista.'); },
    del: () => sheet(`<h2>Apagar “${esc(t.title)}”?</h2><button class="danger" data-a="yes">Apagar</button>`, { yes: () => removeTrack(t) }),
  };
  let out = '';
  if (detail?.kind === 'playlists' && detail.key !== 'liked') {
    out = '<button data-a="out">Tirar desta playlist</button>';
    h.out = async () => { const p = playlists.find(x => x.id === detail.key); p.trackIds = p.trackIds.filter(i => i !== t.id); await put('playlists', p); render(); };
  }
  sheet(`<h2>${esc(t.title)}</h2><button data-a="next">Tocar em seguida</button><button data-a="pl">Adicionar à playlist</button>${out}
    <button data-a="edit">Editar informações</button><button data-a="cover">Escolher capa das Fotos</button>
    <button data-a="web">Buscar capa na internet</button><button class="danger" data-a="del">Apagar do app</button>`, h);
}
function addToPlaylist(t) {
  const h = { new: () => newPlaylist(t) };
  const items = playlists.map(p => {
    h[p.id] = async () => { if (!p.trackIds.includes(t.id)) p.trackIds.push(t.id); await put('playlists', p); render(); toast(`Adicionada em ${p.name}`); };
    return `<button data-a="${p.id}">${esc(p.name)}</button>`;
  }).join('');
  sheet(`<h2>Adicionar à playlist</h2><button data-a="new">+ Nova playlist</button>${items}`, h);
}
function editTrack(t) {
  const field = (k, label) => `<label>${label}<input id="f_${k}" value="${esc(t[k])}"></label>`;
  sheet(`<h2>Editar</h2>${field('title', 'Música')}${field('artist', 'Artista')}${field('album', 'Álbum')}<button class="pill" data-a="ok">Salvar</button>`, {
    ok: async () => {
      t.title = $('#f_title').value.trim() || t.title;
      t.artist = $('#f_artist').value.trim() || t.artist;
      t.album = $('#f_album').value.trim();
      t.albumArtist = ''; t.searched = false;
      await put('tracks', t); render(); if (current === t) showTrack();
    },
  });
}
let coverTarget;
$('#coverFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || !coverTarget) return;
  const id = await saveCover(f);
  if (!id) return toast('Não consegui abrir essa imagem');
  coverTarget.coverId = id; await put('tracks', coverTarget);
  render(); if (current === coverTarget) showTrack();
};
async function removeTrack(t) {
  await tx(['tracks', 'audio'], 'readwrite', o => { o('tracks').delete(t.id); o('audio').delete(t.id); });
  tracks = tracks.filter(x => x !== t);
  if (t.coverId && !tracks.some(x => x.coverId === t.coverId)) await tx('covers', 'readwrite', o => o('covers').delete(t.coverId));
  for (const p of playlists.filter(p => p.trackIds.includes(t.id))) { p.trackIds = p.trackIds.filter(i => i !== t.id); await put('playlists', p); }
  const wasCurrent = current === t;
  const before = queue.slice(0, pos).filter(i => i === t.id).length;
  queue = queue.filter(i => i !== t.id); original = original.filter(i => i !== t.id); pos -= before;
  if (wasCurrent) {
    audio.pause(); audio.removeAttribute('src'); current = null;
    $('#mini').hidden = true; $('#player').classList.remove('open');
  }
  render();
}

/* ---------- Player ---------- */
let audio, queue = [], original = [], pos = 0, current = null, url = '', shuffle = false, repeat = 0, token = 0, wasHidden = false, failures = 0;

function newAudio() {
  if (audio) { audio.onplay = audio.onpause = audio.ontimeupdate = audio.onended = audio.onerror = audio.ondurationchange = null; audio.pause(); audio.removeAttribute('src'); }
  audio = new Audio();
  audio.preload = 'auto';
  audio.onplay = audio.onpause = updatePlayState;
  audio.onplaying = () => { failures = 0; };
  audio.ontimeupdate = updateTime;
  audio.ondurationchange = () => {
    if (current && isFinite(audio.duration) && !current.duration) { current.duration = audio.duration; put('tracks', current); }
    updateTime();
  };
  audio.onended = () => { if (repeat === 2) { audio.currentTime = 0; audio.play(); } else step(1, true); };
  audio.onerror = () => {
    if (!audio.src) return;
    toast('Não consegui tocar este arquivo');
    if (++failures < Math.min(queue.length, 5)) step(1, true);
  };
}
// O iOS 26 pode "tocar mudo" um player reaproveitado depois que o app volta do fundo (WebKit 295518).
function freshIfNeeded() {
  if (!wasHidden || !audio.paused) return false;
  const at = audio.currentTime || 0, src = url;
  newAudio(); wasHidden = false;
  if (src) { audio.src = src; audio.currentTime = at; }
  return true;
}
const mix = (ids, first) => {
  const rest = ids.filter((_, i) => i !== first);
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  return [ids[first], ...rest];
};
function startQueue(list, index) {
  if (!list.length) return;
  freshIfNeeded();
  original = list.map(t => t.id);
  queue = shuffle ? mix(original, index) : [...original];
  pos = shuffle ? 0 : index;
  $('#from').textContent = $('#search').value ? 'Busca' : detail ? detailName() : 'Sua biblioteca';
  playCurrent();
}
// As vizinhas ficam pré-carregadas: a troca precisa ser imediata com a tela bloqueada.
const ready = new Map();
async function preload() {
  const want = [queue[pos - 1], queue[pos], queue[pos + 1] || queue[0]].filter(Boolean);
  for (const id of [...ready.keys()]) if (!want.includes(id)) ready.delete(id);
  for (const id of want) if (!ready.has(id)) { const r = await get('audio', id); if (r) ready.set(id, r.blob); }
}
async function playCurrent() {
  const mine = ++token, t = byId(queue[pos]);
  if (!t) return;
  current = t;
  const blob = ready.get(t.id) || (await get('audio', t.id))?.blob;
  if (mine !== token || !blob) return;
  const old = url;
  url = URL.createObjectURL(blob);
  audio.src = url;
  if (old) URL.revokeObjectURL(old);
  audio.play().catch(updatePlayState);
  showTrack(); render(); preload();
}
function step(dir, auto) {
  if (!queue.length) return;
  if (dir < 0 && audio.currentTime > 3) { audio.currentTime = 0; return; }
  let p = pos + dir;
  if (p >= queue.length) { if (auto && !repeat) { audio.pause(); return; } p = 0; }
  if (p < 0) p = 0;
  pos = p; playCurrent();
}
function toggle() {
  if (!current) return;
  if (audio.paused) { freshIfNeeded(); audio.play().catch(() => toast('Toque de novo para tocar')); }
  else audio.pause();
}
function showTrack() {
  const t = current;
  $('#mini').hidden = false;
  $('#title').textContent = $('#miniTitle').textContent = t.title;
  $('#artist').textContent = $('#miniArtist').textContent = t.artist;
  $('#art').src = $('#miniArt').src = coverOf(t);
  $('#like').textContent = t.liked ? '♥' : '♡';
  $('#like').classList.toggle('on', t.liked);
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist, album: t.album,
      artwork: t.coverId ? [{ src: coverOf(t), sizes: '600x600', type: 'image/jpeg' }] : [],
    });
  }
  updatePlayState(); updateTime();
}
function updatePlayState() {
  const i = audio.paused ? I.play : I.pause;
  $('#play').innerHTML = $('#miniPlay').innerHTML = i;
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
}
let seeking = false;
function setSeek(v) { $('#seek').value = v; $('#seek').style.setProperty('--p', v / 10 + '%'); }
function updateTime() {
  const d = isFinite(audio.duration) ? audio.duration : current?.duration || 0, c = audio.currentTime || 0;
  $('#dur').textContent = fmt(d);
  if (!seeking) { $('#cur').textContent = fmt(c); setSeek(d ? c / d * 1000 : 0); }
  $('#miniBar i').style.width = d ? c / d * 100 + '%' : '0';
}
$('#seek').addEventListener('input', e => { seeking = true; setSeek(+e.target.value); $('#cur').textContent = fmt(e.target.value / 1000 * (audio.duration || 0)); });
$('#seek').addEventListener('change', e => { if (isFinite(audio.duration)) audio.currentTime = e.target.value / 1000 * audio.duration; seeking = false; });
$('#play').onclick = toggle;
$('#miniPlay').onclick = e => { e.stopPropagation(); toggle(); };
$('#next').onclick = () => step(1);
$('#miniNext').onclick = e => { e.stopPropagation(); step(1); };
$('#prev').onclick = () => step(-1);
$('#mini').onclick = () => $('#player').classList.add('open');
$('#close').onclick = () => $('#player').classList.remove('open');
$('#more').onclick = () => current && trackMenu(current);
$('#like').onclick = async () => { current.liked = !current.liked; await put('tracks', current); showTrack(); render(); };
$('#shuffle').onclick = () => {
  shuffle = !shuffle;
  $('#shuffle').classList.toggle('on', shuffle);
  if (!current) return;
  if (shuffle) { queue = mix([...queue], pos); pos = 0; }
  else { queue = original.filter(byId); pos = Math.max(0, queue.indexOf(current.id)); }
  preload();
};
$('#repeat').onclick = () => {
  repeat = (repeat + 1) % 3;
  $('#repeat').classList.toggle('on', repeat > 0);
  $('#repeat').classList.toggle('one', repeat === 2);
  toast(['Repetição desligada', 'Repetindo a lista', 'Repetindo esta música'][repeat]);
};
document.addEventListener('visibilitychange', () => { if (document.hidden) wasHidden = true; });

$('#prev').innerHTML = I.prev; $('#next').innerHTML = $('#miniNext').innerHTML = I.next;
$('#shuffle').innerHTML = I.shuffle; $('#repeat').innerHTML = I.repeat;
newAudio(); updatePlayState();
if (navigator.audioSession) navigator.audioSession.type = 'playback';
if ('mediaSession' in navigator) {
  const set = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch (e) {} };
  set('play', () => audio.play()); set('pause', () => audio.pause());
  set('previoustrack', () => step(-1)); set('nexttrack', () => step(1));
  set('seekto', d => { audio.currentTime = d.seekTime; });
}
openDB().then(async d => { db = d; await load(); render(); })
  .catch(e => { $('#view').innerHTML = `<p class="empty">Não consegui abrir o armazenamento. Saia do modo de navegação privada. (${esc(e?.message || e)})</p>`; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
