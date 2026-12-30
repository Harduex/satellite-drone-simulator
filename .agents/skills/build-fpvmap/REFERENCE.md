# `build-fpvmap` Reference

## `recipe.json` Schema

```json
{
  "id": "my-world",
  "name": "My World",
  "description": "Converted local world.",
  "author": "Author",
  "license": "CC0-1.0",
  "attribution": "Source attribution.",
  "outputDir": ".local/my-world/build",
  "checkpointBlend": ".local/my-world/checkpoint.blend",
  "sources": [
    {
      "path": ".local/my-world/source/scene.fbx",
      "offset": [0, 0, 0],
      "excludePatterns": []
    }
  ],
  "textureSearchDirs": [".local/my-world/source/textures"],
  "origin": "auto",
  "scale": 1.0,
  "excludeLodPatterns": ["^lod[_\\d]", "_lod\\d*$", "\\blod\\b"],
  "maxTextureDim": 1024,
  "chunkSize": 1000,
  "chunkMaxDistance": 2500,
  "emitCollision": true,
  "collisionExcludePatterns": ["palm", "tree", "bush", "hedge", "grass", "fern", "plant", "flower", "wire", "cable", "leaf", "frond"],
  "spawns": [
    {
      "id": "start",
      "name": "Start",
      "x": 0,
      "z": 0,
      "clearance": 4.0,
      "headingDeg": 0,
      "fallbackY": 15
    }
  ],
  "environment": {
    "skyColor": "#6ca2d4",
    "horizonColor": "#e8cfa6",
    "groundColor": "#564d3e",
    "sunDirection": [0.65, 0.58, 0.49],
    "sunColor": "#ffe7c4",
    "sunIntensity": 2.8,
    "ambientIntensity": 0.75,
    "fogNear": 350,
    "fogFar": 2600
  },
  "life": {
    "birds": false
  },
  "embedRecipe": true
}
```

## Field Notes

- **Coordinates:** `y-up-meters` (`+X` East, `+Y` Up, `-Z` North). Blender's `+Z` up maps automatically via glTF export (`export_yup=True`): Blender `(bx, by, bz)` → Three.js `(bx, bz, -by)`.
- **`headingDeg`:** Clockwise compass bearing from North (`0` = `-Z`, `90` = `+X`, `180` = `+Z`, `270` = `-X`).
- **`origin`:** `"auto"` centers the combined X/Y footprint near `(0, 0)` and shifts minimum Z to `0` (`z_min` → `0`). Pass `[bx, by, bz]` (Blender coordinates) to keep a specific landmark near `(0, 0, 0)` across rebuilds.
- **`chunkSize`:** When `> 0`, meshes are grouped by their world-space center `(cx, cy)` into grid cells of `chunkSize × chunkSize` meters and exported as `chunks/chunk_<gx>_<gy>.glb`. `world.glb` holds a minimal ground anchor so `assets.world` stays valid while `chunks[]` handles distance-culled rendering.
- **`emitCollision`:** Exports `collision.glb` (geometry only, zero textures/materials!) so `MeshCollider` covers every chunk with fast load time and minimal archive overhead. Avoid short unanchored substrings in `collisionExcludePatterns` (e.g. bare `"veg"` can accidentally strip road/ground meshes whose names contain those letters); prefer anchored or specific patterns such as `"^veg[_\\d]"` or `"vegetat"`.
- **`maxTextureDim`:** Downscales oversized textures inside Blender before GLB export to stay under GPU `maxTextureDimension2D` and the `512 MiB` archive cap.
- **`embedRecipe`:** Copies `recipe.json` into the `.fpvmap` archive (ignored by the runtime parser) so any generated map remains self-describing and re-editable.
- **`extract-life-layers.mjs`:** Slices each road/walkway mesh along its principal axis into multi-point median centerlines (so curved ramps and S-bends stay on asphalt instead of cutting chords across embankments), skips `--auto-sidewalks` on motorways/freeways/bridges/ramps (avoiding highway median pedestrians), and defaults to a tight `10 m` stitch radius with `2.5 m` elevation tolerance so overpass/underpass decks do not snap together.

## Blender 5.0 Notes

- Blender glTF exporter exports `Z-up` → `Y-up` automatically (`export_yup=True`).
- Always pass `--python-exit-code 1` if calling from CI/scripts so Python tracebacks return a non-zero exit code.
- External textures referenced by FBX files are relinked by basename across `textureSearchDirs` when missing from the FBX's embedded folder.
