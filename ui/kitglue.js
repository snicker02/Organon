// snicker-kit (the shared snicker02 desktop controls, loaded by the app from snicker02.github.io): every panel group
// becomes a kit section — a floating palette beside the viewer on desktop, a tab under it on phones — and the kit's
// fields drive the panel's own inputs, so the Panel and the state store work as before. The left and right docks
// and Organon's phone tabs are not used while the kit is on.
import { GROUPS, PARAMS } from '../engine/params.js';
import { F } from '../engine/formula.js';

const $ = (id) => document.getElementById(id);
// shared by the kit glue files: fit a rendered canvas to the size picked in the kit's Export panel and save it
function skFit(src, w, h, smooth) {
  if (src.width === w && src.height === h) return src;
  let cur = src, cw = src.width, ch = src.height;
  if (smooth !== false) {
    while (cw / 2 >= w && ch / 2 >= h) {
      const t = document.createElement('canvas'); t.width = Math.round(cw / 2); t.height = Math.round(ch / 2);
      const g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(cur, 0, 0, t.width, t.height);
      cur = t; cw = t.width; ch = t.height;
    }
  }
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const g = out.getContext('2d'); g.imageSmoothingEnabled = smooth !== false; g.imageSmoothingQuality = 'high';
  g.drawImage(cur, 0, 0, w, h);
  return out;
}
function skSave(canvas, o, base) {
  return new Promise((res, rej) => canvas.toBlob((b) => {
    if (!b) { rej(new Error('encode failed')); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = base + '.' + o.ext;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); res();
  }, o.mime, o.quality));
}

const ICONS = [[/preset|biome/i, 'preset'], [/variant|type|formula|core|geo/i, 'shape'], [/fold|space|symmetr/i, 'warp'], [/invers|sphere/i, 'lens'],
  [/wave|warp|noise/i, 'curve'], [/iter|detail|quality|render/i, 'detail'], [/colou?r|palette|gradient|surface|material/i, 'color'],
  [/light|shadow|glow|fog|atmos|environment|sky/i, 'light'], [/camera|view|lens/i, 'camera'], [/anim|key|sequenc|video|record|frame/i, 'anim'], [/post|tone|grade/i, 'post']];
const iconFor = (t) => (ICONS.find(([re]) => re.test(t)) || [0, 'dot'])[1];

// Name everything in the sections for the kit's setups (Simple / My setup / Full): each field by its param id (which
// doesn't shift when a panel gains a control), buttons and other blocks as items of their own, and headings and
// notes tied to the fields they belong to.
function nameItems(panel, sections) {
  for (const [id, rec] of panel.controls) {
    const c = rec.slider || rec.check || rec.select || rec.color; if (!c) continue;
    c.dataset.lv = id;
    let tip = ''; for (const p of PARAMS) { if (p.group !== rec.p.group) continue; if (p.section) tip = p.section; if (p.id === id) break; }
    c.dataset.tip = tip;
  }
  const CTRL = 'input[type=range], input[type=checkbox], input[type=color], select', used = new Set();
  const idsIn = (n) => [...(n.matches(CTRL) ? [n] : []), ...n.querySelectorAll(CTRL)].map((c) => c.dataset.lv || c.id).filter(Boolean);
  for (const S of sections) {
    let head = null, last = '';
    for (const n of [...S.el.children]) {
      const ids = idsIn(n);
      if (n.classList.contains('sub-head')) { head = n; n.dataset.with = ''; continue; }
      if (ids.length) { last = ids.join(' '); if (head) head.dataset.with += ' ' + last; continue; }
      if (n.matches('dialog, input')) continue;
      const btns = n.matches('button') ? [n] : [...n.querySelectorAll('button')];
      if (!btns.length && last) { n.dataset.with = last; continue; }   // a note or readout under a field
      const label = btns.length ? btns.slice(0, 4).map((b) => b.textContent.replace(/[^\p{L}\p{N}\s.()/&-]/gu, '').trim()).filter(Boolean).join(', ') : (n.title || n.textContent).trim().slice(0, 40);
      if (!label) continue;
      let id = 'b.' + S.id + '.' + label.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40); while (used.has(id)) id += '_'; used.add(id);
      n.dataset.item = id; n.dataset.itemLabel = label; n.dataset.tip = btns.length === 1 ? btns[0].title : '';
      if (head) head.dataset.with += ' ' + id;
      last = id;
    }
  }
}

export function initKit(o) {
  const SK = window.SnickerKit;
  const sections = [];
  for (const g of GROUPS) {
    const content = o.panel.group(g.id);
    if (!content) continue;
    content.classList.add('show');            // groups are never folded inside a palette
    content.id = content.id || 'grp-' + g.id;
    sections.push({ id: content.id, title: g.title, icon: iconFor(g.title), el: content });
  }
  // the dock footers: evolve / mutation grid, and the discovery string + project files
  const fl = $('footLeft'), fr = $('footRight');
  const nLeft = GROUPS.filter((g) => g.side === 'left' && o.panel.group(g.id)).length;   // after the formula groups
  if (fl) sections.splice(nLeft, 0, { id: 'footLeft', title: 'Evolve', icon: 'random', el: fl });
  if (fr) sections.push({ id: 'footRight', title: 'Discovery & project', icon: 'save', el: fr });
  const canvas = $('view'), rec = $('recVideo'), B = o.simpleBar;
  // the setups need the kit copy in core/kit (index.html loads it); the shared kit ignores `levels`
  nameItems(o.panel, sections);
  const file = (F.name || 'organon').toLowerCase();
  const levels = {
    simple: ['top.undo', 'top.export', 'bar.presets', 'bar.more', 'bar.evolve', 'bar.surprise', ...(B.btn.photo ? ['bar.photo'] : []), 'bar.view'],
    labels: { export: 'Save' },
    save: async (kit) => {
      try { const c = await o.save(); await skSave(c, { ext: 'png', mime: 'image/png' }, file); kit.toast('Saved ' + c.width + ' × ' + c.height); }
      catch (e) { kit.toast(e.message === 'busy' ? 'Still rendering' : 'Not saved: ' + e.message); }
    },
    items: [
      { id: 'bar.presets', label: 'Presets', group: 'Under the picture', tip: 'Every preset as a picture', els: [B.btn.presets] },
      { id: 'bar.more', label: 'More like this', group: 'Under the picture', tip: 'Eight variations to pick from', els: [B.btn.more] },
      { id: 'bar.evolve', label: 'Evolve', group: 'Under the picture', tip: 'Change the fractal a little', els: [B.btn.evolve] },
      { id: 'bar.surprise', label: 'Surprise me', group: 'Under the picture', tip: 'A brand-new random fractal', els: [B.btn.surprise] },
      ...(B.btn.photo ? [{ id: 'bar.photo', label: 'Photo', group: 'Under the picture', tip: 'A close-up photograph of the fractal', els: [B.btn.photo] }] : []),
      { id: 'bar.view', label: 'Reset view', group: 'Under the picture', tip: 'Shows once you have moved', els: [B.btn.view] },
      { id: 'hud', label: 'Render info', group: 'Under the picture', tip: 'Samples and size, in the corner', els: [$('hud')] },
      ...(o.lightsBtn ? [{ id: 'top.lights', label: 'Lights', group: 'Top bar', tip: 'Move the lights with the mouse', els: [o.lightsBtn] }] : []),
      ...(rec ? [{ id: 'top.rec', label: 'Record video', group: 'Top bar', els: [rec] }] : [])
    ],
    note: false   // every preset sets hundreds of values: "hidden in use" would always be on
  };
  const kit = SK.create({
    app: F.name, version: F.version,
    viewer: $('stage'),
    sections,
    presets: false, levels,
    accessory: '.reset-btn',   // each control's ↺ (reset to default) stays inside its field
    history: { undo: o.undo, redo: o.redo, state: o.history, keys: false },
    actions: {
      open: o.openProject,
      random: o.random,
      reset: o.resetAll,
      shelf: window.SnickerShelf && $('shelfBtn') ? () => $('shelfBtn').click() : null
    },
    export: {
      formats: ['png', 'jpg', 'webp'], maxSize: 8192,
      source: () => [canvas.width, canvas.height],
      run: async (opt) => {
        try { const c = await o.exportImage(opt.w, opt.h); await skSave(skFit(c, opt.w, opt.h), opt, (F.name || 'organon').toLowerCase()); kit.toast('Saved ' + opt.w + ' × ' + opt.h); }
        catch (e) { kit.toast(e.message === 'busy' ? 'Still rendering' : 'Export failed: ' + e.message); }
      }
    },
    keys: [['Drag / right-drag / middle-drag', 'Orbit / dolly / pan'], ['W A S D, Q / E', 'Fly'], ['Double-click', 'Focus on the surface'], ['Lights button', 'Drag the lights in the view (Shift keeps the depth, wheel: nearer or further)'], ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo']],
    about: (F.brand && F.brand.about) || ('3D fractal explorer on the Organon engine. Change any group, Evolve or Rebirth for new forms, and save the discovery string or a project file to come back to it. Created with help from Claude AI.')
  });
  window.__kit = kit;
  if (o.lightsBtn) kit.addTop(o.lightsBtn);
  if (rec) kit.addTop(rec);
  document.querySelectorAll('#stage .dock-tab').forEach((b) => { b.hidden = true; });
  const app = $('app'); if (app) app.hidden = true;
  kit.syncHistory();
  return kit;
}
