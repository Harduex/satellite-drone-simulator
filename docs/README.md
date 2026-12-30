# Documentation index

Start here for project knowledge. Agent instructions for documentation live in [AGENTS.md](AGENTS.md); repository-wide instructions remain in [../AGENTS.md](../AGENTS.md).

## Product and architecture

| Document | Purpose |
|---|---|
| [Project README](../README.md) | Setup, controls, current behavior and technical overview |
| [Product roadmap](ROADMAP.md) | Outcomes, Now/Next/Later horizons, dependencies and decision status; central index of postponed ideas and undecided proposals |
| [Product requirements](../SATELLITE_DRONE_SIM_PRD.md) | Historical MVP requirements; future candidates moved to the product roadmap |
| [Design](../DESIGN.md) | Flight deck design system: shared tokens, control dimensions, panel framing and picker composition |
| [Implementation plan](../PLAN.md) | Historical implementation plan; verify current status against code |

## Experiments

| Document | Status |
|---|---|
| [Offline and custom maps](experiments/offline-maps.md) | Helsinki and textured Grove Street feasibility evidence; future scope lives in the roadmap |
| [`.fpvmap` authoring and engine notes](experiments/fpvmap-authoring-and-engine-notes.md) | Engine contracts, WebGPU texture/material gotchas, collision/chunking budgets and pipeline rules for `MAP-BUILDER-AGENT` |
| [Simulator improvements](experiments/simulator-improvements.md) | Wind/daylight scope and reproduced crash-timing evidence; decisions live in the roadmap |
| [Living-world and traffic research](experiments/living-world-research.md) | Traffic implemented locally; aircraft research covers free worldwide feeds, regional samples and browser-access blockers; weather deferred |
| [Browser flight performance](experiments/browser-performance.md) | Population on/off observations, synchronous surface-query mechanism and optimization safeguards. Frame diagnostics and shared population preparation are implemented locally; further proposals and validation limits are in the roadmap |
| [Physics calibration](experiments/physics-calibration.md) | Deterministic development replay, full-precision 500Hz exports, parameter provenance, optional Actual rates and automatic report commands; real-flight calibration remains R1 |
| [Real-flight identification](experiments/real-flight-identification.md) | Acquired NeuroBEM/TII real flights and manufacturer measurements, quality/rights audit, rejected fits, static propulsion candidate and limits on parameter transfer |

## Audits

| Document | Scope |
|---|---|
| [Public-repository safety](audits/public-safety-2026-10-05.md) | Outgoing branch/history disclosure checks, scanner self-tests and local stash metadata advisory |
| [Rendering quick wins — October 2026](audits/quick-wins-2026-10.md) | Source-confirmed renderer corrections and minimap evidence; candidates live in the roadmap |

## Feature designs

| Document | Status |
| --- | --- |
| [`.fpvmap` world backend design](superpowers/specs/2026-12-29-fpvmap-world-backend-design.md) | Implemented locally: `IWorldBackend` seam, Three.js WebGPU/WebGL2 `.fpvmap` runtime, `MeshCollider` and offline launch |
| [`.fpvmap` world backend plan](superpowers/plans/2026-12-29-fpvmap-world-backend.md) | Implementation plan and verification record for `.fpvmap` v1 |
| [Physics calibration P1 plan](superpowers/plans/2026-10-31-physics-calibration.md) | Replay/export, invariants, provenance, optional rates and comparison-report implementation contract |
| [Measured propulsion design](superpowers/specs/2026-10-31-measured-propulsion-design.md) | Historical opt-in static-fit design; activation policy superseded by automatic defaults; flight dynamics remain unvalidated |
| [Automatic physics defaults design](superpowers/specs/2026-11-01-default-physics-calibration-design.md) | Historical automatic integration/migration design; superseded by canonical-aircraft cleanup; [execution plan](superpowers/plans/2026-11-01-default-physics-calibration.md) tracks validation |
| [Physics research and cleanup design](superpowers/specs/2026-11-01-physics-research-cleanup-design.md) | Approved: one canonical aircraft, nonphysical preferences only, external baseline comparisons and two logical unpublished commits |
| [Saved places and recent flights](superpowers/specs/2026-10-24-saved-places-design.md) | Implemented locally: favorites, recent successful launches and immediate launch on selection |
| [Bird encounters](superpowers/specs/2026-10-22-bird-encounters-design.md) | Implemented locally: gradual distribution, solo flyers and drone avoidance; provisional swallow retained, web replacement deferred |
| [Flight interface redesign](superpowers/specs/2026-10-20-interface-redesign.md) | Flight deck interface implemented locally; shared settings, bottom launch dock and real 3D aircraft preview verified |
| [Landing and approximate building contacts](superpowers/specs/2026-10-19-landing-contacts-design.md) | Bounded wall-contact trial; ground/roof landings retained; sparse probes, contact retention and coverage limits documented |
| [Landing contacts implementation plan](superpowers/plans/2026-10-19-landing-contacts.md) | Native implementation scope and verification steps |
| [Flight video recording](superpowers/specs/2026-10-04-flight-recording-design.md) | Implemented locally; Chrome capture/playback verified; provider video-use permission remains unresolved |
| [Flight recording implementation plan](superpowers/plans/2026-10-04-flight-recording.md) | Implementation and verification record, including browser coverage limits |
| [Wind and daylight design](superpowers/specs/2026-10-05-wind-daylight-design.md) | P1/P2 implemented locally; Google photographed-shadow limitations documented |
| [Wind and daylight implementation plan](superpowers/plans/2026-10-05-wind-daylight.md) | Completed implementation and verification record |
| [Road traffic V1 design](superpowers/specs/2026-10-05-road-traffic-design.md) | Implemented/verified locally; five car variants, scene exposure and repeated GPU gates |
| [Road traffic implementation plan](superpowers/plans/2026-10-05-road-traffic.md) | Native execution record with source, alignment, asset and performance gates |
| [Sports traffic implementation plan](superpowers/plans/2026-10-21-sports-traffic.md) | Three original retro sports-car variants, vivid paint and verification scope |

Keep experiment findings under `experiments/`. Add further categories when there is a document to place in them. Local assets, screenshots and logs remain outside this tracked documentation tree.
