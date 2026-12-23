#!/usr/bin/env python3
"""Pictures for the preset gallery: python3 core/tools/thumbs.py <app folder> [preset key ...]

Opens the app in headless Chrome, applies each preset and saves <app>/thumbs/<key>.jpg (240 x 150).
With no keys it makes only the missing pictures; pass --all to redo every one.
Needs: pip install playwright pillow, and Google Chrome (set CHROME to its path). Run it after adding a preset.
"""
import base64, functools, http.server, io, os, sys, threading, time
from playwright.sync_api import sync_playwright
from PIL import Image

args = [a for a in sys.argv[1:] if not a.startswith('--')]
app = os.path.abspath(args[0]); keys = args[1:]
out = os.path.join(app, 'thumbs'); os.makedirs(out, exist_ok=True)

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=app))
threading.Thread(target=srv.serve_forever, daemon=True).start()
url = f'http://127.0.0.1:{srv.server_port}/'

RENDER = """async (key) => {
  const o = window.__organon, { renderImage } = await import('/core/engine/export.js'), { sceneUniforms } = await import('/core/engine/renderer.js');
  o.state.resetAll(); o.applyPreset(key);
  await new Promise(r => setTimeout(r, 300));                       // a preset's sky loads
  const v = o.state.values, scene = sceneUniforms(v);
  if (scene.__mode === 1) { scene.__mode = 0; scene.__tonemap = v.tonemap; }   // path traced: its quick surface preview, as in the mutation grid
  const c = await renderImage(o.renderer, scene, 240, 150, 3, {});
  return c.toDataURL('image/png').split(',')[1];
}"""
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'),
                          args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    g = b.new_page(viewport={'width': 320, 'height': 240}); g.set_default_timeout(900000)
    g.route('**/*', lambda r: r.continue_() if r.request.url.startswith((url, 'blob:', 'data:')) else r.abort())
    g.goto(url); g.wait_for_function('window.__organon && __organon.renderer.live.samples > 0')
    g.evaluate("() => { window.requestAnimationFrame = (f) => f.name === 'frame' ? 0 : setTimeout(() => f(performance.now()), 0); }")   # no live rendering meanwhile
    every = g.evaluate("Object.keys(__organon.formula.presets)")
    todo = keys or [k for k in every if '--all' in sys.argv or not os.path.exists(f'{out}/{k}.jpg')]
    for k in todo:
        t = time.time(); im = Image.open(io.BytesIO(base64.b64decode(g.evaluate(RENDER, k)))).convert('RGB')
        
        im.save(f'{out}/{k}.jpg', quality=82, optimize=True, progressive=True); print(k, f'{time.time() - t:.1f}s', flush=True)
    b.close()
