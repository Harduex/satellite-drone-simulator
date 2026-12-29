# Plug-and-Play `.fpvmap` & Pluggable World Backend Design

**Date:** 2026-12-29  
**Roadmap IDs:** `MAP-WORLD-BACKEND`, `MAP-PACK-FPVMAP` (Phase 1 — Runtime & Format)  
**Status:** Draft (pending builder check & approval)

---

## 1. Intent & Why

Today `satellite-drone-simulator` flies exclusively inside Google Photorealistic 3D Tiles rendered by CesiumJS. Photogrammetry provides global coverage, but it comes with structural limits: API keys and network access are required, buildings have approximate depth-buffer contacts rather than exact 3D collision geometry, and handcrafted/regional worlds cannot be loaded as self-contained files.

This design introduces:
1. A thin **`IWorldBackend`** seam so the simulator's physics, flight controller, radio input, audio, HUD, recording, and session lifecycle are decoupled from CesiumJS (`CesiumWorldBackend` remains the untouched default).
2. A single-file, zero-dependency **`.fpvmap`** map format and a Three.js **`FpvMapWorldBackend`** (WebGPU primary with automatic WebGL2 fallback) that lets a user drop or pick any `.fpvmap` file in the browser and immediately fly inside it with exact 3D rigid-body building/terrain collisions, crisp PBR rendering, and selectable spawn points.

Project 2 (`MAP-BUILDER-AGENT`, an external CLI/agentic map builder that generates `.fpvmap` files from open data) will target the `.fpvmap` contract defined here.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Zero regression on Google 3D Tiles mode:** Default startup, LocationPicker, CesiumJS rendering, 500 Hz physics, landing contacts, traffic, pedestrians, birds, minimap, and video recording behave identically when flying in Google mode.
- **True plug-and-play single-file maps:** A user can load a `.fpvmap` file via a **"Load Map (.fpvmap)"** button or drag-and-drop onto the LocationPicker, inspect its title/description/credits and choose a spawn point, then click **Fly Here** — working 100% offline with zero API keys or network calls.
- **Exact 3D rigid-body collisions:** Static world geometry in `.fpvmap` produces exact 3D contact planes (floors, roofs, walls, overhangs, sloped surfaces) fed directly into the existing `SurfaceContact` + `CrashDetector` at 500 Hz — no flying through buildings and no depth-buffer heuristics.
- **WebGPU-first Three.js renderer with WebGL2 fallback:** Fast, clean rendering with sky/atmosphere, directional sun + hemisphere/IBL lighting, ACES tone mapping, optional distance fog, and clean GPU resource teardown on session exit.
- **Deterministic sample map for verification:** Include a small, openly licensed procedural sample `.fpvmap` generator script (Node/TS) that builds a valid test `.fpvmap` (ground + multi-story buildings + archway/overhang + spawn points) for automated tests and live browser verification.

### Non-Goals (deferred to follow-up milestones)
- **Living world inside `.fpvmap` (traffic, pedestrians, birds):** V1 reserves optional `life/roads.json`, `life/paths.json`, and `life/birds.json` entries in the `.fpvmap` manifest schema, but does not render or simulate them in V1. They will layer onto `FpvMapWorldBackend` in the immediate follow-up milestone.
- **Agentic map builder (`MAP-BUILDER-AGENT`):** Separate Project 2 targeting this `.fpvmap` contract.
- **Persistent browser library / IndexedDB caching / remote map catalog (`MAP-B2/B3`, `MAP-D4/B6`):** V1 loads `.fpvmap` files directly from the user's file picker or drag-and-drop into memory for the active session.
- **Custom minimap image (`MAP-OVERVIEW`):** V1 hides the Google satellite minimap during `.fpvmap` flights rather than showing unrelated geography.
- **Replacing CesiumJS for Google 3D Tiles:** Google Photorealistic 3D Tiles remain on `CesiumWorldBackend`.

### Anti-Goals
- **No changes to flight physics:** `src/core/physics/*` and `src/core/flight-controller/*` must not be modified or forked for `.fpvmap`.
- **No external runtime dependencies inside `.fpvmap`:** A `.fpvmap` file must never fetch textures, meshes, scripts, or HDRIs from remote URLs; the loader must reject or ignore any external URL references.
- **No executable code inside `.fpvmap`:** Map packs are pure data (JSON + GLB + binary/image assets). Zero JS/WASM execution from inside a `.fpvmap`.
- **No Google Maps API key gate blocking `.fpvmap`:** Even if `VITE_GOOGLE_MAPS_API_KEY` or `VITE_CESIUM_ION_ACCESS_TOKEN` is missing or broken, a user must still be able to load and fly a `.fpvmap` from the LocationPicker.

---

## 3. Approaches Considered

### Approach A: Thin `IWorldBackend` Seam + Three.js `FpvMapWorldBackend` (Selected)
Extract a minimal `IWorldBackend` interface that `GameLoop` and `SimSession` talk to. Wrap existing Cesium/Google logic in `CesiumWorldBackend` (preserving exact current behavior), and add `FpvMapWorldBackend` powered by Three.js (`WebGPURenderer` with automatic WebGL2 fallback) + an uncompressed (`STORE`) ZIP `.fpvmap` parser + exact 3D triangle collision solver (`three-mesh-bvh` or compact spatial triangle grid) feeding `ContactPlane[]` into `SurfaceContact`.

- **Pros:** Zero risk to Cesium/Google mode; clean, small seam shared with future `MAP-SPLAT`; Three.js gives first-class GLB/meshopt/PBR/HDR/WebGPU support; exact 3D collisions reuse `SurfaceContact` + `CrashDetector` untouched.
- **Cons:** Adds `three` (and lightweight ZIP/BVH helpers) to the bundle; should be lazy-loaded via dynamic `import()` so Google-only users pay zero startup/bundle cost.

### Approach B: Render `.fpvmap` GLB Inside CesiumJS
Load the `.fpvmap` GLB as a Cesium `Model` placed at a dummy globe origin and reuse Cesium's `TerrainSampler` / `ContactSampler`.

- **Pros:** No second 3D engine dependency.
- **Cons:** Inherits Cesium's WebGL2-only renderer, globe/horizon overhead, and 2.5D depth-buffer `sampleHeight` collision limits (no overhangs/archways, approximate side walls, slow readbacks); fights Cesium's WGS84/ECEF coordinate system for local-meter maps; does not unlock WebGPU or high-FPS custom worlds.

### Approach C: Custom Raw WebGPU Engine
Write a custom WebGPU renderer from scratch for `.fpvmap`.

- **Pros:** Minimal bundle size, full low-level control.
- **Cons:** High engineering and maintenance cost (glTF/GLB loader, meshopt, KTX2/WebP textures, PBR, shadows, IBL, WebGL2 fallback for browsers without WebGPU) with no clear win over lazy-loaded Three.js.

**Decision:** **Approach A** — lazy-loaded Three.js `FpvMapWorldBackend` behind a thin `IWorldBackend` seam.

---

## 4. Architecture & Contracts

### 4.1 `IWorldBackend` Seam (`src/world/backend/IWorldBackend.ts`)

`GameLoop` runs in local ENU meters (`+X` East, `+Y` North, `+Z` Up). Every world backend adapts its own rendering coordinate system (Cesium ECEF vs Three.js Y-up right-handed) internally.

```ts
export interface ContactFrame {
  readonly planes: readonly ContactPlane[];
  readonly groundHeight: number | null;
  readonly overlap: boolean;
}

export interface IWorldBackend {
  readonly id: 'cesium' | 'fpvmap';

  /** Subscribe to per-frame render ticks. Callback runs physics + camera sync before render. */
  subscribeFrame(onFrame: (timestampMs: number) => void): () => void;

  /** Sample or compute contact planes around the drone in ENU meters. */
  prepareContacts(
    state: DroneState,
    contactRadius: number,
    wallDt: number,
    nowSec: number,
  ): ContactFrame;

  /** Fallback ground height when prepareContacts returns groundHeight === null. */
  getFallbackGroundHeight(): number;

  /** Find a collision-free recovery position near `candidate` in ENU meters. */
  findClearPosition(candidate: Vector3, contactRadius: number, out: Vector3): boolean;

  /** Reset backend-owned contact/environment state on drone reset. */
  reset(): void;

  /** Sync FPV camera (and optional drone mesh) from ENU DroneState. */
  syncCamera(state: DroneState, fovDegrees: number, tiltDegrees: number): void;

  /** Optional navigation snapshot for the minimap (null when minimap is not applicable). */
  updateNavigation(state: DroneState, timestampMs: number): FlightNavigationSnapshot | null;

  /** Create a video recording frame source hooked to this backend's post-render cycle. */
  createRecordingFrameSource(): RecordingFrameSource;

  /** Clean up GPU resources, listeners, and DOM elements. */
  dispose(): void;
}
```

**Coordinate convention between ENU (`DronePhysics`) and Three.js (Y-up):**
- ENU `(x: East, y: North, z: Up)` ↔ Three.js `(x: +x_enu, y: +z_enu, z: -y_enu)`.
- Keep this conversion isolated in one tested helper module (`src/world/fpvmap/enuThree.ts`) covering positions, normals, and quaternions.

### 4.2 `.fpvmap` Container Contract (v1)

A `.fpvmap` file is a standard ZIP archive using **`STORE` (uncompressed, method 0)** compression so binary assets (`world.glb`, optional `collision.glb`, optional `environment.hdr`) can be zero-copy sliced directly from the `ArrayBuffer` without slow JS decompression. (Small JSON files may also be `STORE` or `DEFLATE`, with `DecompressionStream('deflate-raw')` fallback if deflated.)

**Archive layout:**
```
my-city.fpvmap (ZIP, STORE)
├── manifest.json          (required)
├── world.glb              (required — visual scene, glTF 2.0 binary, optional EXT_meshopt_compression)
├── collision.glb          (optional — simplified closed collision meshes; if omitted, collision uses world.glb meshes)
├── environment.hdr        (optional — equirectangular RGBE HDRI for sky/IBL)
└── life/                  (optional, reserved for V2 living world)
    ├── roads.json
    ├── paths.json
    └── birds.json
```

**`manifest.json` schema (`formatVersion: 1`):**
```json
{
  "formatVersion": 1,
  "id": "sample-courtyard",
  "name": "Sample Courtyard",
  "description": "Compact test arena with buildings, rooftops, and an archway.",
  "author": "Satellite Drone Simulator",
  "license": "CC0-1.0",
  "attribution": "Procedural sample geometry.",
  "coordinateSystem": "y-up-meters",
  "bounds": {
    "min": [-200, 0, -200],
    "max": [200, 120, 200]
  },
  "spawns": [
    {
      "id": "courtyard",
      "name": "Central Courtyard",
      "position": [0, 3, 0],
      "headingDeg": 0
    }
  ],
  "environment": {
    "skyColor": "#7da6d8",
    "horizonColor": "#d6e2ef",
    "groundColor": "#3a3d42",
    "sunDirection": [0.45, 0.78, 0.42],
    "sunColor": "#fff5e4",
    "sunIntensity": 2.6,
    "ambientIntensity": 0.7,
    "fogNear": 220,
    "fogFar": 1400
  },
  "assets": {
    "world": "world.glb",
    "collision": "collision.glb",
    "environment": "environment.hdr"
  }
}
```

**Validation & schema semantics (`parseFpvMap`) — settled design calls:**
- **Required fields:** `formatVersion` (`1`), `id`, `name`, `coordinateSystem` (`"y-up-meters"`), `spawns` (at least one entry with finite `id`, `name`, `position: [x, y, z]`), and `assets.world` (non-empty `.glb` entry in archive).
- **Optional fields with defaults:** `description`, `author`, `license`, `attribution` (default `""`); `spawns[].headingDeg` (default `0`); `bounds` (computed from the loaded world mesh AABB if omitted); `environment` and all its subfields (default clear daylight sky/sun/fog); `assets.collision` and `assets.environment`.
- **Spawn semantics:** `spawns[].position` is the exact 3D drone spawn point in `y-up-meters` (`position[1]` is exact spawn altitude in meters; `physicsConfig.spawnAltitude` is NOT added on top so authors can place precise courtyard, rooftop, or indoor spawns). `headingDeg` is a clockwise compass bearing in degrees (`0°` = North `-Z` in `y-up-meters` / `+Y` in ENU, `90°` = East `+X`), applied on both initial spawn and `Reset`.
- **Lighting semantics:** `environment.sunDirection` is a vector in `y-up-meters` pointing *toward* the sun (from scene origin toward the light source, matching Three.js `DirectionalLight.position`).
- **Bounds semantics:** `bounds` is advisory metadata (used for fallback floor height `bounds.min[1]` when a downward raycast misses and for future overview/minimap framing). V1 does not erect invisible boundary walls.
- **Security & size guards:** Reject path traversal (`..`, leading `/`, `http://`, `https://`, `data:`) in any `assets.*` path. Enforce a maximum archive size guard (default 512 MiB) and surface human-readable errors in the UI if validation fails.

### 4.3 Exact 3D Collision Solver (`src/world/fpvmap/MeshCollider.ts`)

- Builds a spatial triangle acceleration structure (e.g., uniform 3D spatial hash grid or BVH over all triangles of `collision.glb`, or `world.glb` if `collision.glb` is absent) converted into **ENU meters** at map load time.
- On each `prepareContacts(state, radius, wallDt, nowSec)` call:
  1. Queries triangles intersecting the drone's swept/expanded AABB (`radius + max(0.5, speed * wallDt * 2)`).
  2. Finds closest points on nearby triangles; deduplicates coplanar contacts and outputs up to 8 highest-priority `ContactPlane` entries (point on triangle + outward unit normal + finite radius) into a pre-allocated pool (zero per-frame allocations).
  3. Computes `groundHeight` via a downward raycast from the drone position (with floor fallback to `bounds.min[1]` when over open ground) and sets `overlap` if the drone center is inside solid penetration depth.
  4. `findClearPosition` probes upward and radially around the candidate position using sphere-vs-triangle clearance checks so Spacebar recovery always places the drone in open air.
- **Double-sided contact policy (settled design call):** `MeshCollider` treats all collision triangles as double-sided by orienting each contact plane normal toward the approaching drone (`dot(n, dronePos - closestPt) >= 0`). This ensures thin visual geometry (ground planes, single-sided roofs, fences) never lets the drone clip through when `collision.glb` is omitted, while remaining compatible with `SurfaceContact`'s `oldDistance < -0.35` skip threshold. `overlap` is set only when the drone center is inside deep penetration (`< 0.15 * radius` from a solid face) to avoid false traps.
- Because `SurfaceContact.resolve(...)` already accepts arbitrary 3D `ContactPlane` normals (vertical, horizontal, tilted), roofs, walls, ceilings, and archways work natively with `CrashDetector` and `GodMode` without touching `src/core/physics/`.

### 4.4 Renderer & Lifecycle (`src/world/fpvmap/FpvMapWorldBackend.ts`)

- Lazy-loaded via `import('../world/fpvmap/FpvMapWorldBackend')` only when the user launches a `.fpvmap`.
- Mounts its own full-viewport `<canvas>` inside the simulation container (hiding the Cesium container while active; restoring Cesium when returning to Google mode).
- Attempts Three.js WebGPU (`three/webgpu` when `navigator.gpu` is available) with clean automatic fallback to `THREE.WebGLRenderer` (antialias, `ACESFilmicToneMapping`, `SRGBColorSpace`, DPR capped at `Math.min(devicePixelRatio, 2)`).
- Supports `GLTFLoader` + `MeshoptDecoder` (for meshopt-compressed GLBs) and optional `RGBELoader` for `environment.hdr`.
- **Video recording (`createRecordingFrameSource`):** `CesiumWorldBackend` keeps the existing Cesium credit-composited `RecordingFrameSource`. `FpvMapWorldBackend` hooks its own post-render tick to capture frames reliably without requiring `preserveDrawingBuffer`, compositing a subtle bottom-right attribution line when `manifest.attribution` or `manifest.author` is non-empty (or clean canvas when omitted).
- `dispose()` explicitly cancels `requestAnimationFrame`, disposes all geometries, materials, textures, render targets, renderer context, and removes the canvas from the DOM.

### 4.5 UI Integration (`LocationPicker`, `SimSession`, `SimView`)

- **Bootstrap without API keys (settled design call):** When `VITE_GOOGLE_MAPS_API_KEY` or `VITE_CESIUM_ION_ACCESS_TOKEN` is missing, `App` boots directly into `LocationPicker` instead of hard-blocking on `<SetupRequired />`, and `CesiumManager` initializes lazily only when a Google flight is actually launched (or when the Ion token is present). The map background shows a non-blocking setup notice while the launch dock and **Load Map (.fpvmap)** remain fully usable offline.
- **LocationPicker:**
  - Add a **"Load Map"** button in the discovery actions bar (next to Places / Random / My location) and drag-and-drop support (`.fpvmap` drop overlay) on the LocationPicker root.
  - Works even when `VITE_GOOGLE_MAPS_API_KEY` is missing (map error overlay does not block the launch dock or Load Map button).
  - When a `.fpvmap` is loaded, show a compact card in the dock with: map name, author/license, spawn selector dropdown (if >1 spawn), a **Clear** button to return to Google map selection, and **Fly Here** enabled.
- **SimView / PauseMenu / Minimap:**
  - Hide the Google satellite minimap during `.fpvmap` sessions (`worldMode === 'fpvmap'`).
  - Keep HUD, telemetry, audio, controller setup, settings (FOV, tilt, rates, wind, god mode), pause/reset/recover, and video recording working identically.
  - In PauseMenu, hide Google-only actions (e.g., "Random Location", "Open in Google Maps") while in `.fpvmap` mode and offer "Change Map / Exit to Picker".

---

## 5. What's Left to the Builder

- Exact ZIP reader implementation (minimal zero-dependency `STORE`+`DEFLATE` central-directory parser vs small library) and BVH vs uniform-cell triangle index choice, as long as zero-allocation `prepareContacts` runs under 0.5 ms per frame on a 100k-triangle mesh.
- Exact CSS layout and visual styling details of the `.fpvmap` drop overlay and spawn selector, following `DESIGN.md` tokens (graphite surfaces, warm orange primary, `1px` borders, `0px`/`2px` radii).
- Procedural geometry details of the sample `.fpvmap` generator script (`scripts/build-sample-fpvmap.mjs`), provided it produces a valid v1 `.fpvmap` with ground, multi-story buildings, a fly-through archway/overhang, and >=2 spawn points.
- Exact unit test structure across `enuThree`, `parseFpvMap`, `MeshCollider`, `CesiumWorldBackend`, `FpvMapWorldBackend`, and `LocationPicker` `.fpvmap` loading.

---

## 6. Verification Gates

1. Full Vitest suite passes (`npm test`), including new tests for `.fpvmap` ZIP/manifest validation, ENU↔Three.js transforms, `MeshCollider` floor/wall/ceiling/archway contacts, and `LocationPicker` file load.
2. Production build passes (`npm run build`), confirming Three.js is code-split out of the initial Google-mode chunk.
3. Live browser verification:
   - Load the generated sample `.fpvmap` in `LocationPicker`, launch flight, verify WebGPU/WebGL2 render with 0 console errors, fly into a wall and land on a roof to confirm rigid-body collision response, press Space to recover, exit back to picker, and launch a normal Google 3D Tiles flight in the same session to confirm zero regressions and clean resource teardown.
