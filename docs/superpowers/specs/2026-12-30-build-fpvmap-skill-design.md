# `build-fpvmap` Project Skill & Full-State Pipeline Design

**Date:** 2026-12-30  
**Roadmap ID:** `MAP-BUILDER-AGENT`  
**Status:** Approved by user

## 1. Intent & Why

Turn the one-off local map conversion scripts into a portable, project-owned skill (`.agents/skills/build-fpvmap/`) so any coding agent opening this repository can convert, sanitize, chunk, validate, unpack, and patch `.fpvmap` v1 packs reproducibly with zero browser runtime bloat. Validate the pipeline at scale by converting a full multi-district local FBX world (kept strictly in gitignored `.local/`).

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Portable project skill:** `.agents/skills/build-fpvmap/` with concise `SKILL.md` (<100 lines, standard Agent Skills frontmatter) plus deterministic Python (Blender) and Node scripts.
- **Any-source conversion:** Accept one or more local `.fbx`, `.blend`, or `.glb` files, normalize world transforms to Three.js `y-up-meters`, drop distant duplicate LOD meshes, preserve embedded/external textures, fix zero-opacity imported materials, and convert cutout `BLEND` materials (foliage/fences/wires) to `MASK` (`alphaCutoff: 0.45`).
- **Large-world scaling:** Support spatial chunking (`chunks/*.glb` with explicit `min`/`max` AABBs and `maxDistance` culling) and a separate simplified `collision.glb` so multi-kilometer worlds keep full-map collision (since `FpvMapWorldBackend` collides against `collision.glb` when present, else only `world.glb`).
- **Self-contained packaging & validation:** `DEFLATE` ZIP writer (zero external URIs, `<= 4096px` texture check, `512 MiB` archive cap check, optional embedded `recipe.json`), unpack/patch round-trip script, and strict manifest/GLB validator.
- **Public-repo safety:** Zero proprietary/game-specific references, paths, or assets inside `.agents/skills/build-fpvmap/` or committed docs.

### Non-Goals
- Modifying browser runtime physics (`src/core/physics/*`).
- Redistributing copyrighted game assets or bundling third-party source maps.
- Generating living-world `roads.json`/`paths.json`/`trees.json` from raw FBX automatically (supported as optional pass-through layers in `recipe.json` when provided).

### Anti-Goals
- Shipping `world.glb`-only collision on chunked maps (causes missing collisions in `chunks[]`).
- Marking a build done without validating the archive and visually inspecting rendered spawns with zero console errors.

## 3. Approaches Considered

- **Approach A (Selected): Spatial-chunked `.fpvmap` pipeline (`world.glb` + `chunks/*.glb` + `collision.glb`).** Blender converts/sanitizes each source file (with cached `.blend` checkpoints and LOD filtering), splits district meshes into spatial GLB chunks and a simplified collision GLB, and a Node packer writes a `DEFLATE`-compressed `.fpvmap` with raycast-verified spawns and validation. Trades slightly more pipeline code for fast load, lower GPU memory, culling, and complete collision coverage on multi-km worlds.
- **Approach B (Rejected): Single monolithic `world.glb`.** Simpler converter, but risks slow `MeshCollider` startup, excessive GPU memory, poor frame rates, and hitting the `512 MiB` archive cap on multi-km worlds.

## 4. Architecture & Files

```
.agents/skills/build-fpvmap/
├── SKILL.md                      # Concise workflow, checklist, gotchas (<100 lines)
├── REFERENCE.md                  # recipe.json schema & manifest/WebGPU reference
└── scripts/
    ├── inspect-assets.py         # Blender: inspect FBX/blend bounds, mesh/LOD counts, texture health
    ├── convert-blender.py        # Blender: convert FBX/blend list -> sanitized world/chunks/collision GLBs
    ├── pack-fpvmap.mjs           # Node: patch GLB alpha/URIs, validate bounds, write DEFLATE .fpvmap
    ├── unpack-fpvmap.mjs         # Node: unpack any .fpvmap for direct editing & repacking
    └── validate-fpvmap.mjs       # Node: standalone ZIP/manifest/GLB/URI/size/texture validator
```

### Runtime Alignment Constraints
- `FpvMapWorldBackend` loads `world.glb` + all `chunks[]` into the scene, applies `maxDistance` visibility culling per chunk, and builds `MeshCollider` from `collision.glb` if present (otherwise only `world.glb`). Therefore chunked maps **must** emit `collision.glb`.
- `parseFpvMap` enforces a `512 MiB` cap on the archive and each inflated entry. `pack-fpvmap.mjs` checks both and reports exact sizes so oversized textures can be resized (`--max-tex-dim`, default `1024` for large multi-km packs or `2048` standard) before packing.
- Spawns in `recipe.json` use `y-up-meters` (`[x_east, y_up, z_south]`, clockwise `headingDeg` from `-Z`). When `convert-blender.py` exports a collision mesh or raw triangles, it optionally raycasts down from each requested `(x, z)` spawn to place `y = surfaceY + clearance`.

## 5. Verification Gate
1. Unit/CLI smoke check: run `validate-fpvmap.mjs` on a generated sample map and verify `unpack-fpvmap.mjs` round-trips cleanly.
2. Full-scale test: convert a local multi-district FBX dataset into a chunked `.fpvmap` with spatial chunks, `collision.glb`, and raycast-verified spawns across all major districts.
3. Live browser verification: load the generated `.fpvmap` in `LocationPicker`, verify renders across spawns, AGL/collision response, `0` console errors, and `0` failed requests.
4. Security check: verify zero secrets, machine-local paths, or unrelated/proprietary names in committed files.
