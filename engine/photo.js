// Photo Look (1.13.0): turns any scene into a close-up photograph. The shader side is HAS_PHOTO in glsl.js; this file
// picks the picture: a spot to move in on, the light, the focus, and a backdrop that suits the colours.
import { makeDE, march } from './de.js';
import { cameraBasis, pixelRay, lightWorldPos } from './camera.js';
import { gradientSpec, buildGradientLUT } from './gradients.js';
import { effectiveIterations } from './params.js';

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const len = a => Math.hypot(...a), clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// What Photo changes besides the camera; turning it off puts these back.
export const PHOTO_KEYS = ['renderMode', 'photo', 'phTop', 'phBot', 'phFlesh', 'bgColor', 'dofStrength', 'focalDist', 'fog', 'vignette', 'brightness', 'tonemap',
  'ptBounces', 'ptRough', 'ptMetal', 'ptSun', 'ptLightSize', 'ptSky', 'ptSkyColor', 'ptEmit', 'ptClamp', 'lightX', 'lightY', 'lightZ', 'lightRelative', 'lightColor',
  'light2On', 'light3On', 'matOn', 'texMode', 'creaseAmt', 'groundType', 'deepZoom', 'envMode', 'envFog', 'debugView', 'detail', 'iterations'];

function hsl(r, g, b) {
  const M = Math.max(r, g, b), m = Math.min(r, g, b), d = M - m, l = (M + m) / 2;
  const h = !d ? 0 : M === r ? ((g - b) / d + 6) % 6 : M === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, d ? d / (1 - Math.abs(2 * l - 1)) : 0, l];
}
function hex(h, s, l) {
  const f = n => { const k = (n + ((h % 1) + 1) % 1 * 12) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
  return '#' + f(0) + f(8) + f(4);
}
// Backdrop from the gradient: its main hue, turned toward the opposite side so the subject stands off it.
export function backdropFor(v) {
  const lut = buildGradientLUT(gradientSpec(v)); let x = 0, y = 0, w = 0, n = 0;
  for (let i = 0; i < lut.length; i += 4) {
    const [h, s, l] = hsl(lut[i] / 255, lut[i + 1] / 255, lut[i + 2] / 255), k = s * (1 - Math.abs(2 * l - 1));
    x += Math.cos(h * 6.2832) * k; y += Math.sin(h * 6.2832) * k; w += k; n++;
  }
  const grey = w / n < 0.08, main = grey ? 0.08 : Math.atan2(y, x) / 6.2832, back = main + 0.42;
  return { phTop: hex(back, grey ? 0.2 : 0.3, 0.42), phBot: hex(back + 0.04, 0.35, 0.08), bgColor: hex(back, 0.3, 0.22), phFlesh: hex(main + (grey ? 0 : 0.02), 0.95, 0.72) };
}

const cheapOf = v => ({ ...v, maxSteps: Math.min(v.maxSteps, 600), detail: Math.min(v.detail, 0.3) });

// Distance to what the middle of the picture shows (or, through a gap there, what is just beside it), or -1.
export function focusDistance(v, aspect = 1.6) {
  const cam = cameraBasis(v), map = makeDE(v), c = cheapOf(v), ts = [];
  for (const [x, y] of [[0, 0], [-0.05, 0.03], [0.05, 0.03], [0, -0.06], [0, 0.07]]) {
    const t = march(map, cam.eye, pixelRay(cam, v.lens, (0.5 + x) * 9 * aspect, (0.5 + y) * 9, 9 * aspect, 9), c); if (t > 0 && !x && !y) return t; if (t > 0) ts.push(t);
  }
  ts.sort((a, b) => a - b); return ts.length ? ts[Math.min(1, ts.length - 1)] : -1;
}

// Light meter: how much to change the exposure by, from the picture so far (RGBA bytes, tone-mapped). Aims the bright
// part of the picture (its 85th percentile) at a light tone that still has room above it.
export function meter(px, target = 0.76) {
  const h = new Uint32Array(256); let n = 0;
  for (let i = 0; i < px.length; i += 4 * 37) { h[Math.round(0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2])]++; n++; }
  let k = 255; for (let s = 0; k > 0 && (s += h[k]) < n * 0.15;) k--;
  const film = x => (x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14)) ** (1 / 2.2), inv = y => { let a = 0, b = 20; for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (film(m) < y) a = m; else b = m; } return a; };
  return clamp((inv(target) / Math.max(1e-3, inv(Math.min(k / 255, 0.97)))) ** 0.85, 0.35, 3);
}

// Move in on a part of the surface: points in view are tried at a few distances, within a time budget.
export function closeUp(v, aspect = 1.6, ms = 500) {
  const t0 = performance.now(), cam = cameraBasis(v), map = makeDE(v), c = cheapOf(v), pts = [];
  for (let j = 0; j < 7; j++) for (let i = 0; i < 9; i++) {
    const x = (i + 0.5) / 9 - 0.5, y = (j + 0.5) / 7 - 0.5, rd = pixelRay(cam, v.lens, (x + 0.5) * 9 * aspect, (y + 0.5) * 9, 9 * aspect, 9), t = march(map, cam.eye, rd, c);
    if (t > 0) pts.push({ p: add(cam.eye, rd, t), k: t * (1 + 0.5 * (x * x + y * y)) });
  }
  if (!pts.length) return null;
  pts.sort((a, b) => a.k - b.k);
  const back = cam.forward.map(x => -x), D = pts[0].k, room = map(cam.eye).d; let best = null;
  for (let q = 0; q < pts.length && performance.now() - t0 < ms; q = q < 6 ? q + 1 : q + 3) for (const f of [0.42, 0.3]) {
    const dist = D * f, eye = add(pts[q].p, back, dist); if (map(eye).d < Math.min(dist * 0.15, room * 0.4)) continue;   // some formulas report short distances everywhere: compare with here
    let hit = 0, near = 0, mid = 0, zs = [];
    for (let j = 0; j < 5; j++) for (let i = 0; i < 7; i++) {
      const t = march(map, eye, pixelRay(cam, v.lens, (i + 0.5) / 7 * 9 * aspect, (j + 0.5) / 5 * 9, 9 * aspect, 9), c);
      if (t > 0) { hit++; zs.push(t); if (t < dist * 0.45) near++; if (Math.abs(i - 3) < 2 && Math.abs(j - 2) < 2) mid++; }
    }
    const h = hit / 35, m = zs.reduce((a, b) => a + b, 0) / (zs.length || 1), depth = Math.min(1, Math.sqrt(zs.reduce((a, b) => a + (b - m) ** 2, 0) / (zs.length || 1)) / dist);
    const score = 1 - 1.3 * Math.abs(h - 0.68) - near / 12 + mid / 25 + 0.5 * depth - q * 0.006;
    if (!best || score > best.score) best = { score, dist, p: pts[q].p };
  }
  return best && { targetX: best.p[0], targetY: best.p[1], targetZ: best.p[2], dist: best.dist };
}

// A light that reaches what is in view: from the side and a little behind if it can, for shape and light through edges.
export function lightFor(v, aspect = 1.6) {
  const cam = cameraBasis(v), map = makeDE(v), c = cheapOf(v), seen = [], R = 12;
  for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
    const rd = pixelRay(cam, v.lens, (i + 1) / 5 * 9 * aspect, (j + 1) / 4 * 9, 9 * aspect, 9), t = march(map, cam.eye, rd, c); if (t > 0) seen.push(add(cam.eye, rd, t * 0.985));
  }
  let best = null;
  for (const [x, y, z, w] of [[-0.8, 0.75, -0.35, 1], [0.8, 0.75, -0.35, 1], [-0.85, 0.6, 0.3, 0.9], [0.85, 0.6, 0.3, 0.9], [-0.3, 1, 0.2, 0.8], [0.5, 0.5, 0.8, 0.62], [-0.5, 0.5, 0.8, 0.62]]) {
    const k = R / Math.hypot(x, y, z), L = lightWorldPos({ lightX: x * k, lightY: y * k, lightZ: z * k, lightRelative: true }, cam); let lit = 0;
    for (const p of seen) { const d = L.map((a, i) => a - p[i]), n = len(d); if (march(map, p, d.map(a => a / n), { ...c, maxDist: n }) < 0) lit++; }
    const score = Math.min(0.7, lit / (seen.length || 1)) * w; if (!best || score > best.score + 1e-6) best = { score, x: x * k, y: y * k, z: z * k };
  }
  return { lightX: best.x, lightY: best.y, lightZ: best.z, lightRelative: true, ptLightSize: R * 0.14 };
}

// Everything Photo sets for this scene. close: also move in.
export function photoValues(v, { close = true, aspect = 1.6 } = {}) {
  const look = {
    renderMode: 1, photo: true, tonemap: 1, fog: 0, vignette: 0.55, brightness: 1, dofStrength: 0.7, lightColor: '#fff1de',
    ptBounces: 4, ptRough: 0.5, ptMetal: 0, ptSun: 2.7, ptSky: 0.6, ptSkyColor: '#b9c6d8', ptEmit: 0, ptClamp: 8,
    light2On: false, light3On: false, matOn: false, texMode: 0, creaseAmt: 0, groundType: 0, deepZoom: false, envMode: 0, envFog: false, debugView: 0, ...backdropFor(v),
  };
  const cam = close ? closeUp(v, aspect) || {} : {}, w = { ...v, ...look, ...cam }, f0 = focusDistance(w, aspect), f = f0 > 1e-4 * w.dist ? f0 : -1;
  // Very close views need a finer hit distance, and Deep Zoom's extra iterations (its own shader isn't used here).
  const fine = f > 0 && f < 0.5 ? { detail: Math.max(v.detail, 0.5 / f) } : {}, deep = v.deepZoom ? { iterations: effectiveIterations(v) } : {};
  return { ...look, ...cam, ...lightFor(w, aspect), ...fine, ...deep, focalDist: f > 0 ? f : w.dist };
}
