'use strict';
// Desenha a marca da abertura numa linha própria: enquanto a janela cresce, o
// WebView2 segura a página, e aqui a animação continua em todos os quadros.
// ---------- Desenho da marca ----------
// Medidas em pixels, a partir do centro da janela.
const NAME = { w: 196, y: -24 };
const MARK = { w: 260, h: 120 };
const BAR = { w: 196, y: 42 };

const VERTEX = `#version 300 es
uniform vec4 area; uniform vec2 view; out vec2 p;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  p = mix(area.xy, area.zw, c);
  gl_Position = vec4(p.x / view.x * 2., -p.y / view.y * 2., 0, 1);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 p; out vec4 o;
uniform sampler2D name, edge, mark;
uniform vec4 box;       // centro e tamanho da logo
uniform vec4 text;      // nome dentro da caixa da logo: x0, y0, x1, y1
uniform vec2 ends, pad; // pontas da logo; margem da textura do nome
uniform float warp, melt, reveal, front, mist, time, barY, barW;

vec3 ramp(float x) {
  x = clamp(x, 0., 1.) * 6.;
  vec3 c = mix(vec3(1., .10, .36), vec3(1., .20, .20), smoothstep(0., 1., x));
  c = mix(c, vec3(1., .52, .14), smoothstep(1., 2., x));
  c = mix(c, vec3(1., .90, .14), smoothstep(2., 3., x));
  c = mix(c, vec3(.42, .92, .34), smoothstep(3., 4., x));
  c = mix(c, vec3(.09, .84, .48), smoothstep(4., 5., x));
  return mix(c, vec3(.10, 1., .74), smoothstep(5., 6., x));
}
void main() {
  vec2 at = (p - box.xy) / box.zw + .5;

  // O nome vive dentro de um molde que vai do retângulo ao contorno da logo.
  float s = (at.x - mix(text.x, ends.x, warp)) / (mix(text.z, ends.y, warp) - mix(text.x, ends.x, warp));
  vec2 rim = texture(edge, vec2(mix(ends.x, ends.y, clamp(s, 0., 1.)), .5)).xy;
  float top = mix(text.y, rim.x, warp);
  float low = mix(text.w, rim.y, warp);
  float q = (at.y - top) / max(low - top, 1e-4);
  float d = texture(name, (vec2(s, q) + pad) / (1. + 2. * pad)).r + melt * melt * 150.;
  float soft = max(fwidth(d) * .7, .5);
  float shape = smoothstep(-soft, soft, d);
  // As letras se fundem, mas nunca passam do molde.
  float room = min(min(q, 1. - q) * (low - top) * box.w, min(s, 1. - s) * box.z);
  shape *= mix(1., smoothstep(-.6, .6, room), smoothstep(0., .15, melt));

  // A cor sobe da barra em onda.
  float wave = sin(p.x * .045 + time * 3.2) * 5. + sin(p.x * .11 - time * 2.3) * 2.5;
  float lit = smoothstep(-9., 9., p.y - front - wave);
  vec3 hue = ramp(p.x / barW + .5);
  hue = mix(hue, ramp(at.x), warp);
  vec4 word = vec4(mix(vec3(.957, .941, .933), hue, lit), 1.) * shape;

  // Claridade entre a barra e o nome.
  float up = clamp((barY - p.y) / max(barY - front, 1.), 0., 1.);
  float threads = .72 + .28 * sin(p.x * .16 + sin(p.y * .07 + time * 2.) * 1.6);
  float haze = lit * step(p.y, barY) * (1. - up * .55) * threads * mist
    * smoothstep(.56, .34, abs(p.x / barW));
  word += vec4(hue, 1.) * haze * .42 * (1. - word.a);

  vec4 real = texture(mark, at);
  if (any(lessThan(at, vec2(0))) || any(greaterThan(at, vec2(1)))) real = vec4(0);
  o = mix(word, real, reveal);
}`;

/** Distância até a borda das letras: positiva dentro, negativa fora. */
function distances(mask, w, h) {
  const far = 1e9;
  const line = (f, n) => {
    const d = new Float32Array(n), v = new Int32Array(n), z = new Float32Array(n + 1);
    let k = 0; z[0] = -far; z[1] = far;
    for (let q = 1; q < n; q++) {
      let s;
      do { const r = v[k]; s = (f[q] + q * q - f[r] - r * r) / (2 * (q - r)); } while (s <= z[k] && --k > -1);
      v[++k] = q; z[k] = s; z[k + 1] = far;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
    return d;
  };
  const field = (inside) => {
    const g = new Float32Array(w * h);
    for (let i = 0; i < g.length; i++) g[i] = mask[i] === inside ? 0 : far;
    const col = new Float32Array(h);
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) col[y] = g[y * w + x];
      const d = line(col, h);
      for (let y = 0; y < h; y++) g[y * w + x] = d[y];
    }
    for (let y = 0; y < h; y++) g.set(line(g.slice(y * w, y * w + w), w), y * w);
    return g;
  };
  const [out, inn] = [field(1), field(0)];
  return out.map((d, i) => Math.sqrt(inn[i]) - Math.sqrt(d));
}

function writeName() {
  const c = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const style = () => { c.font = '700 150px "Segoe UI Variable Display", "Segoe UI", sans-serif'; c.letterSpacing = '20px'; };
  style();
  const m = c.measureText('MELYX');
  const w = Math.ceil(m.actualBoundingBoxLeft + m.actualBoundingBoxRight);
  const h = Math.ceil(m.actualBoundingBoxAscent + m.actualBoundingBoxDescent);
  const P = 24;
  c.canvas.width = w + 2 * P;
  c.canvas.height = h + 2 * P;
  style();
  c.fillText('MELYX', P + m.actualBoundingBoxLeft, P + m.actualBoundingBoxAscent);
  const [W, H] = [c.canvas.width, c.canvas.height];
  const px = c.getImageData(0, 0, W, H).data;
  const mask = new Uint8Array(W * H).map((_, i) => (px[i * 4 + 3] > 127 ? 1 : 0));
  return { W, H, pad: [P / w, P / h], aspect: h / w, data: distances(mask, W, H) };
}

/** Contorno da logo: onde ela começa e termina em cada coluna. */
function trace(img) {
  const N = 512;
  const c = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  c.canvas.width = N; c.canvas.height = 480;
  c.drawImage(img, 0, 0, N, 480);
  const px = c.getImageData(0, 0, N, 480).data;
  const rim = new Float32Array(N * 2);
  let first = -1, last = -1;
  for (let x = 0; x < N; x++) {
    let a = -1, b = -1;
    for (let y = 0; y < 480; y++) if (px[(y * N + x) * 4 + 3] > 215) { if (a < 0) a = y; b = y + 1; }
    if (a < 0) continue;
    if (first < 0) first = x;
    last = x;
    rim[x * 2] = a / 480; rim[x * 2 + 1] = b / 480;
  }
  for (let x = 0; x < N; x++) {
    const k = x < first ? first : x > last ? last : x;
    if (k !== x) { rim[x * 2] = rim[k * 2]; rim[x * 2 + 1] = rim[k * 2 + 1]; }
  }
  return { N, rim, ends: [first / N, (last + 1) / N] };
}

let mark = null;
function paint({ canvas, img, w, h, dpr }) {
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false });
  if (!gl) throw new Error('sem WebGL');
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  gl.viewport(0, 0, canvas.width, canvas.height);
  const prog = gl.createProgram();
  for (const [kind, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const s = gl.createShader(kind);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const at = (n) => gl.getUniformLocation(prog, n);
  const texture = (unit, n, load, min = gl.LINEAR) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    load();
    if (min !== gl.LINEAR) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(at(n), unit);
  };
  const name = writeName();
  const line = trace(img);
  texture(0, 'name', () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, name.W, name.H, 0, gl.RED, gl.FLOAT, name.data));
  texture(1, 'edge', () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, line.N, 1, 0, gl.RG, gl.FLOAT, line.rim));
  texture(2, 'mark', () => {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
  }, gl.LINEAR_MIPMAP_LINEAR);
  const [hw, hh] = [NAME.w / MARK.w / 2, (NAME.w * name.aspect) / MARK.h / 2];
  gl.uniform4f(at('text'), 0.5 - hw, 0.5 - hh, 0.5 + hw, 0.5 + hh);
  gl.uniform2f(at('ends'), ...line.ends);
  gl.uniform2f(at('pad'), ...name.pad);
  gl.uniform2f(at('view'), w, h);
  gl.uniform1f(at('barY'), BAR.y);
  gl.uniform1f(at('barW'), BAR.w);
  const u = Object.fromEntries(['area', 'box', 'warp', 'melt', 'reveal', 'front', 'mist', 'time'].map((n) => [n, at(n)]));
  mark = {
    draw(s) {
      const b = { x: 0, y: NAME.y, w: MARK.w, h: MARK.h, warp: 0, melt: 0, reveal: 0, front: 999, mist: 0, time: 0, ...s };
      gl.clear(gl.COLOR_BUFFER_BIT);
      const [l, t, r, d] = [b.x - b.w / 2, b.y - b.h / 2, b.x + b.w / 2, b.y + b.h / 2];
      gl.uniform4f(u.area, l, t, r, b.mist ? Math.max(d, BAR.y) : d);
      gl.uniform4f(u.box, b.x, b.y, b.w, b.h);
      for (const n of ['warp', 'melt', 'reveal', 'front', 'mist', 'time']) gl.uniform1f(u[n], b[n]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
  };
  mark.draw({});
}

const clamp = (t) => Math.min(1, Math.max(0, t));
const ease = (t) => { t = clamp(t); return t * t * t * (t * (6 * t - 15) + 10); };
const lerp = (a, b, t) => a + (b - a) * t;
/** Chama `each` a cada quadro, com o tempo de 0 a 1. */
const run = (ms, each) => new Promise((ok) => {
  const t0 = performance.now();
  (function frame() {
    const t = Math.min(1, (performance.now() - t0) / ms);
    each(t, performance.now() / 1000);
    t < 1 ? requestAnimationFrame(frame) : ok();
  })();
});

const scenes = {
  // 1. A cor sai da barra e entra nas letras.
  color: (t, time) => ({
    front: lerp(BAR.y + 12, NAME.y - 36, ease(t)), mist: Math.sin(Math.PI * clamp(t / 0.95)) ** 0.8, time,
  }),
  // 2 e 3. O nome desce e toma a forma da logo.
  morph: (t, time) => ({
    front: -999, time, y: lerp(NAME.y, 0, ease(t / 0.8)),
    warp: ease(t / 0.68), melt: ease((t - 0.22) / 0.62), reveal: ease((t - 0.5) / 0.5),
  }),
  // 4. A logo vai para o lugar dela.
  fly: (t, _, to) => {
    const e = ease(t);
    return { x: to.x * e, y: to.y * e, w: lerp(MARK.w, to.w, e), h: lerp(MARK.h, to.h, e), warp: 1, melt: 1, reveal: 1 };
  },
};

onmessage = async ({ data: m }) => {
  if (m.canvas) {
    try { paint(m); postMessage('ready'); } catch (e) { postMessage(String(e)); }
  } else {
    await run(m.ms, (t, time) => mark.draw(scenes[m.scene](t, time, m.to)));
    postMessage('done');
  }
};