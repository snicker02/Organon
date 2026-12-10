// snicker-kit (the shared snicker02 desktop controls, loaded by the app from snicker02.github.io): every panel group
// becomes a kit section — a floating palette beside the viewer on desktop, a tab under it on phones — and the kit's
// fields drive the panel's own inputs, so the Panel and the state store work as before. The left and right docks
// and Organon's phone tabs are not used while the kit is on.
import { GROUPS } from '../engine/params.js';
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
  const canvas = $('view');
  const kit = SK.create({
    app: F.name, version: F.version,
    viewer: $('stage'),
    sections,
    presets: false,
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
    keys: [['Drag / right-drag / middle-drag', 'Orbit / dolly / pan'], ['W A S D, Q / E', 'Fly'], ['Double-click', 'Focus on the surface'], ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo']],
    about: (F.brand && F.brand.about) || ('3D fractal explorer on the Organon engine. Change any group, Evolve or Rebirth for new forms, and save the discovery string or a project file to come back to it. Created with help from Claude AI.')
  });
  window.__kit = kit;
  const rec = $('recVideo'); if (rec) kit.addTop(rec);
  document.querySelectorAll('#stage .dock-tab').forEach((b) => { b.hidden = true; });
  const app = $('app'); if (app) app.hidden = true;
  kit.syncHistory();
  return kit;
}
