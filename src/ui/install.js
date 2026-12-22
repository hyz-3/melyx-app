'use strict';
const $ = (id) => document.getElementById(id);
const post = (msg) => window.ipc.postMessage(JSON.stringify(msg));
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const form = $('form');
const portable = () => form.elements.kind.value === 'portable';
const mb = (n) => (n / 1048576).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

$('home').value = $('home').title = window.home;
const check = () => { $('go').disabled = portable() && !$('folder').value; };
form.onchange = () => { $('error').textContent = ''; check(); };
$('browse').onclick = () => {
  form.elements.kind.value = 'portable';
  form.onchange();
  post({ app: 'pick' });
};
$('close').onclick = () => post({ app: 'close' });

let ready = Promise.resolve();
form.onsubmit = (e) => {
  e.preventDefault();
  if ($('go').disabled) return;
  $('go').disabled = true;
  const wanted = portable();
  // As opções somem, o nome desce para o lugar dele na abertura e a barra entra.
  document.body.classList.add('busy');
  form.inert = true;
  ready = (async () => {
    await wait(450);
    progress({ done: 0, total: 0, left: 0 });
    $('work').hidden = false;
    $('work').offsetWidth;
    $('work').classList.add('on');
    await wait(400);
    post({ app: 'install', portable: wanted });
  })();
};

function progress({ done, total, left }) {
  const pct = total ? Math.floor((done / total) * 100) : 0;
  $('fill').style.clipPath = `inset(0 ${total ? 100 - (done / total) * 100 : 100}% 0 0 round 2px)`;
  $('load').setAttribute('aria-valuenow', pct);
  $('size').textContent = total ? `${mb(done)} / ${mb(total)} MB` : 'Preparando';
  const s = Math.ceil(left);
  const eta = !total ? '' : pct === 100 ? 'Concluído · ' : s >= 60 ? `cerca de ${Math.ceil(s / 60)} min · ` : `cerca de ${Math.max(1, s)} s · `;
  $('left').textContent = `${eta}${pct}%`;
}

const on = {
  progress,
  picked(m) { $('folder').value = $('folder').title = m.path; check(); },
  async done() {
    // Deixa a barra cheia aparecer antes de passar para o app.
    await wait(500);
    post({ app: 'launch' });
  },
  async failed(m) {
    $('work').classList.remove('on');
    await wait(350);
    $('work').hidden = true;
    document.body.classList.remove('busy');
    form.inert = false;
    $('error').textContent = m.text;
    check();
  },
};
window.melyx = (m) => on[m.ev]?.(m);

// Sem barra do Windows, qualquer parte vazia arrasta a janela.
let grab = null;
document.onmousedown = (e) => { grab = e.button === 0 && !e.target.closest('button, label') ? e : null; };
document.onmousemove = (e) => {
  if (!grab || !(e.buttons & 1)) { grab = null; return; }
  if (Math.hypot(e.screenX - grab.screenX, e.screenY - grab.screenY) < 4) return;
  grab = null;
  post({ app: 'drag' });
};
document.oncontextmenu = (e) => e.preventDefault();
addEventListener('keydown', (e) => {
  if (e.key === 'F5' || (e.ctrlKey && /^[rpf]$/i.test(e.key))) e.preventDefault();
  if (e.key === 'Escape') post({ app: 'close' });
});
check();
post({ app: 'painted' });
