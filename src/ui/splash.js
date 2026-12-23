'use strict';
// Abertura do MELYX. A janela nasce pequena e esta tela mostra o carregamento de
// verdade; no fim, a cor da barra sobe para o nome, o nome toma a forma da logo
// enquanto a janela cresce, e a logo vai para o lugar dela.
const boot = (() => {
  const root = document.getElementById('splash');
  const logo = document.querySelector('.logo');
  if (!window.opening) {
    root.remove();
    return { on: false, step() {}, opened() {}, later: () => false, updating() {}, updated: () => false };
  }

  // ---------- Progresso: cada etapa vale quando acontece ----------
  const STEPS = {
    layout: 8, // o app abriu e desenhou a interface
    'music-start': 8, 'music-page': 12, // YouTube Music respondeu / carregou
    session: 14, // YouTube Music pronto, com a sessão restaurada se houver
    lists: 8, home: 16, // playlists e página inicial na tela
    'spotify-start': 6, 'spotify-page': 10, // Spotify respondeu / carregou
    'spotify-ready': 12, // página montada, com a sessão restaurada se houver
    'spotify-photo': 6, // pronto para a troca animada
    update: 6, // procurou versão nova
  };
  const total = Object.values(STEPS).reduce((a, b) => a + b);
  const bar = document.getElementById('load');
  const fill = bar.firstElementChild;
  const done = new Set();
  let stuck = 0;
  let closing = false;

  // Versão nova chegando: a abertura espera por ela e o app reabre atualizado.
  // Se o download parar, segue com a versão atual; depois aparece o botão Atualizar.
  const say = document.getElementById('say');
  let updating = false;
  let left = false;
  let sent = false;
  let last = -1;
  function draw(pct) {
    bar.setAttribute('aria-valuenow', pct);
    fill.style.clipPath = `inset(0 ${100 - pct}% 0 0 round 2px)`;
  }
  function giveUp() {
    updating = false;
    left = true;
    say.textContent = '';
    step('update');
  }
  function loading(version, pct) {
    if (closing || left || window.retried || pct === last) return;
    last = pct;
    updating = true;
    say.textContent = `Atualizando para v${version}`;
    draw(pct);
    clearTimeout(stuck);
    stuck = setTimeout(giveUp, 8000);
  }

  function step(name) {
    if (name === 'update' && updating) return giveUp();
    if (closing || !(name in STEPS) || done.has(name)) return;
    done.add(name);
    performance.mark(`abertura:${name}`);
    // Sem internet, ou com um serviço fora do ar, não prende ninguém aqui.
    if (updating) return;
    clearTimeout(stuck);
    // Com o app pronto, a procura por atualização não segura a abertura.
    stuck = setTimeout(finish, done.size === Object.keys(STEPS).length - 1 && !done.has('update') ? 2500 : 12000);
    const pct = Math.round(([...done].reduce((a, n) => a + STEPS[n], 0) / total) * 100);
    draw(pct);
    if (pct === 100) finish();
  }

  // ---------- Desenho da marca (em mark.js) ----------
  let mark = null;
  const heard = (w) => new Promise((ok, fail) => {
    w.onmessage = (e) => ok(e.data);
    w.onerror = fail;
  });
  async function paint() {
    const img = new Image();
    img.src = '/mark.webp';
    await img.decode();
    const bitmap = await createImageBitmap(img);
    const canvas = document.getElementById('mark').transferControlToOffscreen();
    const w = new Worker('/mark.js');
    w.postMessage({ canvas, img: bitmap, w: window.opening[0], h: window.opening[1], dpr: devicePixelRatio }, [canvas, bitmap]);
    const said = await heard(w);
    if (said !== 'ready') throw new Error(said);
    mark = {
      play(scene, ms, to) { w.postMessage({ scene, ms, to }); return heard(w); },
      free: () => w.terminate(),
    };
    root.classList.add('drawn');
  }
  // ---------- Final ----------
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

  let grown;
  const full = new Promise((ok) => { grown = ok; });

  async function finish() {
    if (closing) return;
    closing = true;
    clearTimeout(stuck);
    await painted;
    try {
      if (!mark || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        post({ app: 'open', now: true });
        await Promise.race([full, pause(1500)]);
        await root.animate([{ opacity: 1 }, { opacity: 0 }], 200).finished;
      } else await show();
    } catch (e) {
      console.error(e);
      post({ app: 'open', now: true });
    }
    logo.style.visibility = '';
    mark?.free();
    root.remove();
    removeEventListener('keydown', hush, true);
    boot.on = false;
    for (const go of queue) go();
  }

  async function show() {
    // Deixa a barra chegar ao fim antes de a cor subir.
    await Promise.all(fill.getAnimations().map((a) => a.finished.catch(() => {})));
    // 1. A cor sai da barra e entra nas letras.
    bar.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 520, delay: 320, fill: 'both', easing: 'ease-in' });
    await mark.play('color', 1000);
    // 2 e 3. O nome desce e vira a logo enquanto a janela cresce.
    post({ app: 'open' });
    await Promise.all([mark.play('morph', 1250), Promise.race([full, pause(2500)])]);
    // 4. A logo vai para o lugar dela e o app aparece.
    const r = logo.getBoundingClientRect();
    root.firstElementChild.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 520, fill: 'forwards', easing: 'ease-in-out' });
    await mark.play('fly', 760, {
      x: r.left + (r.width - window.opening[0]) / 2, y: r.top + (r.height - window.opening[1]) / 2, w: r.width, h: r.height,
    });
  }
  // Atalhos e links esperam o app aparecer.
  const queue = [];
  const hush = (e) => { if (!(e.altKey && e.key === 'F4')) { e.preventDefault(); e.stopImmediatePropagation(); } };
  addEventListener('keydown', hush, true);
  root.onmousedown = (e) => { if (e.button === 0 && !closing) grab = e; };
  logo.style.visibility = 'hidden';

  const painted = paint().catch((e) => { console.error(e); mark = null; })
    .then(() => { post({ app: 'painted' }); step('layout'); });

  const boot = {
    on: true, step, opened: () => grown(), updating: loading,
    /** A versão nova chegou: devolve se o app vai reabrir por causa dela. */
    updated() {
      if (closing || left || window.retried) { step('update'); return false; }
      if (sent) return true;
      sent = true;
      clearTimeout(stuck);
      // Se não conseguir reabrir, a versão atual abre normalmente.
      stuck = setTimeout(giveUp, 8000);
      updating = true;
      draw(100);
      post({ app: 'update-now' });
      return true;
    },
    /** Guarda para depois da abertura; devolve se guardou. */
    later(go) { if (boot.on) queue.push(go); return boot.on; },
  };
  return boot;
})();
// Só agora o layout consegue ouvir o app.
window.melyx = (m) => on[m.ev]?.(m);
post({ app: 'ready' });
