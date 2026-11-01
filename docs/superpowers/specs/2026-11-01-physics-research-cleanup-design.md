# One calibrated aircraft and local history cleanup

**Date:** 2026-11-01
**Scope:** Remove obsolete physics persistence/profiles, retain nonphysical preferences, complete source screening and organize unpublished work into logical local commits.
**Status:** Approved and implemented locally. Verification is recorded under N12–N16 in the [research ledger](../../experiments/real-flight-identification.md). Baseline `2116189`.

## TL;DR

The application always builds its aircraft from one canonical calibrated configuration. Stored physical values cannot override current defaults, and mass/drag/motor-lag controls are removed. Wind and spawn preferences remain alongside controller calibration, rates, camera and all other nonphysical settings. The old propulsion constant set, profile selection arguments, physical migration registry and backup mechanism are removed. Offline replay still accepts explicit recorded configurations and compares against externally preserved reports; the application ships no rollback profile. Additional acquired data is screened and analyzed, with the [research record](../../experiments/real-flight-identification.md) distinguishing downloaded measurements, partial availability probes and inaccessible candidates. The new APdrone measurements concern different motors/props and 4S, so their fitted parameters do not replace target defaults. Only new compatible evidence that passes independent validation can change numerical physics values. After implementation/verification, unpublished controller work and physics work are curated into two logical commits; published history remains untouched. All operations remain local and nothing is pushed, posted or published.

## Architecture

```text
┌───────────────────────────────────────────────┐
│ CORE [TypeScript]                             │
│ One canonical parameter set (NEW)             │
│ Remove historical profile constants (NEW)     │
│ 500Hz engine and inverse force law (reused)   │
└───────────────────────────────────────────────┘
                        ▲
                        │ resolves defaults
                        │ into [TS]
┌───────────────────────┬───────────────────────┐
│ PREFERENCES / UI [TypeScript + React]         │
│ Five-field preference whitelist (NEW)         │
│ Remove 3 sliders / aircraft category (NEW)    │
│ Controller, rates, camera settings (reused)   │
└───────────────────────────────────────────────┘
                        ▲
                        │ validates preferences
                        │ against [tests]
┌───────────────────────┬───────────────────────┐
│ OFFLINE CALIBRATION [TypeScript]              │
│ Recorded baseline inputs (NEW)                │
│ Remove bundled profile flags (NEW)            │
│ Real-data reports / replay / exports (reused) │
└───────────────────────┬───────────────────────┘
                        │ records evidence into
                        │ [Git]
                        ▼
┌───────────────────────────────────────────────┐
│ LOCAL HISTORY [Git]                           │
│ Two logical unpublished commits (NEW)         │
│ Temporary safety ref / tree equality (NEW)    │
│ Published ancestry (reused, unchanged)        │
└───────────────────────────────────────────────┘
```

No legacy runtime profile, calibration activation menu, background fitting, new dependency or remote mutation.

## The contract

### D1 — Canonical physics and preferences

`droneConfig.ts` contains the single current parameter set, including the measured five-value propulsion fit. Remove `ORIGINAL_PROPULSION` and the separate profile module; provenance reads the canonical configuration. General quadratic/nonquadratic force-law support and validation remain mathematical capabilities of the engine, not selectable historical profiles.

The application ignores every saved physical coefficient, including explicitly customized mass, inertia, motor/propeller, drag, sag and wake values. This deliberately supersedes the previous preservation policy for custom physics. Controller mappings/calibration, rate model and values, camera, audio, location, population, God mode and recording preferences are preserved. Physical defaults therefore take effect on reload without reset or activation.

Only `gentleWind`, `windSpeed`, `windDirection`, `windGustStrength` and `spawnAltitude` can be read/written from the old physics storage object. Recognize both its plain object and existing schema-1 `overrides` envelope solely to recover those nonphysical preferences. Merge them into owned current defaults; normalize wind with the existing helper. Write only the allowed preference fields. No physical snapshot or historical default registry is retained, no backup key is created/read, and malformed/unsupported shapes resolve to safe preferences. Existing inert backup bytes need not be deleted: they cannot affect flight and no application code consumes them.

Replace the broad store action `setPhysicsConfig(Partial<PhysicsConfig>)` with an environment-only action accepting that five-field preference subset. This prevents stale UI/store updates from injecting physical coefficients. Existing `physicsConfig` still supplies the composed configuration to the unchanged core/game integration. Each new object owns its inertia value; defaults cannot be mutated by live integration.

Remove Mass, Drag Coeff. and Motor Lag sliders. Move Spawn Alt. into the existing Flight & environment panel; remove the now-empty Aircraft tuning category. Keep the existing reset behavior for nonphysical flight/view/environment preferences in that panel, with accurate copy. No reset is required to activate physics. Controller setup, guided calibration and Actual Rates retain their functionality and stored values.

### D2 — Evidence and offline comparison

Keep the current measured propulsion numbers unless newly acquired compatible data proves an independently validated improvement. The research supplement records 34 APdrone CSVs / 971711 rows, hardware/rights/sampling/quality, a held-out reference-airframe motor diagnostic, independent F60 Pro II bench limitations, unknown-hardware Blackbox samples, and repository/community access limitations. Its 25.31ms fitted motor tau is not a target-airframe calibration. Inertia estimates, position-only races and motor commands without RPM are not relabeled as target force measurements.

The calibration CLI uses current defaults. Remove `--propulsion=original` and `--propulsion=measured-static` and all bundled historical coefficient copies. `--baseline` remains a comparison to an external ignored report/replay capture. When supplied, preserve the baseline's recorded input sequences, seed, timestep, initial state, effects, `ratesConfig` and `groundHeight` while evaluating current physics, rather than regenerating hover inputs from changed defaults. A physics-only comparison rejects changed rates or ground height; intentional Actual Rates experiments remain separate and explicitly labeled. Validation-bench before values use the external baseline configuration and explicitly indicate when it is absent. Recorded configuration import is development data, not an application profile or recovery mechanism. Existing input-file and full-precision 500Hz export capabilities remain.

Tests retain independent analytic rigid-body/force/inverse references, validation gates and measured holdout assertions. Replace tests of restoring old profiles with tests that saved physical values are ignored and allowed preferences survive. Before/after historical results remain in research documentation and ignored baseline artifacts, not runtime constant sets.

### D3 — Local Git history

The observed live remote `master` is `c7a30c71650ee0cbb7f714fb0a4acf2ee2e40fc7`; local `master` at baseline is eight commits ahead, clean. Replay and Actual Rates are already published ancestors and cannot be split/reworded. Three unpublished guided-controller commits form one logical change. Five subsequent benchmark/research/design/propulsion commits and this cleanup form the physics change. Prefer these two unpublished commits:

1. `feat(controls): add guided stick calibration`
2. `feat(physics): calibrate propulsion and simplify aircraft settings`

Related research, tests and documentation belong with their feature rather than separate bookkeeping commits. Do not create a flight-dynamics commit when no new dynamic coefficient passes validation. Keep all important methods, evidence and limitations. Superseded design documents can remain clearly historical; documentation consolidation must preserve their material facts and links.

Immediately before rewriting, re-read the live remote tip, confirm published ancestry and inspect working/index state. If any candidate commit is now published, exclude it from rewriting and recalculate the eligible range. No remote ref is changed. Create a temporary local `refs/safety/...` anchor for the pre-rewrite final tree, as specifically authorized for this operation; no feature/worktree/backup branch. Keep that anchor until every rewritten commit builds/tests, final tree equality passes and the work is reviewable. Record its exact ref and recovery purpose in ignored local bookkeeping; remove it only after successful verification.

Reconstruct logical commits from the final implemented tree. Shared documentation hunks are assigned by feature; controller source/test files retain exactly their final content. Verify each resulting commit in isolation using Git-exported snapshots inside ignored local verification storage, resolving existing dependencies from the repository; this does not create another checkout branch or worktree. Prove identical pre-/post-rewrite tree hashes, full final tests/build and clean `master`. Use the verified public noreply identity. Preserve the original guided-calibration author date; use the final physics change's author date for the combined physics commit, with current committer times. Run the required staged safety inspection/scanner/self-test for every reconstructed commit. Never execute push, force-push, PR creation or remote-branch creation.

## Resolution / flow

1. Preserve baseline tests/build, current defaults, fixed-input captures and performance evidence. Record the already-completed development-origin keyboard takeoff/travel/yaw/pause check as baseline, not verification of subsequent code.
2. Add failing tests for stale full/partial/schema-1 physical objects, malformed storage, custom physical values, preference preservation, owned defaults and narrowed store updates.
3. Implement D1 and remove redundant profile/migration/backup code and controls. Keep one source of parameter values and unchanged 500Hz stepping architecture.
4. Implement D2 without changing recorded input conditions. Rerun static bench/holdouts, deterministic replays, controller/physics invariants and convergence against preserved external captures.
5. Verify fresh/default and old-save application behavior, preference reload, search/Fly Here, controlled keyboard takeoff/travel/turn, pause, telemetry metadata and console. Do not overwrite controller mappings. Compare foreground FPS/1% lows and core CPU under identical warmed conditions; no inference from paused or loading frames.
6. Review/fix, complete the report, then perform D3. Verify each commit and prove tree identity. Report final local log, measured errors, FPS and remaining data limitations; never imply unsupported dynamics became measured.

## Key decisions and approaches

| ID | Decision | Why |
| --- | --- | --- |
| K1 | Ignore all persisted physical coefficients | Exact-stock migration cannot distinguish old stock from intentional values; a single aircraft must resolve current calibrated defaults every launch |
| K2 | Preserve a five-field preference subset | Wind/spawn choices are user behavior; they do not require keeping full physical snapshots or backup machinery |
| K3 | Remove three physical sliders and empty category | Session-only physical sliders would still override validated behavior and add another inconsistent policy |
| K4 | Retain explicit offline recorded configs | Full-precision replay requires the original model metadata; importing an external recording does not ship a legacy gameplay profile |
| K5 | Two local feature commits; published ancestors unchanged | The eight eligible commits describe two independent features. Published replay/rates commits cannot be reorganized under the no-remote-history-rewrite constraint |

This is the recommended approach. Keeping custom physical overrides conflicts with automatic current defaults; replacing every preference would unnecessarily erase controller/view/environment choices.

## Failure modes

| When | Where | Result |
| --- | --- | --- |
| Old saves contain mass/drag/propulsion values | Persistence boundary | Ignore physical fields; compose current defaults with allowed preferences |
| Old schema/malformed values cannot recover preferences | Persistence boundary | Safe current defaults; other storage keys remain intact |
| New data improves a different aircraft's fit | Evidence gate | Report it as reference diagnostics; keep target coefficients |
| Baseline lacks compatible recorded inputs | Offline comparison | Reject the comparison with a clear error; do not compare different experiments |
| Remote moved or commits were published | History boundary | Recalculate eligible local range; never rewrite published commits |
| Any isolated commit fails or final tree differs | Local rewrite verification | Repair locally using safety anchor; do not delete anchor or claim cleanup complete |
| Browser/provider/hardware prevents required checks | Verification boundary | Record the observed blocker and exact unverified checks |

No storage backup or physical rollback UI is required. Nonphysical preferences remain in their normal persistence keys.

## Analogous feature and parity

The existing automatic-default migration touches `MeasuredPropulsion`, `PhysicsSettingsMigration`, `SettingsValues`, `SettingsPersistence`, `settingsSlice`, `PhysicsSettings`, `SettingsDialog`, calibration runner/provenance and their tests; identifier searches confirmed these surfaces.

| Surface | Treatment |
| --- | --- |
| Current calibrated propulsion and inverse law | Retain behavior; canonicalize constants |
| Historical profile constants/CLI choices | Remove |
| Physical migration registry/backups/override envelope | Remove; keep only nonphysical preference recovery |
| Mass/drag/lag UI and Aircraft tuning category | Remove; move spawn into existing flight settings |
| Controller calibration, Actual Rates, camera and other preferences | Preserve |
| Replay/export and external baseline comparisons | Preserve and verify identical recorded inputs |
| Published history | Preserve exact commit identities |

## Acceptance

- Reloading an old save selects current 644g/225mm/calibrated propulsion defaults automatically; stale or custom physical fields cannot defeat them.
- Existing controller, rates, camera, wind, spawn and other nonphysical preferences remain usable and persistent.
- No activation controls, bundled historical parameter profile, physical backup mechanism or runtime calibration process.
- Full tests/build pass; each reconstructed commit independently tests/builds and the final tree hash equals the pre-rewrite anchor.
- Repeatable performance regression above 5% in FPS/1% lows is investigated; additional core CPU stays within the existing 0.25ms per simulated second budget. Report actual measurement scope and allocation/latency limits.
- Final report distinguishes the existing validated static improvement from new reference-airframe diagnostics and unsupported target parameters. All changes remain local.
