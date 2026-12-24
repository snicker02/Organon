// Lights in the view (1.12.0): a handle on each light that you drag with the mouse or a finger, and a small bar to add
// Light 2 and 3, colour them, and put a light where you click. On while `showLights` is on (the Lights button).
//   drag        the light follows the surface under the pointer, `lightPlace` of the way back toward the camera
//   Shift+drag  it keeps its distance from the camera
//   wheel       nearer or further
import { cameraBasis, pixelRay, lightWorldPos, extraLightPos } from '../engine/camera.js';
import { probePixel } from '../engine/de.js';

const KEYS = [null, ['lightX', 'lightY', 'lightZ', 'lightRelative', null, 'lightColor'], ['light2X', 'light2Y', 'light2Z', 'light2Relative', 'light2On', 'light2Color'], ['light3X', 'light3Y', 'light3Z', 'light3Relative', 'light3On', 'light3Color']];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], sub = (a, b) => a.map((x, i) => x - b[i]);
const EDGE = 18;

export function setupLights({ state, stage, canvas, el, toast, pushHistory }) {
  let armed = 0, drag = null, moveRaf = 0, lastMove = null, sig = '';
  const onNow = n => n === 1 || !!state.get(KEYS[n][4]);
  const worldPos = (n, v, cam) => (n === 1 ? lightWorldPos(v, cam) : extraLightPos(v, cam, n));

  // Store a world position: as it is, or as an offset from the camera for a light that follows it.
  const setWorld = (n, P, cam, more = {}) => {
    const [x, y, z, rel] = KEYS[n];
    if (state.get(rel)) { const q = sub(P, cam.eye); P = [dot(q, cam.right), dot(q, cam.up), -dot(q, cam.forward)]; }
    state.setMany({ [x]: P[0], [y]: P[1], [z]: P[2], ...more });
  };
  // How far along the ray a light over this pixel belongs, or -1 over empty space.
  const depthAt = (v, px, py) => {
    const t = probePixel({ ...v, maxSteps: Math.min(v.maxSteps, 500) }, px, py, canvas.clientWidth, canvas.clientHeight);
    return t > 0 ? t / (1 + (v.lightPlace ?? 0.3)) : -1;
  };
  const along = (v, cam, px, py, t) => { const d = pixelRay(cam, v.lens, px, canvas.clientHeight - py, canvas.clientWidth, canvas.clientHeight); return cam.eye.map((c, i) => c + d[i] * t); };

  function place(n, px, py) {
    const v = state.values, cam = cameraBasis(v), [, , , , kOn] = KEYS[n];
    let t = depthAt(v, px, py); const hit = t > 0; if (!hit) t = v.dist / (1 + (v.lightPlace ?? 0.3));
    pushHistory();
    setWorld(n, along(v, cam, px, py, t), cam, kOn ? { [kOn]: true } : {});
    if (!state.get('showLights')) state.set('showLights', true);
    toast(hit ? `Light ${n} placed` : `Light ${n} placed in empty space`);
  }

  // ── Handles ───────────────────────────────────────────────────────────────
  const layer = el('div', 'lt-layer'); stage.append(layer);
  const handles = [1, 2, 3].map(n => {
    const h = el('button', 'lt-h', String(n)); h.type = 'button'; h.setAttribute('aria-label', `Light ${n}`); layer.append(h);
    const at = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left - drag.dx, e.clientY - r.top - drag.dy]; };
    const step = () => {
      moveRaf = 0; if (!drag || !lastMove) return;
      const v = state.values, cam = cameraBasis(v), [px, py] = lastMove;
      const want = drag.free ? -1 : depthAt(v, px, py);
      if (want > 0) drag.t += (want - drag.t) * 0.45;   // eased: fractal surfaces jump in depth from pixel to pixel
      setWorld(n, along(v, cam, px, py, drag.t), cam);
    };
    h.addEventListener('pointerdown', e => {
      if (e.button) return;
      e.preventDefault(); e.stopPropagation(); h.setPointerCapture(e.pointerId); arm(0); pushHistory();
      const v = state.values, cam = cameraBasis(v), off = h.classList.contains('off'), r = h.getBoundingClientRect();
      drag = { n, t: off ? v.dist : Math.hypot(...sub(worldPos(n, v, cam), cam.eye)), dx: e.clientX - r.left - r.width / 2, dy: e.clientY - r.top - r.height / 2, free: e.shiftKey };
      lastMove = null; h.classList.add('on');
    });
    h.addEventListener('pointermove', e => { if (!drag || drag.n !== n) return; drag.free = e.shiftKey; lastMove = at(e); if (!moveRaf) moveRaf = requestAnimationFrame(step); });
    const end = () => { if (drag && drag.n === n) { step(); drag = null; h.classList.remove('on'); } };
    h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
    let wheelT = 0;
    h.addEventListener('wheel', e => {
      e.preventDefault(); e.stopPropagation();
      if (performance.now() - wheelT > 600) pushHistory(); wheelT = performance.now();
      const v = state.values, cam = cameraBasis(v), P = worldPos(n, v, cam), k = Math.exp(-Math.sign(e.deltaY) * 0.08);
      if (drag) drag.t *= k; setWorld(n, cam.eye.map((c, i) => c + (P[i] - c) * k), cam);
    }, { passive: false });
    h.addEventListener('keydown', e => {
      const m = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key]; if (!m) return;
      e.preventDefault(); e.stopPropagation(); if (!e.repeat) pushHistory();
      const v = state.values, cam = cameraBasis(v), P = worldPos(n, v, cam), s = Math.hypot(...sub(P, cam.eye)) * 0.02;
      setWorld(n, P.map((c, i) => c + (cam.right[i] * m[0] + cam.up[i] * m[1]) * s), cam);
    });
    return h;
  });

  // ── Bar: one chip per light ───────────────────────────────────────────────
  const bar = el('div', 'lt-bar'), hint = el('span', 'lt-hint');
  const chips = [1, 2, 3].map(n => {
    const c = el('div', 'lt-chip'), b = el('button', 'lt-put'), col = el('input', 'lt-col'), x = el('button', 'lt-x', '✕');
    b.type = x.type = 'button'; col.type = 'color'; col.title = `Colour of light ${n}`; col.setAttribute('aria-label', col.title);
    x.title = `Turn light ${n} off`; x.setAttribute('aria-label', x.title);
    b.addEventListener('click', () => arm(armed === n ? 0 : n));
    col.addEventListener('pointerdown', () => pushHistory()); col.addEventListener('input', () => state.set(KEYS[n][5], col.value));
    x.addEventListener('click', () => { pushHistory(); state.set(KEYS[n][4], false); if (armed === n) arm(0); });
    c.append(col, b, x); bar.append(c); return { c, b, col, x };
  });
  bar.append(hint); stage.append(bar);
  const touch = matchMedia('(pointer: coarse)').matches;
  function arm(n) { armed = n; canvas.style.cursor = n ? 'crosshair' : ''; sig = ''; }

  // ── The Lights button ─────────────────────────────────────────────────────
  const button = el('button', 'pill lt-btn', 'Lights'); button.type = 'button'; button.title = 'Show the lights in the view, and move them with the mouse';
  button.addEventListener('click', () => state.set('showLights', !state.get('showLights')));
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && armed) arm(0); });

  function update() {
    const v = state.values, on = !!v.showLights, w = canvas.clientWidth, h = canvas.clientHeight, r = canvas.getBoundingClientRect(), o = stage.getBoundingClientRect();
    const s = [state.version, on, v.light2On, v.light3On, w, h, r.left - o.left, r.top - o.top, armed].join(); if (s === sig) return; sig = s;
    layer.hidden = bar.hidden = !on; button.classList.toggle('on', on); button.setAttribute('aria-pressed', on);
    if (!on) { if (armed) arm(0); return; }
    chips.forEach(({ c, b, col, x }, i) => {
      const n = i + 1, lit = onNow(n); c.classList.toggle('lit', lit); c.classList.toggle('armed', armed === n);
      b.innerHTML = `${lit ? '' : '+ '}<span>Light </span>${n}`; b.title = lit ? `Then click the picture to put light ${n} there` : `Add light ${n}: then click the picture where you want it`; b.setAttribute('aria-pressed', armed === n);
      col.hidden = !lit; x.hidden = n === 1 || !lit; if (document.activeElement !== col) col.value = v[KEYS[n][5]] || '#ffffff';
    });
    hint.classList.toggle('armed', armed > 0);
    hint.textContent = armed ? `${touch ? 'Tap' : 'Click'} the picture to put light ${armed} there` : touch ? 'Drag a light to move it' : 'Drag a light · Shift keeps its depth · wheel: nearer or further';
    const top = bar.offsetTop + bar.offsetHeight + EDGE + 4 - (r.top - o.top);   // clear of the bar
    const cam = cameraBasis(v), m = Math.min(w, h), ox = r.left - o.left, oy = r.top - o.top;
    handles.forEach((d, i) => {
      const n = i + 1; d.hidden = !onNow(n); if (d.hidden) return;
      const q = sub(worldPos(n, v, cam), cam.eye), z = dot(q, cam.forward), a = dot(q, cam.right), b = dot(q, cam.up);
      let x, y, off = z <= 1e-9;
      if (!off) { x = w / 2 + a / z * v.lens * m; y = h / 2 - b / z * v.lens * m; off = x < 0 || y < 0 || x > w || y > h; }
      if (off) {   // out of view: wait at the edge, on the side where the light is
        const dx = z > 1e-9 ? x - w / 2 : a, dy = z > 1e-9 ? y - h / 2 : -b, k = Math.min((w / 2 - EDGE) / Math.max(Math.abs(dx), 1e-9), (h / 2 - EDGE) / Math.max(Math.abs(dy), 1e-9));
        x = w / 2 + dx * k; y = Math.max(h / 2 + dy * k, top);
      }
      d.classList.toggle('off', off); d.style.setProperty('--c', v[KEYS[n][5]] || '#fff');
      d.title = off ? `Light ${n} is out of view: drag it in` : `Light ${n}: drag to move it`;
      d.style.transform = `translate(${(ox + x).toFixed(1)}px, ${(oy + y).toFixed(1)}px) translate(-50%, -50%)`;
    });
  }
  // A click on the picture while a chip is armed. Returns true if it was used.
  const click = (px, py) => { if (!armed) return false; const n = armed; arm(0); place(n, px, py); return true; };
  return { update, place, click, button, isArmed: () => armed > 0 };
}
