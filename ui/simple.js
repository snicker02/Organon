// Simple view: presets as pictures, and a short bar under the fractal (Presets, More like this, Evolve,
// Surprise me, Reset view). kitglue.js hands these to the kit as items of the Simple / My setup / Full setups,
// so this file only builds them; which ones show is the kit's business.

const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
const svg = (d) => `<svg viewBox="0 0 20 20" aria-hidden="true">${d}</svg>`;
const ICON = {
  presets: svg('<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="11" y="3" width="6" height="6" rx="1"/><rect x="3" y="11" width="6" height="6" rx="1"/><rect x="11" y="11" width="6" height="6" rx="1"/>'),
  more: svg('<circle cx="10" cy="10" r="2.6"/><circle cx="4" cy="5" r="1.6"/><circle cx="16" cy="5" r="1.6"/><circle cx="4" cy="15" r="1.6"/><circle cx="16" cy="15" r="1.6"/>'),
  evolve: svg('<path d="M4 16c0-6 4-9 12-12-1 8-4 12-10 12M4 16c2-4 4-6 7-7.5"/>'),
  surprise: svg('<rect x="3.5" y="3.5" width="13" height="13" rx="2.5"/><path d="M7 7h.01M13 7h.01M10 10h.01M7 13h.01M13 13h.01" stroke-width="2.2"/>'),
  photo: svg('<path d="M3 6.500h3L7.500 4.500h5L14 6.500h3v9H3z"/><circle cx="10" cy="10.800" r="2.800"/>'),
  view: svg('<path d="M4 10a6 6 0 106-6H6M8.5 1.500L6 4l2.5 2.5"/>'),
};

// Pictures of the presets, made ahead of time (tools/thumbs.py): <app>/thumbs/<preset key>.jpg
export class PresetGallery {
  // groups: [[label, [key, …]], …]; presets: key → { label, credit? }; onPick(key); current() → key
  constructor({ stage, groups, presets, dir = 'thumbs/', version = '', onPick, current }) {
    Object.assign(this, { groups, presets, dir, version, onPick, current });
    this.isOpen = false;
    const root = this.root = el('div', 'pg hidden');
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Presets');
    const close = this.closeBtn = el('button', 'pg-x', '✕'); close.type = 'button'; close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => this.close());
    const head = el('div', 'pg-head'); head.append(el('b', '', 'Presets'), close);
    this.list = el('div', 'pg-list');
    root.append(head, this.list);
    stage.append(root);
    this.list.addEventListener('click', (e) => { const b = e.target.closest('.pg-t'); if (b) { this.close(); this.onPick(b.dataset.key); } });
    window.addEventListener('keydown', (e) => { if (this.isOpen && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); } }, true);
  }
  _fill() {   // built on first use, so the pictures aren't loaded until someone looks
    if (this.list.firstChild) return;
    for (const [label, keys] of this.groups) {
      const g = el('div', 'pg-g'); g.append(el('h3', '', '')); g.firstChild.textContent = label;
      const row = el('div', 'pg-row');
      for (const key of keys) {
        const p = this.presets[key], b = el('button', 'pg-t'), im = el('img'), name = el('span');
        b.type = 'button'; b.dataset.key = key; if (p.credit) b.title = p.credit;
        im.loading = 'lazy'; im.alt = ''; im.width = 256; im.height = 160;
        im.addEventListener('error', () => im.remove());   // a preset without a picture still shows its name
        im.src = this.dir + encodeURIComponent(key) + '.jpg' + (this.version ? '?v=' + this.version : '');
        name.textContent = p.label;
        b.append(im, name); row.append(b);
      }
      g.append(row); this.list.append(g);
    }
  }
  open() {
    this._fill(); this.isOpen = true; this.root.classList.remove('hidden');
    const cur = this.current && this.current();
    this.list.querySelectorAll('.pg-t').forEach((b) => { const on = b.dataset.key === cur; b.classList.toggle('cur', on); if (on) b.scrollIntoView({ block: 'center' }); });
    this.closeBtn.focus({ preventScroll: true });
  }
  close() { this.isOpen = false; this.root.classList.add('hidden'); }
}

// actions: { presets, more, evolve, surprise, view }. Returns { bar, btn } with a button per action.
export function buildBar(stage, actions) {
  const bar = el('div', 'org-bar'), btn = {};
  const add = (id, label, title) => {
    const b = btn[id] = el('button', 'org-b', ICON[id] + `<span>${label}</span>`);
    b.type = 'button'; b.title = title; b.addEventListener('click', actions[id]); bar.append(b);
  };
  add('presets', 'Presets', 'Start from a ready-made fractal');
  add('more', 'More like this', 'See eight variations of this fractal and pick the one you like');
  add('evolve', 'Evolve', 'Change this fractal a little');
  add('surprise', 'Surprise me', 'A brand-new random fractal');
  if (actions.photo) add('photo', 'Photo', 'Photograph this fractal up close, with real lens blur; press again to go back');
  add('view', 'Reset view', 'Go back to where this fractal started');
  btn.view.hidden = true;
  stage.append(bar);
  return { bar, btn };
}
