# `.fpvmap` Engine & Map-Builder Authoring Notes

Captured 2026-12-30 from implementing `FpvMapWorldBackend` (Three.js WebGPU / WebGL2 fallback) and validating multi-asset `.fpvmap` conversions. Use this as technical input when designing and building `MAP-BUILDER-AGENT` (see [ROADMAP.md](../ROADMAP.md)).

## 1. Container & Security Contract (`.fpvmap` v1)

- **Archive format:** Single ZIP file (`STORE` or `DEFLATE`; `DEFLATE` level 6 typically cuts GLB-heavy maps by 20–55%).
- **Size safety cap:** `512 MiB` hard cap on both the archive and per-entry inflated size (streaming DEFLATE guard against ZIP bombs).
- **Zero external dependencies:** `parseFpvMap` rejects any GLB with external `buffers[].uri` or `images[].uri`. Every texture, mesh, and optional layer must live inside the `.fpvmap` archive.
- **Required manifest fields:** `formatVersion: 1`, `id`, `name`, `coordinateSystem: "y-up-meters"`, `spawns[]` (at least one), `environment`, `life`, and `assets.world`.

## 2. Coordinates, Transforms & Spawn Verification

- **Coordinate system:** Strict Three.js `y-up-meters` (`+X` East, `+Y` Up, `-Z` North). `headingDeg` is clockwise from North (`0` = `-Z`, `90` = `+X`, `180` = `+Z`, `270` = `-X`).
- **Evaluate full node hierarchies:** Imported DCC/FBX-to-GLB scenes often wrap geometry in nested Z-up ↔ Y-up rotation or offset matrices. Always evaluate full world-space node transforms when computing `bounds` and surface heights — never trust raw accessor `min`/`max`.
- **Raycast every spawn point:** Verify each `spawns[].position` by casting a vertical ray downward against the world triangles (`y = surfaceY + clearance`, e.g. `+2.5–3.5 m` for street spawns) so drones never spawn underground, clipped inside geometry, or tens of meters off the deck.

## 3. WebGPU Rendering, Texture & Material Gotchas

- **Texture dimension ceiling (`maxTextureDimension2D`):** Textures larger than the GPU limit (e.g., oversized tall vertical texture-array strips) fail WebGPU texture creation and can cause the entire scene to render as empty sky. The runtime clamps textures `> 4096px` as a defensive fallback (`sanitizeGlbTextures`), but map builders must pack/slice textures into `<= 2048px` (max `4096px`) atlases at build time.
- **Cutout alpha materials (`MASK` vs `BLEND`):** DCC exporters commonly mark every RGBA texture as `alphaMode: "BLEND"` (`transparent: true, depthWrite: false`), causing foliage cards, trees, fences, railings, and wires to depth-sort incorrectly or vanish against buildings. Convert cutout foliage/fence/wire materials to `alphaMode: "MASK"` (`alphaCutoff: ~0.45`) and reserve `"BLEND"` strictly for true translucent glass or water.
- **Standard 3-channel tangent-space normal maps:** Non-standard 2-channel RG normal maps (or constant `B = 128` packed textures) produce harsh striped shading artifacts. Reconstruct the Z channel (`sqrt(max(0, 1 - x^2 - y^2))`) or drop incompatible normal maps during export.
- **Environment IBL for metallic/reflective materials:** Directional + hemisphere lights alone make metallic materials (bare metal, glass, chrome) render black. `FpvMapWorldBackend` generates a procedural sky-to-ground equirectangular IBL (`scene.environment`) when no `environment.hdr` is bundled; map builders can optionally ship a compact `.hdr` for bespoke lighting, and should normalize dark greyscale detail albedos before multiplying.
- **Double-sided thin surfaces:** Thin walls, fences, foliage cards, and legacy meshes should set `doubleSided: true` so undersides and overhangs remain visible.

## 4. 3D Collisions (`MeshCollider`) & World Scaling

- **Exact triangle collider:** `MeshCollider` uses a 3D spatial grid with packed integer cell keys (zero per-frame string GC), double-sided contact planes, Voronoi edge separating normals (prevents phantom walls under bridges/archways), a dedicated `largeTriangles` list for triangles spanning `> 512 m`, and line-of-sight `findClearPosition` recovery.
- **When to ship a separate `assets.collision` GLB:**
  - Up to `~100k–150k` triangles: colliding directly against `world.glb` builds fast and handles fine structures accurately without a separate mesh.
  - Above `~300k` triangles or dense foliage/prop scenes: emit a simplified `assets.collision` GLB containing terrain, buildings, bridges, and solid obstacles while omitting decorative foliage cards and micro-props.
- **Spatial chunking (`assets.chunks[]`):** For multi-kilometer maps, keep the ground shell / core landmarks in `world.glb` and split detailed districts into spatial GLB chunks with explicit `min`/`max` AABBs and `maxDistance` culling.

## 5. Living World Layers (`life`, `roads`, `paths`, `trees`)

- **Opt-in per map:** `FpvMapWorldBackend` supports optional `roads.json`, `paths.json`, `trees.json`, and `life.birds`. Maps that should remain static or self-styled should omit `roads`/`paths`/`trees` and set `life: { birds: false }` so generic simulator vehicles, pedestrians, and birds do not clash with the map's aesthetic.
- **Future custom regional assets:** When `MAP-BUILDER-AGENT` builds living cities, the format should optionally allow map-bundled vehicle/pedestrian `.glb` definitions instead of forcing the default global fleet.

## 6. Map-Builder Pipeline & Mandatory QA Gate (`MAP-BUILDER-AGENT`)

Package the automated map builder as a **project skill** (e.g., `.agents/skills/build-fpvmap/` with `SKILL.md` + bundled deterministic CLI scripts) so any coding agent opening the repo can build or iteratively edit `.fpvmap` packs with zero browser runtime bloat:

1. **Ingest & synthesize:** Read open geographic/elevation data, extrude regional architecture, generate crisp programmatic signage/facade atlases (`<= 2048px`), and snap hero landmark `.glb` meshes.
2. **Sanitize for WebGPU:** Enforce `<= 4096px` textures, `MASK` alpha cutouts for foliage/fences, valid 3-channel RGB normal maps, zero external URIs, and explicit `y-up-meters` transforms.
3. **Bake metadata & layers:** Compute world-space `bounds`, raycast-verify every `spawn`, optionally emit `collision.glb` and `chunks/*.glb`, and emit `roads`/`paths`/`trees` only when appropriate for the map.
4. **Package:** Write a `DEFLATE`-compressed `.fpvmap` ZIP with attribution and license metadata.
5. **Automated verification gate:** Never treat a successful GLB export as done. Validate every generated `.fpvmap` against `parseFpvMap`, load it in a headless/real browser at the simulator URL, capture screenshots across spawns, and verify upright rendering, textures, sky/lighting, AGL readout, collision response, `0` console errors, and `0` failed requests.

## 7. Editability & Iterative Updates

`.fpvmap` is a **baked runtime artifact**, yet stays directly inspectable and patchable because it uses open standard formats inside a ZIP archive. Design `MAP-BUILDER-AGENT` to support both update paths:

- **Direct unpack/patch workflow (any `.fpvmap`):** Unpack the ZIP to edit `manifest.json` (spawns, lighting, fog, toggles), edit `roads.json`/`paths.json`/`trees.json`, add/replace a spatial chunk under `chunks/*.glb` without touching `world.glb`, or round-trip `world.glb` through Blender/glTF tools — then re-run spawn raycasts, collision sync (if `collision.glb` is present), and the QA gate before repacking.
- **Deterministic source recipe workflow (agent-built maps):** Keep high-level authoring intent (geographic bounds, architectural style rules, signage text/definitions, placed landmark `.glb` references, spawn definitions) in a lightweight `recipe.json` / source project that deterministically rebuilds the `.fpvmap`. Optionally embed `recipe.json` inside the `.fpvmap` archive itself (ignored by the runtime parser) so any generated map remains self-describing and re-editable later by a user or agent.

