---
name: build-fpvmap
description: Converts, chunks, sanitizes, validates, unpacks, and repacks self-contained .fpvmap v1 worlds for satellite-drone-simulator. Use when building a new .fpvmap from local FBX/blend/GLB assets, converting a large multi-district map with spatial chunks and collision.glb, editing an existing .fpvmap pack, or validating a .fpvmap before loading it in the simulator.
---

# Build `.fpvmap`

Converts local 3D scene sources (`.fbx`, `.blend`, `.glb`) into self-contained, WebGPU-safe, `DEFLATE`-compressed `.fpvmap` v1 archives ready to drag into `satellite-drone-simulator`.

See [REFERENCE.md](REFERENCE.md) for the `recipe.json` schema, manifest contract, and WebGPU/collision rules.

## Workflow Checklist

```
- [ ] Inspect sources (bounds, LOD meshes, missing/oversized textures)
- [ ] Author recipe.json (origin, chunkSize, maxTextureDim, spawns, emitCollision)
- [ ] Convert via Blender -> world.glb, optional chunks/*.glb, collision.glb, build-report.json
- [ ] Optimize chunks via optimize-chunks.py (dedupe images/materials, PNG->JPEG for opaque)
- [ ] Optional: extract roads.json & paths.json via extract-life-layers.mjs (auto-attaches on pack)
- [ ] Pack via pack-fpvmap.mjs -> DEFLATE .fpvmap (auto-patches BLEND->MASK cutouts)
- [ ] Validate via validate-fpvmap.mjs (0 external URIs, <=512 MiB, valid GLBs & spawns)
- [ ] Visual QA in browser across spawns (upright, textures, AGL, collision, 0 console errors)
```

## Commands

### 1. Inspect Source Assets (Blender)
```bash
blender --background --python .agents/skills/build-fpvmap/scripts/inspect-assets.py -- \
  --input <path/to/scene.fbx> --out <inspect.json>
```

### 2. Convert & Chunk (Blender)
```bash
blender --background --python .agents/skills/build-fpvmap/scripts/convert-blender.py -- \
  --recipe <path/to/recipe.json>
```
Writes `world.glb`, `chunks/*.glb` (when `chunkSize > 0`), `collision.glb` (when `emitCollision: true`), and `build-report.json` (world-space `bounds`, chunk AABBs, raycast-verified `spawns`) into `recipe.outputDir`.

### 3. Optimize Chunk GLBs (Python + Pillow)
```bash
python .agents/skills/build-fpvmap/scripts/optimize-chunks.py \
  --dir <outputDir>/chunks --jpeg-quality 82 --max-tex 512
```
Deduplicates identical embedded images/textures/materials within each chunk and re-encodes opaque PNGs to JPEG (keeps alpha PNGs intact and preserves hardware `REPEAT` UV wrapping). Cuts archive size by ~40–50% and material count by ~60–70% before packing.

### 4. Extract Optional Living-World Layers (Node)
```bash
node .agents/skills/build-fpvmap/scripts/extract-life-layers.mjs \
  --dir <outputDir> --glb collision.glb --auto-sidewalks
```
Reads road/walkway meshes by name, extracts deck-aligned `roads.json` and `paths.json`, and `pack-fpvmap.mjs` attaches them automatically (`life.birds: true` in `recipe.json` enables birds; omit any layer to disable it).

### 5. Pack `.fpvmap` (Node)
```bash
node .agents/skills/build-fpvmap/scripts/pack-fpvmap.mjs --recipe <path/to/recipe.json> --out <out.fpvmap>
```
To repack an unpacked/edited directory directly:
```bash
node .agents/skills/build-fpvmap/scripts/pack-fpvmap.mjs --dir <unpacked-dir> --out <out.fpvmap>
```

### 4. Validate `.fpvmap` (Node)
```bash
node .agents/skills/build-fpvmap/scripts/validate-fpvmap.mjs <out.fpvmap>
```

### 5. Unpack for Direct Editing (Node)
```bash
node .agents/skills/build-fpvmap/scripts/unpack-fpvmap.mjs <in.fpvmap> <out-dir>
```

## Critical Rules

- **Chunked maps require `collision.glb`:** `FpvMapWorldBackend` builds `MeshCollider` from `collision.glb` if present, otherwise only from `world.glb`. Always set `emitCollision: true` when `chunkSize > 0`.
- **WebGPU texture ceiling:** Textures `> 4096px` fail WebGPU texture creation. Set `maxTextureDim` to `1024` (multi-km maps) or `2048` (standard) in `recipe.json`.
- **Unity/FBX zero-opacity quirk:** `convert-blender.py` resets Principled BSDF `Alpha = 0` to `1.0` while preserving linked image alpha textures.
- **Cutout alpha (`MASK` vs `BLEND`):** `pack-fpvmap.mjs` converts `BLEND` materials to `MASK` (`alphaCutoff: 0.45`) except true glass/water/window names so foliage, fences, and wires depth-sort cleanly in WebGPU.
- **Inspect for overlapping sources first:** Compare source AABBs from `inspect-assets.py` before writing `recipe.json` and exclude subset/duplicate exports.
- **Large multi-source worlds:** `convert-blender.py` converts each source file in an isolated empty Blender scene (avoiding Blender's O(N²) object/material slowdown past ~20k objects), flushes progress logs, exports per-source chunks, and merges one texture-free `collision.glb` at the end.
- **Blender `StructRNA` removal safety:** Never read attributes or hash (`in set`) Blender objects after `bpy.data.objects.remove()` — partition `kept` vs `to_remove` first.
- **Size cap:** Both the archive and every inflated entry must stay `<= 512 MiB`. `pack-fpvmap.mjs` compresses at `DEFLATE` level 6 and auto-retries level 9 if slightly over the cap.
- **Draw calls & textures beat triangle count:** A 4.8M-triangle map with ~12 textures runs smoothly while a 3M-triangle map with 14,000 separate images / 40,000 materials lags badly. Run `optimize-chunks.py` before packing, and check whether UVs repeat before attempting texture-atlas packing (repeating UVs require `TEXTURE_2D_ARRAY` or shader `fract()` rather than naive UV remapping).
- **Tighten `chunkMaxDistance` to match `fogFar`:** Setting `chunkMaxDistance` much larger than `fogFar` wastes draw calls on hidden fogged districts. Keep `chunkMaxDistance` around `1000–1400 m` on multi-km maps.
- **Collision triangle budget:** Exclude fine foliage, poles, wires, fences, and micro-props via `collisionExcludePatterns` so `MeshCollider` stays fast in-browser on multi-km worlds.
- **Public repo safety:** Keep copyrighted/local source files and generated `.fpvmap` packs strictly inside gitignored `.local/`. Never commit third-party assets or machine-local paths.
- **Mandatory browser QA:** Never treat export exit `0` as done. Load the `.fpvmap` in the simulator with your set's browser-driving capability (note: built-in upload tools may cap files at ~50 MB; for larger packs, also verify with `parseFpvMap` in Node and test in a desktop browser or Playwright), inspect screenshots across spawns, verify upright orientation, textures, AGL readout, collision response, `0` console errors, and `0` failed requests.
