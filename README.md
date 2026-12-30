# Organon v1.14.1

**Organon** (ὄργανον, Greek for "instrument") is the shared engine behind Brad's 3D fractal explorers: [Kyma](https://github.com/snicker02/Kyma) (Amazing Surf) and [Eidos](https://github.com/snicker02/Eidos) (Kaleidoscopic IFS). It is a progressive WebGL1 raymarcher plus the app shell around it. It has no dependencies and no build step.

Organon handles everything that doesn't depend on the formula:

- Rendering: surface, path traced and volumetric modes, progressive accumulation and tiled export.
- Scene: camera, Deep Zoom, lighting with three lights, environment / HDR panoramas, ground plane, materials and textures, repetition / arrays, and the object transform.
- UI: docked panels, mobile tabs, per-input reset-to-default, Evolve / Rebirth / mutation grid, and undo / redo.
- Animation and export: the keyframe sequencer, PNG and PNG frames, WebM **and** MP4 video, project files and discovery links.
- Mandelbulber `.fract` import for everything except the formula itself.

An app is **one formula module** plus this engine, added as a git submodule at `core/`.

## Using it in an app

```
MyApp/
  index.html        links core/css/style.css and main.js (copy template/index.html)
  main.js           import './formula/index.js'; import './core/app.js';
  formula/          the formula module (copy template/formula/ to start)
  tests/
  core/             ← git submodule → github.com/snicker02/Organon
```

```bash
# once, in the app repo
git submodule add https://github.com/snicker02/Organon.git core
git commit -m "Use Organon engine as submodule"

# cloning an app
git clone --recurse-submodules https://github.com/snicker02/Kyma.git
#   (already cloned without it?  git submodule update --init)

# moving an app to a newer engine (do it on a PR branch)
git submodule update --remote core
git commit -am "Bump Organon to v1.1.0"
```

GitHub Pages builds public submodules, as long as `.gitmodules` uses an `https://` URL. Each app is pinned to an exact engine commit, so a change to Organon never reaches a live app until that app bumps the submodule.

Run an app locally with `python3 -m http.server 8000` from the app's root. ES modules don't load from `file://`.

## The formula contract

`formula/index.js` builds a formula object and passes it to `installFormula()` (from `engine/formula.js`). Its `params.js` calls `defineParams()` when the module loads, and every engine module reads the formula through the live binding `F`. Engine modules only read `F` inside functions, never at load time, so the import order is just:

```js
import './formula/index.js'; // defineParams() + installFormula()
import './core/app.js';      // the app shell
```

### Parameters (`engine/params.js`)

```js
defineParams({
  groups: [{ id: 'presets', side: 'left', title: 'Presets', accent: true, open: true }, …, { id: 'iter', … }],
  params: [ …formula params…, ...marchParams() ],
  scene: { override: { rotX: { def: 0.6 } }, after: { foldColW: [ …extra colour weight… ] }, remove: [] },
});
```

- The formula owns the **left** dock. It must include a `presets` group (the preset menu and importer go there) and an `iter` group. `marchParams(overrides)` gives the shared ray-march controls: Max Ray Steps, Surface Detail, Step Factor, Max Step, Max Distance, stranded rays and Debug View.
- Organon owns the **right** dock (`SCENE_GROUPS` / `SCENE_PARAMS`). `scene.override` changes fields of right-dock params (a default view, extra colour-source options, labels). `scene.after` inserts params after a given id, and `scene.remove` drops params.
- The field reference (`type`, `gate` / `gateEq`, `row`, `section`, `fine`, `interp`, `mutate` …) is at the top of `engine/params.js`.

### The formula object

| Key | What it is |
|---|---|
| `id`, `name`, `version` | e.g. `'kyma'`, `'Kyma'`, `'2.22.0'`. `id` is the default for storage keys and download names. |
| `brand` | Optional overrides: `storagePrefix`, `filePrefix`, `globalName` (the `window.<name>` test hook), `discoveryPrefix` (default `<ID>1:`), `projectApp`, `legacyDockKey`. |
| `glsl.uniforms` | GLSL uniform declarations for the formula. |
| `glsl.source(spec)` | GLSL helpers plus **`float mapLocal(vec3 p, out float trap)`**: the distance in the fractal's own frame, with `trap` = orbit trap (min \|z\|²) or the colour index. |
| `glsl.defines(spec)` | `#define` lines that specialise the program (e.g. `#define SURF_VARIANT 3\n`). |
| `uniforms(v, scaleOverride)` | Formula uniform values from the state `v`, plus `__f`: the raw data its program spec is built from. `scaleOverride` carries the Scale Pulse. |
| `spec(raw)` | The canonical program spec from `__f`. Normalise away anything the program doesn't use, so it doesn't multiply the number of compiled programs. |
| `specKey(spec)` | A unique string per compiled program. |
| `defaultSpec` | The program compiled synchronously at start-up, for an immediate first paint. |
| `localDE(v, scaleOverride)` | The CPU port of `mapLocal`: `p → { d, trap }`. Organon adds the object transform, repetition and marching (`engine/de.js`). It is used for autofocus, Rebirth, Auto-fix Cut-offs and Auto Shell. |
| `presets` | `{ key: { label, group?, v: { …values } } }`. |
| `presetGroups` | `[[menu label, key => bool], …]`. |
| `presetReset` | Optional regex of extra param ids that are reset to defaults when a preset is applied, unless the preset sets them. |
| `firstPreset` | Optional preset key to open on a first visit (one without a shared link). |
| `rebirth` | `{ candidate(current) → values, target: { hit, lo, hi } }`. Organon scores each candidate for visibility. |
| `migrateLegacy(obj)` | Optional: maps renamed params from older links and projects. |
| `importFract({ S, m, notes })` | Optional Mandelbulber import of the formula's own parameters. It returns `{ ok: true, formula, params }` or `{ ok: false, error }`. `S` is the parsed file and `m` = `S.main_parameters`. Helpers `num`, `vec`, `bool`, `nums`, `fractalAnglesFor` and `mbRotation2` come from `engine/mbimport.js`. Organon then does iterations, camera, transform, light, background, materials and ground. |
| `importTitle` | Tooltip for the import button. |
| `setupUI(ctx)` | Optional: extra panel UI (descriptions, helper buttons). `ctx = { state, panel, el, toast, pushHistory, pushSnapshot }`. |
| `shaderFallback` | `{ message, values() }`: what to switch to if this GPU can't build a program. |

### What `mapLocal()` can use and must set

The shader is assembled as follows: defines → render-mode uniforms → `glsl.uniforms` → camera / shading / environment / colour / light uniforms → core globals → `glsl.source(spec)` → the shared tail (object transform, repetition, `map()`, normals, AO, shadows, ground, materials and the three render mains). See the comment at the top of `engine/glsl.js`.

- Uniforms: everything in `sceneUniforms()` (`engine/renderer.js`), including `u_colorSource`, `u_foldColW` and `u_colorIters`.
- Globals to write: `g_boxCol` / `g_sphCol` (fold counts for colour and the material "Fold Count" key) and `g_colOn`. Under `#ifdef HAS_MAT`, also the texture probe `g_texProbe`, `g_texDone`, `g_texZ` and `g_orbit` (see Kyma's or Eidos's `mapLocal` for the pattern).
- **Exp smoothing colour (optional, 1.1.0).** Opt in with `defineParams({ scene: { expSmooth: true } })` and call `expSmoothStep(r2)` once per iteration in `mapLocal`, with `r2` the iteration's \|z\|² (Kali uses the value the sphere fold tests). Organon then appends **Exp smoothing** as the last Color Source (index `EXP_SMOOTH_SOURCE` in `engine/params.js`), shows Color Iterations and **Smoothing Colour ×** for it, and compiles the code in only while it is selected (`HAS_EXPSM`, spec key `|es`). It sums `exp(−1/|r²ₙ − r²ₙ₋₁|)` over the iterations where `g_colOn` is 1 and replaces the colour index with that sum, which gives soft continuous bands that follow how the surface curls (Kali's `KboxExpSmooth.frag` in Fragmentarium). When it isn't selected, `expSmoothStep()` is an empty function the compiler drops.
- **Formula texture (optional, 1.6.0).** `setupUI(ctx)` gets `ctx.setFormulaTexture({ w, h, data })` (RGBA8 `Uint8Array`, or `null` to clear) and `ctx.redraw()`. The texture is bound on unit 4 with NEAREST filtering and CLAMP wrapping, and is re-uploaded after a context restore. Declare `uniform sampler2D u_fTex;` in `glsl.uniforms` and return `u_fTex: 4` from `uniforms(v)`. `setFormulaTexture` returns `false` if the texture is larger than `MAX_TEXTURE_SIZE`.
- The distance estimate must be conservative. If it can overshoot, say so in the UI and lower Step Factor.
- **Loose-bound opt-ins (optional, 1.3.0).** Some DEs are only a lower bound away from the surface, far below the true distance (Aktis: box bounds divided by the Lipschitz bound of each warp). Rays crawl there and run out of steps, and effects that read the DE's size draw the bound's shape. A formula can emit these from `glsl.defines(spec)`:
  - `STRANDED_AS_MISS`: a primary or path-traced ray that runs out of steps found no surface. It finishes against the ground alone (the ground's distance is exact) or goes to the sky, and the haze over the skipped stretch is added analytically. *Shade Stranded Rays as Surface* is ignored.
  - `VOL_BY_LENGTH` with `VOL_LEN_K <k>`: the Volumetric haze is integrated by path length (sampled mid-step) instead of weighting small DE values. `k` scales it.
  - `SHADOW_HARD`: soft shadows use occlusion only. The `k·h/t` penumbra term reads the DE's size.
  - `NORMAL_PIX <k>` (1.4.0): fractal normals are estimated over at least `k` pixels at the hit distance. `k` may be a uniform the formula declares. This is for surfaces built from sub-pixel facets (Aktis leaf boxes), where finer normals alias into moiré that crawls as the view turns.
  - `HIT_PIX <k>` (1.5.0): a fractal hit is taken where the DE falls below `k` pixels at the hit distance, not at the usual tiny epsilon. The ray stops on the level set about `k` pixels out, so sub-pixel facets merge into one smooth offset surface instead of a staircase. A staircase seen at a grazing angle aliases into moiré fringes that move with the view. `k` may be a uniform. Ground hits keep the usual epsilon. Applies in the surface and path-traced modes. Pair it with `NORMAL_PIX` ≥ `HIT_PIX`.
  - `NORMAL_MIN <e>` (1.6.0): fractal normals are estimated over at least `e` world units. This is for DEs sampled from a grid (a voxel cell), whose trilinear facets would otherwise show.

  Formulas that emit none of them compile exactly as before.

## Template

`template/` is a minimal working app: a plain Mandelbox (box fold, sphere fold, scale, Julia). Copy it to start a new formula app. It shows the whole contract in about 250 lines.

## Tests

```
node tests/run.mjs        # engine logic + the template formula (shader assembly, glslangValidator if installed)
```

Each app also has its own suite (`tests/run.mjs`, and `tests/browser.mjs` with Playwright + Chrome), which tests the formula on the engine it pins.

## Versions

Organon uses semantic versioning. A minor version adds to the contract and a major version changes it. `ENGINE_VERSION` is in `app.js`, and the app's version badge tooltip shows both.

- **1.0.0** (Nov 2026): extracted from Kyma 2.21.0 and Eidos 1.3.0. Kyma and Eidos render pixel-identical images on it.
- **1.1.0** (Nov 2026): optional **Exp smoothing** colour source (`scene.expSmooth`, `expSmoothStep()`). Apps that don't opt in render identically; their shaders gain only two unused globals and an empty function. Also fixes `fractalAnglesFor()` at gimbal lock (β = ±90°), which mis-converted some Mandelbulber rotations.
- **1.2.0** (Nov 2026): **Iris library** gradient, appended as the last entry so saved indices don't move (`IRIS_GRADIENT`). The Color panel gets **Iris Library…** (the shared `snicker02.github.io/shared/gradients.js` picker, loaded on demand) and **🎲 Random** (uniform over the whole library). A pick is stored in the scene as `gradIris` (base64 RGB×256), with `gradIrisName` and `gradIrisId`, so it renders without the library. Shader cost is unchanged: it fills the same 256-texel LUT. Also new: `RANDOM_GRADIENTS`, the gradients that need no extra data. Randomisers should pick from it, because Custom / Imported / Iris otherwise land on an empty gradient. Kyma 2.24.0 does; Eidos and Pyxis should switch when they bump.
- **1.3.0** (Dec 2026): opt-in shader defines for formulas whose DE is only a loose bound away from the surface (`STRANDED_AS_MISS`, `VOL_BY_LENGTH` / `VOL_LEN_K`, `SHADOW_HARD`; see the formula contract). With none of them defined, the generated shader is unchanged, so Kyma, Eidos and Pyxis render identically.
- **1.4.0** (Dec 2026): opt-in `NORMAL_PIX` (normals over at least k pixels), for the surface and path-traced modes. With it undefined the shader is unchanged.
- **1.5.0** (Dec 2026): opt-in `HIT_PIX` (hit the level set k pixels out). With it undefined the shader is unchanged.
- **1.14.1** (Dec 2026): Credits section for Krzysztof Marczak (Mandelbulber); the template's credit line names him. No code changes.
- **1.14.0** (Dec 2026): Photo Look works for every formula: Photo programs use the one-loop tracer whether or not the formula is `lean`, and draw in time-sized bands. Presets picked while Photo is on start from the normal look. 1.9.0 to 1.13.0 were first made in Borderland's copy.
- **1.13.0** (Dec 2026): Photo Look (`photo`, `ph*` params; `engine/photo.js`; `HAS_PHOTO` in `glsl.js`): backdrop with out-of-focus lights, light through thin parts, surface grain, wet sheen, film grain, focus that follows the subject and a light meter. Light through thin parts and the surface need the one-loop tracer (`lean: true`, no ground or materials). Compiled in only while Photo is on.
- **1.12.0** (Dec 2026): lights can be moved in the view (`ui/lights.js`, param `showLights`): drag a handle, click to place, colours and on/off in a small bar, by mouse, touch or arrow keys. It replaces the light markers, and *Click on View* uses it. `ONE_MAP` now covers Light 2 and 3, in the surface and path-traced modes.
- **1.11.0** (Dec 2026): `lean` formulas path-trace in one loop with a single `map()` call (`ONE_MAP`, when the ground, materials, extra lights and Deep Zoom are off): on an RTX 4090 a build went from about 19 to 3 s and rendering takes about half the time. Bounced light uses 1.6× steps. Export batches are about 80 ms, and still exports show the time left.
- **1.10.0** (Dec 2026): opt-in `HIT_REFINE`. A ray that steps past the hit distance searches back to the exact crossing (surface, ground, materials and path-traced modes), so surfaces have no rings or specks from uneven stopping depths. Step Factor counts as 1 at most. `STEP_SCALE` names the formula's own step shortening: rays get more steps to match (up to `MARCH_MAX`), and Step AO counts shortened steps as parts of one, so the picture no longer changes with the step size.
- **1.9.1** (Dec 2026): image, frame and offline video renders draw each sample a band of rows at a time and size each batch from measured GPU time (about 40 ms). Before, whole 512×512 tiles were queued by animation-frame timing, which hides a backlog: heavy path-traced exports froze the page and could reset the GPU. `renderImage` takes `onCompile`, can be cancelled while a shader builds, and keeps going in a hidden tab.
- **1.9.0** (Dec 2026): opt-in `lean: true` on the formula object. A per-frame pixel budget follows the GPU's speed: while the picture changes the live view renders smaller, and once still it renders at full size a band of rows at a time (needs a `smoothMove` bool param). The ground plane is compiled out while it is off (`NO_GROUND`). `HAS_BOUND` (with `bool leftBound(vec3 p, vec3 rd)` in the formula) ends shadow rays that leave the fractal. In the plain surface mode the march, normal, AO and shadow share one loop with a single `map()` call (`ONE_MAP`), and the start-up program is that one: on Direct3D 11 (RTX 4090) a build went from 24 s to 0.55 s. `HAS_RAW` lets a formula shorten its steps without darkening shadows, AO or glow: it writes its true distance to `g_raw`. `SHADOW_STEPS` sets the shadow ray's step limit. Normals use one DE call site for every app, for faster shader builds; `HIT_PIX` no longer applies in Deep Zoom.
- **1.8.0** (Dec 2026): **Simple / My setup / Full** and preset pictures.
  - `kit/` is Organon's copy of snicker-kit with the three setups. An app opts in by loading `core/kit/snicker-kit.css` and `core/kit/snicker-kit.js` in `index.html` instead of the shared ones. With the shared kit, or none, the app looks as before.
  - Simple shows a bar under the fractal: **Presets**, **More like this** (the mutation grid with only Back, New set and Done), **Evolve**, **Surprise me** (Rebirth) and, once you have moved, **Reset view** (back to where this fractal started). Undo, a one-press **Save**, Theme, Shelf, Fullscreen and Help stay in the top bar.
  - Preset pictures: set `thumbs: 'thumbs/'` in the formula and make them with `python3 core/tools/thumbs.py <app folder>` (`ui/simple.js` shows them). A preset without a picture shows its name.
  - **Evolve** now checks its result like the grid does (camera outside the surface, some surface in view; up to 6 tries).
- **1.7.2** (Dec 2026): fix: under the snicker-kit the preset list opened with white names on a white menu. The names are now dark.
- **1.7.1** (Dec 2026): fix: with the snicker-kit the viewer was black. The stage's size containment collapsed it to 0 px tall inside the kit's view; it now fills the view. The key-hint strip is hidden there (it sat under the palettes; the kit's Help lists the keys).
- **1.7.0** (Dec 2026): **snicker-kit**. When the app's `index.html` loads the shared snicker02 desktop controls (`https://snicker02.github.io/snicker-kit.js` + `.css`), every panel group becomes a kit section: a floating palette beside the viewer on desktop, a tab under it on phones (`ui/kitglue.js`). The kit's top bar has Open (project), Export (any size, through the tiled multi-sample renderer), Undo / Redo, Random (Rebirth), Reset, Record Video and Shelf; each control's ↺ stays inside its field. Without the kit, the docks and phone tabs work as before. Gated controls now also set `hidden`.
- **1.6.0** (Dec 2026): formula texture on unit 4 (`ctx.setFormulaTexture`, `ctx.redraw`) and the opt-in `NORMAL_MIN`. Apps that use neither render identically. Unit 4 is bound to nothing for them.

## Credits

- **Krzysztof Marczak** and contributors for [Mandelbulber](https://github.com/buddhi1980/mandelbulber2). Organon's `.fract` import, rotation order (`fractalRotation`, `fractalAnglesFor`), fold colouring and several renderer features follow Mandelbulber; the maths is re-implemented, not the GPL code. Every app on Organon credits him in its credit line and README.

## License

MIT — see [LICENSE](LICENSE).

Created with help from Claude AI.
