// Offline high-quality rendering: tiled + multi-sample, never one huge draw.
//
// The image is built from 512×512 tiles, and each sample of a tile is drawn a band of rows at a time (1.9.1).
// After each small batch the GPU is waited for and timed, and the next batch is sized to about 80 ms from that.
// So a heavy scene (path tracing, volume) can neither freeze the page nor run into the Windows GPU watchdog
// (TDR), which resets the driver when a draw or a backlog of draws takes seconds. Animation-frame timing can't be
// used for this: the browser keeps its rhythm while the GPU's queue grows.

import { createTarget, deleteTarget } from './gl.js';

export class Cancelled extends Error { constructor() { super('Cancelled'); } }

const TILE = 512, GOAL = 80; // ms of GPU work between waits
// A hidden tab gets no animation frames; the timer keeps the render going there.
const nextFrame = () => new Promise(r => { const t = setTimeout(r, 120); requestAnimationFrame(() => { clearTimeout(t); r(); }); });

export async function renderImage(renderer, scene, W, H, samples, { onProgress, isCancelled, onCompile } = {}) {
  const gl = renderer.gl;
  const check = () => {
    if (gl.isContextLost()) throw new Error('the GPU was reset during the render');
    if (isCancelled && isCancelled()) throw new Cancelled();
  };
  while (!renderer.program(scene)) { onCompile && onCompile(); await nextFrame(); check(); } // the specialised program may still be compiling
  const [A, B] = renderer.makeAccumPair(TILE, TILE);
  const out8 = createTarget(gl, TILE, TILE, gl.UNSIGNED_BYTE, false);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const buf = new Uint8Array(TILE * TILE * 4), one = new Uint8Array(4);
  samples = Math.max(1, Math.min(samples, renderer.sampleCap));

  const total = W * H * samples;
  let done = 0, group = 0, budget = 8 * TILE, cost = 0, t0 = performance.now(), yielded = t0;
  // Wait for the GPU (reading a pixel does), then size the next batch from the time this one took. `cost` (ms per
  // pixel) falls slowly, so one easy stretch of background doesn't lead to a huge batch on the fractal after it.
  const sync = async first => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, out8.fb);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
    const now = performance.now();
    cost = Math.max((now - t0) / group, cost * 0.6);
    budget = Math.max(TILE, Math.min(GOAL / cost, group * 2, first ? 65536 : 64 * TILE * TILE));
    group = 0;
    check();
    if (now - yielded > 25) {
      onProgress && onProgress(done / total);
      await nextFrame();
      check();
      yielded = performance.now();
    }
    t0 = performance.now();
  };

  try {
    for (let y = 0; y < H; y += TILE) {
      for (let x = 0; x < W; x += TILE) {
        const tw = Math.min(TILE, W - x), th = Math.min(TILE, H - y);
        let src = A, dst = B;
        budget = Math.min(budget, 65536); // new tile: what it costs isn't known yet
        for (let s = 0; s < samples; s++) {
          for (let row = 0; row < th;) {
            const n = Math.min(th - row, Math.max(1, Math.floor((budget - group) / tw)));
            renderer.drawSample(scene, dst, src, { resolution: [W, H], offset: [x, y], sampleIndex: s, rows: [row, n, tw] });
            row += n; group += n * tw; done += n * tw;
            if (group + tw > budget) await sync(s === 0);
          }
          [src, dst] = [dst, src];
        }
        renderer.drawDisplay(src.tex, out8, scene.__tonemap | 0, scene.__mode === 1 ? scene.__grain || 0 : 0, [x, y]);
        gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        check(); // a lost context reads back black: never save that
        const img = ctx.createImageData(tw, th);
        for (let r = 0; r < th; r++) {
          const srcRow = r * tw * 4;
          const dstRow = (th - 1 - r) * tw * 4; // readPixels is bottom-up
          for (let c = 0; c < tw * 4; c += 4) {
            img.data[dstRow + c] = buf[srcRow + c];
            img.data[dstRow + c + 1] = buf[srcRow + c + 1];
            img.data[dstRow + c + 2] = buf[srcRow + c + 2];
            img.data[dstRow + c + 3] = 255;
          }
        }
        ctx.putImageData(img, x, H - y - th);
      }
    }
    onProgress && onProgress(1);
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    deleteTarget(gl, A); deleteTarget(gl, B); deleteTarget(gl, out8);
  }
  return canvas;
}

export const canvasToPngBlob = canvas => new Promise((res, rej) =>
  canvas.toBlob(b => (b ? res(b) : rej(new Error('PNG encode failed'))), 'image/png'));

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
