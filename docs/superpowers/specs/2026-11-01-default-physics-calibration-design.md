# Automatic measured physics defaults

**Date:** 2026-11-01
**Scope:** Integrate supported physical corrections automatically, preserve intentional settings, and complete evidence-based assessment of the remaining 5-inch 6S flight model.
**Status:** Historical approved implementation; custom-physics preservation and backups are superseded by the [canonical-aircraft design](2026-11-01-physics-research-cleanup-design.md). Baseline `6d697a4`; verification evidence and remaining hardware-dependent checks are in the [execution ledger](../plans/2026-11-01-default-physics-calibration.md).

## TL;DR

The simulator uses the best supported static propulsion law automatically, without calibration profiles, Apply buttons or experimental switches. The current measured-static tuple becomes the candidate default; independent static checks and regression/performance gates must pass before it lands. This changes the RPM representation and RPM-dependent effects while preserving the previous settled command-to-thrust curve with sag disabled. Static validation does not establish real-flight transient accuracy. A versioned persistence format separates intentional overrides from defaults and migrates identifiable stock settings as a correlated propulsion group. Custom propulsion groups and other preferences survive migration. Further public-data identification covers all requested dynamic components, but only independently supported corrections enter runtime. Existing 500Hz integration, seeded replay and offline full-rate capture remain. Local storage is untrusted and validated; raw research data stays outside the published application. The resulting claim is measured improvement within the available evidence, with explicit unresolved limits rather than an assertion of fully identified freestyle dynamics.

## Architecture

```text
┌────────────────────────────────────────────┐
│ CORE PHYSICS [TS]                          │
│ Canonical calibrated defaults (NEW)        │
│ 500Hz force/inverse law (reused)           │
│ Historical comparison constants (reused)   │
└────────────────────────────────────────────┘
                       ▲
                       │ resolves defaults
                       │ into [TS]
┌──────────────────────┬─────────────────────┐
│ SETTINGS / UI [TS + React]                 │
│ Versioned override migration (NEW)         │
│ Raw legacy backup (NEW)                    │
│ Remove 2 activation/restore controls (NEW) │
│ Existing sliders and reset (reused)        │
└────────────────────────────────────────────┘
                       ▲
                       │ checks migration
                       │ against [tests]
┌──────────────────────┬─────────────────────┐
│ OFFLINE VERIFICATION [TS + Python]         │
│ Per-component evidence ledger (NEW)        │
│ Real-data identification (reused)          │
│ Paired replay/performance gates (reused)   │
└────────────────────────────────────────────┘
```

No activation UI, runtime optimizer, new runtime dependencies or background full-rate recorder.

## The contract

### C1 — Automatic propulsion

`DEFAULT_DRONE_CONFIG` adopts the correlated tuple below after the gates pass. `MotorModel`, `DronePhysics`, initial store state, reset and replay defaults resolve the same values. Constants have one canonical definition without a configuration import cycle. Historical constants remain solely for migration, offline comparisons and regression tests; there is no user-selectable old-physics mode.

| Field | Previous default | Candidate default | Basis |
| --- | ---: | ---: | --- |
| `kT` | `1.94e-8` | `1.9966117135414938e-8` | N/RPM² at reference; constrained static-law fit |
| `maxThrottleRpm` | `30527` | `30111.797911259848` | RPM; fitted command ceiling, not a measured endpoint |
| `motorResponseExponent` | `0.65` | `0.6189355448467609` | Dimensionless correlated mapping |
| `thrustRpmExponent` | omitted, effective `2` | `2.1003802590168905` | Measured-RPM/thrust power-law fit |
| `thrustReferenceRpm` | unused | `30527` | RPM; normalization from source table |

Evidence already measured through runtime code: source RPM relative RMS 2.013354% → 1.355377%; separate F40 measured-RPM/thrust RMS 5.053962% → 4.465475%. Source command/thrust maximum error remains 4.165107%. These are static results, not flight-trajectory errors. Existing three-second synthetic trajectories differ by up to 0.149381m; that is a sensitivity result, not validation against reality. The [research record](../../experiments/real-flight-identification.md) contains sources, splits, rights and limitations.

### C2 — Saved settings

The existing `fpvsim_physics_config` key accepts legacy plain objects and a new envelope `{ schemaVersion: 1, overrides: Partial<PhysicsConfig> }`. The envelope stores validated differences from current defaults. If propulsion differs, all five propulsion fields are stored together to prevent mixed model versions. Inertia overrides retain owned nested values. Writes remain outside the physics hot path.

| Legacy case | Resolved behavior |
| --- | --- |
| No saved physics | Current calibrated defaults |
| Complete or partial effective previous stock propulsion | Replace the entire stock propulsion group; preserve other saved values |
| Already applied measured-static tuple | Same effective propulsion; preserve other values |
| Any custom effective propulsion field | Preserve the complete effective legacy propulsion group, including quadratic semantics when exponent was omitted |
| Unrelated mass, inertia, lag, wind or other custom values | Preserve them; do not repeat the existing unconditional `rotorInertia === 2.2e-5` replacement |
| Invalid propulsion pair | Fall back for that group, preserve independently valid unrelated overrides; retain original serialized data |
| Malformed JSON or unsupported future schema | Use safe session defaults without overwriting the original entry during read |
| Storage write/backup fails | Continue with resolved in-memory settings; retain the original entry and warn through the existing persistence warning pattern |

Before the first successful legacy rewrite, preserve its exact raw string once under `fpvsim_physics_config_legacy`. Commit migration only after backup succeeds; never replace an existing backup. Migration is idempotent. Reads and later writes cannot mutate exported default objects. Controller mappings, rate model/Actual rates, camera and other storage keys are untouched.

Legacy storage records values without intent: an intentionally chosen value exactly equal to a historical stock value cannot be distinguished from an untouched default. Exact effective stock propulsion migrates; any differing propulsion value preserves the group. This is the explicit compatibility rule, not inferred user intent. The raw backup preserves recoverability. Existing custom users can retain different physics by design; default integration does not silently erase their choices.

Historical recognition covers the repository's published stock tuples, not only the immediate predecessor: `kT=8.5e-6/maxThrottleRpm=24000`, then `kT=1.9e-8/maxThrottleRpm=24000`, then `kT=1.94e-8/maxThrottleRpm=30527/motorResponseExponent=0.65`. The first two predate the configurable response exponent and use the quadratic law; an absent exponent or the historical value `1` is eligible, but an explicitly different value is custom. An explicit nonquadratic thrust exponent prevents recognition as a historical quadratic tuple. Verify introductions in Git history when implementing the migration registry. Do not infer an old release from mass alone. For an ambiguous custom legacy partial object, preserve the effective configuration that the baseline `6d697a4` loader would produce; do not guess an older release. Only the propulsion group changes automatically: other old values remain unless independently justified by measurements.

### C3 — Evidence for further corrections

Assess motor acceleration/spin-down/ESC response, shaft torque, rotor and body inertia, angular acceleration, body/rotor drag, inflow, propwash/vortex ring, ground effect, sag, PID/feedforward/filtering/input timing, and high-speed/dive-recovery behavior. Reuse acquired manufacturer, NeuroBEM and TII measurements first; search primary literature and additional public Blackbox/laboratory sources for missing observables. Check hardware, units, firmware, sample timing, calibration, license and independence before fitting. Simulator-generated data never enters a real-data fitting objective.

Identify against observable motor/state channels, not stick commands treated as force. Declare training/validation/test grouping by flight or bench campaign before optimization. Keep held-out flights out of differentiation/filter tuning and model selection. Distinguish same-table holdouts, separate manufacturer tables and truly independent laboratories. Compare the implemented engine with observations using identical inputs and initial conditions where recorded channels permit it. Publish errors with units and sample/flight counts; do not manufacture complete replay inputs from missing channels.

An additional runtime correction requires compatible hardware or justified scaling, identifiable parameters, a physical bound/units check, improved independent validation and test error, and no material degradation of relevant observed behavior. Cross-airframe coefficient transfer, a boundary-constrained degenerate fit, or a scientific formula without target measurements does not pass. Unsupported parameters retain their current values. A correction that requires a materially different model or settings contract returns for design amendment before product changes; routine supported parameter fits within existing models are covered here.

## Resolution / flow

1. Preserve baseline source revision, full tests/build, fixed-input replay outputs and foreground performance evidence before changing defaults.
2. Complete the per-component evidence ledger and any justified offline identification. Keep raw datasets and local diagnostics ignored; publish public-safe methods and derived results only where rights permit.
3. Integrate passing corrections into canonical defaults. Remove Apply/Restore controls, experimental status text and their unused styling/tests. Preserve existing aircraft sliders and the existing reset action; reset resolves current defaults.
4. Resolve legacy storage against its historical default semantics before merging current defaults. Validate the resulting tuple and preserve correlated custom overrides and unrelated preferences.
5. Run original-baseline versus new-default static comparisons, independent measurements, deterministic maneuvers, invariants, convergence, controller response, migration and reset regressions.
6. Exercise the actual browser application: load, search/Fly Here, automatic configuration, controlled takeoff, horizontal travel, turn, pause, reset, reload and telemetry metadata. Do not change a user's custom profile merely to stage a demonstration; use an isolated test origin when needed and also perform required load/flight checks at the development origin.
7. Repeat paired performance trials and review the complete change. Commit significant verified changes locally on `master` after public-safety checks; never push.

## Key decisions and approaches

| ID | Decision | Why |
| --- | --- | --- |
| D1 | Automatic defaults plus sparse versioned overrides | Meets automatic-flight behavior while allowing future defaults to evolve; full saved snapshots otherwise pin obsolete stock values forever |
| D2 | Migrate propulsion atomically | Five fitted values are correlated; retaining old `maxThrottleRpm` with the new force exponent changes the intended curve |
| D3 | Preserve custom groups and original serialized backup | Legacy storage lacks intent metadata; unconditional replacement would erase custom settings |
| D4 | Bound claims by actual measurement channels | TII lacks measured RPM/current and NeuroBEM uses different hardware; neither establishes target lag, sag or inertia |
| D5 | Keep heavy identification offline | Preserves 500Hz runtime, deterministic execution and existing allocation discipline |

Automatic defaults with conservative migration is the single approach consistent with the stated requirements. Keeping the experimental toggle conflicts with automatic behavior; resetting every saved physics value conflicts with preservation of intentional settings.

## Failure modes

| When | Where | Result |
| --- | --- | --- |
| A fit improves training but worsens independent measured behavior | Offline evidence gate | Reject the fit; retain that parameter |
| Dataset hardware or timing prevents identification | Evidence ledger | Record the missing observable and keep current values |
| A saved object contains nonfinite fields or an invalid power-law pair | Persistence validation | Resolve safe group defaults and preserve unrelated valid fields and raw source |
| A legacy partial object supplies custom propulsion | Migration | Resolve omitted fields using historical semantics, then preserve the full custom group |
| Browser provider/tool access blocks flight checks | Final verification | Report observed blocker and unverified checks; do not mark them passed |
| Performance loss persists in repeated paired trials | Performance gate | Optimize or withhold the correction; do not hide the loss behind averaged tile-loading runs |

Raw saved data survives migration failure. No new network boundary or service is introduced.

## Analogous feature and parity

The implemented measured-static opt-in spans `MeasuredPropulsion`, `droneConfig`, `MotorModel`, `DronePhysics`, `SettingsPersistence`, `PhysicsSettings`, calibration provenance/runner and corresponding tests. Identifier searches confirmed these surfaces.

| Surface | In scope? | Reason |
| --- | --- | --- |
| Core defaults and inverse force law | Yes | Automatic consistent physics and hover normalization |
| Persistence and reset | Yes | Migration must survive reload and retain custom values |
| Apply/Restore UI | Remove | Activation and rollback use defaults/Git rather than extra UI |
| Offline original/measured comparisons | Yes | Reproducible before/after evidence remains available outside gameplay |
| Provenance/export metadata | Yes | Current defaults must remain marked as fitted, with dynamic limitations |
| Controller/camera preferences | Preserve | No calibration evidence justifies altering user control preferences |

## Acceptance and known limits

- A fresh launch and identifiable legacy stock profile use calibrated defaults without user action; custom overrides survive repeated migration, writes and reloads.
- All applied physical corrections have before/after measured results and separately identified validation sources. Numerical tests alone never qualify an accuracy claim.
- Full test suite and build pass. Replay determinism, 500Hz catch-up/convergence and controller regression checks pass. Unsupported dynamic coefficients are unchanged and individually accounted for.
- Repeat foreground original/new comparisons with fixed viewport, warmed tiles, identical seeded maneuvers, settings and logger mode; report average FPS, 1% lows, per-step/core CPU, allocations/GC where supported, visibility, dropped simulation time and tile activity. Include actual gameplay checks as well as controlled fixtures and distinguish their coverage.
- Prior budget is at most 0.25ms additional core CPU per simulated second. Investigate repeatable FPS/1% low losses above 5%; repeat trials to distinguish noise. Verify input delivery/catch-up scheduling and report whether latency is software-timing evidence or a physical end-to-end measurement. Do not claim measured radio-to-display latency without suitable instrumentation.
- No new calibration controls, runtime optimizer, full-rate background logging or unnecessary dependencies. Existing 100Hz user telemetry behavior remains.
- Final report covers every requested component with applied values or a concrete evidence limitation. The task delivers the maximum supported improvement, not a claim that all real freestyle dynamics are fully calibrated.
