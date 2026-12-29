# Plug-and-Play `.fpvmap` & Pluggable World Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Decouple `satellite-drone-simulator` from CesiumJS via a thin `IWorldBackend` seam and add a lazy-loaded Three.js (WebGPU + WebGL2 fallback) `FpvMapWorldBackend` that loads single-file `.fpvmap` archives with exact 3D rigid-body collisions, spawn points, and offline boot support while keeping Google 3D Tiles as the untouched default.

**Architecture:** `GameLoop` and `SimSession` interact with a backend-agnostic `IWorldBackend` interface in local ENU meters (`+X` East, `+Y` North, `+Z` Up). `CesiumWorldBackend` wraps all existing CesiumJS/Google logic without altering physics or behavior; `FpvMapWorldBackend` is dynamically imported only when launching a `.fpvmap` archive, parsing its `STORE`/`DEFLATE` ZIP container, loading its `world.glb` (with `MeshoptDecoder`), building a zero-allocation 3D triangle spatial-grid `MeshCollider` feeding `SurfaceContact`, and hooking its own post-render `RecordingFrameSource`.

**Architecture Diagram:**

```mermaid
graph TD
    subgraph "UI & Session"
        LP[LocationPicker\nGoogle Search + Load .fpvmap] --> SS[SimSession]
        SV[SimView / PauseMenu] --> SS
        SS --> GL[GameLoop\n500Hz DronePhysics + SurfaceContact + CrashDetector]
        SS --> FR[FlightRecorder]
    end

    subgraph "World Backend Seam"
        GL --> IWB[IWorldBackend]
        FR --> IWB
    end

    subgraph "Default Backend (Eager)"
        IWB -.-> CWB[CesiumWorldBackend]
        CWB --> CES[CesiumJS + ContactSampler + FPVCamera + RecordingFrameSource]
    end

    subgraph "FPVMap Backend (Lazy Dynamic Import)"
        IWB -.-> FWB[FpvMapWorldBackend]
        FWB --> PARSE[parseFpvMap\nZIP STORE/DEFLATE + Manifest]
        FWB --> ENU[enuThree\nENU <-> Y-up Transforms]
        FWB --> MC[MeshCollider\n3D Spatial Grid + Double-Sided Planes]
        FWB --> THREE[Three.js WebGPU / WebGL2\nGLTFLoader + Meshopt + RGBELoader]
        FWB --> REC[FpvMapRecordingSource]
    end
```

**Tech Stack:** TypeScript 5.9, React 19, Zustand 5, Vite 6, Vitest 4 (jsdom), CesiumJS 1.139 (default backend), Three.js (`three` + `@types/three`, lazy-loaded for `.fpvmap` backend).

**Spec:** [2026-12-29-fpvmap-world-backend-design.md](../specs/2026-12-29-fpvmap-world-backend-design.md)

## Global Constraints

- Work and commit directly on `master` (never create branches or worktrees); never push without explicit approval.
- Do not modify `src/core/physics/*` or `src/core/flight-controller/*`; `SurfaceContact` and `CrashDetector` remain unchanged.
- Keep Google 3D Tiles (`CesiumWorldBackend`) as the untouched default with zero regressions in tests, physics, or living-world behavior.
- Three.js (`FpvMapWorldBackend`) must be lazy-loaded via dynamic `import()` so initial Google-mode bundle size is unaffected.
- `.fpvmap` files are pure data: reject external URLs (`http://`, `https://`, `data:`), path traversal (`..`, leading `/`), and archives > 512 MiB.
- Offline boot: missing `VITE_GOOGLE_MAPS_API_KEY` or `VITE_CESIUM_ION_ACCESS_TOKEN` must not block loading and flying a `.fpvmap`.
- Public repo safety: zero secrets, PII, machine-local paths, or unrelated project references in code, tests, docs, or commits; author `Harduex <55582859+Harduex@users.noreply.github.com>`.

## Review Focus

1. **Corrupt or malicious `.fpvmap` ZIP archives** (truncated buffer, path traversal `../`, external `https://` asset path, unsupported `formatVersion`, >512 MiB) → `parseFpvMap` throws a clear user-facing error without crashing the app or making network requests. (Pinned in Task 3)
2. **Thin single-sided visual meshes when `collision.glb` is omitted** (drone approaching a 1-triangle wall or floor from either side) → `MeshCollider` orients the contact normal toward the approaching drone so it never clips through or gets falsely trapped. (Pinned in Task 4)
3. **Rapid mode switching (`.fpvmap` → Exit → Google 3D Tiles → `.fpvmap`)** → `FpvMapWorldBackend.dispose()` removes its canvas, stops `rAF`, and disposes GPU resources cleanly with zero leaked listeners or blocked Cesium canvas. (Pinned in Task 6 & Task 7)
4. **Offline startup with zero API keys configured** → `App` renders `LocationPicker` instead of `<SetupRequired />`, `CesiumManager` does not throw at boot, and **Load Map (.fpvmap)** launches flight cleanly. (Pinned in Task 7)
5. **Non-zero `headingDeg` on spawn and Reset** → drone spawns facing the exact clockwise compass bearing (`0°` = North `+Y`, `90°` = East `+X`) and `Reset` restores both the exact spawn position and heading. (Pinned in Task 2 & Task 7)

---

### Task 1: Install Three.js & Introduce `IWorldBackend` + `CesiumWorldBackend` Seam

**Files:**
- Modify: `package.json` (add `three`, `@types/three`)
- Create: `src/world/backend/IWorldBackend.ts`
- Create: `src/world/backend/CesiumWorldBackend.ts`
- Modify: `src/game/GameLoop.ts`
- Modify: `src/game/SimSession.ts`
- Test: `src/world/backend/__tests__/CesiumWorldBackend.test.ts`

**Interfaces:**
- Produces `src/world/backend/IWorldBackend.ts`:
  - `export interface ContactFrame { readonly planes: readonly ContactPlane[]; readonly groundHeight: number | null; readonly overlap: boolean; }`
  - `export interface IWorldBackend { readonly id: 'cesium' | 'fpvmap'; subscribeFrame(onFrame: (timestampMs: number) => void): () => void; prepareContacts(state: DroneState, contactRadius: number, wallDt: number, nowSec: number): ContactFrame; getFallbackGroundHeight(): number; findClearPosition(candidate: Vector3, contactRadius: number, out: Vector3): boolean; reset(): void; syncCamera(state: DroneState, fovDegrees: number, tiltDegrees: number): void; updateNavigation(state: DroneState, timestampMs: number): FlightNavigationSnapshot | null; createRecordingFrameSource(): Promise<RecordingFrameSource>; dispose(): void; }`
- Produces `src/world/backend/CesiumWorldBackend.ts`:
  - `export class CesiumWorldBackend implements IWorldBackend` taking `{ viewer, enuFrame, terrainSampler, spawnPosition, sceneExclusions?, timings? }` and exposing `setSceneExclusions(objects: readonly object[])` and `getEnuFrame(): Cesium.Matrix4`.
- Modifies `GameLoop`:
  - Accepts `backend: IWorldBackend` (while keeping backward-compatible support for existing `{ viewer, enuFrame, terrainSampler, ... }` constructor args by wrapping them in `CesiumWorldBackend` internally so all existing `GameLoop.test.ts` tests keep passing untouched), plus optional `initialYawRad?: number` applied on construction and `reset()`.

- [ ] **Step 1: Install `three` and `@types/three`**

Run: `npm install three && npm install -D @types/three`
Expected: `package.json` updated cleanly with `three` in `dependencies` and `@types/three` in `devDependencies`.

- [ ] **Step 2: Write failing test for `CesiumWorldBackend`**

Create `src/world/backend/__tests__/CesiumWorldBackend.test.ts` verifying:
- `id === 'cesium'`
- `subscribeFrame` attaches to `viewer.scene.preUpdate` and returns the unsubscribe callback
- `prepareContacts` delegates to `ContactSampler` and returns `{ planes, groundHeight, overlap }`
- `reset()` clears contact state and resets navigation
- `dispose()` destroys `DroneRenderer`

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run src/world/backend/__tests__/CesiumWorldBackend.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 4: Implement `IWorldBackend.ts`, `CesiumWorldBackend.ts`, and wire `GameLoop.ts` + `SimSession.ts`**

- Create `src/world/backend/IWorldBackend.ts` with exact `ContactFrame` and `IWorldBackend` types.
- Create `src/world/backend/CesiumWorldBackend.ts` encapsulating `ContactSampler`, `FPVCamera`, `DroneRenderer`, `FlightNavigation`, `sceneExclusions`, and `createRecordingFrameSource(viewer)`.
- Update `GameLoop.ts` to drive all world operations through `this.backend` (if `params.backend` is passed, use it directly; otherwise construct `new CesiumWorldBackend(...)` from `params.viewer`/`enuFrame`/`terrainSampler`). Apply `initialYawRad` (default `0`) via `quatFromEuler(0, 0, this.initialYawRad)` on initial spawn and in `reset()`.
- Update `SimSession.ts` to pass `CesiumWorldBackend` into `GameLoop` and call `this.activeBackend.createRecordingFrameSource()` inside `FlightRecorder`.

- [ ] **Step 5: Run tests to verify zero regressions**

Run: `npx vitest run src/world/backend/__tests__/CesiumWorldBackend.test.ts src/game/__tests__/GameLoop.test.ts src/game/__tests__/SimSession.randomLocation.test.ts`
Expected: All PASS.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json src/world/backend/ src/game/GameLoop.ts src/game/SimSession.ts
git commit -m "refactor(world): extract IWorldBackend seam and CesiumWorldBackend"
```

---

### Task 2: ENU ↔ Three.js Coordinate & Orientation Utilities (`enuThree.ts`)

**Files:**
- Create: `src/world/fpvmap/enuThree.ts`
- Test: `src/world/fpvmap/__tests__/enuThree.test.ts`

**Interfaces:**
- Produces `src/world/fpvmap/enuThree.ts`:
  - `export function enuToThreeVec3(enu: Vector3, out: { x: number; y: number; z: number }): { x: number; y: number; z: number }` (`(x, y, z)_ENU -> (x, z, -y)_Three`)
  - `export function threeToEnuVec3(three: { x: number; y: number; z: number }, out: Vector3): Vector3` (`(x, y, z)_Three -> (x, -z, y)_ENU`)
  - `export function headingDegToEnuYawRad(headingDeg: number): number` (`0°` = North `+Y` → `0 rad`; `90°` = East `+X` → `-π/2 rad`, matching `DronePhysics` ENU yaw where positive yaw turns CCW/left)
  - `export function dronePoseToThreeCamera(state: DroneState, tiltDegrees: number, posOut: THREE.Vector3, quatOut: THREE.Quaternion): void`

- [ ] **Step 1: Write failing tests in `src/world/fpvmap/__tests__/enuThree.test.ts`**

Test:
- Round-trip `enuToThreeVec3` ↔ `threeToEnuVec3` for arbitrary 3D vectors (`East +X -> +X`, `North +Y -> -Z`, `Up +Z -> +Y`).
- `headingDegToEnuYawRad(0) === 0`, `headingDegToEnuYawRad(90) === -Math.PI / 2`, `headingDegToEnuYawRad(180) === -Math.PI`, `headingDegToEnuYawRad(270) === Math.PI / 2` (or equivalent mod `2π`).
- `dronePoseToThreeCamera` with identity ENU quaternion & `0°` tilt looks along Three.js `-Z` (North) with camera up `+Y`; with `headingDeg = 90°` (`yaw = -π/2`) looks along Three.js `+X` (East); with `tiltDegrees = 30` pitches camera forward vector upward by `30°`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/world/fpvmap/__tests__/enuThree.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/world/fpvmap/enuThree.ts`**

Compute basis vectors from `state.quaternion` in ENU (`forward = rot(0,1,0)`, `right = rot(1,0,0)`, `up = rot(0,0,1)`), apply `tiltDegrees` pitch upward around `right`, convert the orthonormal basis to Three.js Y-up (`cameraRight = enuToThree(right)`, `cameraUp = enuToThree(tiltedUp)`, `cameraBack = -enuToThree(tiltedForward)`), and build `quatOut` from a pre-allocated `THREE.Matrix4` (zero per-frame allocations).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/world/fpvmap/__tests__/enuThree.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/world/fpvmap/enuThree.ts src/world/fpvmap/__tests__/enuThree.test.ts
git commit -m "feat(fpvmap): add ENU to Three.js coordinate and camera orientation helpers"
```

---

### Task 3: Zero-Dependency `.fpvmap` ZIP & Manifest Parser (`parseFpvMap.ts`)

**Files:**
- Create: `src/world/fpvmap/types.ts`
- Create: `src/world/fpvmap/parseFpvMap.ts`
- Test: `src/world/fpvmap/__tests__/parseFpvMap.test.ts`

**Interfaces:**
- Produces `src/world/fpvmap/types.ts`:
  - `FpvMapSpawn`, `FpvMapEnvironment`, `FpvMapBounds`, `FpvMapManifest`, `ParsedFpvMap` (with `manifest`, `worldGlb: Uint8Array`, `collisionGlb: Uint8Array | null`, `environmentHdr: Uint8Array | null`, `byteLength: number`).
- Produces `src/world/fpvmap/parseFpvMap.ts`:
  - `export const MAX_FPVMAP_BYTES = 512 * 1024 * 1024;`
  - `export async function parseFpvMap(buffer: ArrayBuffer, fileName?: string): Promise<ParsedFpvMap>`
  - `export function createStoreZip(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array` (reused by tests and sample map builder!)

- [ ] **Step 1: Write failing tests in `src/world/fpvmap/__tests__/parseFpvMap.test.ts`**

Test:
- Parses a valid `STORE` ZIP with `manifest.json` + `world.glb` (and optional `collision.glb`), filling defaults for omitted optional fields (`description`, `author`, `license`, `attribution`, `environment`, `spawns[].headingDeg = 0`).
- Parses a ZIP whose `manifest.json` is `DEFLATE`-compressed (method 8).
- Rejects truncated/non-ZIP buffers with a clear error message.
- Rejects missing `manifest.json` or unsupported `formatVersion` (e.g. `2`).
- Rejects path traversal (`../secret.glb`, `/abs/world.glb`) and remote URLs (`https://evil.test/world.glb`, `data:application/octet-stream,...`) in `assets.*`.
- Rejects empty `spawns` or non-finite spawn coordinates.
- Rejects archives larger than `MAX_FPVMAP_BYTES` (tested via optional `maxBytes` override parameter).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/world/fpvmap/__tests__/parseFpvMap.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `types.ts` and `parseFpvMap.ts`**

- Parse ZIP End-of-Central-Directory (`0x06054b50`), Central Directory headers (`0x02014b50`), and Local File Headers (`0x04034b50`).
- For method `0` (`STORE`): return a zero-copy `Uint8Array` subarray slice of `buffer`.
- For method `8` (`DEFLATE`): decompress via `DecompressionStream('deflate-raw')`.
- Implement `createStoreZip` with CRC-32 calculation so tests and the sample map generator produce spec-compliant ZIPs readable by any OS/tool.
- Validate `manifest.json` strictly per Section 4.2 of the spec.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/world/fpvmap/__tests__/parseFpvMap.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/world/fpvmap/types.ts src/world/fpvmap/parseFpvMap.ts src/world/fpvmap/__tests__/parseFpvMap.test.ts
git commit -m "feat(fpvmap): add zero-dependency STORE/DEFLATE .fpvmap archive parser and validator"
```

---

### Task 4: Exact 3D Triangle `MeshCollider` (`MeshCollider.ts`)

**Files:**
- Create: `src/world/fpvmap/MeshCollider.ts`
- Test: `src/world/fpvmap/__tests__/MeshCollider.test.ts`

**Interfaces:**
- Consumes: `ContactPlane`, `createContactPlane` from `src/core/physics/SurfaceContact.ts`, `ContactFrame` from `src/world/backend/IWorldBackend.ts`.
- Produces `src/world/fpvmap/MeshCollider.ts`:
  - `export class MeshCollider`
    - `constructor(trianglesEnu: Float32Array, fallbackFloorZ: number, cellSize?: number)` (`trianglesEnu` is flat `[ax,ay,az, bx,by,bz, cx,cy,cz, ...]` in ENU meters; `cellSize` defaults to `4` meters)
    - `prepareContacts(state: DroneState, contactRadius: number, wallDt: number): ContactFrame`
    - `findClearPosition(candidate: Vector3, contactRadius: number, out: Vector3): boolean`
    - `getFallbackGroundHeight(): number`
    - `readonly triangleCount: number`

- [ ] **Step 1: Write failing tests in `src/world/fpvmap/__tests__/MeshCollider.test.ts`**

Test:
- **Floor landing:** horizontal quad at `z = 0` produces an upward contact plane `(normal ≈ (0,0,1))` and `groundHeight ≈ 0`.
- **Double-sided vertical wall:** single vertical quad at `x = 10` produces normal `(-1, 0, 0)` when approached from `x < 10` and `(+1, 0, 0)` when approached from `x > 10` (thin visual walls never let the drone clip through).
- **Archway / ceiling underside:** horizontal ceiling quad at `z = 6` produces downward normal `(0, 0, -1)` when drone approaches from below (`z = 5.7`), while `groundHeight` still resolves to the floor at `z = 0`.
- **Sloped roof:** 45° ramp produces matching tilted unit normal.
- **Recovery (`findClearPosition`):** when `candidate` is inside a closed wall/building box or touching a wall, `findClearPosition` finds a nearby collision-free position outside/above and returns `true`.
- **Pool reuse:** repeated `prepareContacts` calls return `<= 8` deduplicated planes and reuse pre-allocated `ContactPlane` objects.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/world/fpvmap/__tests__/MeshCollider.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/world/fpvmap/MeshCollider.ts`**

- Build a 3D uniform spatial hash grid (`Map<number, number[]>` keyed by packed integer cell coords or string key) inserting each triangle index into every cell overlapped by its AABB.
- Implement exact closest-point-on-triangle (Ericson's Voronoi region algorithm) and downward vertical ray-vs-triangle test for `groundHeight`.
- Orient each contact normal toward the drone (`dot(n, dronePos - closestPt) >= 0`), deduplicate coplanar contacts (normal dot `> 0.96` & plane offset diff `< 0.08m`), sort by distance, and fill the pre-allocated 8-plane pool.
- Set `overlap = true` only when closest distance `< 0.15 * contactRadius`.
- In `findClearPosition`, test `candidate`, then probe upward (`+1m, +2m, +4m, +8m, +16m`) and horizontal rings at `2m` and `4m` until sphere-vs-triangle clearance `>= contactRadius + 0.35m` is satisfied.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/world/fpvmap/__tests__/MeshCollider.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/world/fpvmap/MeshCollider.ts src/world/fpvmap/__tests__/MeshCollider.test.ts
git commit -m "feat(fpvmap): add 3D spatial-grid MeshCollider with double-sided contact planes"
```

---

### Task 5: Sample `.fpvmap` Procedural Generator (`scripts/build-sample-fpvmap.mjs`)

**Files:**
- Create: `scripts/build-sample-fpvmap.mjs`
- Modify: `package.json` (add `"build:sample-map": "node scripts/build-sample-fpvmap.mjs"`)
- Modify: `src/world/fpvmap/__tests__/parseFpvMap.test.ts` (add end-to-end sample archive validation test)

**Interfaces:**
- Produces `scripts/build-sample-fpvmap.mjs`:
  - Builds a self-contained, valid glTF 2.0 binary (`world.glb`, pure JS buffer builder with zero external dependencies) containing a textured/colored 200m × 200m ground plaza, 4 multi-story buildings (8m–28m tall) with distinct PBR materials, and a fly-through concrete archway/overhang bridge (`6m` clearance), plus `manifest.json` (`formatVersion: 1`, CC0-1.0, 2 spawns: `courtyard` at `[0, 3, 25]` facing North `0°` and `rooftop` at `[24, 15.5, 0]` facing West `270°`).
  - Packs into a `STORE` ZIP at the CLI output path (default `tmp/sample-courtyard.fpvmap`, creating parent dirs).

- [ ] **Step 1: Write failing round-trip test in `parseFpvMap.test.ts`**

Add a test that runs `buildSampleFpvMap()` (imported from `scripts/build-sample-fpvmap.mjs` or via buffer helper) through `parseFpvMap` and verifies `formatVersion === 1`, `spawns.length === 2`, valid `glTF` magic header (`0x46546C67`) on `worldGlb`, and non-zero byte length.

- [ ] **Step 2: Implement `scripts/build-sample-fpvmap.mjs` and add npm script**

Implement minimal glTF 2.0 binary packager (box primitive helper with positions, normals, indices, PBR metallic-roughness materials) + `STORE` ZIP writer, exporting `buildSampleFpvMap()` and running CLI write when executed directly.

- [ ] **Step 3: Run test and CLI script to verify**

Run: `npx vitest run src/world/fpvmap/__tests__/parseFpvMap.test.ts && npm run build:sample-map`
Expected: PASS and `tmp/sample-courtyard.fpvmap` created (~10–20 KB).

- [ ] **Step 4: Commit**

```bash
git add scripts/build-sample-fpvmap.mjs package.json src/world/fpvmap/__tests__/parseFpvMap.test.ts
git commit -m "feat(fpvmap): add procedural CC0 sample .fpvmap generator script"
```

---

### Task 6: Three.js WebGPU/WebGL2 `FpvMapWorldBackend` & Recording Source

**Files:**
- Create: `src/world/fpvmap/FpvMapRecordingSource.ts`
- Create: `src/world/fpvmap/FpvMapWorldBackend.ts`
- Test: `src/world/fpvmap/__tests__/FpvMapRecordingSource.test.ts`

**Interfaces:**
- Consumes: `IWorldBackend` (`src/world/backend/IWorldBackend.ts`), `ParsedFpvMap` (`src/world/fpvmap/types.ts`), `enuThree` (`src/world/fpvmap/enuThree.ts`), `MeshCollider` (`src/world/fpvmap/MeshCollider.ts`), `getRecordingDimensions` & `RecordingFrameSource` (`src/world/RecordingFrameSource.ts`).
- Produces:
  - `export function createFpvMapRecordingFrameSource(sourceCanvas: HTMLCanvasElement, subscribePostRender: (cb: () => void) => () => void, attributionText?: string): RecordingFrameSource`
  - `export class FpvMapWorldBackend implements IWorldBackend`
    - `static async create(parsed: ParsedFpvMap, container?: HTMLElement): Promise<FpvMapWorldBackend>`
    - `getSpawnEnu(spawnId?: string): { position: Vector3; yawRad: number; name: string }`

- [ ] **Step 1: Write failing tests in `src/world/fpvmap/__tests__/FpvMapRecordingSource.test.ts`**

Test:
- Creates recording canvas with dimensions from `getRecordingDimensions`.
- Draws frame on `postRender` callback and composites attribution text when provided (clean frame when omitted).
- `dispose()` unsubscribes the `postRender` listener and stops drawing further frames.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/world/fpvmap/__tests__/FpvMapRecordingSource.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `FpvMapRecordingSource.ts` and `FpvMapWorldBackend.ts`**

- `FpvMapWorldBackend.create`:
  - Creates/mounts a full-viewport container (`position: fixed; inset: 0; z-index: 0;`) with its Three.js canvas.
  - Initializes Three.js renderer: tries `three/webgpu` `WebGPURenderer` when `typeof navigator !== 'undefined' && 'gpu' in navigator`, with automatic fallback to `THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })`; configures `ACESFilmicToneMapping`, `SRGBColorSpace`, and `setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))`.
  - Loads `world.glb` via `GLTFLoader` + `MeshoptDecoder` (`three/examples/jsm/libs/meshopt_decoder.module.js`), and optional `collision.glb` + optional `environment.hdr` (`RGBELoader` + `PMREMGenerator`).
  - Sets up sky gradient/background color, `HemisphereLight`, `DirectionalLight` along `environment.sunDirection`, and `THREE.Fog(horizonColor, fogNear, fogFar)`.
  - Extracts all mesh world-space triangles from `collision.glb` (or `world.glb`), converts vertices to ENU via `threeToEnuVec3`, and builds `MeshCollider`.
  - `subscribeFrame` runs `requestAnimationFrame`: invokes `onFrame(ts)`, renders scene, and notifies any active `postRender` recording listeners.
  - `dispose()` cancels `rAF`, removes resize listener, traverses and disposes all geometries/materials/textures, calls `renderer.dispose()`, and removes the container from DOM.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/world/fpvmap/__tests__/FpvMapRecordingSource.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/world/fpvmap/FpvMapRecordingSource.ts src/world/fpvmap/FpvMapWorldBackend.ts src/world/fpvmap/__tests__/FpvMapRecordingSource.test.ts
git commit -m "feat(fpvmap): add Three.js WebGPU/WebGL2 FpvMapWorldBackend and recording source"
```

---

### Task 7: Wire `SimSession`, Store, Offline Boot, `LocationPicker`, `SimView`, and `PauseMenu`

**Files:**
- Modify: `src/store/sessionSlice.ts` (add `worldMode: 'cesium' | 'fpvmap'` and `setWorldMode`)
- Modify: `src/ui/ServiceProvider.tsx` (lazy-init `CesiumManager` when Ion token is missing)
- Modify: `src/ui/App.tsx` (boot into `LocationPicker` even without API keys; hide minimap in `fpvmap` mode; pass `onFlyFpvMap`)
- Modify: `src/game/SimSession.ts` (add `startFpvMapSession(parsed: ParsedFpvMap, spawnId?: string)` with dynamic `import('../world/fpvmap/FpvMapWorldBackend')`, lazy Cesium init on Google flight, clean teardown on `endSession` / mode switch)
- Modify: `src/ui/LocationPicker/LocationPicker.tsx` & `LocationPicker.module.css` (add **Load Map** button, drag-and-drop `.fpvmap` overlay, loaded map card with author/license/spawn selector/Clear, non-blocking map error overlay so `.fpvmap` works offline)
- Modify: `src/ui/SimView/SimView.tsx` & `src/ui/SimView/PauseMenu.tsx` (hide Google-only actions in `fpvmap` mode)
- Test: `src/ui/LocationPicker/__tests__/LocationPicker.test.tsx`, `src/ui/SimView/__tests__/PauseMenu.test.tsx`

**Interfaces:**
- `SimSession.startFpvMapSession(map: ParsedFpvMap, spawnId?: string): Promise<void>`
- `LocationPicker` prop: `onFlyFpvMap?: (map: ParsedFpvMap, spawnId?: string) => Promise<void>`

- [ ] **Step 1: Write failing tests for offline `.fpvmap` loading in `LocationPicker.test.tsx` and `fpvmap` mode in `PauseMenu.test.tsx`**

Test:
- `LocationPicker` without `VITE_GOOGLE_MAPS_API_KEY` still enables **Load Map** and, after selecting a valid `.fpvmap` file, displays its name, author/license, spawn selector, and enables **Fly Here** calling `onFlyFpvMap`.
- `PauseMenu` with `worldMode === 'fpvmap'` hides `Places`, `Random Location`, `Save Current As Default`, and `Copy Location`, while keeping `Resume`, `Restart from home`, `Change Location`, `Settings`, and `Developer tools`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/ui/LocationPicker/__tests__/LocationPicker.test.tsx src/ui/SimView/__tests__/PauseMenu.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement store, `ServiceProvider`, `App`, `SimSession`, `LocationPicker`, `SimView`, and `PauseMenu` updates**

- `sessionSlice.ts`: add `worldMode: 'cesium' | 'fpvmap'` (default `'cesium'`), `setWorldMode`, and reset to `'cesium'` in `resetSession()`.
- `ServiceProvider.tsx`: only call `cesiumManager.init('cesium-container')` eagerly if `VITE_CESIUM_ION_ACCESS_TOKEN` is set; otherwise `SimSession` initializes it lazily on demand in `startSession`.
- `App.tsx`: remove hard `<SetupRequired />` gate so `ServiceProvider` + `AppContent` always mount; hide `LocationPicker` compact minimap when `phase !== 'PICKER' && worldMode === 'fpvmap'`.
- `SimSession.ts`: implement `startFpvMapSession(parsed, spawnId)` using `const { FpvMapWorldBackend } = await import('../world/fpvmap/FpvMapWorldBackend')`, tearing down any active Cesium or previous `.fpvmap` session first, hiding Cesium container, starting `GameLoop` with `backend`, `initialPosition`, and `initialYawRad`, setting `worldMode = 'fpvmap'`, `location = { lat: 0, lng: 0, name: ... }`, `phase = 'FLYING'`. On `endSession()`, dispose the active `.fpvmap` backend cleanly.
- `LocationPicker.tsx` & `LocationPicker.module.css`: add **Load Map** button + drag-and-drop overlay, parse dropped/selected file with `parseFpvMap`, show map title/author/license + spawn dropdown + Clear button, and route **Fly Here** to `onFlyFpvMap` when a `.fpvmap` is loaded. Keep `.errorOverlay` behind `.launchDock` (`z-index: 5`) so offline `.fpvmap` loading is never blocked.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/ui/LocationPicker/__tests__/LocationPicker.test.tsx src/ui/SimView/__tests__/PauseMenu.test.tsx src/game/__tests__/SimSession.randomLocation.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/store/sessionSlice.ts src/ui/ServiceProvider.tsx src/ui/App.tsx src/game/SimSession.ts src/ui/LocationPicker/ src/ui/SimView/
git commit -m "feat(fpvmap): wire offline .fpvmap loading, spawn picker, and session lifecycle"
```

---

### Task 8: Full Verification, Bundle Split Check & Live Browser E2E Flight

**Files:**
- Verify only (no new product files unless fixing defects found during verification)

- [ ] **Step 1: Run full Vitest suite and production build**

Run: `npm test && npm run build`
Expected: All test files pass (0 failures); `dist/assets/` shows `FpvMapWorldBackend` / `three` code-split into a separate lazy chunk from the main `index-*.js` bundle.

- [ ] **Step 2: Generate sample `.fpvmap` and verify live in browser**

Run: `npm run build:sample-map`
In live browser on `http://localhost:5173/`:
1. Click **Load Map** and upload `tmp/sample-courtyard.fpvmap`.
2. Confirm map title (`Sample Courtyard`), author/license (`CC0-1.0`), and 2 spawn points (`Central Courtyard`, `Rooftop`) appear.
3. Click **Fly Here** — verify 3D courtyard renders (WebGPU or WebGL2) with 0 console errors and minimap hidden.
4. Fly forward into a building wall / archway and land on a surface to confirm rigid-body collision response; press **Space** to recover; press **ESC** to verify PauseMenu hides Google-only items.
5. Click **Change Location**, return to picker, clear the `.fpvmap`, and launch a normal Google 3D Tiles flight in the same session to verify clean teardown and zero regressions.

- [ ] **Step 3: Run public-safety scan on all unpushed commits**

Verify zero secrets, PII, machine-local paths, or unrelated project terms across `origin/master..HEAD` before reporting completion.
