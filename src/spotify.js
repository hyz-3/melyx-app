// Controles do player oficial do Spotify. Só aperta os botões do próprio site.
(() => {
  if (location.hostname !== 'open.spotify.com' || window.top !== window) return;

  // O player do Spotify não fica no DOM; guarda uma referência ao começar a tocar.
  const media = new Set();
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    media.add(this);
    return play.apply(this, args);
  };
  const playing = () => [...media].filter((m) => !m.paused && !m.ended);
  const press = (id) => document.querySelector(`[data-testid="${id}"]`)?.click();

  window.__melyx = ({ cmd }) => {
    if (cmd === 'toggle') press('control-button-playpause');
    if (cmd === 'next') press('control-button-skip-forward');
    if (cmd === 'prev') press('control-button-skip-back');
    if (cmd === 'pause' && playing().length) {
      press('control-button-playpause');
      setTimeout(() => playing().forEach((m) => m.pause()), 500);
    }
  };
})();

// Diz ao app onde está cada elemento da tela, para a animação de troca, e avisa
// quando a página terminou de montar.
(() => {
  if (location.hostname !== 'open.spotify.com' || window.top !== window) return;

  window.__melyxPieces = () => {
    const W = innerWidth;
    const H = innerHeight;
    const plates = [];
    const bits = [];
    const covers = [];
    const seen = (c) => c && c !== 'transparent' && !/, 0\)$/.test(c);
    const walk = (el, clip) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return;
      const r = el.getBoundingClientRect();
      const x = Math.max(r.left, clip[0]);
      const y = Math.max(r.top, clip[1]);
      const w = Math.min(r.right, clip[2]) - x;
      const h = Math.min(r.bottom, clip[3]) - y;
      const boxed = cs.display !== 'contents';
      if (boxed && (w < 6 || h < 6) && cs.overflow !== 'visible') return;
      if (boxed && w >= 6 && h >= 6) {
        const area = w * h;
        // Aviso fixo por cima da página (como o de cookies): uma peça só.
        if (cs.position === 'fixed' && area < W * H * 0.4 && area > W * H * 0.03 && el.textContent.trim()) {
          covers.push([x, y, w, h].map(Math.round));
          return;
        }
        const words = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
        const small = w < W * 0.45 && h < H * 0.45 && w * h < W * H * 0.1;
        if (small || words || !el.children.length) {
          if (el.textContent.trim() || el.querySelector('img,svg') || seen(cs.backgroundColor) || /IMG|svg|INPUT/.test(el.tagName)) {
            bits.push([x, y, w, h].map(Math.round));
          }
          return;
        }
        if (seen(cs.backgroundColor) && w * h > W * H * 0.04 && w * h < W * H * 0.97) {
          plates.push({ box: [x, y, w, h].map(Math.round), color: cs.backgroundColor, radius: cs.borderRadius });
        }
      }
      const inner = boxed && cs.overflow !== 'visible' ? [x, y, x + w, y + h] : clip;
      for (const kid of el.children) walk(kid, inner);
    };
    walk(document.body, [0, 0, W, H]);
    // Tira das outras peças o pedaço escondido atrás do aviso.
    const open = bits.flatMap(([x, y, w, h]) => {
      const c = covers.find((c) => x < c[0] + c[2] && x + w > c[0] && y < c[1] + c[3] && y + h > c[1]);
      if (!c) return [[x, y, w, h]];
      return c[1] - y > 6 ? [[x, y, w, c[1] - y]] : [];
    });
    // Elementos empilhados mostram o mesmo pedaço da foto: fica só o maior.
    const size = (b) => b[2] * b[3];
    const kept = [];
    for (const b of [...open].sort((p, q) => size(q) - size(p))) {
      const shared = (k) =>
        Math.max(0, Math.min(b[0] + b[2], k[0] + k[2]) - Math.max(b[0], k[0])) *
        Math.max(0, Math.min(b[1] + b[3], k[1] + k[3]) - Math.max(b[1], k[1]));
      if (!kept.some((k) => shared(k) > size(b) * 0.7)) kept.push(b);
    }
    return { w: W, h: H, plates: plates.slice(0, 12), bits: [...kept.slice(0, 110), ...covers] };
  };

  // "Montou" = tem capas na tela e a página parou de crescer.
  let last = 0;
  let calm = 0;
  let tries = 0;
  const check = () => {
    const n = document.querySelectorAll('*').length;
    const imgs = [...document.images].filter((i) => i.complete && i.naturalWidth).length;
    calm = n === last && imgs > 3 ? calm + 1 : 0;
    last = n;
    if (calm >= 4 || ++tries > 100) window.ipc.postMessage('{}');
    else setTimeout(check, 200);
  };
  setTimeout(check, 200);
})();