# Satellite Drone Simulator

A browser-based FPV drone simulator where the **world is the map**. Search any real-world location, then fly over it in first-person view using a real radio controller or keyboard. The flight model includes motor thrust, drag, inertia and approximate inflow thrust loss for a representative 5-inch quad.

## Quick Start

```bash
# Install dependencies
npm install

# Create environment file
cp .env.example .env
# Edit .env and add your API keys (see below)

# Start dev server
npm run dev
```

Open `http://localhost:5173` in your browser.

Dependency installation applies a version-pinned Cesium engine patch through
`patch-package`; keep install scripts enabled. It updates skin matrices once after
all node transforms, avoiding repeated rig calculations during bird animation
([upstream issue](https://github.com/CesiumGS/cesium/issues/12804)). Production
builds use Cesium sources to include the patch. When upgrading Cesium, review the
patch and run `CesiumAnimationPerformance.test.js` before changing the version pins.

## API Keys

Create a `.env` file with:

```
VITE_GOOGLE_MAPS_API_KEY=your_key_here
VITE_CESIUM_ION_ACCESS_TOKEN=your_token_here
```

### Google Maps Platform

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and link a **Billing** account to the project (Google Maps Platform requires active billing even within the free monthly tier).
2. Enable all four APIs under **APIs & Services → Library**:
   - **Maps JavaScript API**
   - **Places API (New)** *(powers live search suggestions in the location picker)*
   - **Geocoding API** *(used when clicking **Locate** or pressing Enter on an address)*
   - **Elevation API**
3. Create an API key under **APIs & Services → Credentials** and add it to `.env`.
   - If you restrict the key by **Websites (HTTP referrers)**, add `http://localhost:5173/*` and `http://127.0.0.1:5173/*`.
   - If you restrict the key by **API**, allow all four APIs above.

The Google key is used for the location picker, flight minimap, Places/Geocoding search, and Elevation.
Google Map Tiles API is not required.

### Cesium ion

1. Sign in to [Cesium ion](https://ion.cesium.com/).
2. Add **Google Photorealistic 3D Tiles** from the Asset Depot to **My Assets**.
3. Create an access token with access to that asset and **Cesium World Imagery**
   (the globe's default base imagery). Add it as `VITE_CESIUM_ION_ACCESS_TOKEN`.
4. Restart the dev server after changing `.env`.

The 3D world loads through Cesium ion using `createGooglePhotorealistic3DTileset`.
Never commit real keys or tokens.

## How to Use

1. **Search** — Type a location in the search bar (or click the map)
2. **Fly Here** — Click the button to enter FPV view
3. **Fly** — Use keyboard controls or plug in a radio controller
4. **Pause** — Press ESC to pause, change location, or adjust settings

The bottom-right satellite minimap shows the drone's heading, launch point (H),
and recent flight trail. Its footer shows horizontal distance and direction home.
Use −/+ to collapse or expand it; that preference persists across flights and reloads.
Navigation updates at 5 Hz; the trail retains
up to 300 points, sampled after at least 2 m of horizontal travel, and clears on reset.
The picker and minimap share one Google Maps instance across flight and pause.
Moving into new areas can still fetch map imagery; navigation itself needs no
Places or Elevation queries. For offline custom worlds, see [Custom `.fpvmap` maps](#custom-fpvmap-maps) below.

The top-left flight label follows the drone's current position using bundled
Natural Earth data: `Near <settlement>, <region>, <country>`. Names are approximate;
the nearest mapped settlement must be within 50 km. Remote areas show the country
or current coordinates. Labels refresh after 100 m of travel, at most once per
second, without external geocoding requests. [Data and limitations](src/world/data/ATTRIBUTION.md#offline-flight-labels).

### Custom `.fpvmap` maps

You can fly self-contained local maps (`.fpvmap` v1 archives) offline with zero
API keys using a Three.js backend (WebGPU primary, WebGL2 fallback) and exact
3D rigid-body collisions (`MeshCollider`).

- **Load:** Click **Load Map** or drag and drop a `.fpvmap` file onto the location picker, choose a spawn point, and click **Fly Here**.
- **Sample map:** Run `npm run build:sample-map` to generate a small procedural CC0 test pack (`tmp/sample-courtyard.fpvmap`).
- **Build or convert maps:** Use the bundled project skill at [`.agents/skills/build-fpvmap/SKILL.md`](.agents/skills/build-fpvmap/SKILL.md) (inspect, Blender conversion, spatial chunking, `collision.glb`, texture deduplication/compression, `DEFLATE` packing, unpack/edit, and validation).
- **Design & roadmap:** [`.fpvmap` backend design](docs/superpowers/specs/2026-12-29-fpvmap-world-backend-design.md), [engine notes](docs/experiments/fpvmap-authoring-and-engine-notes.md), and [roadmap](docs/ROADMAP.md).

### Saved places

Open **Places** from the location picker or pause menu. Selecting a favorite or
recent place starts a flight there immediately, replacing a paused flight.
Use the save form to bookmark the selected map location or the drone's current
position from pause. Favorites can be renamed or removed.

The browser stores up to 50 favorites and the latest 20 distinct successful launch
locations. Failed or cancelled launches do not enter Recent. Clearing Recent does
not remove favorites. If browser storage is unavailable, changes remain available
for the session and Places shows a warning. Bookmarks store coordinates and a name;
flight altitude, orientation and settings are not saved. The existing safe-surface
search can place the drone near the saved coordinates.

### Performance diagnostics

Press **Ctrl+Shift+D** to open developer diagnostics. Frame pacing shows median,
p95/p99, worst intervals and counts above 33.3/50 ms. Expand **CPU timings** for
flight, contact preparation, individual height queries, population preparation,
simulation, actor updates and Cesium render submission. Each row retains at most
600 recent samples; percentile ranks use the nearest-rank method. CPU wall times
can include GPU waits; they are not GPU timings. Totals contain subphases and
must not be added together. Sampling is disabled when the overlay is closed and
resets on pause/resume and new flights. Capture comparisons with the same build,
viewport, settings and route in a foreground browser.

### Road traffic

**Settings → Flight → Road Traffic** enables simulated cars on public mapped
roads. It defaults on and remembers your choice. Cars use eight locally packaged
CC0 models, including stylized Audi A3 and Mazda CX-5 representations and three
retro sports coupes. Sports cars appear randomly with vivid yellow, red or blue
paint; other cars retain varied body colors. Sports coupes target 1.6× the usual
road-class cruising speed and accelerate at 4 m/s² instead of 2 m/s². They still
brake for traffic, slower roads and turns; congestion can hold them behind normal
cars. Braking lookahead expands with stopping distance. Their lighting follows the scene's daylight/night exposure; demand
follows the displayed simulator time.
This represents plausible traffic, without live congestion or real vehicle positions.

Traffic stays within 1 km of the drone, with a 300-car ceiling and separate bounded
road cache. It updates at 10 Hz, freezes on pause, rebuilds on reset and cleans up
when leaving a location. Roads appear gradually as loaded 3D surfaces are checked.
Missing surfaces wait for loaded 3D tiles and retry with bounded backoff; rejected
surfaces remain empty. Completed height probes and pending retries survive overlapping
coverage refreshes. Validation prioritizes surfaces near the moving drone. Tunnels
are excluded. Lane direction
uses available map tags and approximate right-hand driving. Bridges and road/mesh
alignment are best effort; height probes cannot identify every flat roof.

Road and path surface preparation shares a cooperative 2 ms allowance after the
flight update, with at most two height queries per display frame. Preparation
defers when preceding scene updates have already used 24 ms, admitting a slice
after four consecutive busy frames to prevent starvation; roads and paths
alternate priority. A synchronous height query can exceed the allowance. Busy
frames can therefore delay population appearance. Contact sampling and 500 Hz
flight physics retain their existing timing and validation rules.

Road geometry comes from OpenFreeMap/OpenMapTiles, based on OpenStreetMap. No extra
key or backend is needed. Provider credits appear in the flight and recording.
The developer overlay exposes traffic counters separately from Google tile counters.
See the [design](docs/superpowers/specs/2026-10-05-road-traffic-design.md) and
[verification record](docs/superpowers/plans/2026-10-05-road-traffic.md).

At noon, target density ranges from 8 cars per kilometre of directed minor road
to 28 on motorways. Placement is weighted by road length and this density, so short
segments do not dominate long boulevards. Newly validated roads receive up to eight
spawn attempts every 0.2 seconds. Time-of-day demand and safe spawn gaps can reduce
actual counts.

Pedestrians use mapped outdoor footways, pedestrian streets and explicitly walkable
paths within 400 m of the drone. Their target is one person per 11.25 m of eligible
path, capped at 110. Access restrictions, indoor/elevated paths and segments within
4 m of mapped roads or railways are excluded. Paths also require valid 3D surface
heights and gentle, continuous slopes; ordinary roadside sidewalks are not generated.
People spawn at random path positions at least 2 m apart, walk at 1–1.6 m/s and
randomly choose connected paths. Dead ends and leaving the radius retire them.

## Birds

The Birds setting enables 30 nearby birds: two pigeon flocks of six, five gulls,
nine swallows, three independent solo flyers and one eagle. Encounters begin at
varied bearings and replenish individually as flight moves onward. Nearby or
camera-visible groups stay alive; distant groups replenish outside the view.
A chase target therefore keeps its identity while it remains nearby or visible.

Approaching the birds triggers bounded escape turns, faster flight and flapping.
Flock alarms propagate over time; independent solo flyers do not share alarms.
Birds settle back into normal flight after the threat passes. Pause freezes both
motion and wing animation. Altitudes are relative to encounter origins; birds do
not detect scanned buildings, trees or terrain. Model credits are available in
[asset attribution](public/models/birds/ATTRIBUTION.md). The swallow is an original animated model with reproducible Blender source.

## Controls

### Flight recording

Click **Record**, or press **R**, during a flight. Press R again or click
**Stop**, then **Download**. The video includes drone sound and provider
attribution, without the HUD, minimap, menus, or recording controls.

Recording pauses with the flight; leaving a location finishes the clip and
keeps it available in the picker. Download can be retried. **Discard** clears
the clip before another recording. Reloading the page loses unsaved footage.

Capture keeps the starting aspect ratio, fits within 1920 × 1080 without
upscaling, and targets 60 fps. Resizing adds letterboxing. MP4 is preferred;
WebM is used when supported instead. Capture stops after five minutes of
active flight or 256 MiB of encoded data, whichever comes first. Actual frame
rate depends on browser and hardware performance. Hiding the tab pauses a
recorded flight; resume explicitly when returning.

General map-content video-use permission remains a release condition; retaining
provider attribution alone does not establish permission.

### Keyboard

| Key                | Action               |
| ------------------ | -------------------- |
| W / S              | Throttle up / down   |
| A / D              | Yaw left / right     |
| Arrow Up / Down    | Pitch forward / back |
| Arrow Left / Right | Roll left / right    |
| ESC                | Pause / Resume       |
| Space              | Repair / recover nearby |
| R                  | Record / Stop video  |

### Radio Controller (USB)

Plug in your FPV radio via USB-C in Joystick mode. Supported radios with auto-detected presets:

- RadioMaster (Boxer, TX16S, Pocket, Zorro)
- Jumper (T-Pro, T-Lite)
- TBS Tango 2
- BETAFPV LiteRadio 2 SE

Any radio with 4+ axes works — use the Controller Setup wizard to map custom axes.

## Rendering

Rendering follows display density up to 1.5 pixels per CSS pixel, limiting
high-DPI rendering to 2.25 times the baseline pixel count. Cesium's default 4×
MSAA remains in use where supported. Tile-detail settings are unchanged.

### Time of day

Flight Settings → **Real time of day** uses the machine's current UTC instant
at the selected flying location. Default is frozen solar noon, corrected for
longitude and the equation of time. Low winter sunlight uses summer noon so
default flying remains bright, including polar locations.

Sky colors, Sun/Moon directions, lunar phase, clouds, fog and tile exposure
follow the same environment state. Physics and clouds freeze on pause;
real-time daylight continues. Settings changes apply when resuming. Physics
Settings → Reset to Defaults restores Light wind and pleasant daylight.

The local sky fits the 30 km FPV camera range. Sun/Moon positions use Cesium
astronomy with its supported approximate Earth-fixed transform. Lit geometry
uses directional lighting and shadows; Google photogrammetry retains its
photographed shadows and uses exposure grading for night. Moving building
shadows, artificial city lights and live weather are not simulated.

## Tile reuse during practice

Keep the app tab open between flights. Resetting, pausing, and changing locations
reuse the same Google tileset and its loaded tiles. The tileset retains up to
6 GiB of tile content, with another 0.5 GiB available for the current view.
Cesium may evict older tiles when this budget fills. Unseen sibling tiles are
not speculatively downloaded; turning toward a new area can require streaming.

Browser HTTP caching follows the server's expiry and revalidation headers.
There is no permanent/offline download cache. See the
[Google tile caching policy](https://developers.google.com/maps/documentation/tile/policies).
Cesium ion Community currently includes
[1,000 Google root-tile requests per month](https://cesium.com/platform/cesium-ion/pricing/);
these are distinct from individual content-tile requests. Reloading the app
discards its in-memory tileset and can require another root request.

## Commands

Project knowledge is indexed in [Documentation](docs/README.md), including
[offline maps experiment notes](docs/experiments/offline-maps.md). The Google map mode remains the default.

```bash
npm run dev       # Start development server
npm run build     # Production build
npm run preview   # Preview production build
npm run test      # Run physics + PID tests
npm run test:watch # Watch mode tests
```

## Architecture

```
src/
├── core/           Pure physics + input logic (zero external deps)
│   ├── physics/    500Hz quadrotor force model, Euler integrator
│   ├── flight-controller/  PID rate controller + motor mixing
│   └── input/      Gamepad API, axis mapping, keyboard fallback
├── world/          CesiumJS: 3D tiles, coordinates, terrain
├── camera/         FPV camera sync (horizontal FOV, default 110°)
├── game/           Game loop, crash detector, telemetry publisher, motor audio
├── store/          Zustand state management
└── ui/             React UI overlays + theme.ts design token system
```

## Tech Stack

- **Renderer**: CesiumJS with Google Photorealistic 3D Tiles
- **Physics**: Custom quadrotor force model at 500Hz
- **Input**: Web Gamepad API + keyboard fallback
- **UI**: React 19 + Zustand (minimal overlays)
- **Build**: Vite + TypeScript

## Physics Model

- 5" 6S freestyle quad, representative build: 644g AUW, 225mm wheelbase, symmetric X
- 4-motor X config with shared `MOTOR_LAYOUT` constant
- Euler integration at 500Hz; render frames catch up at 10 FPS or above
- Catch-up limited to 100ms after a render stall or inactive tab
- Radio sampled for each physics step (browser device updates may be slower)
- Loaded RPM curve (`RPM = maxRPM * command^0.618935545`), normalized RPM/thrust power law; hover near 15% raw command, ~11:1 static thrust-to-weight
- Axial-inflow thrust loss: thrust falls linearly to zero at prop pitch speed (climb/forward flight)
- Quadratic angular drag (`-k * |omega| * omega`)
- Direction-dependent translational drag (3x vertical multiplier for downwash)
- Frame drag and propeller inflow use air-relative velocity (drone velocity minus wind).
- Lateral rotor drag scales with loaded motor RPM; conservative hover coefficient 0.025 N/(m/s).
- Physics Settings offers Calm (0 m/s), Light (1.5 m/s, default) and Breezy (4 m/s), plus mean speed, wind-from direction and gust controls. Direction is clockwise from north; the HUD airflow arrow points where the air travels relative to the drone heading.
- Gust strength bounds horizontal velocity variation; vertical variation stays within 10% of that value. Light uses 0.35 m/s gust strength, Breezy 1 m/s. Cloud drift follows the configured mean wind. Motor pitch follows RPM, with softened upper harmonics. Air-relative speed adds at most 25% to rotor noise texture; stopped motors produce no wind hiss.
- Wind advances with simulation time, freezes on pause, and resets with the flight. The bounded wind model and rotor-drag coefficient are flight-feel approximations, not measured weather or flight-data calibration.

- Asymmetric motor spin-up/down (spin-down 1.3x slower)
- Motor spin-up lag (first-order filter, τ=18ms) and transient 6S internal-resistance load voltage sag (~2.5% RPM / ~5% thrust at sustained 4-motor full load, τ=180ms, with unlimited pack capacity)
- Descent propwash wake: descending through the rotor's own slipstream (`-7 < v_axial < -0.5 m/s` at low lateral airspeed) reduces thrust efficiency by up to 16% and adds bounded turbulent pitch/roll shimmer
- Ground effect air cushion: upright flight within 2.5 rotor diameters (~0.32m) of the surface below increases lift by up to 15%
- Rotor gyroscopic precession: spinning propeller + bell angular momentum couples rapid pitch/roll rotations
- PID rate controller with derivative damping on measured rotation and separate setpoint feedforward (simulation-tuned gains; not Betaflight GUI units)
- Configurable horizontal FOV (60-140°, default 110°), camera tilt default 25°

Aerodynamic basis: [NASA's drag equation](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/drag-equation/) and [experimentally validated linear rotor drag](https://arxiv.org/abs/1712.02402). Frame drag and rotor drag are separate effects; the existing frame-drag calibration remains within the reference flight-envelope test after adding rotor drag.

Potential realism extensions: [ground effect](https://arxiv.org/abs/2506.19424) attitude-dependent lateral forces and [wall proximity](https://arxiv.org/abs/2509.21496) close to buildings need 3D wall geometry before implementation. The current model does not simulate building wakes or battery state-of-charge depletion.

### Calibration sources

| Parameter | Value | Basis |
|---|---|---|
| Mass, wheelbase | 644g, 225mm | Published: [iFlight Nazgul Evoque F5 V2](https://shop.iflight.com/Nazgul-Evoque-F5-V2-6S-Pro1954) (with 6S 1400mAh) |
| Max RPM, `kT`, RPM curve | 30111.798, 1.9966117e-8 N/RPM² at 30527 RPM, command exp 0.618935545, thrust exp 2.100380259 | Fit to [T-Motor F60 Pro V 1750KV + T5147-3 bench](https://www.ligpower.com/cn/product/f60prov-fpv-motor.html) (RPM within 6%, thrust within 10% at 20–100%) |
| Prop pitch, diameter | 4.7in, 5.1in (0.1295m) | T5147-3 geometry |
| `kQ` | 2.5e-10 | Estimate: implied shaft power ≈ 67–77% of bench electrical power |
| Inertia | 0.00165 / 0.00125 / 0.0027 kg·m² | Estimate: point-mass motors, arms, central battery/body |
| Rotor inertia | 4.5e-6 kg·m² | Estimate: 5.1" tri-blade prop + 2207 motor bell |
| Cd·A | 0.007 m² lateral (3x vertical) | Estimate: tuned so level top speed ≈ the advertised 190 km/h |
| Motor lag, load sag | 18ms, 2.5% RPM (τ=180ms) | Estimate: transient 6S load sag without battery discharge |
| Propwash, ground effect | 16% peak loss, 15% max cushion | Flight-feel approximations for wake descent and low skimming |
| FOV | 110° horizontal | Approximation of [DJI O3](https://www.dji.com/o3-air-unit/video) 12.7mm-equivalent lens (155° is diagonal); not a calibrated live-feed FOV |

Not modeled: battery discharge/depletion, current limits, motor heating,
3D wall/overhang mesh collisions, and lens distortion.
Bench power figures inform estimates only; there is no battery depletion simulation.
Hover below 20% command is extrapolated from the bench curve.

One canonical aircraft is used automatically; saved physical overrides are ignored.
Controller, rates, camera and other nonphysical preferences are preserved. Flight &
environment contains wind/spawn preferences and their reset. Dynamic coefficients
remain representative estimates, not a calibration against matched real flight data.

Automated validation checks individual motor torques against `r × F` and
opposing propeller reaction, rotor gyroscopic precession, gravity, inverted thrust,
hover, load voltage sag/recovery, descent propwash wake, ground effect cushion,
wind-relative drag, and closed-loop takeoff, forward travel, turning and Acro attitude retention.
The static motor model stays within 6% RPM and 10% thrust of the five published
20–100% bench points above. Short stick pulses are checked on all axes in both
directions at 10%, 21% and 50% throttle; their peak rotation stays below 140% of
the peak requested rate and settles below 0.05 rad/s after release. These are
regression bounds, not measured real-drone response tolerances.

The mechanics follow [Newton–Euler quadrotor dynamics](https://vnav.mit.edu/material/06-Control1-notes.pdf);
derivative damping follows the [gyro-based D-term principle](https://betaflight.com/docs/wiki/guides/current/Deep-Dive).
Matching bench thrust and an advertised top speed does not validate transient
handling, battery behavior or propwash against a specific physical airframe. Real-flight calibration remains tracked
under [R1 in the roadmap](docs/ROADMAP.md).

Development calibration: [deterministic replay, raw 500Hz export and reports](docs/experiments/physics-calibration.md).
The measured static propulsion fit is automatic. Published RPM RMS error improves 2.013% → 1.355%;
separate F40 bench measured-RPM/thrust RMS improves 5.054% → 4.465%. All flights
resolve current physical defaults without profiles or activation controls. Matched target flight dynamics remain unvalidated.
Settings → Controller → Flight rates offers opt-in Betaflight Actual rates with independent
center sensitivity, maximum rate and expo per axis. The original polynomial model remains
the default; switching models preserves both sets of values.

Gentle ground and rooftop landings allow resting and taking off again. Severe
impacts in Standard mode disable motors while the drone continues moving and
settles. Press Space to repair and recover nearby; a disabled drone shows a passive hint.
the pause menu also provides Restart from home. Recovery places the drone airborne
without holding an automatic hover.

Physics Settings → God mode retains physical contacts without damage. The choice
is saved locally; Reset to Defaults restores Standard mode. Contacts approximate
sampled ground, roofs and inferred building sides in a bounded wall-contact trial.
Sparse forward/side probes and cached contacts reduce height-query demand. Canopies
can produce false walls; fast approaches and thin obstacles can be missed. Height
sampling cannot describe underpasses or overhangs. Missing geometry allows flight
to continue and can cause clipping; missing textures do not disable available contacts.

## License

ISC
