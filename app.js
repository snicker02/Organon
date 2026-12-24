// Organon app shell — bootstrap and wiring for every formula app.
//
// Loaded by the app's main.js after installFormula(); everything specific to
// the formula comes from F (engine/formula.js): presets, the formula panel's
// extras (F.setupUI), the importer, names and storage keys (brand()).

import { State } from './engine/state.js';
import { Renderer, sceneUniforms } from './engine/renderer.js';
import { Sequencer, MODE } from './engine/sequencer.js';
import { cameraBasis, pixelRay } from './engine/camera.js';
import { probePixel, pickPixel, makeDE, marchInfo, suggestVolumeShell } from './engine/de.js';
import { ENV_PRESETS, proceduralEnv, imageEnv, looksLikePanorama } from './engine/environment.js';
import { renderImage, canvasToPngBlob, downloadBlob, stamp, Cancelled } from './engine/export.js';
import { ZipWriter } from './engine/zip.js';
import { gradientSpec, drawGradientPreview, GRADIENTS, IRIS_GRADIENT, encodeIrisLut } from './engine/gradients.js';
const GRADIENT_COUNT = GRADIENTS.length;
import { VideoWriter, pickEncoder, canEncodeVideo, videoBitrate } from './engine/video.js';
import { defaults as paramDefaults, PARAMS, effectiveIterations } from './engine/params.js';
const PARAM_DEF = paramDefaults();
import { rebirth, encodeDiscovery, decodeDiscovery, makeProject, parseProject } from './engine/presets.js';
import { F, brand } from './engine/formula.js';
import { wrapPi, clamp } from './engine/vec.js';
import { photoValues, focusDistance, meter, PHOTO_KEYS } from './engine/photo.js';
import { Panel } from './ui/panel.js';
import { MutationGrid, breed } from './ui/mutation.js';
import { initMobileTabs } from './ui/mobiletabs.js';
import { initKit } from './ui/kitglue.js';
import { setupLights } from './ui/lights.js';
import { PresetGallery, buildBar } from './ui/simple.js';
import { proceduralTexture, imageTexture, TEX_KEYS } from './engine/textures.js';

export const ENGINE_VERSION = '1.14.0';
export const VERSION = F.version;
const BRAND = brand();
const FILE = BRAND.filePrefix;
const BIOMES = F.presets;

const $ = id => document.getElementById(id);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };

const canvas = $('view');
const state = new State();
const seq = new Sequencer();
let renderer;

function fatal(msg) {
  const d = el('div', 'fatal', msg);
  document.body.append(d);
}

// The canvas fills the centre cell between the docks; size from layout, not window.
const stageSize = () => [Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight)];

try {
  [canvas.width, canvas.height] = stageSize();
  renderer = new Renderer(canvas);
} catch (e) {
  console.error(e);
  fatal(`${F.name} could not start WebGL.\n\n` + e.message);
  throw e;
}

$('ver').textContent = 'v' + VERSION;
$('ver').title = `${F.name} ${VERSION} · Organon engine ${ENGINE_VERSION}`;
const panel = new Panel({ left: $('groupsLeft'), right: $('groupsRight') }, state);

// ── Toast / progress ─────────────────────────────────────────────────────────
let toastTimer = 0;
function toast(msg, ms = 2000) {
  const t = $('toast');
  t.textContent = msg;
  t.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.style.opacity = '0'), ms);
}

let busy = false, cancelRequested = false;
function showProgress(label) {
  cancelRequested = false;
  $('progressLabel').textContent = label;
  $('progressFill').style.width = '0%';
  $('progress').classList.remove('hidden');
}
const setProgress = f => ($('progressFill').style.width = (f * 100).toFixed(1) + '%');
const hideProgress = () => $('progress').classList.add('hidden');
$('progressCancel').addEventListener('click', () => { cancelRequested = true; });

// ── Undo / redo ──────────────────────────────────────────────────────────────
const undoStack = [], redoStack = [];
let undoBtn, redoBtn;
// Where this fractal's view started: the camera of the last preset, new fractal, import or file. "Reset view"
// goes back to it. Each undo step remembers its own.
const VIEW_KEYS = ['rotX', 'rotY', 'rollX', 'rollY', 'rollZ', 'dist', 'lens', 'targetX', 'targetY', 'targetZ'];
let viewHome = null;
const homeOf = new WeakMap();
const setHome = () => { viewHome = Object.fromEntries(VIEW_KEYS.map(k => [k, state.values[k]])); syncViewBtn(); };
const snapshot = () => { const s = state.snapshot(); homeOf.set(s, viewHome); return s; };
let simpleBar = null;
function syncViewBtn() {
  if (!simpleBar || !viewHome) return;
  const moved = VIEW_KEYS.some(k => Math.abs(state.values[k] - viewHome[k]) > 1e-9 + 1e-4 * Math.abs(viewHome[k]));
  if (simpleBar.btn.view.hidden === moved) simpleBar.btn.view.hidden = !moved;
}
function restore(s) { state.setMany(s, 'history'); if (homeOf.get(s)) viewHome = homeOf.get(s); syncViewBtn(); }
function pushHistory() {
  undoStack.push(snapshot());
  if (undoStack.length > 80) undoStack.shift();
  redoStack.length = 0;
  syncUndoButtons();
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  restore(undoStack.pop());
  syncUndoButtons();
  toast('Undo');
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  restore(redoStack.pop());
  syncUndoButtons();
  toast('Redo');
}
function syncUndoButtons() {
  if (undoBtn) undoBtn.disabled = !undoStack.length;
  if (redoBtn) redoBtn.disabled = !redoStack.length;
  if (window.__kit) window.__kit.syncHistory();
}

// ── Sequencer UI ─────────────────────────────────────────────────────────────
const seqGroup = panel.group('seq');
const seqTop = el('div', 'grid');
seqTop.style.gap = '10px';
const addKeyBtn = el('button', 'action-btn sm', 'Add Keyframe');
const clearKeyBtn = el('button', 'action-btn sm danger', 'Clear All');
const keyRow = el('div', 'grid grid-2');
keyRow.append(addKeyBtn, clearKeyBtn);
const playBtn = el('button', 'action-btn primary', 'Play Sequence');
const timeline = el('div', 'seq-bar');
const seqProg = el('div', 'seq-progress', '<div></div>');
const seqHint = el('div', 'seq-hint', 'click = load · shift-click = delete · alt-click = overwrite with current');
const seqInfo = el('div', 'seq-info');
seqTop.append(keyRow, playBtn, timeline, seqProg, seqHint, seqInfo);
seqGroup.prepend(seqTop);

// Video & frames export: settings are params (panel builds them); this adds the
// buttons and a live summary of what Record will produce.
const videoGroup = panel.group('video');
const recBlock = el('div', 'grid');
recBlock.style.gap = '8px';
const recInfo = el('div', 'seq-info');
const recBtn2 = el('button', 'action-btn primary', '● Record Video');
const framesBtn = el('button', 'action-btn sm', 'Render PNG Frames (.zip)');
const recNote = el('div', 'seq-hint', '');
recNote.style.marginTop = '0';
recBlock.append(recBtn2, recInfo, framesBtn, recNote);
videoGroup.prepend(recBlock);

let currentDot = -1;
function rebuildTimeline() {
  timeline.innerHTML = '';
  if (!seq.length) timeline.append(el('span', 'seq-empty', 'No keyframes yet'));
  seq.keys.forEach((_, i) => {
    const d = el('div', 'seq-dot', String(i + 1));
    d.title = `Key ${i + 1}`;
    d.addEventListener('click', e => {
      if (e.shiftKey) { seq.remove(i); rebuildTimeline(); toast(`Key ${i + 1} deleted`); return; }
      if (e.altKey) { seq.replace(i, state.sceneSnapshot()); toast(`Key ${i + 1} overwritten`); return; }
      seq.stop();
      pushHistory();
      state.setMany(seq.keys[i], 'key');
      currentDot = i;
      syncSeqUI();
    });
    timeline.append(d);
  });
  syncSeqUI();
}
function syncSeqUI() {
  const v = state.values;
  const dur = seq.duration(v.seqDuration, v.seqMode);
  seqInfo.textContent = `${seq.length} key${seq.length === 1 ? '' : 's'} · ${dur.toFixed(1)} s total`;
  playBtn.textContent = seq.playing ? '■ Stop' : '▶ Play Sequence';
  seqProg.firstChild.style.width = (seq.playing ? seq.progress(v.seqDuration, v.seqMode) * 100 : 0) + '%';
  if (seq.playing) currentDot = Math.round(seq.position(seq.time, v.seqDuration, v.seqMode)) % Math.max(1, seq.length);
  [...timeline.children].forEach((d, i) => d.classList.toggle('current', i === currentDot));
  if (!seq.playing) syncRecInfo();
}
function addKeyframe() {
  seq.add(state.sceneSnapshot());
  currentDot = seq.length - 1;
  rebuildTimeline();
  toast(`Keyframe ${seq.length} added`);
}
function togglePlay() {
  if (recorder && recSeq) { stopRecording(); return; } // stopping playback ends a sequence recording
  if (seq.playing) { seq.stop(); syncSeqUI(); return; }
  if (!seq.play()) toast('Add 2+ keyframes');
  syncSeqUI();
}
addKeyBtn.addEventListener('click', addKeyframe);
clearKeyBtn.addEventListener('click', () => { seq.clear(); currentDot = -1; rebuildTimeline(); toast('Cleared'); });
playBtn.addEventListener('click', togglePlay);
state.onChange(id => {
  if (id === 'seqDuration' || id === 'seqMode') syncSeqUI();
  if (id == null || /^(rec|seq)/.test(id)) syncRecInfo();
});
rebuildTimeline();

// ── Photo Look (1.13.0) ──────────────────────────────────────────────────────
// One press: path traced, moved in close, lit from the side, focused, with a soft backdrop (engine/photo.js). It
// stays on when you pick another preset or a new fractal; a second press puts the earlier view and look back.
const photoOn = () => !!state.values.photo && state.values.renderMode === 1;
const photoAspect = () => { const [w, h] = stageSize(); return Math.max(0.45, Math.min(2.4, w / h)); };
let beforePhoto = null, focusPoint = null, metering = false;
function enterPhoto(remember = true) {
  if (remember) beforePhoto = Object.fromEntries([...PHOTO_KEYS, ...VIEW_KEYS].map(k => [k, state.values[k]]));
  focusPoint = null; metering = true;
  state.setMany(photoValues(state.values, { aspect: photoAspect() }));
}
function leavePhoto() {
  state.setMany(beforePhoto || { ...Object.fromEntries(PHOTO_KEYS.map(k => [k, PARAM_DEF[k]])), dist: PARAM_DEF.dist, targetX: 0, targetY: 0, targetZ: 0 });
  beforePhoto = null; focusPoint = null;
}
function togglePhoto() {
  if (seq.playing) seq.stop();
  pushHistory();
  if (photoOn()) { leavePhoto(); toast('Photo off'); } else { enterPhoto(); toast(`Photo: it clears up while you hold still. ${matchMedia('(pointer: coarse)').matches ? 'Double-tap' : 'Double-click'} to focus`, 3500); }
  setHome();
}
// A new scene arrived while Photo was on: photograph that one.
function rephoto(was) { if (was && !photoOn()) enterPhoto(); else if (!was && photoOn()) beforePhoto = null; }
const syncPhotoBtn = () => { const b = simpleBar && simpleBar.btn.photo; if (b) { b.setAttribute('aria-pressed', String(photoOn())); b.classList.toggle('on', photoOn()); } };
// The focus follows the subject: the point you double-clicked, or what the middle of the view shows.
let focusSig = -1;
function followFocus() {
  if (!photoOn() || !state.values.phAuto || seq.playing || recorder || focusSig === state.version) return;
  const v = state.values, eye = cameraBasis(v).eye;
  const t = focusPoint ? Math.hypot(...focusPoint.map((x, i) => x - eye[i])) : focusDistance(v, photoAspect());
  if (t > 0 && Math.abs(t - v.focalDist) > 0.004 * t) state.set('focalDist', t, 'auto');
  focusSig = state.version;
}
// The exposure is measured once per new photo, from its first few samples.
function meterPhoto() {
  if (!metering || !photoOn() || recorder || renderer.live.samples < 6) return;
  metering = false;
  const gl = renderer.gl, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const k = meter(px); if (Math.abs(k - 1) > 0.08) state.set('brightness', state.values.brightness * k, 'auto');
}
const photoSamples = (v, n) => v.photo && v.renderMode === 1 ? Math.max(n, 128) : n;   // lens blur and soft light need more

// ── View / style extras ──────────────────────────────────────────────────────
const resetViewBtn = el('button', 'action-btn', 'Reset View');
resetViewBtn.addEventListener('click', () => {
  pushHistory();
  state.setMany(Object.fromEntries(['rotX', 'rotY', 'rollX', 'rollY', 'rollZ', 'dist', 'lens', 'targetX', 'targetY', 'targetZ'].map(k => [k, PARAM_DEF[k]])));
});
panel.group('view').append(resetViewBtn);

// Reset to defaults whenever a preset or import is applied (unless it sets
// them): colouring, materials and textures, plus whatever the formula lists.
const PRESET_RESET_BASE = /^(colorSource|foldColW|colorIters|expSmoothScale|gradRepeat|gradWrap|gradReverse|gradHue|gradSat|gradStops|gradIris\w*|mat\w+|crease\w+|tex\w+)$/;
const PRESET_RESET = Object.fromEntries(PARAMS
  .filter(p => PRESET_RESET_BASE.test(p.id) || (F.presetReset && F.presetReset.test(p.id)))
  .map(p => [p.id, p.def]));
// Presets dropdown, grouped by engine. Picking one applies it (undoable); the
// list then shows its name until you pick another.
const presetSel = el('select', 'preset-select');
presetSel.id = 'presetSelect';
presetSel.title = 'Preset list';
presetSel.append(Object.assign(el('option', '', `Choose a preset (${Object.keys(BIOMES).length})…`), { value: '', disabled: true, selected: true }));
// formula.presetGroups: [[label, key => bool], …], in menu order.
const presetGroups = F.presetGroups || [['Presets', () => true]];
for (const [label, test] of presetGroups) {
  const og = el('optgroup');
  og.label = label;
  for (const key in BIOMES) if (test(key)) og.append(Object.assign(el('option', '', BIOMES[key].label), { value: key }));
  if (og.children.length) presetSel.append(og);
}
// fresh: start from the defaults, so the scene matches its picture whatever was loaded before (older presets
// only name the values they change, and would keep the last camera). Quality, video and sequencer settings stay.
const FRESH = Object.fromEntries(PARAMS.filter(p => !['quality', 'video', 'seq'].includes(p.group)).map(p => [p.id, p.def]));
function applyPreset(key, fresh = false) {
  const b = BIOMES[key];
  if (!b) return;
  presetSel.value = key;
  const wasPhoto = state.values.photo && state.values.renderMode === 1;
  pushHistory();
  if (wasPhoto) leavePhoto();   // a preset that only names what it changes starts from the normal look, not from Photo's
  // Colouring controls added after a preset was written would otherwise keep
  // whatever the previous scene had (e.g. fold-count stripes leaking into a
  // trap-coloured preset), so reset them to defaults unless the preset sets them.
  // The ground is staging and is left as you set it.
  state.setMany({ ...(fresh ? FRESH : {}), ...PRESET_RESET, ...b.v });
  if (b.env) applyEnv(proceduralEnv(b.env), b.v.envMode || 2); // the sky the scene was made with
  rephoto(wasPhoto);
  setHome();
  toast(`Preset: ${b.label}`);
}
presetSel.addEventListener('change', () => applyPreset(presetSel.value));
// The same presets as pictures.
const gallery = new PresetGallery({
  stage: $('stage'), presets: BIOMES, dir: F.thumbs || 'thumbs/', version: VERSION,
  groups: presetGroups.map(([label, test]) => [label, Object.keys(BIOMES).filter(test)]).filter(g => g[1].length),
  onPick: key => applyPreset(key, true), current: () => presetSel.value,
});
const galleryBtn = el('button', 'action-btn sm', 'Browse Pictures…');
galleryBtn.title = 'See every preset as a picture';
galleryBtn.addEventListener('click', () => gallery.open());
panel.group('presets').append(presetSel);
if (F.thumbs) panel.group('presets').append(galleryBtn);

// Import a Mandelbulber settings file (.fract / .txt). Formula, camera and
// fractal transform come across exactly; everything approximated is listed.
{
  const btn = el('button', 'action-btn sm', 'Import Mandelbulber Settings…');
  btn.title = F.importTitle || 'Load a Mandelbulber .fract settings file';
  const file = el('input');
  file.type = 'file'; file.accept = '.fract,.txt,text/plain'; file.hidden = true;
  const dlg = el('dialog', 'import-dialog');
  btn.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files && file.files[0];
    file.value = '';
    if (!f) return;
    const text = await f.text();
    const { importMandelbulber } = await import('./engine/mbimport.js');
    let r;
    try { r = importMandelbulber(text); } catch (e) { r = { ok: false, error: e.message }; }
    if (!r.ok) { toast(`Can't import ${f.name}: ${r.error}`, 6000); return; }
    pushHistory();
    state.setMany({ ...PRESET_RESET, ...r.params });
    setHome();
    presetSel.value = '';
    const esc = x => String(x).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    dlg.innerHTML = `<h3>Imported ${esc(f.name)}</h3><p>${esc(r.formula)}: formula, iterations, fractal position / rotation and camera match Mandelbulber exactly.</p>`
      + (r.notes.length ? `<p>Approximated or dropped:</p><ul>${r.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '')
      + '<form method="dialog"><button class="action-btn sm">OK</button></form>';
    dlg.showModal();
  });
  if (F.importFract) panel.group('presets').append(btn, file, dlg);
}

// Gradient preview strip: the actual LUT (after Wrap / Reverse / Hue / Saturation),
// one period. Click it to step to the next gradient.
const gradPreview = el('canvas', 'grad-preview');
gradPreview.width = 256; gradPreview.height = 12;
gradPreview.title = 'Gradient preview (one period) — click for the next gradient';
panel.controls.get('palette').wrap.after(gradPreview);
const syncGradPreview = () => drawGradientPreview(gradPreview, gradientSpec(state.values));
gradPreview.addEventListener('click', () => {
  pushHistory();
  const n = GRADIENT_COUNT;
  state.set('palette', ((state.values.palette | 0) + 1) % n);
});
state.onChange(id => { if (id == null || id === 'palette' || /^grad/.test(id)) syncGradPreview(); });
syncGradPreview();

// ── Iris gradient library ────────────────────────────────────────────────────
// The shared library every snicker02 app reads (snicker02.github.io/shared/gradients.js): your gradients saved
// in Iris plus its built-in and community collections. A pick is copied into the scene (gradIris), so the
// project keeps rendering the same with the library offline or the gradient later edited or deleted.
{
  const SITE = 'https://snicker02.github.io';
  let sgP = null;
  const loadLibrary = () => sgP || (sgP = window.SnickerGradients ? Promise.resolve(window.SnickerGradients) : new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = (location.hostname === 'snicker02.github.io' ? '' : SITE) + '/shared/gradients.js';
    s.onload = () => (window.SnickerGradients ? res(window.SnickerGradients) : rej(new Error('gradient library failed to start')));
    s.onerror = () => { sgP = null; s.remove(); rej(new Error('gradient library unavailable — offline?')); };
    document.head.append(s);
  }));
  const row = el('div', 'iris-row');
  const pickBtn = el('button', 'action-btn sm', 'Iris Library…');
  pickBtn.title = 'Pick a gradient from the shared Iris library: your saved gradients plus thousands of community gradients';
  const randBtn = el('button', 'action-btn sm', '🎲 Random');
  randBtn.title = 'A random gradient from the whole Iris library';
  const info = el('div', 'iris-name');
  row.append(pickBtn, randBtn);
  gradPreview.after(row, info);
  const apply = (SG, rec, how) => {
    pushHistory();
    state.setMany({ palette: IRIS_GRADIENT, gradIris: encodeIrisLut(SG.lut(rec)), gradIrisName: rec.name, gradIrisId: rec.id || '' });
    toast(`${how}: ${rec.name}${rec.collection ? ` — ${rec.collection} · ${rec.author}` : ''}`, 2600);
  };
  let picking = false;
  async function openPicker() {
    if (picking) return;
    picking = true;
    try {
      const SG = await loadLibrary();
      const rec = await SG.pick({ title: `Gradient for ${F.name || 'this scene'}`, current: state.values.gradIrisId });
      if (rec) apply(SG, rec, 'Gradient');
    } catch (e) { toast(e.message, 3500); }
    finally { picking = false; }
  }
  async function randomGradient() {
    randBtn.disabled = true;
    try {
      const SG = await loadLibrary();
      // weighted by size, so every gradient in the library is equally likely
      const pools = [{ n: SG.list().length, get: async () => SG.list() }]
        .concat((await SG.collections()).map(c => ({ n: c.count, get: () => SG.collection(c.slug) })));
      const total = pools.reduce((a, p) => a + p.n, 0);
      if (!total) throw new Error('gradient library is empty');
      let r = Math.random() * total, pool = pools[0];
      for (const p of pools) { if ((r -= p.n) < 0) { pool = p; break; } }
      const items = await pool.get();
      apply(SG, items[Math.floor(Math.random() * items.length)], 'Random gradient');
    } catch (e) { toast(e.message, 3500); }
    finally { randBtn.disabled = false; }
  }
  pickBtn.addEventListener('click', openPicker);
  randBtn.addEventListener('click', randomGradient);
  const syncInfo = () => {
    const on = (state.values.palette | 0) === IRIS_GRADIENT;
    const nm = state.values.gradIrisName;
    info.hidden = !on;
    info.textContent = on ? (state.values.gradIris ? `Iris · ${nm || 'untitled'}` : 'Iris · nothing picked yet — choose one above') : '';
  };
  state.onChange(id => {
    if (id == null || id === 'palette' || /^gradIris/.test(id)) syncInfo();
    // choosing "Iris library" in the Gradient menu with nothing picked opens the picker
    if (id === 'palette' && (state.values.palette | 0) === IRIS_GRADIENT && !state.values.gradIris) openPicker();
  });
  syncInfo();
}

// ── Formula panel extras (descriptions, helper buttons …) ──────────────────
F.setupUI?.({
  state, panel, el, toast, pushHistory,
  // 1.6.0: a formula's own texture (unit 4; see Renderer.setFormulaTexture), and a redraw
  // for when something outside the state changed (the texture arrived).
  setFormulaTexture: src => renderer.setFormulaTexture(src),
  redraw: () => state.bump(),
  // Push a snapshot the caller already took (e.g. the values before a change it reacts to).
  pushSnapshot: snap => { undoStack.push(snap); if (undoStack.length > 80) undoStack.shift(); redoStack.length = 0; syncUndoButtons(); },
});

// ── Environment source ──────────────────────────────────────────────────────
let envInfo = null; // { name, kind: 'preset'|'image', key?, dataUrl?, aspect }
// ── Ground plane ─────────────────────────────────────────────────────────────
// Picking a ground type loads that type's starting colours / terrain (undoable),
// and "Place Under Fractal" drops the plane to the bottom of the object with
// the base slightly sunk in, the way objects sit in a meadow or a bay.
const GROUND_DEFAULTS = {
  1: { groundColor: '#8a8578', groundFade: 0.2 },
  2: { groundColor: '#3d5a22', groundColor2: '#7f9a3a', groundScale: 1, groundBump: 0.4, groundFade: 0.35 },
  3: { groundColor: '#c9a66b', groundColor2: '#e8d3a0', groundScale: 1, groundBump: 0.6, groundFade: 0.35 },
  4: { groundColor: '#5a5650', groundColor2: '#8a857a', groundScale: 1, groundBump: 0.8, groundFade: 0.3 },
  5: { groundColor: '#0b2a3a', groundScale: 1, groundBump: 0.25, groundReflect: 0.9, groundRough: 0.03, groundFade: 0.3 },
  6: { groundColor: '#ffffff', groundReflect: 0.85, groundRough: 0, groundFade: 0.2 },
  7: { groundColor: '#2a2a2e', groundColor2: '#d8d8dc', groundScale: 1, groundFade: 0.25 },
};
let lastGroundType = state.values.groundType | 0;
state.onChange((id, _v, src) => {
  if (id !== 'groundType') return;
  const g = state.values.groundType | 0;
  // Only when you pick it in the panel (not presets, projects, undo or keys).
  if (src === 'ui' && g !== lastGroundType && GROUND_DEFAULTS[g]) {
    pushHistory();
    state.setMany(GROUND_DEFAULTS[g]);
  }
  lastGroundType = g;
});
// Vertical extent of the fractal around the view target (CPU DE, including the
// object transform): vertical rays up from below and down from above.
function objectSpan() {
  const v = state.values;
  const map = makeDE(v);
  const cx = v.targetX, cy = v.targetY, cz = v.targetZ;
  const R = Math.max(0.5, v.dist * 0.45);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 11; i++) for (let k = 0; k < 11; k++) {
    const x = cx + (i / 10 - 0.5) * 2 * R, z = cz + (k / 10 - 0.5) * 2 * R;
    const up = marchInfo(map, [x, cy - 2.5 * R, z], [0, 1, 0], { ...v, maxDist: 5 * R, missAsHit: false });
    if (up.reason === 'hit') lo = Math.min(lo, cy - 2.5 * R + up.t);
    const dn = marchInfo(map, [x, cy + 2.5 * R, z], [0, -1, 0], { ...v, maxDist: 5 * R, missAsHit: false });
    if (dn.reason === 'hit') hi = Math.max(hi, cy + 2.5 * R - dn.t);
  }
  return isFinite(lo) ? { lo, hi } : null;
}
function groundUnderFractal() {
  const span = objectSpan();
  if (!span) { toast('No surface found under the view — frame the object first', 3000); return; }
  const { lo, hi } = span, v = state.values;
  pushHistory();
  const y = lo + 0.08 * Math.max(0, hi - lo);
  state.setMany({ groundY: +y.toFixed(3), groundType: (v.groundType | 0) || 2 });
  toast(`Ground at y = ${y.toFixed(2)} (object spans ${lo.toFixed(2)} … ${hi.toFixed(2)})`, 3000);
}
{
  const g = panel.group('ground');
  const btn = el('button', 'action-btn sm', 'Place Under Fractal');
  btn.title = 'Find the bottom of the object in view and put the ground there';
  btn.addEventListener('click', groundUnderFractal);
  const reset = el('button', 'action-btn sm', 'Level Plane');
  reset.title = 'Zero the tilt, spin and slide';
  reset.addEventListener('click', () => { pushHistory(); state.setMany({ groundTiltX: 0, groundTiltZ: 0, groundYaw: 0, groundOffX: 0, groundOffZ: 0 }); });
  const row = el('div', 'grid grid-2');
  row.append(btn, reset);
  const note = el('div', 'seq-hint', 'Grass, sand and rock are procedural textures with optional hills; water and mirror reflect the fractal. Path Traced mode gives the ground real bounce light.');
  note.style.marginTop = '0';
  g.append(row, note);
}

// Object transform buttons: drop the object onto the ground (keeps the plane
// where it is) and reset.
{
  const g = panel.group('object');
  const drop = el('button', 'action-btn sm', 'Drop onto Ground');
  drop.title = 'Move the object up or down so its base sits just into the ground plane';
  drop.addEventListener('click', () => {
    const v = state.values;
    if (!(v.groundType | 0)) { toast('Turn on a ground first (Ground Plane panel)', 2500); return; }
    const span = objectSpan();
    if (!span) { toast('No surface found near the view target', 2500); return; }
    pushHistory();
    const sink = 0.08 * Math.max(0, span.hi - span.lo);
    state.set('objY', +(v.objY + (v.groundY - sink) - span.lo).toFixed(3));
    toast('Object dropped onto the ground', 1800);
  });
  const reset = el('button', 'action-btn sm', 'Reset Object');
  reset.addEventListener('click', () => { pushHistory(); state.setMany({ objX: 0, objY: 0, objZ: 0, objRotX: 0, objRotY: 0, objRotZ: 0, objScale: 1 }); });
  const row = el('div', 'grid grid-2');
  row.append(drop, reset);
  const note = el('div', 'seq-hint', 'Moves, turns and scales the fractal itself. The camera, light and ground stay put; the formula and colours are unchanged.');
  note.style.marginTop = '0';
  g.append(row, note);
}

const envGroup = panel.group('env');
const envSrcHead = el('div', 'sub-head', '<span>Image Source</span>');
const envSrcLabel = el('span', 'gate-badge off', 'NONE');
envSrcHead.append(envSrcLabel);
const envPresetGrid = el('div', 'grid grid-2');
for (const key in ENV_PRESETS) {
  const b = el('button', 'biome-btn', ENV_PRESETS[key]);
  b.addEventListener('click', () => applyEnv(proceduralEnv(key), 2));
  envPresetGrid.append(b);
}
const envLoadBtn = el('button', 'action-btn sm', 'Load Image…');
const envClearBtn = el('button', 'action-btn sm danger', 'Clear');
const envFile = el('input'); envFile.type = 'file'; envFile.accept = 'image/*'; envFile.hidden = true;
const envNote = el('div', 'seq-hint', 'Tip: drop an image on the viewer. 2:1 images load as a 360° panorama; any other shape loads as a backdrop.');
envNote.style.marginTop = '-6px';
envGroup.prepend(envSrcHead, envPresetGrid, row2(envLoadBtn, envClearBtn), envNote, envFile);
function row2(a, b) { const r = el('div', 'grid grid-2'); r.append(a, b); return r; }

function applyEnv(env, modeIfOff) {
  renderer.setEnvironment(env.canvas, env.aspect);
  envInfo = { name: env.name, kind: env.kind, key: env.key, aspect: env.aspect, canvas: env.canvas };
  envSrcLabel.textContent = env.name.length > 18 ? env.name.slice(0, 16) + '…' : env.name;
  envSrcLabel.className = 'gate-badge on';
  state.set('envMode', modeIfOff); // presets & 2:1 images → panorama, other images → backdrop
  state.bump();
  toast(`Environment: ${env.name}`);
}
function clearEnv() {
  renderer.setEnvironment(null);
  envInfo = null;
  envSrcLabel.textContent = 'NONE';
  envSrcLabel.className = 'gate-badge off';
  state.set('envMode', 0);
  state.bump();
}
async function loadEnvImage(file) {
  try {
    const env = await imageEnv(file, renderer.maxTex);
    applyEnv(env, looksLikePanorama(env.aspect) ? 2 : 1);
  } catch (e) { toast(e.message, 3000); }
}
envLoadBtn.addEventListener('click', () => envFile.click());
envFile.addEventListener('change', () => { const f = envFile.files[0]; envFile.value = ''; if (f) loadEnvImage(f); });
envClearBtn.addEventListener('click', () => { clearEnv(); toast('Environment cleared'); });
$('stage').addEventListener('dragover', e => { e.preventDefault(); });
$('stage').addEventListener('drop', e => {
  e.preventDefault();
  const f = [...(e.dataTransfer?.files || [])].find(x => x.type.startsWith('image/'));
  if (f) loadEnvImage(f);
});
state.onChange((id, v) => { if (id === 'envMode' && v > 0 && !envInfo) applyEnv(proceduralEnv('studio'), v); });

// ── Material texture ────────────────────────────────────────────────────────
// Procedural textures are built on demand (cached); a loaded image stays for
// the session. Image source "Loaded Image" with nothing loaded falls back to Marble.
let texImage = null, texShown = '';
const matGroup = panel.group('mat');
{
  const head = el('div', 'sub-head', '<span>Texture Image</span>');
  const badge = el('span', 'gate-badge off', 'NONE');
  head.append(badge);
  const load = el('button', 'action-btn sm', 'Load Texture Image…');
  const clear = el('button', 'action-btn sm danger', 'Clear Image');
  const file = el('input'); file.type = 'file'; file.accept = 'image/*'; file.hidden = true;
  const note = el('div', 'seq-hint', 'Any image tiles. Surface mapping wraps it seamlessly over the fractal; Fractalized mapping uses the orbit like Mandelbulber (Jorge’s scenes). Metal and glass look best with an Environment image.');
  note.style.marginTop = '-6px';
  matGroup.append(head, row2(load, clear), note, file);
  load.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files[0]; file.value = '';
    if (!f) return;
    try {
      texImage = await imageTexture(f, renderer.maxTex);
      pushHistory();
      state.setMany({ texSrc: 0, texMode: state.values.texMode || 1 });
      syncMatTexture(true);
      toast(`Texture: ${texImage.name}`);
    } catch (e) { toast(e.message, 3000); }
  });
  clear.addEventListener('click', () => { texImage = null; syncMatTexture(true); toast('Texture image cleared'); });
  var texBadge = badge;
}
function syncMatTexture(force = false) {
  const v = state.values;
  if (!v.texMode && !force) return;
  let key = TEX_KEYS[v.texSrc] || null, src;
  if (!key && texImage) src = texImage;
  else src = proceduralTexture(key || 'marble');
  const sig = src.name + '|' + src.canvas.width;
  if (sig !== texShown || force) { renderer.setMaterialTexture(src.canvas, src.aspect); texShown = sig; state.bump(); }
  texBadge.textContent = texImage ? (texImage.name.length > 18 ? texImage.name.slice(0, 16) + '…' : texImage.name) : 'NONE';
  texBadge.className = 'gate-badge ' + (texImage ? 'on' : 'off');
}
state.onChange(id => { if (id == null || id === 'texSrc' || id === 'texMode') syncMatTexture(); });

// ── Auto-fix cut-offs ───────────────────────────────────────────────────────
// Rays that exhaust Max Ray Steps are drawn as background ("cut-off"). This
// usually means the DE plateaus just above the hit threshold, so we probe the
// current view on the CPU and lower Surface Detail until rays converge.
const fixBtn = el('button', 'action-btn sm primary', 'Auto-fix Cut-offs');
const fixNote = el('div', 'seq-hint', 'Probes the current view and lowers Surface Detail until rays stop running out of steps. Debug View → Miss Reason shows stranded rays in red.');
fixNote.style.marginTop = '-6px';
panel.controls.get('maxSteps').wrap.before(fixBtn, fixNote);
function strandedFraction(v) {
  const cam = cameraBasis(v), map = makeDE(v);
  const GX = 24, GY = 14;
  let stranded = 0;
  const cv = { ...v, missAsHit: false };
  for (let j = 0; j < GY; j++) for (let i = 0; i < GX; i++) {
    const rd = pixelRay(cam, v.lens, (i + 0.5) / GX * canvas.width, (j + 0.5) / GY * canvas.height, canvas.width, canvas.height);
    if (marchInfo(map, cam.eye, rd, cv).reason === 'stranded') stranded++;
  }
  return stranded / (GX * GY);
}
fixBtn.addEventListener('click', () => {
  const v = { ...state.values };
  const before = strandedFraction(v);
  if (before < 0.03) { toast(`Only ${(before * 100).toFixed(0)}% of rays stranded — nothing to fix`, 3000); return; }
  pushHistory();
  let det = v.detail, frac = before;
  for (const cand of [0.5, 0.35, 0.25, 0.15, 0.1, 0.05]) {
    if (cand >= det) continue;
    det = cand;
    frac = strandedFraction({ ...v, detail: det });
    if (frac < 0.03) break;
  }
  state.set('detail', det);
  toast(`Stranded rays ${(before * 100).toFixed(0)}% → ${(frac * 100).toFixed(0)}% (Surface Detail ${det})`, 4000);
});

const modeNote = el('div', 'seq-hint');
modeNote.style.marginTop = '-6px';
const MODE_NOTES = [
  'Direct lighting, fastest. Debug views and Auto-fix apply here.',
  'Global illumination: bounced light, soft shadows, the environment image as the light source. Previews as Surface while you move, then converges when you stop. Raise Live Max Samples / Export Samples for clean results. Uses the filmic tone curve.',
  'Renders the distance field as glowing fog: solid shapes become luminous shells and "dust" settings become clouds. Shell Thickness sets how far the glow reaches from the surface.',
];
panel.controls.get('renderMode').wrap.after(modeNote);
const syncModeNote = () => { modeNote.textContent = MODE_NOTES[state.get('renderMode')]; };
state.onChange(id => { if (id === 'renderMode') syncModeNote(); });
syncModeNote();

// Volumetric: fit the glow shell to this scene's distance scale.
const shellBtn = el('button', 'action-btn sm primary', 'Auto Shell from View');
shellBtn.title = 'Measures the distance field along view rays and sets Shell Thickness, Density and Min Step to suit it';
panel.controls.get('volDensity').wrap.before(shellBtn);
panel.gateNode(shellBtn, { gate: 'renderMode', gateEq: 2 });
function autoShell(announce = true) {
  const r = suggestVolumeShell(state.values);
  state.setMany({ volThick: Number(r.volThick.toPrecision(3)), volDensity: Number(r.volDensity.toPrecision(3)), volStepMin: Number(r.volStepMin.toPrecision(3)) });
  if (announce) toast(r.kind === 'dust'
    ? `Dust field (DE plateau ≈ ${r.median.toExponential(1)}): shell ${r.volThick.toPrecision(2)}`
    : 'Solid surface: standard glow shell', 3500);
}
shellBtn.addEventListener('click', () => { pushHistory(); autoShell(); });
// First switch into Volumetric with an untouched shell: fit it automatically.
state.onChange((id, v, src) => {
  if (id === 'renderMode' && v === 2 && src === 'ui' && state.get('volThick') === PARAM_DEF.volThick) autoShell();
});

const fmtNote = el('div', 'seq-hint');
fmtNote.style.marginTop = '0';
fmtNote.textContent = `Accumulation buffer: ${renderer.fmt.name}` + (renderer.fmt.maxSamples < 64 ? ` (8-bit fallback — samples capped at ${renderer.fmt.maxSamples})` : '');
panel.group('quality').append(fmtNote);

// ── Footer: evolve / rebirth / history / discovery / project ────────────────
const evolveBtn = el('button', 'action-btn', '✨ Evolve');
const rebirthBtn = el('button', 'action-btn', '🌀 Rebirth');
undoBtn = el('button', 'action-btn sm', '↶ Undo');
redoBtn = el('button', 'action-btn sm', '↷ Redo');
const copyBtn = el('button', 'action-btn solid', 'Copy Discovery String');
const loadBtn = el('button', 'action-btn sm', 'Load String');
const resetAllBtn = el('button', 'action-btn sm danger', 'Reset All');
const saveProjBtn = el('button', 'action-btn sm', 'Save Project');
const openProjBtn = el('button', 'action-btn sm', 'Open Project');
const row = (...b) => { const r = el('div', 'grid grid-2'); r.append(...b); return r; };
const gridBtn = el('button', 'action-btn', '▦ Mutation Grid');
$('footLeft').append(row(evolveBtn, rebirthBtn), gridBtn, row(undoBtn, redoBtn));
const mutGrid = new MutationGrid({
  renderer, state, stage: $('stage'), toast,
  onPick: (values, full) => { pushHistory(); state.setMany(values); },
  onClose: () => { renderer.resetLive(); lastSig = ''; },
});
const openGrid = (simple) => { if (seq.playing) seq.stop?.(); gallery.close(); mutGrid.open(simple); };
gridBtn.addEventListener('click', () => openGrid(false));
simpleBar = buildBar($('stage'), {
  presets: () => gallery.open(),
  more: () => openGrid(true),
  evolve: () => evolveBtn.click(),
  surprise: () => rebirthBtn.click(),
  photo: () => togglePhoto(),
  view: () => { pushHistory(); state.setMany(viewHome); toast('View reset'); },
});
state.onChange(id => { if (id === 'photo' || id === 'renderMode') syncPhotoBtn(); });
syncPhotoBtn();
$('footRight').append(copyBtn, row(loadBtn, resetAllBtn), row(saveProjBtn, openProjBtn));
// Phones: panel sections become tabs under the viewer (after the footers exist).
// With snicker-kit (the shared snicker02 desktop controls, loaded by the app's index.html) the groups become its
// palettes (desktop) and tabs (phones); without it, the docks and Organon's own phone tabs.
const lights = setupLights({ state, stage: $('stage'), canvas, el, toast, pushHistory: () => pushHistory() });
const kit = window.SnickerKit ? initKit({ panel, lightsBtn: lights.button, undo: () => undo(), redo: () => redo(),
  history: () => ({ undo: undoStack.length > 0, redo: redoStack.length > 0 }),
  exportImage: (W, H) => exportCanvas(W, H), resetAll: () => resetAllBtn.click(), random: () => rebirthBtn.click(),
  openProject: () => openProjBtn.click(), simpleBar,
  // Simple's one-press Save: this view, at least 1920 px on its long side
  save: async () => {
    const [w, h] = stageSize(), k = Math.max(1, 1920 / Math.max(w, h)), W = Math.round(w * k), H = Math.round(h * k);
    return exportCanvas(W, H);
  } }) : null;
if (!kit) $('ui')?.append(lights.button);
if (!kit) initMobileTabs({ app: $('app'), panel, stage: $('stage') });
syncUndoButtons();

evolveBtn.addEventListener('click', () => {
  pushHistory();
  const m = breed(state.values, 1, 0.06)[0];   // checked, like the grid's children: the fractal stays in view
  state.setMany(m);
  toast(`Evolved ${Object.keys(m).length} genes`);
});
rebirthBtn.addEventListener('click', () => {
  pushHistory();
  const wasPhoto = photoOn();
  if (wasPhoto) leavePhoto();   // find the new fractal from the normal distance, then move in
  const r = rebirth(state.values);
  state.setMany(r.values);
  rephoto(wasPhoto);
  setHome();
  toast(`Rebirth · ${Math.round(r.score.hitFrac * 100)}% surface in view`);
});
undoBtn.addEventListener('click', undo);
redoBtn.addEventListener('click', redo);
resetAllBtn.addEventListener('click', () => { pushHistory(); state.resetAll(); setHome(); toast('Reset to defaults'); });

const dlg = $('discDialog');
function openDiscDialog(title, text, readOnly) {
  $('discTitle').textContent = title;
  $('discText').value = text;
  $('discText').readOnly = !!readOnly;
  $('discLoad').style.display = readOnly ? 'none' : '';
  dlg.showModal();
  if (readOnly) $('discText').select(); else $('discText').focus();
}
copyBtn.addEventListener('click', async () => {
  const s = encodeDiscovery(state.values);
  try {
    await navigator.clipboard.writeText(s);
    toast('Discovery string copied');
  } catch {
    openDiscDialog('Discovery String (copy it)', s, true);
  }
});
loadBtn.addEventListener('click', () => openDiscDialog('Load Discovery String', '', false));
$('discClose').addEventListener('click', () => dlg.close());
$('discLoad').addEventListener('click', () => {
  try {
    const text = $('discText').value;
    const j = text.trim().startsWith('{') ? JSON.parse(text) : null;
    pushHistory();
    if (j && Array.isArray(j.keyframes)) {
      const p = parseProject(text);
      state.setMany(p.params);
      seq.fromJSON(p.keyframes);
      rebuildTimeline();
    } else {
      state.setMany(decodeDiscovery(text));
    }
    setHome();
    dlg.close();
    toast('Loaded');
  } catch (e) {
    console.error(e);
    toast('Could not read that string');
  }
});

saveProjBtn.addEventListener('click', () => {
  const proj = makeProject(state.values, seq.toJSON());
  if (envInfo) {
    proj.environment = envInfo.kind === 'preset'
      ? { kind: 'preset', key: envInfo.key }
      : { kind: 'image', name: envInfo.name, aspect: envInfo.aspect, dataUrl: envInfo.canvas.toDataURL('image/jpeg', 0.9) };
  }
  const json = JSON.stringify(proj, null, 2);
  downloadBlob(new Blob([json], { type: 'application/json' }), `${FILE}-project-${stamp()}.json`);
  toast('Project saved');
});
openProjBtn.addEventListener('click', () => $('projectFile').click());
$('projectFile').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const text = await f.text();
    const p = parseProject(text);
    pushHistory();
    state.setMany(p.params);
    setHome();
    seq.fromJSON(p.keyframes);
    rebuildTimeline();
    const envJ = JSON.parse(text).environment;
    if (envJ?.kind === 'preset' && ENV_PRESETS[envJ.key]) applyEnv(proceduralEnv(envJ.key), p.params.envMode || 2);
    else if (envJ?.kind === 'image' && typeof envJ.dataUrl === 'string' && envJ.dataUrl.startsWith('data:image/')) {
      const env = await imageEnv(envJ.dataUrl, renderer.maxTex, envJ.name || 'Image');
      env.aspect = Number(envJ.aspect) || env.aspect;
      applyEnv(env, p.params.envMode || 2);
    } else if (envInfo && !envJ) clearEnv();
    state.set('envMode', p.params.envMode);
    toast(`Project loaded · ${seq.length} keys`);
  } catch (err) {
    console.error(err);
    toast('Not a valid project file');
  }
});

// Shared link: index.html#<PREFIX>... ; otherwise the formula's first-visit
// preset (formula.firstPreset), if it names one.
if (location.hash.startsWith('#' + BRAND.discoveryPrefix)) {
  try { state.setMany(decodeDiscovery(decodeURIComponent(location.hash.slice(1)))); toast('Loaded from link'); }
  catch { toast('Bad discovery link'); }
} else if (F.firstPreset && BIOMES[F.firstPreset]) {
  state.setMany({ ...PRESET_RESET, ...BIOMES[F.firstPreset].v });
  presetSel.value = F.firstPreset;
}
setHome();
state.onChange(syncViewBtn);

// ── Panel chrome ─────────────────────────────────────────────────────────────
const app = $('app');
const DOCK_KEY = `${BRAND.storagePrefix}.docks`;
const OLD_DOCK_KEY = BRAND.legacyDockKey || DOCK_KEY; // e.g. layouts saved before a rename
function saveDocks() {
  try { localStorage.setItem(DOCK_KEY, JSON.stringify({ left: !app.classList.contains('no-left'), right: !app.classList.contains('no-right') })); } catch { /* storage unavailable */ }
}
function setDock(side, open) {
  app.classList.toggle(side === 'left' ? 'no-left' : 'no-right', !open);
  if (window.innerWidth <= 900 && open) app.classList.add(side === 'left' ? 'no-right' : 'no-left'); // one drawer at a time
  if (open) document.body.classList.remove('ui-hidden');
  saveDocks();
}
const dockOpen = side => !app.classList.contains(side === 'left' ? 'no-left' : 'no-right');

document.querySelectorAll('[data-dock]').forEach(b => b.addEventListener('click', () => setDock(b.dataset.dock, !dockOpen(b.dataset.dock))));
function toggleUIHidden() {
  const hide = !document.body.classList.contains('ui-hidden');
  document.body.classList.toggle('ui-hidden', hide);
  app.classList.toggle('no-left', hide);
  app.classList.toggle('no-right', hide);
  if (!hide) saveDocks();
}
// Initial dock state: remembered on desktop, closed drawers on narrow screens.
if (window.innerWidth <= 900) { app.classList.add('no-left', 'no-right'); }
else {
  try {
    const d = JSON.parse(localStorage.getItem(DOCK_KEY) || localStorage.getItem(OLD_DOCK_KEY) || 'null');
    if (d) { app.classList.toggle('no-left', !d.left); app.classList.toggle('no-right', !d.right); }
  } catch { /* ignore */ }
}

// ── Pulse / effective scale ──────────────────────────────────────────────────
const effectiveScale = (v, ms) => (v.pulse ? v.scale + Math.sin(ms * 0.002) * 0.3 : v.scale);

// ── Exports ──────────────────────────────────────────────────────────────────
const RES = { '720p': [1280, 720], '1080p': [1920, 1080], '1440p': [2560, 1440], '4k': [3840, 2160], '8k': [7680, 4320] };
function exportSize() {
  const r = $('saveRes').value;
  return RES[r] ?? stageSize(); // viewport = the centre viewer
}
// Video / PNG-frame size from the Video & Frames settings. Encoders need even
// dimensions (4:2:0 chroma), so round down to even.
const REC_RES = [null, 'viewport', '720p', '1080p', '1440p', '4k'];
const REC_FPS = [24, 30, 60];
const REALTIME_MAX = 2560 * 1440; // live capture above this risks the GPU watchdog
function recordSize(realtime = false) {
  const v = state.values;
  const key = REC_RES[v.recRes | 0];
  let [W, H] = key === null ? exportSize() : RES[key] ?? stageSize();
  let capped = false;
  if (realtime && W * H > REALTIME_MAX) {
    const k = Math.sqrt(REALTIME_MAX / (W * H));
    W = Math.floor(W * k); H = Math.floor(H * k); capped = true;
  }
  return { W: Math.max(2, W & ~1), H: Math.max(2, H & ~1), capped };
}
const recFps = () => REC_FPS[state.values.recFps | 0] ?? 30;
function seqFrameCount(fps) {
  const v = state.values;
  const dur = seq.duration(v.seqDuration, v.seqMode);
  return Math.max(1, Math.round(dur * fps) + (v.seqMode === MODE.LOOP ? 0 : 1));
}
function syncRecInfo() {
  if (!recInfoReady) return; // called during start-up before the export section has run
  const v = state.values, fps = recFps();
  const offline = v.recMode === 1 && seq.length >= 2;
  const { W, H, capped } = recordSize(!offline);
  const mbps = (videoBitrate(W, H, fps, v.recQuality | 0) / 1e6).toFixed(1);
  const fmt = v.recFormat === 1 ? 'WebM' : 'MP4';
  if (offline) {
    const n = seqFrameCount(fps);
    recInfo.textContent = `Offline · ${W}×${H} · ${fps} fps · ${n} frames · ${v.recSamples} spp · ${fmt} ~${mbps} Mb/s`;
    recNote.textContent = 'Frame-exact: every frame fully rendered, plays at the right speed. Same size, rate and samples apply to PNG Frames.';
  } else {
    recInfo.textContent = `Real-time · ${W}×${H}${capped ? ' (capped)' : ''} · ${fps} fps · ${fmt} ~${mbps} Mb/s`;
    recNote.textContent = v.recMode === 1
      ? 'Offline needs 2+ keyframes — without them Record captures the live view in real time.'
      : 'Captures the viewer as it plays (1 sample per moving frame). Real-time is capped at 1440p; use Offline for 4K and clean path-traced frames.';
  }
}
var recInfoReady = true;
$('saveRes').addEventListener('change', syncRecInfo);
new ResizeObserver(() => syncRecInfo()).observe(canvas);

function renderStill(v, W, H) {
  const label = `Rendering ${W}×${H} · ${Math.min(photoSamples(v, v.exportSamples), renderer.sampleCap)} spp`;
  showProgress(label);
  let t0 = 0, p0 = 0;
  const left = p => {   // time left, once there is enough to go by
    const now = performance.now(); if (!t0) { t0 = now; p0 = p; }
    if (p >= 1 || now - t0 < 2000 || p - p0 < 0.01) return '';
    const s = (now - t0) / (p - p0) * (1 - p) / 1000;
    return s < 60 ? ` · ${Math.max(5, Math.ceil(s / 5) * 5)} s left` : ` · ${Math.ceil(s / 60)} min left`;
  };
  return renderImage(renderer, sceneUniforms(v, effectiveScale(v, performance.now())), W, H, photoSamples(v, v.exportSamples), {
    onProgress: p => { $('progressLabel').textContent = label + left(p); setProgress(p); },
    onCompile: () => { $('progressLabel').textContent = 'Building the shader…'; },
    isCancelled: () => cancelRequested,
  });
}

// A finished, multi-sample render at W × H (the snicker-kit Export panel uses it).
async function exportCanvas(W, H) {
  if (busy) throw new Error('busy');
  const v = { ...state.values };
  busy = true;
  try {
    return await renderStill(v, W, H);
  } finally { busy = false; hideProgress(); renderer.resetLive(); }
}

async function saveImage() {
  if (busy) return;
  const [W, H] = exportSize();
  const v = { ...state.values };
  busy = true;
  try {
    const out = await renderStill(v, W, H);
    downloadBlob(await canvasToPngBlob(out), `${FILE}-${W}x${H}-${stamp()}.png`);
    toast('Saved');
  } catch (e) {
    if (e instanceof Cancelled) toast('Cancelled');
    else { console.error(e); toast('Save failed: ' + e.message, 4000); }
  } finally {
    busy = false;
    hideProgress();
    renderer.resetLive();
  }
}
$('saveImg').addEventListener('click', saveImage);

async function renderFrames() {
  if (busy) return;
  if (seq.length < 2) { toast('Add 2+ keyframes'); return; }
  seq.stop();
  const v = { ...state.values };
  const { W, H } = recordSize();
  const fps = recFps();
  const frames = seqFrameCount(fps);
  const spp = Math.min(v.recSamples, renderer.sampleCap);
  if (!confirm(`Render ${frames} frames at ${W}×${H}, ${spp} spp each?\nThe .zip downloads when finished.`)) return;
  busy = true;
  showProgress(`Frames 0 / ${frames}`);
  const zip = new ZipWriter();
  try {
    for (let f = 0; f < frames; f++) {
      const t = f / fps;
      const fv = { ...v, ...seq.sample(t, v.seqDuration, v.seqMode, v.seqEasing) };
      const scene = sceneUniforms(fv, effectiveScale(fv, t * 1000));
      $('progressLabel').textContent = `Frame ${f + 1} / ${frames} · ${W}×${H} · ${spp} spp`;
      const out = await renderImage(renderer, scene, W, H, spp, {
        onProgress: p => setProgress((f + p) / frames),
        isCancelled: () => cancelRequested,
      });
      const bytes = new Uint8Array(await (await canvasToPngBlob(out)).arrayBuffer());
      zip.add(`frame_${String(f).padStart(5, '0')}.png`, bytes);
    }
    downloadBlob(zip.finish(), `${FILE}-frames-${W}x${H}-${fps}fps-${stamp()}.zip`);
    toast(`${frames} frames saved`);
  } catch (e) {
    if (e instanceof Cancelled) {
      if (zip.count && confirm(`Cancelled. Download the ${zip.count} frames rendered so far?`)) {
        downloadBlob(zip.finish(), `${FILE}-frames-partial-${stamp()}.zip`);
      } else toast('Cancelled');
    } else { console.error(e); toast('Frame render failed: ' + e.message, 4000); }
  } finally {
    busy = false;
    hideProgress();
    renderer.resetLive();
  }
}
framesBtn.addEventListener('click', renderFrames);

// ── Video recording ─────────────────────────────────────────────────────────
// Two modes (Video & Frames Export panel):
//  • Offline (frame-exact, needs 2+ keyframes): each frame is rendered tiled at
//    the chosen size with Samples / Frame, then encoded with WebCodecs and muxed
//    to MP4 or WebM here. Timestamps are exact, so slow frames don't slow the video.
//  • Real-time: MediaRecorder on the canvas. With 2+ keyframes it rewinds and
//    records one pass of the sequence, then stops; otherwise it records the live
//    view until Stop. The canvas is resized to the chosen resolution (shown
//    letterboxed) and redrawn every frame, because the recorder only sees frames
//    that are drawn. Capped at 1440p: a sustained 4K live capture of this shader
//    is what reset the GPU driver in v1.
let recorder = null, chunks = [], recSeq = null, recExt = 'webm', recSize = null;

function startRecording() {
  if (busy) return;
  const v = state.values;
  if (v.recMode === 1 && seq.length >= 2) {
    if (canEncodeVideo()) { recordOffline(); return; }
    toast('This browser has no WebCodecs encoder — recording in real time instead', 4000);
  } else if (v.recMode === 1) {
    toast('Offline needs 2+ keyframes — recording the live view in real time', 3500);
  }
  startRealtime();
}

function pickRecordingFormat(preferWebM) {
  const mp4 = [['video/mp4;codecs=avc1.640028', 'mp4'], ['video/mp4;codecs=avc1', 'mp4'], ['video/mp4', 'mp4']];
  const webm = [['video/webm;codecs=vp9', 'webm'], ['video/webm;codecs=vp8', 'webm'], ['video/webm', 'webm']];
  return (preferWebM ? [...webm, ...mp4] : [...mp4, ...webm]).find(([m]) => MediaRecorder.isTypeSupported(m)) || [undefined, 'webm'];
}

function startRealtime() {
  if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) { toast('Video recording is not supported in this browser', 3500); return; }
  const v = state.values, fps = recFps();
  const { W, H, capped } = recordSize(true);
  chunks = [];
  const [mime, ext] = pickRecordingFormat(v.recFormat === 1);
  recExt = ext;
  // Resize the drawing buffer to the recording size; CSS keeps the viewer box and
  // object-fit letterboxes it so the framing you see is the framing you get.
  recSize = [W, H];
  canvas.width = W; canvas.height = H;
  canvas.style.objectFit = 'contain';
  const stream = canvas.captureStream(fps);
  const bits = videoBitrate(W, H, fps, v.recQuality | 0);
  try {
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: bits } : { videoBitsPerSecond: bits });
  } catch (e) {
    console.error(e); toast('Could not start the recorder: ' + e.message, 4000);
    recorder = null; recSize = null; canvas.style.objectFit = ''; return;
  }
  recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };
  recorder.onstop = () => {
    const blob = new Blob(chunks, { type: mime || 'video/webm' });
    if (blob.size === 0) { toast('Recording was empty — nothing was drawn', 4000); return; }
    downloadBlob(blob, `${FILE}-${W}x${H}-${fps}fps-${stamp()}.${recExt}`);
    toast(`Saved ${(blob.size / 1048576).toFixed(1)} MB ${recExt.toUpperCase()} · ${W}×${H}`, 3000);
  };
  const size = `${W}×${H}${capped ? ' (capped to 1440p)' : ''}`;
  if (seq.length >= 2) {
    recSeq = { dur: seq.duration(v.seqDuration, v.seqMode) };
    seq.stop();
    state.setMany(seq.sample(0, v.seqDuration, v.seqMode, v.seqEasing), 'seq');
    seq.play();
    toast(`Recording sequence · ${recSeq.dur.toFixed(1)} s · ${size}`, 2500);
  } else {
    recSeq = null;
    toast(`Recording live view · ${size} · add 2+ keyframes to record the sequence`, 3500);
  }
  recorder.start(250);
  $('recVideo').textContent = 'Stop Rec';
  recBtn2.textContent = '■ Stop Recording';
  $('ui').classList.add('is-recording');
  syncSeqUI();
}

function stopRecording() {
  if (!recorder) return;
  const r = recorder;
  recorder = null;
  if (recSeq) { seq.stop(); recSeq = null; }
  // Let the last frame land in the stream before stopping, then hand the canvas
  // back to the layout.
  // (setTimeout, not rAF: rAF never fires in a background tab.)
  setTimeout(() => { if (r.state !== 'inactive') r.stop(); recSize = null; canvas.style.objectFit = ''; }, 60);
  $('recVideo').textContent = 'Record Video';
  recBtn2.textContent = '● Record Video';
  $('ui').classList.remove('is-recording');
  syncSeqUI();
}

async function recordOffline() {
  const v = { ...state.values };
  const fps = recFps();
  const { W, H } = recordSize();
  const frames = seqFrameCount(fps);
  const spp = Math.min(v.recSamples, renderer.sampleCap);
  const bits = videoBitrate(W, H, fps, v.recQuality | 0);
  const enc = await pickEncoder(v.recFormat | 0, W, H, fps, bits);
  if (!enc) { toast(`This browser can't encode ${W}×${H} video — try a smaller resolution`, 4500); return; }
  const want = v.recFormat === 1 ? 'webm' : 'mp4';
  if (enc.kind !== want) toast(`${want.toUpperCase()} isn't available at ${W}×${H} here — writing ${enc.kind.toUpperCase()}`, 4000);
  seq.stop();
  busy = true;
  showProgress(`Video frame 0 / ${frames}`);
  let writer = null;
  try {
    writer = new VideoWriter(enc, fps);
    for (let f = 0; f < frames; f++) {
      const t = f / fps;
      const fv = { ...v, ...seq.sample(t, v.seqDuration, v.seqMode, v.seqEasing) };
      const scene = sceneUniforms(fv, effectiveScale(fv, t * 1000));
      $('progressLabel').textContent = `Video frame ${f + 1} / ${frames} · ${W}×${H} · ${spp} spp · ${enc.kind.toUpperCase()}`;
      const out = await renderImage(renderer, scene, W, H, spp, {
        onProgress: p => setProgress((f + p) / frames),
        isCancelled: () => cancelRequested,
      });
      await writer.add(out);
    }
    $('progressLabel').textContent = 'Finishing video…';
    const blob = await writer.finish();
    downloadBlob(blob, `${FILE}-${W}x${H}-${fps}fps-${stamp()}.${enc.kind}`);
    toast(`Saved ${(blob.size / 1048576).toFixed(1)} MB ${enc.kind.toUpperCase()} · ${frames} frames`, 3500);
  } catch (e) {
    if (e instanceof Cancelled) {
      if (writer && writer.count && confirm(`Cancelled. Save the ${writer.count} frames rendered so far as a video?`)) {
        try { downloadBlob(await writer.finish(), `${FILE}-partial-${W}x${H}-${stamp()}.${enc.kind}`); }
        catch (e2) { console.error(e2); toast('Could not finish the partial video', 4000); }
      } else { writer && writer.abort(); toast('Cancelled'); }
    } else {
      console.error(e); writer && writer.abort();
      toast('Video render failed: ' + (e.message || e), 4500);
    }
  } finally {
    busy = false;
    hideProgress();
    renderer.resetLive();
  }
}
const toggleRecord = () => (recorder ? stopRecording() : startRecording());
$('recVideo').addEventListener('click', toggleRecord);
recBtn2.addEventListener('click', toggleRecord);

// ── Pointer / wheel navigation ──────────────────────────────────────────────
const pointers = new Map();
let dragBtn = -1, pinchSpan = 0, pinchMid = null;
// Touch: one finger orbits, two fingers pinch to dolly and drag to pan, double-tap focuses.
let tapDown = null, lastTap = null, synthDblAt = -1e9;
const midOf = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  dragBtn = e.pointerType === 'mouse' ? e.button : 0;
  tapDown = (e.pointerType === 'touch' && pointers.size === 1) ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchSpan = Math.hypot(a.x - b.x, a.y - b.y);
    pinchMid = midOf(a, b);
  }
  if (e.button === 1) e.preventDefault();
});
canvas.addEventListener('pointermove', e => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
  prev.x = e.clientX; prev.y = e.clientY;
  const v = state.values;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const span = Math.hypot(a.x - b.x, a.y - b.y);
    const mid = midOf(a, b);
    const upd = {};
    if (pinchSpan > 0 && span > 0) upd.dist = v.dist * pinchSpan / span;
    if (pinchMid) {
      const mx = mid.x - pinchMid.x, my = mid.y - pinchMid.y;
      if (mx || my) {
        const cam = cameraBasis(v);
        const k = v.dist * 0.0015 / v.lens;
        upd.targetX = v.targetX - cam.right[0] * mx * k + cam.up[0] * my * k;
        upd.targetY = v.targetY - cam.right[1] * mx * k + cam.up[1] * my * k;
        upd.targetZ = v.targetZ - cam.right[2] * mx * k + cam.up[2] * my * k;
      }
    }
    if (Object.keys(upd).length) state.setMany(upd);
    pinchSpan = span; pinchMid = mid;
    return;
  }
  if (pointers.size > 2) return;
  if (dragBtn === 0) {
    state.setMany({ rotX: wrapPi(v.rotX + dx * 0.005), rotY: clamp(v.rotY + dy * 0.005, -1.5707, 1.5707) });
  } else if (dragBtn === 2) {
    state.set('dist', v.dist * Math.exp(dy * 0.01));
  } else if (dragBtn === 1) {
    const cam = cameraBasis(v);
    const k = v.dist * 0.0015 / v.lens;
    state.setMany({
      targetX: v.targetX - cam.right[0] * dx * k + cam.up[0] * dy * k,
      targetY: v.targetY - cam.right[1] * dx * k + cam.up[1] * dy * k,
      targetZ: v.targetZ - cam.right[2] * dx * k + cam.up[2] * dy * k,
    });
  }
});
const endPointer = e => {
  const wasPinch = pointers.size >= 2;
  pointers.delete(e.pointerId);
  if (pointers.size < 2) { pinchSpan = 0; pinchMid = null; }
  if (wasPinch) { tapDown = null; lastTap = null; return; }
  if (e.type === 'pointerup' && e.pointerType === 'touch' && tapDown && pointers.size === 0) {
    const now = performance.now();
    if (Math.hypot(e.clientX - tapDown.x, e.clientY - tapDown.y) < 10 && now - tapDown.t < 300) {
      if ((state.values.clickMode | 0) === 0 && lastTap && now - lastTap.t < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        lastTap = null; synthDblAt = now;
        const r = canvas.getBoundingClientRect();
        autofocusAt(e.clientX - r.left, e.clientY - r.top);
      } else lastTap = { x: e.clientX, y: e.clientY, t: now };
    } else lastTap = null;
  }
  tapDown = null;
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
  state.set('dist', state.values.dist * Math.exp(e.deltaY * unit * 0.001));
}, { passive: false });

function autofocusAt(px, py) {
  const v = state.values;
  const t = probePixel(v, px, py, canvas.clientWidth, canvas.clientHeight);
  if (t < 0) { toast('No surface there'); return; }
  if (photoOn()) { const cam = cameraBasis(v), rd = pixelRay(cam, v.lens, px, canvas.clientHeight - py, canvas.clientWidth, canvas.clientHeight); focusPoint = cam.eye.map((x, i) => x + rd[i] * t); }
  state.set('focalDist', t);
  toast(`Focus ${t.toFixed(3)}` + (v.dofStrength > 0 ? '' : ' · raise Depth Focus to see it'));
}
canvas.addEventListener('dblclick', e => { if (performance.now() - synthDblAt > 500 && (state.values.clickMode | 0) === 0) autofocusAt(e.offsetX, e.offsetY); });

// ── Click tools (View & Navigation › Click Tools) ───────────────────────────
// A click without a drag runs the selected tool: put a light just off the
// surface you clicked, or zoom ×2 into that point. Drags still orbit.
// A click is one pointer pressed and released within 4 px (10 px for touch).
// A second finger (pinch / two-finger pan) cancels it.
let clickDown = null, clickMulti = false;
canvas.addEventListener('pointerdown', e => {
  if (clickDown && clickDown.id !== e.pointerId) { clickMulti = true; return; }
  clickMulti = false;
  clickDown = e.button === 0 ? { id: e.pointerId, x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch' } : null;
}, true);
canvas.addEventListener('pointercancel', e => { if (clickDown && clickDown.id === e.pointerId) clickDown = null; });
canvas.addEventListener('pointerup', e => {
  if (!clickDown || clickDown.id !== e.pointerId) return;
  const d = clickDown, multi = clickMulti; clickDown = null; clickMulti = false;
  if (multi || Math.hypot(e.clientX - d.x, e.clientY - d.y) > (d.touch ? 10 : 4)) return;
  if (lights.click(e.offsetX, e.offsetY)) return;
  const mode = state.values.clickMode | 0;
  if (mode) clickTool(mode, e.offsetX, e.offsetY);
});

function clickTool(mode, px, py) {
  if (mode >= 1 && mode <= 3) { lights.place(mode, px, py); return; }
  const v = state.values;
  const hit = pickPixel(v, px, py, canvas.clientWidth, canvas.clientHeight);
  if (!(hit.t >= 0)) { toast('No surface there'); return; }
  if (mode === 4) {
    // Keep the eye, look at the clicked point, halve the distance to it.
    const e0 = hit.eye, t = hit.p;
    const o = [e0[0] - t[0], e0[1] - t[1], e0[2] - t[2]];
    const d0 = Math.hypot(...o), d1 = d0 / 2;
    const a = Math.asin(Math.max(-1, Math.min(1, -o[1] / d0))), b = Math.atan2(o[0], o[2]);
    pushHistory();
    state.setMany({ targetX: t[0], targetY: t[1], targetZ: t[2], rotY: a, rotX: b, dist: d1, ...(d1 < 0.05 && !v.deepZoom ? { deepZoom: true } : {}) });
    toast(`Zoom ×${(5 / d1).toPrecision(3)}` + (d1 < 0.05 && !v.deepZoom ? ' · Deep Zoom on' : ''));
  }
}

// Deep Zoom hint: once, when the view gets closer than the classic surface
// threshold can show.
let dzHinted = false;
state.onChange(id => {
  const v = state.values;
  // Clear the hint as soon as Deep Zoom is on (or a whole scene is loaded).
  if ((id === 'deepZoom' || id == null || id === '*') && v.deepZoom && /Deep Zoom for sharp/.test($('toast').textContent)) $('toast').style.opacity = '0';
  if (id !== 'dist' || dzHinted) return;
  if (v.dist < 0.02 && !v.deepZoom) { dzHinted = true; toast('Very close: turn on View › Deep Zoom for sharp detail', 5000); }
});

// ── Keyboard ────────────────────────────────────────────────────────────────
const keys = {};
const typing = () => ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName) || dlg.open;
window.addEventListener('keydown', e => {
  if (typing()) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.code === 'KeyY') { e.preventDefault(); redo(); return; }
  if (mod) return;
  if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) { keys[e.code] = true; return; }
  const simple = document.body.classList.contains('sk-simple');
  switch (e.code) {
    case 'KeyH': if (!simple) toggleUIHidden(); break;   // Simple shows no way back
    case 'BracketLeft': setDock('left', !dockOpen('left')); break;
    case 'BracketRight': setDock('right', !dockOpen('right')); break;
    case 'Space': if (!simple) togglePlay(); break;
    case 'KeyK': if (!simple) addKeyframe(); break;
    case 'KeyF': autofocusAt(canvas.clientWidth / 2, canvas.clientHeight / 2); break;
    case 'Escape': seq.stop(); syncSeqUI(); break;
    default: break;
  }
  keys[e.code] = true;
});
window.addEventListener('keyup', e => { keys[e.code] = false; });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

function fly(dt) {
  let mx = 0, my = 0, mz = 0;
  const v = state.values;
  const cam = cameraBasis(v);
  const addv = (d, s) => { mx += d[0] * s; my += d[1] * s; mz += d[2] * s; };
  if (keys.KeyW) addv(cam.forward, 1);
  if (keys.KeyS) addv(cam.forward, -1);
  if (keys.KeyD) addv(cam.right, 1);
  if (keys.KeyA) addv(cam.right, -1);
  if (keys.KeyE) addv(cam.up, 1);
  if (keys.KeyQ) addv(cam.up, -1);
  const len = Math.hypot(mx, my, mz);
  if (len === 0) return;
  const sprint = keys.ShiftLeft || keys.ShiftRight ? 3 : 1;
  const s = v.dist * 0.8 * sprint * dt / len; // speed scales with view distance
  state.setMany({ targetX: v.targetX + mx * s, targetY: v.targetY + my * s, targetZ: v.targetZ + mz * s }, 'fly');
}

// ── GPU context loss ────────────────────────────────────────────────────────
let contextLost = false;
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); contextLost = true; cancelRequested = true; toast('GPU context lost — waiting for restore', 4000); });
canvas.addEventListener('webglcontextrestored', () => {
  try { renderer.restore(); contextLost = false; state.bump(); toast('GPU restored'); }
  catch (e) { console.error(e); fatal('GPU context could not be restored.\n' + e.message); }
});

// ── Main loop ───────────────────────────────────────────────────────────────
// Pace (1.9.0, for formulas with `lean: true`): a pixel budget per frame that follows this GPU's measured speed.
// While the picture changes, the live view renders at the size that fits the budget; once it is still, it renders at
// full size, a band of rows at a time, so the page never stalls.
const pace = { px: 200000, used: 0, moved: 0, sig: '', scale: 1 };
const pacePix = new Uint8Array(4);
function paceTick(t0) {
  const gl = renderer.gl;                                        // reading a pixel waits for the GPU, so the time is the real one;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);                      // the browser's own frame timing hides a growing backlog
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pacePix);
  const ms = performance.now() - t0, full = pace.used >= pace.px * 0.8, goal = 18;
  if (ms > goal * 1.25) pace.px *= Math.max(0.2, goal / ms); else if (full && ms < goal * 0.75) pace.px *= Math.min(1.6, goal / Math.max(ms, 1));
  pace.px = Math.min(8e6, Math.max(6000, pace.px)); pace.used = 0;
}
let last = performance.now(), lastSig = '', lastBaseSig = '', lastChange = 0, hudTimer = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  if (busy || contextLost || mutGrid.isOpen) return;

  const v = state.values;
  if (seq.playing) {
    const s = seq.update(dt, v.seqDuration, v.seqMode, v.seqEasing);
    if (s) state.setMany(s, 'seq');
    syncSeqUI();
  }
  // Sequence recording ends after one pass (Once stops itself; Loop and
  // Ping-Pong would run forever).
  if (recorder && recSeq && (!seq.playing || seq.time >= recSeq.dur)) {
    if (seq.playing) state.setMany(seq.sample(recSeq.dur, v.seqDuration, v.seqMode, v.seqEasing), 'seq');
    stopRecording();
  } else if (v.autoRoll) {
    const sp = v.rotSpeed, am = v.rollAmount;
    state.setMany({
      rotX: wrapPi(v.rotX + sp * dt * 0.3),
      rotY: Math.sin(now * 0.00015 * sp) * 0.2 * am,
      rollX: Math.sin(now * 0.00025 * sp) * 0.1 * am,
      rollY: Math.cos(now * 0.00035 * sp) * 0.1 * am,
      rollZ: Math.sin(now * 0.0001 * sp) * 0.15 * am,
    }, 'auto');
  }
  fly(dt);

  // Size: canvas tracks the centre viewer cell at DPR 1 (v1 crash fix kept); the live
  // accumulation buffer is optionally scaled down for speed.
  const [sw, sh] = recSize || stageSize();
  if (canvas.width !== sw || canvas.height !== sh) {
    canvas.width = sw;
    canvas.height = sh;
  }
  const eff = effectiveScale(v, now), paced = (F.lean ? v.smoothMove : photoOn()) && !recorder;
  let rs = v.renderScale;
  if (paced) {
    const s = `${state.version}|${eff}|${canvas.width}x${canvas.height}`;
    if (s !== pace.sig) { if (pace.sig) pace.moved = now; pace.sig = s; }
    if (now - pace.moved < 220) {
      const fit = Math.sqrt(pace.px / (canvas.width * canvas.height)), want = Math.max(0.12, Math.min(rs, fit));
      if (want < pace.scale * 0.88 || want > pace.scale * 1.2 || pace.scale > rs) pace.scale = want;   // hysteresis: no size flicker
      rs = Math.min(rs, pace.scale);
    }
  }
  const lw = Math.max(1, Math.round(canvas.width * rs));
  const lh = Math.max(1, Math.round(canvas.height * rs));
  renderer.resizeLive(lw, lh);

  const scene = sceneUniforms(v, eff);

  // Path tracing previews with the fast surface shader while anything is
  // changing, then restarts accumulation with the path tracer once the view
  // has been still for a moment. The PT program compiles in the background.
  const baseSig = `${state.version}|${eff}|${lw}x${lh}`;
  if (baseSig !== lastBaseSig) { lastBaseSig = baseSig; lastChange = now; }
  let previewing = false;
  if (v.renderMode === 1) {
    let ptReady = false;
    try { ptReady = !!renderer.program(scene, 1); } catch { /* reported by stepLive below */ ptReady = true; }
    previewing = now - lastChange < 180 || !ptReady;
    if (now - lastChange > 110) followFocus();
    if (previewing) { scene.__mode = 0; scene.__tonemap = v.tonemap; if (v.photo) scene.u_dof = 0; }
  }
  const sig = baseSig + (previewing ? '|preview' : '');
  if (sig !== lastSig) { renderer.resetLive(); lastSig = sig; }

  try {
    renderer.drawn = 0;
    const t0 = performance.now();
    const drew = renderer.stepLive(scene, previewing ? 1 : liveCap(v), paced ? pace.px : 0);
    pace.used = renderer.drawn;
    // The recorder only sees frames that are drawn: keep presenting while recording.
    if (drew || recorder) renderer.presentLive();
    if (drew && metering && !previewing) meterPhoto();
    if (paced && pace.used) paceTick(t0);
  } catch (e) {
    console.error(e);
    if (scene.__mat) {
      // Keep the formula; drop the optional material layer this GPU couldn't build.
      toast('This GPU could not build the materials / texture shader — materials, texture and crease turned off', 5000);
      state.setMany({ matOn: false, texMode: 0, creaseAmt: 0 });
    } else if (scene.__xl) {
      toast('This GPU could not build the extra-lights shader — Light 2 and Light 3 turned off', 5000);
      state.setMany({ light2On: false, light3On: false });
    } else {
      // formula.shaderFallback: { message, values() } — a formula setting every GPU can build.
      const fb = F.shaderFallback || {};
      toast(fb.message || 'Shader build failed for this formula — reverting to surface mode', 4000);
      state.setMany({ ...(fb.values ? fb.values() : {}), renderMode: 0 });
    }
  }

  lights.update();
  if (now - hudTimer > 200) {
    hudTimer = now;
    if (!recorder) syncRecInfo(); // keeps the Record summary true to keys / layout
    const cap = Math.min(liveCap(v), renderer.sampleCap);
    const recTag = recorder ? (recSeq ? `● REC ${Math.min(seq.time, recSeq.dur).toFixed(1)}/${recSeq.dur.toFixed(1)} s · ` : '● REC · ') : '';
    const modeTag = v.renderMode === 1 ? (previewing ? 'PT preview · ' : 'path traced · ') : v.renderMode === 2 ? 'volume · ' : '';
    $('hud').textContent = recTag + (renderer.isCompiling() ? 'compiling shader… · ' : '') + modeTag + `${renderer.live.samples}/${cap} spp · ${lw}×${lh}`;
    if (v.deepZoom || v.dist < 0.05) {
      // One pixel's width at the target vs float32 resolution there (2^-23 · |p|).
      const fp = v.dist / (v.lens * Math.min(lw, lh));
      const ulp = 1.19e-7 * Math.max(Math.hypot(v.targetX, v.targetY, v.targetZ), 0.5);
      const r = fp / ulp;
      $('hud').textContent += ` · zoom ×${(5 / v.dist).toPrecision(3)} · ${r > 16 ? 'precision OK' : r > 2 ? 'near float32 limit' : 'beyond float32: blocky'}`
        + (v.deepZoom ? ` · ${effectiveIterations(v)} it` : '');
    }
  }
}
function liveCap(v) { return photoOn() ? Math.max(v.maxSamples, 256) : v.maxSamples; }
requestAnimationFrame(frame);

// ── Shared image shelf (snicker02.github.io/shared/bridge.js) ──────────────
// A shelf image becomes the environment, the same as Load Image or a drop on the stage.
if (window.SnickerShelf) {
  window.SnickerShelf.mount({
    app: F.name,
    button: $('shelfBtn'),
    onImage: (file) => loadEnvImage(file),
    getImage: () => canvasToPngBlob(canvas),
    getMeta: () => ({ name: `${FILE}-${canvas.width}x${canvas.height}-${stamp()}.png` }),
  });
} else {
  $('shelfBtn').hidden = true;
}

// Debug / test hook.
window.__organon = window[BRAND.globalName] = { state, seq, renderer, VERSION, ENGINE_VERSION, mutGrid, gallery, applyPreset, togglePhoto, formula: F };
