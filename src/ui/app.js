'use strict';
const $ = (id) => document.getElementById(id);
const post = (msg) => window.ipc.postMessage(JSON.stringify(msg));
const engine = (cmd, args) => post({ cmd, ...args });

// Cria elementos sempre por texto, nunca por HTML vindo de fora.
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...kids.flat().filter((k) => k != null && k !== false));
  return node;
}
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.append(document.createElementNS(ns, 'use'));
  svg.firstChild.setAttribute('href', `#i-${name}`);
  return svg;
}
const setIcon = (btn, name) => btn.querySelector('use').setAttribute('href', `#i-${name}`);
const picture = (src) => (src ? el('img', { src, alt: '', loading: 'lazy', draggable: false }) : el('div', { class: 'no' }));

// ---------- Pedidos ao YouTube Music ----------
let nextId = 1;
const waiting = new Map();
function ask(cmd, args) {
  return new Promise((ok, fail) => {
    const id = nextId++;
    const timer = setTimeout(() => { waiting.delete(id); fail(new Error('demorou demais para responder')); }, 20000);
    waiting.set(id, { ok, fail, timer });
    engine(cmd, { id, ...args });
  });
}

// ---------- Telas ----------
const HOME = { cmd: 'browse', browseId: 'FEmusic_home' };
const main = $('main');
let route = null;
let history = [];
let future = [];
let ticket = 0;
let ready = false;
let loggedIn = false;

function go(to, how = 'push') {
  if (route && how === 'push') { history.push({ ...route, scroll: main.scrollTop }); future = []; }
  route = to;
  $('back').disabled = !history.length;
  $('fwd').disabled = !future.length;
  for (const b of document.querySelectorAll('.side button')) {
    b.dataset.go === to.browseId ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  }
  $('q').value = to.query || '';
  load();
}
$('back').onclick = () => { if (!history.length) return; future.push(route); go(history.pop(), 'keep'); };
$('fwd').onclick = () => { if (!future.length) return; history.push(route); go(future.pop(), 'keep'); };

function message(title, body, button) {
  main.replaceChildren(el('div', { class: 'msg' }, el('h1', { textContent: title }), body, button && el('div', {}, button)));
}

async function load() {
  const mine = ++ticket;
  const to = route;
  main.replaceChildren(el('div', { class: 'ghosts' }, Array.from({ length: 10 }, () => el('div', { class: 'ghost' }))));
  if (!ready) return;
  if (to.browseId?.startsWith('FEmusic_library') && !loggedIn) {
    message('Sua biblioteca fica aqui', 'Entre na sua conta para ver playlists, álbuns e artistas salvos.', el('button', { class: 'pill', textContent: 'Entrar', onclick: login }));
    return;
  }
  try {
    const { cmd, scroll, ...args } = to;
    const page = await ask(cmd, args);
    if (mine !== ticket) return;
    render(page);
    main.scrollTop = scroll || 0;
  } catch (e) {
    if (mine !== ticket) return;
    message('Não deu para abrir', `O YouTube Music respondeu: ${e.message}.`, el('button', { class: 'pill', textContent: 'Tentar de novo', onclick: load }));
  }
}

const open = (i) => (i.go ? go({ cmd: 'browse', browseId: i.go.browseId, params: i.go.params }) : i.play && engine('play', i.play));
const start = (i) => (i.play ? engine('play', i.play) : open(i));
// Teclado: cartões se comportam como botões.
const clickable = (fn) => ({ tabIndex: 0, role: 'button', onclick: fn, onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); fn(); } } });

function card(i) {
  return el('div', { class: `card${i.round ? ' round' : ''}`, title: i.t, ...clickable(() => open(i)) },
    el('div', { class: 'art' }, i.img && picture(i.img),
      i.play && el('button', { class: 'go', title: `Tocar ${i.t}`, onclick: (e) => { e.stopPropagation(); engine('play', i.play); } }, icon('play'))),
    el('strong', { textContent: i.t }), el('span', { textContent: i.s }));
}
function row(i) {
  const b = el('button', { class: `row${i.round ? ' round' : ''}`, disabled: i.off, onclick: () => start(i) },
    picture(i.img), el('strong', { textContent: i.t, title: i.t }), el('span', { class: 's', textContent: i.s || '' }));
  if (i.dur) b.append(el('span', { class: 'd', textContent: i.dur }));
  if (i.play?.videoId) b.dataset.video = i.play.videoId;
  return b;
}
const mood = (i) => el('button', { textContent: i.t, onclick: () => open(i) });
const draw = (i) => (i.mood ? mood(i) : i.row ? row(i) : card(i));

// Carrega o resto da lista quando o fim aparece.
function endless(box, token, add) {
  if (!token) return;
  const mark = el('div');
  box.append(mark);
  new IntersectionObserver(async ([e], seen) => {
    if (!e.isIntersecting) return;
    seen.disconnect();
    try {
      const next = await ask('more', { token, search: route.cmd === 'search' });
      if (mark.isConnected) { mark.remove(); add(next); }
    } catch { mark.remove(); }
  }, { root: main, rootMargin: '600px' }).observe(mark);
}

function section(s) {
  const first = s.items[0];
  const carousel = !s.grid && !s.cont && first && !first.mood && s.carousel !== false;
  let list;
  if (first?.mood) list = el('div', { class: 'moods' });
  else if (first?.row) list = el('div', { class: `rows${s.strap != null && s.items.length > 4 ? ' cols' : ''}` });
  else list = el('div', { class: `cards${s.grid ? ' grid' : ''}` });
  list.append(...s.items.map(draw));
  const scrolls = carousel && (list.classList.contains('cols') || list.classList.contains('cards'));
  const slide = (dir) => () => list.scrollBy({ left: dir * list.clientWidth * 0.85, behavior: 'smooth' });
  const box = el('section', {},
    (s.title || scrolls) && el('div', { class: 'top' }, el('h2', { textContent: s.title }),
      s.more && el('button', { class: 'more', textContent: 'Ver tudo', onclick: () => open({ go: s.more }) }),
      scrolls && el('div', { class: 'arrows' },
        el('button', { class: 'icon', title: 'Voltar a lista', onclick: slide(-1) }, icon('back')),
        el('button', { class: 'icon', title: 'Avançar a lista', onclick: slide(1) }, icon('fwd')))),
    s.top && el('div', { class: `best${s.top.round ? ' round' : ''}`, ...clickable(() => open(s.top)) },
      picture(s.top.img), el('div', {}, el('strong', { textContent: s.top.t }), el('span', { textContent: s.top.s })),
      s.top.play && el('button', { class: 'pill', textContent: 'Tocar', onclick: (e) => { e.stopPropagation(); engine('play', s.top.play); } })),
    list);
  const grow = (next) => { list.append(...(next.items || []).map(draw)); markPlaying(); endless(box, next.cont, grow); };
  endless(box, s.cont, grow);
  return box;
}

function render(page) {
  const h = page.head;
  const showHead = h && (h.img || h.play);
  const nodes = [
    showHead && el('div', { class: `head${h.artist ? ' artist' : ''}` }, h.img && picture(h.img),
      el('div', {}, el('h1', { textContent: h.title }), el('p', { textContent: h.sub }),
        h.play && el('button', { class: 'pill', textContent: 'Tocar', onclick: () => engine('play', h.play) }))),
    !showHead && h?.title && el('div', { class: 'top' }, el('h2', { textContent: h.title })),
    page.chips.length && el('div', { class: 'chips' }, page.chips.map((c) => el('button', {
      textContent: c.t, 'aria-pressed': String(c.on),
      onclick: () => (c.on ? go(route.home || { ...route, params: undefined }) : c.search ? go({ ...route, params: c.search }) : open(c)),
    }))),
    page.sections.map(section),
  ].flat().filter(Boolean);
  if (!page.sections.length) nodes.push(el('div', { class: 'msg' }, el('h1', { textContent: 'Nada por aqui' }), 'O YouTube Music não devolveu itens para esta tela.'));
  main.replaceChildren(...nodes);
  const grow = (next) => { main.append(...(next.sections || []).map(section)); markPlaying(); endless(main, next.cont, grow); };
  endless(main, page.cont, grow);
  markPlaying();
}

for (const b of document.querySelectorAll('[data-go]')) b.onclick = () => go({ cmd: 'browse', browseId: b.dataset.go });

async function playlists() {
  const box = $('playlists');
  if (!loggedIn) return box.replaceChildren(el('p', { textContent: 'Entre na sua conta para vê-las.' }));
  try {
    const page = await ask('browse', { browseId: 'FEmusic_liked_playlists' });
    const list = page.sections.flatMap((s) => s.items).filter((i) => i.go?.browseId.startsWith('VL'));
    box.replaceChildren(...list.map((i) => el('button', { title: i.t, 'data-go': i.go.browseId, onclick: () => open(i) }, el('span', { textContent: i.t }))));
    if (!list.length) box.append(el('p', { textContent: 'Você ainda não tem playlists.' }));
  } catch { box.replaceChildren(el('p', { textContent: 'Não deu para carregar.' })); }
}

// ---------- Busca e links ----------
const q = $('q');
const suggest = $('suggest');
let typing = 0;

function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

/** Abre um link do YouTube Music ou do Spotify no modo certo. */
function openLink(raw) {
  const text = raw.trim();
  const uri = /^spotify:(track|album|playlist|artist|episode|show):(\w+)$/.exec(text);
  let url;
  try { url = new URL(uri ? `https://open.spotify.com/${uri[1]}/${uri[2]}` : text); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.replace(/^(www|m)\./, '');
  if (host === 'open.spotify.com') {
    switchTo('spotify', `https://open.spotify.com${url.pathname}`);
    return true;
  }
  if (!['music.youtube.com', 'youtube.com', 'youtu.be'].includes(host)) return false;
  const p = url.searchParams;
  const list = p.get('list') || undefined;
  const videoId = host === 'youtu.be' ? url.pathname.slice(1) : p.get('v');
  const [, kind, id] = url.pathname.split('/');
  let then = null;
  if (videoId) then = () => engine('play', { videoId, playlistId: list || `RDAMVM${videoId}` });
  else if (list) then = () => go({ cmd: 'browse', browseId: list.startsWith('VL') ? list : `VL${list}` });
  else if ((kind === 'channel' || kind === 'browse') && id) then = () => go({ cmd: 'browse', browseId: id });
  else if (kind === 'search' && p.get('q')) then = () => go({ cmd: 'search', query: p.get('q') });
  if (!then) return false;
  switchTo('music').then(() => whenReady(then));
  return true;
}
let queued = null;
const whenReady = (fn) => { if (ready) fn(); else queued = fn; };

function submit(text) {
  suggest.hidden = true;
  text = text.trim();
  if (!text) return;
  if (/^(https?:|spotify:)/.test(text)) {
    if (openLink(text)) { q.value = ''; q.blur(); } else toast('Esse link não é do YouTube Music nem do Spotify.');
    return;
  }
  q.blur();
  if (mode === 'spotify') switchTo('spotify', `https://open.spotify.com/search/${encodeURIComponent(text)}`);
  else go({ cmd: 'search', query: text });
}
$('search').onsubmit = (e) => {
  e.preventDefault();
  submit(suggest.querySelector('[aria-selected=true]')?.textContent || q.value);
};
q.oninput = () => {
  const mine = ++typing;
  const text = q.value.trim();
  if (mode !== 'music' || !text || /^(https?:|spotify:)/.test(text)) { suggest.hidden = true; return; }
  setTimeout(async () => {
    if (mine !== typing) return;
    const list = await ask('suggest', { query: text }).catch(() => []);
    if (mine !== typing || document.activeElement !== q) return;
    suggest.replaceChildren(...list.slice(0, 7).map((t) => el('button', { role: 'option', textContent: t, onmousedown: (e) => { e.preventDefault(); q.value = t; submit(t); } })));
    suggest.style.left = `${$('search').offsetLeft}px`;
    suggest.hidden = !list.length;
  }, 180);
};
q.onblur = () => { typing++; suggest.hidden = true; };
q.onkeydown = (e) => {
  if (e.key === 'Escape') q.blur();
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const all = [...suggest.children];
  const at = all.findIndex((b) => b.getAttribute('aria-selected') === 'true');
  all[at]?.removeAttribute('aria-selected');
  all.at((at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1)) % (all.length || 1))?.setAttribute('aria-selected', 'true');
};
// Colar um link em qualquer lugar já abre.
addEventListener('paste', (e) => {
  if (document.activeElement === q) return;
  const text = e.clipboardData.getData('text').trim();
  if (/^(https?:|spotify:)/.test(text)) submit(text);
});

// ---------- Troca de serviço ----------
let mode = 'music';
let moving = Promise.resolve();
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const frames = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
/** Move o botão na hora do clique, antes de a animação acabar. */
function turn(next) {
  document.body.dataset.turn = next;
  for (const b of document.querySelectorAll('.switch button')) b.setAttribute('aria-checked', String(b.dataset.to === next));
}

function setMode(next) {
  mode = next;
  document.body.dataset.mode = next;
  turn(next === 'spotify' ? 'spotify' : 'music');
  q.placeholder = next === 'spotify' ? 'Buscar no Spotify ou colar um link' : 'Buscar músicas, artistas ou colar um link';
  q.value = '';
  $('leave').hidden = next !== 'site';
  $('login').hidden = loggedIn || next !== 'music' || !ready;
  if (next === 'music') showTitle();
}

// O YouTube mora à esquerda e o Spotify à direita. Na troca, cada elemento de um
// se solta e sai para o seu lado enquanto os do outro chegam e se encaixam.
// Do lado do YouTube são os elementos de verdade; do Spotify, recortes de uma
// foto da página, trocados pela página real quando tudo assenta.
const OUT = 460;
const IN = 640;
const WAVE = 120;
// Quem chega espera quem sai abrir caminho.
const LAG = 420;
// Altura da faixa de cima, a mesma do CSS (--strip).
const TOP = 52;
const stage = $('stage');
let snap = null;
let snapWait = null;

const fits = (s) => !!s && s.w === innerWidth && s.h === innerHeight - TOP;

function freshSnap(ms) {
  const next = new Promise((ok) => { snapWait = ok; });
  post({ app: 'snap' });
  return Promise.race([next, wait(ms).then(() => null)]);
}

async function keepSnap(m) {
  let s = null;
  if (m.image && m.pieces?.bits?.length) {
    const bytes = Uint8Array.from(atob(m.image), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => {});
    if (snap) URL.revokeObjectURL(snap.url);
    snap = s = { ...m.pieces, url, img };
  }
  snapWait?.(s);
  snapWait = null;
}

function buildStage(s) {
  const piece = ([x, y, w, h]) => {
    const node = el('div', { class: 'bit' });
    node.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:url(${s.url}) -${x}px -${y}px / ${s.w}px ${s.h}px`;
    return { node, x, w, y: y + TOP };
  };
  const plates = s.plates.map((p) => {
    const [x, y, w, h] = p.box;
    const node = el('div', { class: 'bit' });
    node.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:${p.color};border-radius:${p.radius}`;
    return { node, x, w, y: y + TOP, calm: true };
  });
  const bits = s.bits.map(piece);
  const full = piece([0, 0, s.w, s.h]).node;
  stage.replaceChildren(...plates.map((p) => p.node), ...bits.map((p) => p.node), full);
  stage.hidden = false;
  return { pieces: [...plates, ...bits], full };
}

const LOOSE = '.side > button, .side h2, #playlists > *, .chips button, .head > *, .top, .best, .card, .row, .moods button, .msg, .ghost, .now > *, .ctl > *, .side-ctl > *, .seek';
const STRIP = '.nav, .search, .end';
function measure(selector) {
  return [...document.querySelectorAll(selector)]
    .map((node) => ({ node, r: node.getBoundingClientRect(), list: node.closest('.cards, .cols')?.getBoundingClientRect() }))
    .filter(({ r, list }) => r.width && r.bottom > 0 && r.top < innerHeight && r.right > (list ? list.left : 0) && r.left < innerWidth)
    .slice(0, 120)
    .map(({ node, r }) => ({ node, x: r.left, y: r.top, w: r.width }));
}

/** Anima as peças para fora ou para dentro. side: -1 esquerda, 1 direita. */
function fly(pieces, how, side, delay = 0, wave = WAVE) {
  const W = innerWidth;
  // Conta também o que passa da borda, senão a ponta das peças largas fica na tela.
  const reach = Math.max(W, ...pieces.filter((p) => !p.calm).map((p) => (side < 0 ? p.x + p.w : W - p.x))) + 90;
  const runs = pieces.map(({ node, x, y, w, calm }) => {
    // Os painéis de fundo não voam: só surgem no fim ou somem no começo.
    if (calm) {
      return how === 'out'
        ? node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'both' })
        : node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 380, delay: delay + IN * 0.55, fill: 'both' });
    }
    // Todas percorrem a mesma distância, na mesma curva, só que em tempos
    // diferentes: quem está na frente continua na frente e ninguém se alcança.
    const far = side * reach;
    // A ondulação muda aos poucos pela tela, então vizinhas balançam juntas.
    const sway = Math.sin((x / W) * 4 + (y / innerHeight) * 2.2);
    const tilt = sway * 2.4 * Math.min(1, 150 / w);
    const drift = sway * 9;
    const away = `translate3d(${far}px, ${drift}px, 0) rotate(${tilt}deg) scale(.9)`;
    const lead = side < 0 ? x / W : 1 - (x + w) / W;
    const order = Math.min(1, Math.max(0, how === 'out' ? lead : side < 0 ? 1 - (x + w) / W : x / W)) * wave;
    const keys = how === 'out'
      ? [
          { transform: 'none', easing: 'cubic-bezier(.3,0,.5,1)' },
          { transform: `translate3d(${side * 10}px, ${sway * 4}px, 0) rotate(${tilt * 0.5}deg) scale(.93)`, offset: 0.26, easing: 'cubic-bezier(.5,0,.85,.6)' },
          { transform: away },
        ]
      : [{ transform: away, easing: 'cubic-bezier(.16,.8,.24,1)' }, { transform: 'none' }];
    return node.animate(keys, { duration: how === 'out' ? OUT : IN, delay: delay + order, fill: 'both' });
  });
  return { runs, done: Promise.all(runs.map((r) => r.finished)) };
}
const drop = (...groups) => groups.forEach((g) => g?.runs.forEach((r) => r.cancel()));

async function flyToSpotify(url) {
  post({ app: 'prepare' });
  const cached = !url && fits(snap) ? snap : null;
  const late = !url && !cached ? freshSnap(1200) : null;
  document.body.classList.add('fly');
  const out = fly(measure(LOOSE), 'out', -1);
  const strip = fly(measure(STRIP), 'out', -1, 0, 0);
  const s = cached || (await late);
  const set = s && buildStage(s);
  if (set) set.full.style.opacity = 0;
  const come = set && fly(set.pieces, 'in', 1, LAG);
  await strip.done;
  setMode('spotify');
  drop(strip);
  const stripIn = fly(measure(STRIP), 'in', 1, 0, 0);
  await Promise.all([out.done, come?.done, stripIn.done]);
  if (set) await set.full.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 90, fill: 'forwards' }).finished;
  post({ app: 'view', view: 'spotify', url });
  await wait(180);
  document.body.classList.remove('fly');
  stage.hidden = true;
  stage.replaceChildren();
  drop(out, stripIn);
}

async function flyToMusic() {
  const s = (await freshSnap(600)) || (fits(snap) ? snap : null);
  const set = s && buildStage(s);
  await frames();
  post({ app: 'view', view: 'ui' });
  await wait(50);
  document.body.classList.add('fly');
  const come = fly(measure(LOOSE), 'in', -1, LAG);
  const strip = fly(measure(STRIP), 'out', 1, 0, 0);
  const fade = set?.full.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, fill: 'forwards' });
  const out = set && fly(set.pieces, 'out', 1);
  await strip.done;
  setMode('music');
  drop(strip);
  const stripIn = fly(measure(STRIP), 'in', -1, 0, 0);
  await Promise.all([come.done, out?.done, stripIn.done, fade?.finished]);
  document.body.classList.remove('fly');
  stage.hidden = true;
  stage.replaceChildren();
  drop(come, stripIn);
}

let wanted = 'music';
function switchTo(next, url) {
  wanted = next;
  moving = moving.then(async () => {
    // Cliques seguidos: só o último conta.
    if (next !== wanted) return;
    if (next === mode) {
      if (url) post({ app: 'view', view: next, url });
      return;
    }
    if (mode === 'site') {
      post({ app: 'view', view: 'ui' });
      setMode('music');
      if (next === 'music') return;
    }
    turn(next);
    if (still) {
      setMode(next);
      post({ app: 'view', view: next === 'spotify' ? 'spotify' : 'ui', url });
    } else if (next === 'spotify') await flyToSpotify(url);
    else await flyToMusic();
  }).catch((e) => {
    // Se a animação falhar, a troca acontece do mesmo jeito.
    console.error(e);
    document.body.classList.remove('fly');
    stage.hidden = true;
    document.getAnimations().forEach((a) => a.effect?.target?.isConnected && a.cancel());
    setMode(next);
    post({ app: 'view', view: next === 'spotify' ? 'spotify' : 'ui', url });
  });
  return moving;
}
for (const b of document.querySelectorAll('.switch button')) b.onclick = () => switchTo(b.dataset.to);

function site() { setMode('site'); post({ app: 'view', view: 'site' }); }
function login() { site(); engine('login'); wantLogin = true; }
let wantLogin = false;
$('login').onclick = login;
// A faixa de cima faz o papel da barra do Windows.
let grab = null;
$('strip').onmousedown = (e) => { grab = e.button === 0 && !e.target.closest('button, form, .grip') ? e : null; };
addEventListener('mousemove', (e) => {
  if (!grab) return;
  if (!(e.buttons & 1)) { grab = null; return; }
  if (Math.hypot(e.screenX - grab.screenX, e.screenY - grab.screenY) < 4) return;
  grab = null;
  post({ app: 'drag' });
});
$('strip').ondblclick = (e) => { if (!e.target.closest('button, form, .grip')) post({ app: 'max' }); };
$('grip').onmousedown = (e) => { if (e.button === 0) post({ app: 'grow' }); };
for (const b of ['min', 'max', 'close']) $(`w-${b}`).onclick = () => post({ app: b });

$('update').onclick = () => post({ app: 'update' });
$('leave').onclick = () => { wantLogin = false; setMode('music'); post({ app: 'view', view: 'ui' }); };
$('reload').onclick = () => {
  if (mode === 'music') return load();
  post({ app: 'reload' });
};

// ---------- Player ----------
let now = {};
let base = 0;
let drag = false;
const clock = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const fill = (input, pct) => input.style.setProperty('--p', `${pct}%`);

function markPlaying() {
  for (const r of document.querySelectorAll('.row.on')) r.classList.remove('on');
  if (now.videoId) for (const r of document.querySelectorAll(`[data-video="${CSS.escape(now.videoId)}"]`)) r.classList.add('on');
}
function showTitle() {
  if (mode === 'music') post({ app: 'title', text: now.title ? `${now.title} · ${now.artist}` : 'MELYX' });
}

function tick() {
  if (!now.title) return;
  const t = Math.min(now.dur || 0, now.time + (now.moving ? (performance.now() - base) / 1000 : 0));
  if (!drag) {
    $('seek').value = now.dur ? (t / now.dur) * 1000 : 0;
    fill($('seek'), now.dur ? (t / now.dur) * 100 : 0);
  }
  $('time').textContent = now.ad ? 'Anúncio' : `${clock(drag ? ($('seek').value / 1000) * now.dur : t)} / ${clock(now.dur)}`;
}
setInterval(tick, 500);

function show(s) {
  if (resume && !s.title) return;
  resume = null;
  const before = now;
  now = s;
  base = performance.now();
  $('bar').toggleAttribute('data-empty', !s.title);
  if (!s.title) return;
  $('title').textContent = s.title;
  $('artist').textContent = [s.artist, s.album].filter(Boolean).join(' • ');
  if (s.img !== before.img) {
    $('cover').src = s.img;
    $('cover').hidden = !s.img;
    tint(s.img);
  }
  if (s.videoId !== before.videoId) { markPlaying(); showTitle(); }
  setIcon($('toggle'), s.playing ? 'pause' : 'play');
  $('toggle').title = s.playing ? 'Pausar' : 'Tocar';
  $('like').classList.toggle('on', s.like === 'LIKE');
  $('like').hidden = !loggedIn;
  $('shuffle').classList.toggle('on', s.shuffle);
  $('repeat').classList.toggle('on', s.repeat !== 'NONE');
  $('repeat').classList.toggle('one', s.repeat === 'ONE');
  setIcon($('mute'), s.muted || !s.volume ? 'mute' : 'vol');
  if (document.activeElement !== $('vol') || !$('vol').matches(':active')) $('vol').value = s.muted ? 0 : s.volume;
  fill($('vol'), $('vol').value);
  $('seek').disabled = s.ad;
  $('skip').hidden = !s.skip;
  tick();
}

/** Cor mais viva da capa, para a luz do fundo. */
function tint(src) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const n = 24;
    const c = el('canvas', { width: n, height: n }).getContext('2d', { willReadFrequently: true });
    c.drawImage(img, 0, 0, n, n);
    let sum = [0, 0, 0];
    let total = 0;
    const d = c.getImageData(0, 0, n, n).data;
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
      const max = Math.max(r, g, b);
      const w = ((max - Math.min(r, g, b)) / 255) ** 2 + 0.002;
      sum = [sum[0] + r * w, sum[1] + g * w, sum[2] + b * w];
      total += w;
    }
    const rgb = sum.map((v) => v / total);
    // Mantém o fundo escuro o bastante para ler por cima.
    const k = Math.min(1.5, 125 / Math.max(...rgb, 1));
    document.body.style.setProperty('--amb', `rgb(${rgb.map((v) => Math.round(v * k)).join(' ')})`);
  };
  img.src = src;
}

for (const id of ['next', 'prev', 'shuffle', 'repeat', 'like', 'mute']) $(id).onclick = () => engine(id);
// Depois de voltar ao início, tocar retoma a música de onde parou.
let resume = null;
$('toggle').onclick = () => {
  if (resume) engine('play', resume);
  else engine('toggle');
};
$('skip').onclick = () => engine('skipAd');
$('seek').oninput = () => { drag = true; fill($('seek'), $('seek').value / 10); tick(); };
$('seek').onchange = () => { drag = false; now.time = ($('seek').value / 1000) * now.dur; base = performance.now(); engine('seek', { time: now.time }); };
$('vol').oninput = () => { fill($('vol'), $('vol').value); engine('volume', { value: +$('vol').value }); };
addEventListener('keydown', (e) => {
  if (e.ctrlKey && (e.key === 'k' || e.key === 'l')) { e.preventDefault(); q.focus(); q.select(); }
  if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); switchTo(mode === 'spotify' ? 'music' : 'spotify'); }
  if (e.key === ' ' && e.target === document.body && mode === 'music') { e.preventDefault(); $('toggle').click(); }
});

// ---------- Eventos vindos do app ----------
/** Espera as capas que já estão à vista (ou um tempo razoável por elas). */
const covers = () => Promise.race([wait(4000), Promise.all([...main.querySelectorAll('img')]
  .filter((i) => { const r = i.getBoundingClientRect(); return r.top < innerHeight && r.left < innerWidth && !i.complete; })
  .map((i) => new Promise((ok) => { i.onload = i.onerror = ok; })))]);

const on = {
  window(m) {
    document.body.toggleAttribute('data-max', m.max);
    $('w-max').title = m.max ? 'Restaurar' : 'Maximizar';
  },
  ready(m) {
    const again = ready && loggedIn === m.loggedIn;
    ready = true;
    loggedIn = m.loggedIn;
    clearTimeout(slow);
    if (wantLogin && loggedIn) $('leave').click();
    $('login').hidden = loggedIn || mode !== 'music';
    boot.step('session');
    if (!again) {
      playlists().finally(() => boot.step('lists'));
      load().then(covers).finally(() => boot.step('home'));
    }
    queued?.();
    queued = null;
  },
  restart() { ready = false; load(); },
  // Muito tempo no Spotify: esquece onde estava e deixa o início pronto.
  idle() {
    ready = false;
    if (now.videoId) {
      show({ ...now, playing: false, moving: false, ad: false, skip: false });
      resume = { videoId: now.videoId, playlistId: now.list || undefined, time: now.time };
    }
    go(HOME, 'keep');
    history = [];
    future = [];
    $('back').disabled = $('fwd').disabled = true;
  },
  snap: keepSnap,
  press: (m) => $(m.cmd)?.click(),
  state: (m) => show(m.state),
  reply(m) {
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    clearTimeout(w.timer);
    m.error ? w.fail(new Error(m.error)) : w.ok(m.data);
  },
  update(m) {
    $('update').title = `A versão ${m.version} está pronta. Clique para reiniciar o app.`;
    $('update').hidden = false;
  },
  error: () => toast('O YouTube Music não aceitou esse comando.'),
  step: (m) => boot.step(m.name),
  opened: () => boot.opened(),
  link: (m) => { if (boot.later(() => on.link(m))) return; if (!openLink(m.url)) toast('Esse link não é do YouTube Music nem do Spotify.'); },
  site: () => { if (!boot.later(site)) site(); },
};

const slow = setTimeout(() => message('O YouTube Music está demorando', 'Confira a internet ou abra o visual original para ver o que aconteceu.', el('button', { class: 'pill', textContent: 'Abrir visual original', onclick: site })), 25000);
setMode('music');
go(HOME);
