# Traffic car assets

Sedan, hatchback-sports and SUV originate from [Kenney Car Kit](https://kenney.nl/assets/car-kit), version 3.1, downloaded 2026-10-05. The kit is released under Creative Commons CC0; its original license is retained in `LICENSE.txt`.

These GLB derivatives separate painted body triangles into a `BodyPaint` material and normalize dimensions/contact origin. Model coordinates are X forward, Y left, Z up. The shared original 512×512 palette texture remains local under `Textures/`.

| Asset | Dimensions: length × width × height | Original triangle count |
| --- | --- | --- |
| sedan.glb | 4.3 × 1.8 × 1.5 m | 2,032 |
| hatchback-sports.glb | 4.1 × 1.8 × 1.45 m | 2,088 |
| suv.glb | 4.6 × 1.9 × 1.7 m | 2,474 |

Body paint is marked magenta for the runtime body-only shader. Windows, lamps and tires keep their original textured materials. No runtime requests to an asset host are required.

## Original additions

`audi-a3.glb`, `mazda-cx5.glb` and the three `sports-*.glb` models are original, stylized representations created for this simulator, released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). To the extent possible under law, the authors waive copyright and related rights in these five mesh assets. They contain no downloaded manufacturer/game geometry or textures. Vehicle names identify the inspiration; these are not manufacturer CAD models or endorsed products.

| Asset | Reference | Bounds: length × width × height | Triangles | Materials / textures |
| --- | --- | --- | --- | --- |
| audi-a3.glb | 2020 A3 Sportback | 4.343 × 1.816 × 1.458 m | 832 | 4 / none |
| mazda-cx5.glb | 2018 CX-5 | 4.550 × 1.840 × 1.675 m | 884 | 4 / none |
| sports-wedge.glb | Retro Italian wedge coupe | 4.140 × 1.890 × 1.070 m | 1,164 | 4 / none |
| sports-berlinetta.glb | Classic Italian berlinetta | 4.230 × 1.800 × 1.120 m | 1,314 | 4 / none |
| sports-turbo.glb | Retro rear-wing supercar | 4.360 × 1.900 × 1.150 m | 1,336 | 4 / none |

Overall dimensions follow the [Audi technical sheet](https://www.audi-mediacenter.com/system/production/uploaded_files/18079/file/e7dfbf2097a576a4cf18555de94a397e756d4c92/etd_A3_Sportback_40_TFSI_e_S_tronic.pdf?disposition=attachment) and [Mazda owner's manual](https://www.mazdausa.com/static/manuals/2018/cx5/contents/10020110.html). Width is the published body width; small stylized mirrors fit within that budget. Shapes and proportions are approximate. Contact origin and axes match the Kenney derivatives. Lamps are reflective details, without independent light emission.

Sports-car dimensions are authored proportions, not manufacturer specifications. The wedge and rear-wing silhouettes take broad inspiration from retro Lamborghini and Ferrari shapes without logos or model-specific claims. All three use vivid yellow, red and blue runtime body paint; normal cars retain their existing palette. They use the same random model selection as other traffic, with a sports driving profile: 1.6× road-class cruising speeds and 4 m/s² acceleration. Traffic spacing, turn limits and junction yielding still apply.

Reproduce the original assets with Blender 5.0+ (development tool only; no runtime dependency):

```sh
blender --background --factory-startup --python scripts/generate-traffic-cars.py -- --output-directory public/models/traffic
```

Add `--source-directory <directory>` to save editable Blender files. Use `--models sports-wedge sports-berlinetta sports-turbo` to generate only the sports cars. The generator validates triangle/material counts, nonzero triangle areas, exported bounds and neutral body vertex colors. Body paint uses zero metalness so the runtime magenta marker remains intact in Cesium's diffuse material stage. The runtime model names and following lengths share one manifest in `src/traffic/TrafficConfig.ts`.

## Realistic vehicles (Google 3D Tiles & `.fpvmap`)

Both Google 3D Tiles mode (`TrafficRenderer`) and `.fpvmap` living worlds (`FpvMapLivingWorld`) load the nine textured PBR vehicles under `realistic/` from [mintdotgg/free-3d-models](https://github.com/mintdotgg/free-3d-models), released under [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/) (copy retained in `realistic/LICENSE-CC0.md`). All nine assets are upright (`+Y` up), `+Z`-forward, single-mesh GLBs with embedded JPEG PBR textures (no Draco/Meshopt/WebP extensions required). Runtime metadata, native bounds, and target lengths are defined in `src/world/fpvmap/realisticCars.ts`.

| Asset | Target length | Category |
| --- | --- | --- |
| `realistic/1990s-family-sedan.glb` | 4.5 m | sedan |
| `realistic/1990s-boxy-suv.glb` | 4.7 m | suv |
| `realistic/1990s-tuner-coupe.glb` | 4.4 m | coupe |
| `realistic/1990s-supercar.glb` | 4.5 m | supercar |
| `realistic/1980s-square-body-pickup.glb` | 5.3 m | pickup |
| `realistic/black-and-white-police-car.glb` | 5.0 m | police |
| `realistic/vintage-yellow-taxi.glb` | 4.9 m | taxi |
| `realistic/compact-cargo-van.glb` | 4.4 m | van |
| `realistic/airport-shuttle-bus.glb` | 7.6 m | bus |
