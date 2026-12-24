// Progressive WebGL1 renderer.
//
// Each frame renders ONE sample per pixel into a ping-pong accumulation buffer
// (float when the GPU allows). While anything changes the buffer restarts, so
// interaction costs the same as v1; when the view is still, samples pile up
// (anti-aliasing + converged depth-of-field) and rendering stops entirely at the
// sample cap, leaving the GPU idle instead of redrawing the same image forever.
//
// Formula code is compiled into specialised programs (see glsl.js). Programs are
// cached per spec key (the formula's spec key + render mode and optional code
// paths) and, where KHR_parallel_shader_compile exists,
// built off the main thread: the previous image stays up until the new one is
// ready instead of the page hitching.

import { VERT, DISPLAY_FRAG, fractalFrag } from './glsl.js';
import { F } from './formula.js';
import { EXP_SMOOTH_SOURCE } from './params.js';
import { compileProgram, finishProgram, setUniforms, detectAccumFormat, createTarget, deleteTarget } from './gl.js';
import { cameraBasis, lightWorldPos, extraLightPos } from './camera.js';
import { gradientSpec, gradientKey, gradientScale, buildGradientLUT, LUT_SIZE } from './gradients.js';
import { fractalRotation, mat3ToColumnMajor, hexToRgb, fract, mat3Mul, rotX, rotY, objectTransform, eulerDeg, transpose3 } from './vec.js';

// Panorama orientation: yaw about Y, then pitch about X.
export const envRotation = (yaw, pitch) => mat3Mul(rotX(pitch), rotY(yaw));

const G = 1.32471795724474602596; // plastic number → R2 sequence
const A1 = 1 / G, A2 = 1 / (G * G);

export function jitterFor(n) {
  if (n === 0) return [0, 0];
  return [fract(0.5 + A1 * n) - 0.5, fract(0.5 + A2 * n) - 0.5];
}

export function halton(i, b) {
  let f = 1, r = 0;
  while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); }
  return r;
}

export function lensFor(n) { return [halton(n + 1, 2), halton(n + 1, 3)]; }

// Scene-level uniforms from a parameter set. `scaleOverride` carries the pulse.
// Keys starting with "__" are program-selection data, not uniforms.
export function sceneUniforms(v, scaleOverride) {
  const cam = cameraBasis(v);
  const gspec = gradientSpec(v);
  const objT = objectTransform(v);
  const out = {
    __mode: v.renderMode,
    // Material code is compiled in only when something uses it (HAS_MAT).
    __mat: !!(v.matOn || (v.texMode | 0) > 0 || (v.creaseAmt || 0) > 0),
    // Materials & textures (glsl.js "Materials & textures").
    u_texMode: v.texMode | 0,
    u_texMap: v.texMap | 0,
    u_texScale: v.texScale ?? 1,
    u_texOff: [v.texOffX || 0, v.texOffY || 0],
    u_texMix: v.texMix ?? 1,
    u_texBlend: v.texBlend | 0,
    u_texBump: v.texBump ?? 1,
    u_texSharp: v.texSharp ?? 4,
    u_texBlur: v.texBlur || 0,
    u_texSlot: v.texSlot | 0,
    u_texFracStart: v.texFracStart | 0,
    u_texFracCube: v.texFracCube ?? 2,
    u_matOn: !!v.matOn,
    u_matAssign: v.matAssign | 0,
    u_matScale: v.matScale ?? 1,
    u_matOffset: v.matOffset || 0,
    u_matSplit: [v.matSplit1 ?? 0.34, v.matSplit2 ?? 0.67],
    u_matSoft: v.matSoft ?? 0.04,
    u_matRepeat: !!v.matRepeat,
    u_matA: [v.matAType | 0, v.matARough ?? 0.4, v.matAAmt ?? 0, v.matAMix || 0],
    u_matB: [v.matBType | 0, v.matBRough ?? 0.4, v.matBAmt ?? 0, v.matBMix || 0],
    u_matC: [v.matCType | 0, v.matCRough ?? 0.4, v.matCAmt ?? 0, v.matCMix || 0],
    u_matTintA: hexToRgb(v.matATint || '#ffffff'),
    u_matTintB: hexToRgb(v.matBTint || '#ffffff'),
    u_matTintC: hexToRgb(v.matCTint || '#ffffff'),
    u_matIor: v.matIor ?? 1.45,
    u_crease: v.creaseAmt || 0,
    u_creaseCol: hexToRgb(v.creaseCol || '#2a1408'),
    u_creaseRad: v.creaseRad ?? 1,
    __tonemap: v.renderMode === 1 ? 1 : v.tonemap, // path tracing outputs linear radiance
    u_ptBounces: v.ptBounces,
    u_ptRough: v.ptRough,
    u_ptMetal: v.ptMetal,
    u_ptSky: v.ptSky,
    u_ptSkyColor: hexToRgb(v.ptSkyColor),
    u_ptSun: v.ptSun,
    u_ptLightSize: v.ptLightSize,
    u_ptEmit: v.ptEmit,
    u_ptClamp: v.ptClamp,
    u_volDensity: v.volDensity,
    u_volThick: v.volThick,
    u_volGlow: v.volGlow,
    u_volStepMin: v.volStepMin,
    u_volSteps: v.volSteps,
    u_volLight: v.volLight,
    u_camPos: cam.eye,
    u_camRight: cam.right,
    u_camUp: cam.up,
    u_camForward: cam.forward,
    u_lens: v.lens,
    // Photo Look (1.13.0): the lens opening grows with the focus distance, so a close-up blurs like the whole view did.
    u_dof: v.photo && v.renderMode === 1 ? v.dofStrength * v.focalDist * 0.2 : v.dofStrength,
    ...photoUniforms(v),
    u_focalDist: v.focalDist,
    u_maxSteps: v.maxSteps,
    u_detail: v.detail,
    u_stepFactor: v.stepFactor,
    u_maxStep: v.maxStep || 0,
    u_maxDist: v.maxDist,
    u_missAsHit: v.missAsHit,
    u_debugView: v.debugView,
    u_envMode: v.envMode,
    u_envIntensity: v.envIntensity,
    u_envBlur: v.envBlur,
    u_envRot: mat3ToColumnMajor(envRotation(v.envYaw, v.envPitch)),
    u_envReflect: v.envReflect,
    u_envLight: v.envLight,
    u_envFog: v.envFog,
    u_fog: v.fog,
    u_volumetric: v.volumetric,
    u_brightness: v.brightness,
    u_vignette: v.vignette,
    u_colorShift: v.colorShift,
    u_colorSource: v.colorSource | 0,
    u_foldColW: v.foldColW ?? 1,
    u_colorIters: v.colorIters ?? 40,
    u_gradScale: gradientScale(gspec),
    __grad: gradientKey(gspec),
    __gradSpec: gspec,
    u_lightPos: lightWorldPos(v, cam),
    u_lightColor: hexToRgb(v.lightColor),
    // Light 2 / 3 (compiled in only when one is on: __xl).
    u_l2Pos: extraLightPos(v, cam, 2),
    u_l3Pos: extraLightPos(v, cam, 3),
    u_l2Col: hexToRgb(v.light2Color || '#ffb070').map(c => c * (v.light2Int ?? 0.8)),
    u_l3Col: hexToRgb(v.light3Color || '#6f8cff').map(c => c * (v.light3Int ?? 0.6)),
    u_lOn: [v.light2On ? 1 : 0, v.light3On ? 1 : 0],
    u_lShadow: [(v.light2Shadows ?? true) ? 1 : 0, (v.light3Shadows ?? true) ? 1 : 0],
    __xl: !!(v.light2On || v.light3On),
    // Repetition / arrays (HAS_REP) and Deep Zoom (DEEP_ZOOM) are compiled in only when on.
    __rep: (v.repMode | 0) > 0,
    __dz: !!v.deepZoom,
    // Exp-smoothing colour (HAS_EXPSM) is compiled in only while it is the colour source.
    __es: EXP_SMOOTH_SOURCE >= 0 && (v.colorSource | 0) === EXP_SMOOTH_SOURCE,
    u_expSmoothScale: v.expSmoothScale ?? 0.4,
    u_repMode: v.repMode | 0,
    u_repCount: [v.repCountX ?? 2, v.repCountY ?? 0, v.repCountZ ?? 2].map(n => Math.max(0, Math.round(n))),
    u_repSpace: [v.repSpaceX ?? 5, v.repSpaceY ?? 5, v.repSpaceZ ?? 5],
    u_repRingN: Math.max(2, Math.round(v.repRingN ?? 8)),
    u_repRingR: v.repRingR ?? 6,
    u_repRingAxis: v.repRingAxis ?? 1,
    u_repRingRotate: v.repRingRotate ?? true,
    u_repVar: [(v.repRotVar || 0) * Math.PI / 180, v.repScaleVar || 0, v.repColVar || 0, v.repSeed || 0],
    u_repPad: 1e-3 * Math.max(v.repMode === 2 ? (v.repRingR ?? 6) : Math.max(v.repSpaceX ?? 5, v.repSpaceY ?? 5, v.repSpaceZ ?? 5), 0.01),
    u_bgColor: hexToRgb(v.bgColor),
    u_ambient: v.ambient,
    u_stepAO: v.stepAO,
    u_aoStrength: v.aoStrength,
    u_shadows: v.shadows,
    u_groundType: v.groundType | 0,
    u_groundY: v.groundY ?? -2,
    u_groundCol: hexToRgb(v.groundColor || '#4a6b2e'),
    u_groundCol2: hexToRgb(v.groundColor2 || '#8fae4a'),
    u_groundScale: Math.max(0.01, v.groundScale ?? 1),
    u_groundBump: v.groundBump ?? 0.3,
    u_groundReflect: v.groundReflect ?? 0.6,
    u_groundRough: v.groundRough ?? 0.05,
    u_groundFade: v.groundFade ?? 0.3,
    u_groundShadows: v.groundShadows ?? true,
    // Ground frame: local-from-world = (Ry(yaw)·Rx(tiltX)·Rz(tiltZ))ᵀ.
    u_groundRot: mat3ToColumnMajor(transpose3(eulerDeg(v.groundTiltX, v.groundYaw, v.groundTiltZ))),
    u_groundRotInv: mat3ToColumnMajor(eulerDeg(v.groundTiltX, v.groundYaw, v.groundTiltZ)),
    u_groundOff: [v.groundOffX || 0, v.groundOffZ || 0],
    u_objInv: mat3ToColumnMajor(objT.inv),
    u_objPos: objT.pos,
    u_objScale: objT.s,
    u_shadowSoft: v.shadowSoft,
  };
  // The formula's own uniforms, plus __f: the data its program spec is built from.
  return Object.assign(out, F.uniforms(v, scaleOverride));
}

// Canonical specialisation for a scene: the formula's compiled code (its
// canonical spec) and the optional code paths. Anything else is a uniform.
export function specOf(scene, modeOverride) {
  return {
    f: F.spec(scene.__f ?? null),
    mode: (modeOverride ?? scene.__mode) | 0, mat: !!scene.__mat, xl: !!scene.__xl, rep: !!scene.__rep, dz: !!scene.__dz, es: !!scene.__es, ph: !!scene.__ph && ((modeOverride ?? scene.__mode) | 0) === 1, // Photo uses the one-loop tracer (ONE_MAP) in every app; otherwise that is for lean formulas only.
    ng: (!!F.lean || (!!scene.__ph && ((modeOverride ?? scene.__mode) | 0) === 1)) && !(scene.u_groundType | 0),
  };
}

export function specKey(sp) {
  return `${F.specKey(sp.f)}|m${sp.mode}${sp.mat ? '|mat' : ''}${sp.xl ? '|xl' : ''}${sp.rep ? '|rep' : ''}${sp.dz ? '|dz' : ''}${sp.es ? '|es' : ''}${sp.ng ? '|ng' : ''}${sp.ph ? '|ph' : ''}`;
}

function photoUniforms(v) {
  const on = !!v.photo && v.renderMode === 1, f = Math.max(v.focalDist || 1, 1e-6);
  return {
    __ph: on, __grain: on ? v.phGrain ?? 0 : 0,
    u_phTop: hexToRgb(v.phTop || '#8fa37a'), u_phBot: hexToRgb(v.phBot || '#1c2418'),
    u_phBokeh: v.phBokeh ?? 0, u_phDisc: v.phDisc ?? 1, u_phGlow: v.phGlow ?? 0, u_phDeep: Math.max(1e-6, (v.phDeep ?? 0.03) * f),
    u_phFlesh: hexToRgb(v.phFlesh || '#ffb38a'), u_phSkin: v.phSkin ?? 0, u_phSkinF: 90 / f, u_phWet: v.phWet ?? 0,
  };
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.live = { a: null, b: null, w: 0, h: 0, samples: 0 };
    this._init();
  }

  _init() {
    const gl = this.canvas.getContext('webgl', {
      antialias: false, alpha: false, depth: false, stencil: false,
      preserveDrawingBuffer: true, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL is not available in this browser.');
    this.gl = gl;
    this.envTex = null; // old context's texture is gone; envSource survives for re-upload
    this.matTex = null; // likewise matSource
    this.fTex = null;   // and fTexSource (formula texture, unit 4)
    this.fmt = detectAccumFormat(gl);
    this.parallel = gl.getExtension('KHR_parallel_shader_compile');
    this.texLod = !!gl.getExtension('EXT_shader_texture_lod');
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this._uploadEnv();
    this._uploadMat();
    this._uploadFormulaTex();
    this.programs = new Map(); // key → { ready, prog?, pending?, error? }
    this.display = compileProgram(gl, VERT, DISPLAY_FRAG);
    // The formula's default program is built synchronously so first paint is immediate.
    const sp0 = { f: F.defaultSpec, mode: 0, mat: false, xl: false, rep: false, dz: false, es: false, ng: !!F.lean };
    this.programs.set(specKey(sp0), { ready: true, prog: compileProgram(gl, VERT, fractalFrag(sp0, { texLod: this.texLod, mode: 0 })) });
    // Single oversized triangle covers the viewport.
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    this.live = { a: null, b: null, w: 0, h: 0, samples: 0 };
  }

  // Formula texture (unit 4, 1.6.0): data a formula computes on the CPU (Aktis: a voxel
  // distance field) as { w, h, data: Uint8Array RGBA }, or null. NEAREST and CLAMP, so the
  // formula decodes and filters it itself. Kept for re-upload after a context restore.
  // Returns false if the GPU can't hold it.
  setFormulaTexture(src) {
    if (src && (src.w > this.maxTex || src.h > this.maxTex)) return false;
    this.fTexSource = src || null;
    this._uploadFormulaTex();
    return true;
  }

  _uploadFormulaTex() {
    const gl = this.gl;
    if (this.fTex) { gl.deleteTexture(this.fTex); this.fTex = null; }
    const src = this.fTexSource;
    if (!src) return;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, src.w, src.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, src.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    this.fTex = tex;
  }

  // Rebuild every GPU resource after a context restore (environment included).
  restore() { this._init(); }

  // Environment image: a power-of-two canvas (see engine/environment.js) or
  // null to clear. Mipmapped so blur / diffuse lighting can sample coarse LODs;
  // REPEAT horizontally so a 360° panorama wraps seamlessly.
  setEnvironment(canvas, aspect = 2) {
    this.envSource = canvas || null;
    this.envAspect = canvas ? aspect : 2;
    this._uploadEnv();
  }

  _uploadEnv() {
    const gl = this.gl;
    if (this.envTex) gl.deleteTexture(this.envTex);
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (this.envSource) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, this.envSource);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    this.envTex = tex;
  }

  // Material texture (unit 3): a power-of-two canvas from engine/textures.js,
  // mipmapped and REPEAT-wrapped so it tiles. `aspect` = source width / height.
  setMaterialTexture(canvas, aspect = 1) {
    this.matSource = canvas || null;
    this.matAspect = aspect;
    this._uploadMat();
  }

  _uploadMat() {
    const gl = this.gl;
    if (this.matTex) gl.deleteTexture(this.matTex);
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (this.matSource) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, this.matSource);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.activeTexture(gl.TEXTURE0);
    this.matTex = tex;
    this.matSize = this.matSource ? this.matSource.width : 1;
  }

  get sampleCap() { return this.fmt.maxSamples; }

  // Returns the compiled program for a scene (optionally forcing a render
  // mode), or null while it is still compiling in the background. Throws if
  // compilation failed.
  program(scene, modeOverride) {
    const sp = specOf(scene, modeOverride);
    const key = specKey(sp);
    let e = this.programs.get(key);
    if (!e) {
      e = this._startCompile(sp);
      this.programs.set(key, e);
    }
    if (!e.ready) this._poll(e);
    if (e.error) throw e.error;
    return e.ready ? e.prog : null;
  }

  isCompiling() {
    for (const e of this.programs.values()) if (!e.ready && !e.error) return true;
    return false;
  }

  _startCompile(sp) {
    const gl = this.gl;
    const opts = { texLod: this.texLod, mode: sp.mode, mat: sp.mat, xl: sp.xl, rep: sp.rep, dz: sp.dz };
    if (!this.parallel) {
      try { return { ready: true, prog: compileProgram(gl, VERT, fractalFrag(sp, opts)) }; }
      catch (err) { return { ready: false, error: err }; }
    }
    // Kick off the compile without querying status (querying would block).
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const vs = mk(gl.VERTEX_SHADER, VERT);
    const fs = mk(gl.FRAGMENT_SHADER, fractalFrag(sp, opts));
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'a_pos');
    gl.linkProgram(prog);
    return { ready: false, pending: { prog, vs, fs } };
  }

  _poll(e) {
    const gl = this.gl, p = e.pending;
    if (!p || !gl.getProgramParameter(p.prog, this.parallel.COMPLETION_STATUS_KHR)) return;
    e.pending = null;
    try { e.prog = finishProgram(gl, p.prog, p.vs, p.fs); e.ready = true; }
    catch (err) { e.error = err; }
  }

  // Resolves when the program for `scene` is ready (used by offline export).
  async whenReady(scene) {
    while (!this.program(scene)) await new Promise(r => requestAnimationFrame(r));
  }

  makeAccumPair(w, h) {
    const gl = this.gl;
    return [createTarget(gl, w, h, this.fmt.type, this.fmt.linear), createTarget(gl, w, h, this.fmt.type, this.fmt.linear)];
  }

  resizeLive(w, h) {
    if (this.live.w === w && this.live.h === h && this.live.a) return;
    deleteTarget(this.gl, this.live.a);
    deleteTarget(this.gl, this.live.b);
    [this.live.a, this.live.b] = this.makeAccumPair(w, h);
    this.live.w = w; this.live.h = h; this.live.samples = 0; this.live.row = 0;
  }

  resetLive() { this.live.samples = 0; this.live.row = 0; }

  // Draw one sample of `scene` into `dst`, blending with `src`. Returns false
  // (and draws nothing) if the scene's program is still compiling.
  // Colour gradient LUT on texture unit 2; rebuilt only when its spec changes.
  _syncGradient(scene) {
    if (!scene.__gradSpec || scene.__grad === this.gradKey) return;
    const gl = this.gl;
    if (!this.gradTex) this.gradTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.gradTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, LUT_SIZE, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, buildGradientLUT(scene.__gradSpec));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); // periodic: blend across the seam
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
    this.gradKey = scene.__grad;
  }

  drawSample(scene, dst, src, { resolution, offset, sampleIndex, rows }) {
    const prog = this.program(scene);
    if (!prog) return false;
    const gl = this.gl;
    this._syncGradient(scene);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.gradTex);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.useProgram(prog.prog);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.envTex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.matTex);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.fTex);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    setUniforms(gl, prog, scene);
    setUniforms(gl, prog, {
      u_resolution: resolution,
      u_pixelOffset: offset,
      u_bufferSize: [dst.w, dst.h],
      u_jitter: jitterFor(sampleIndex),
      u_lensSample: lensFor(sampleIndex),
      u_prev: 0,
      u_env: 1,
      u_grad: 2,
      u_matTex: 3,
      u_texSize: this.matSize || 1,
      u_texAspect: this.matAspect || 1,
      u_envAspect: this.envAspect ?? 2,
      u_blend: 1 / (sampleIndex + 1),
      u_sampleIndex: sampleIndex,
    });
    if (rows) { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, rows[0], rows[2] || dst.w, rows[1]); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (rows) gl.disable(gl.SCISSOR_TEST);
    return true;
  }

  // Tone-map an accumulation texture into `dst` (null = canvas).
  drawDisplay(srcTex, dst, tonemap = 0, grain = 0, off = [0, 0]) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
    if (dst) gl.viewport(0, 0, dst.w, dst.h);
    else gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.useProgram(this.display.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    setUniforms(gl, this.display, { u_tex: 0, u_tonemap: tonemap, u_grain: grain, u_grainOff: off });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // One live progressive step. Returns true if a new sample was drawn.
  // `pixels` (optional, 1.9.0): draw at most about that many this time; a sample then takes several calls and
  // the result is true only once it is whole.
  stepLive(scene, maxSamples, pixels = 0) {
    const L = this.live;
    const cap = Math.min(maxSamples, this.fmt.maxSamples);
    if (L.samples >= cap) return false;
    const from = L.row || 0, n = pixels ? Math.min(L.h - from, Math.max(8, Math.ceil(pixels / L.w))) : L.h - from, rows = n < L.h ? [from, n] : null;
    if (!this.drawSample(scene, L.b, L.a, { resolution: [L.w, L.h], offset: [0, 0], sampleIndex: L.samples, rows })) return false;
    this.drawn = n * L.w;
    if (from + n < L.h) { L.row = from + n; return false; }
    L.row = 0;
    L.tonemap = scene.__tonemap | 0; L.grain = scene.__mode === 1 ? scene.__grain || 0 : 0;
    [L.a, L.b] = [L.b, L.a];
    L.samples++;
    return true;
  }

  presentLive() { this.drawDisplay(this.live.a.tex, null, this.live.tonemap | 0, this.live.grain || 0); }
}
