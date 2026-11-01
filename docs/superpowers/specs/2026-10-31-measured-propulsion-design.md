# Measured propulsion calibration

**Date:** 2026-10-31 (as-built: 2026-11-01)
**Scope:** An opt-in static-propulsion model for the representative 5-inch 6S aircraft, based on acquired real measurements.
**Status:** Historical approved opt-in design. Activation, profile constants and persistence policies are superseded by the [canonical-aircraft design](2026-11-01-physics-research-cleanup-design.md). The fitted values now live in `src/core/physics/droneConfig.ts`.

## TL;DR

The [identification report](../../experiments/real-flight-identification.md) finds a reproducible static RPM/propeller-law improvement, but no reliable target-airframe dynamic coefficients. D1 adds an optional normalized RPM-to-thrust exponent to the existing motor model and evaluates a correlated fit that preserves the old steady command-to-thrust curve when sag is disabled. The analytical candidate reduces source-point static RPM RMS from 2.013% to 1.355%; a separately measured F40/T5147 table reduces propeller-law RMS from 5.054% to 4.465%. These are static improvements, not validated trajectory or transient improvements. The existing default and every valid saved configuration remain unchanged. An action in Advanced aircraft settings explicitly applies the complete measured-static parameter tuple; Reset to Defaults restores the original model. No drag, lag, inertia, sag or controller coefficients change. Real datasets remain offline and are not bundled. There is no default rollout in D1. Passing the gates permits only the labeled experimental opt-in model; a failed gate withholds it and records the reason.

## Architecture

```text
┌────────────────────────────────────────────┐
│ CORE PHYSICS                               │
│ MotorModel force/inverse law (NEW)         │
│ PhysicsConfig: 2 optional fields (NEW)     │
│ DronePhysics hover normalization (NEW)     │
│ 500Hz engine and original defaults reused  │
└────────────────────────────────────────────┘
┌────────────────────────────────────────────┐
│ PREFERENCES / UI                           │
│ SettingsPersistence: optional pair (NEW)   │
│ PhysicsSettings: apply/restore (NEW)       │
│ Reset explicitly clears model pair (NEW)   │
│ Existing saved values and controls reused  │
└────────────────────────────────────────────┘
┌────────────────────────────────────────────┐
│ OFFLINE CALIBRATION                        │
│ Provenance/metrics/scenarios updated (NEW) │
│ FlightReplay and 500Hz exports reused      │
│ Acquired source tables: external evidence  │
└────────────────────────────────────────────┘
```

The existing 500Hz engine, controller and telemetry paths are reused. No runtime dataset loading or new dependencies are introduced.

## Contract

`PhysicsConfig` gains optional numeric `thrustRpmExponent` and `thrustReferenceRpm`. Omitted exponent means 2 and ignores the reference RPM. A non-quadratic exponent requires a finite positive reference RPM and finite positive exponent; a missing or invalid reference is rejected, never silently interpreted as quadratic. Direct core construction and replay enforce the same contract. Its force is `kT * referenceRpm² * (rpm / referenceRpm)^exponent`; kT remains N/RPM² **at the stated reference RPM**. Zero RPM produces zero thrust. The quadratic branch keeps its present multiplication path.

| Fit quantity | Before | Candidate |
| --- | ---: | ---: |
| `maxThrottleRpm` | 30527 measured endpoint | 30111.797911 fitted ceiling |
| `motorResponseExponent` | 0.65 | 0.618935545 derived |
| `kT` | 1.94e-8 | 1.996611714e-8 at reference RPM |
| `thrustRpmExponent` | implicit 2 | 2.100380259 fitted |
| `thrustReferenceRpm` | unused | 30527 normalization |

Candidate parameters are correlated. The original measured 100% RPM remains in the evidence table and is not relabeled to match the fitted ceiling. Values above are display precision; implementation uses the full fit output. Thrust-linearized mode uses the inverse thrust law so normalized command still requests linear static thrust. Hover-RPM normalization in `DronePhysics`, scenario generation and relevant tests uses the same inverse law. Changes to RPM also affect estimated reaction torque, inflow, rotor drag and gyroscopic response; those changes are not silently labeled calibrated.

`DEFAULT_DRONE_CONFIG` remains the complete original propulsion tuple, including kT `1.94e-8`, maximum RPM 30527 and command exponent 0.65. `SettingsPersistence.readPhysicsConfig()` merges old partial objects against that original base. Valid saved numeric values, wind, rates and radio mappings remain untouched. It explicitly reads the two optional model fields when present; the existing merge helper does not discover keys absent from defaults. An invalid non-quadratic pair uses the existing corrupt-configuration fallback to the complete original default, not a mixed propulsion tuple. Old externally constructed `PhysicsConfig` objects retain quadratic semantics.

`PhysicsSettings` adds **Apply measured static fit (experimental)** and a secondary **Restore original propulsion** action. Supporting text states **Fits static motor measurements; flight dynamics unvalidated**. It atomically sets all five candidate quantities from the table through the existing `setPhysicsConfig`, leaving mass, lag, inertia, wind, rates and radio settings alone. It never applies on launch, import or storage migration. Restore original propulsion atomically restores only the original propulsion tuple and explicitly selects exponent 2; it does not reset other settings. The existing Reset aircraft and flight defaults action also explicitly clears the experimental model fields; merging `DEFAULT_DRONE_CONFIG` alone would leave optional fields behind. Its other reset semantics remain unchanged. The apply action is disabled while all five candidate quantities match and shows “Measured static fit applied.” A changed custom tuple shows “Custom propulsion values,” and can be restored explicitly. Both native buttons support keyboard/screen-reader activation; the explanation is associated with the apply action. No asynchronous loading or new confirmation dialog is needed. Calibration/export metadata records the actual effective numbers and model law, not a blanket “calibrated drone” claim.

## Resolution and acceptance

Observed static errors, original-mode parity, 758 passing tests/build, production-preview flight and paired performance results are in the [implementation evidence](../../experiments/real-flight-identification.md#implemented-d1-evidence--2026-11-01). Candidate browser-download retrieval remains unverified; the action was exercised and export metadata is regression-tested. This limitation does not establish a failed export, nor a successful downloaded candidate file.

1. Reproduce the frozen data splits and fit from the acquired source tables; store source URLs, hashes, units and rights notes. Do not execute upstream code or load pickle/model artifacts.
2. Implement and test the force law, its inverse and legacy fallback with reference values independent of implementation. Shared cached configuration calculations preserve the zero-allocation hot path.
3. Run real `MotorModel` settling and existing 500Hz replay comparisons; an analytical fit alone does not pass. Verify C3's excluded-table improvement, source-point RPM RMS ≤1.36%, maximum RPM error ≤2.53%, and no static command-to-thrust regression with sag disabled. The candidate remains explicit opt-in regardless of these results. Keep the original baseline immutable.
4. Report and bound sensitivity below 20% command, transient spin-up/down, yaw reaction, rotor-drag normalization, inflow and sag. These have no target matched holdout; do not tune their coefficients to hide a regression. Preserve finite/passive forces, monotonic response, energy/coordinate invariants, convergence and catch-up behavior. There is no arbitrary numerical “realism” tolerance for unmeasured responses: label them unvalidated and withhold automatic adoption. Matched target dynamic evidence and a separate approved design are required for a default change.
5. Run all tests/build, controlled takeoff, translation, turn, pause and export in the foreground browser; preserve connected-radio mappings. Compare the same warmed scene and inputs for FPS/1% lows and core timing. Proposed performance budget: added core wall time ≤0.25ms per simulated second and no repeatable >3% average-FPS loss. Noise requires a repeat rather than a fabricated guarantee.
6. If compatibility, invariants, numerical stability or performance gates fail, withhold the opt-in action and retain the old behavior. Publish the candidate's measured static result and failed gate as research, not as a shipped flight-accuracy improvement. A materially different remedy returns for design approval.

## Decisions and alternatives

| ID | Decision | Reason |
| --- | --- | --- |
| D1 | Constrained static-law experiment | Reduces measured RPM RMS by approximately 33% while avoiding an arbitrary steady-thrust retune; separate bench evidence supports the propeller law |
| D2 | Reject simple two-parameter retune | Its held-out command-thrust RMS worsened from 1.249% to 1.993% |
| D3 | Reject copying flight-derived drag/lag/inertia into default | Different airframes and missing target sensors prevent identifying those default coefficients; two drag fits hit a boundary |
| D4 | Keep original default and valid saved configurations | Merging a new exponent into old kT/RPM settings creates a mixed model the user never selected; a complete tuple changes only through explicit action |
| D5 | No learned residual model or BEM replacement | Existing data do not identify target geometry/model uncertainty well enough to justify complexity or runtime work |

## Failure modes

| When | Where | Result |
| --- | --- | --- |
| Invalid reference/exponent | Core/replay/config validation | Core/replay reject; corrupt persisted configuration uses complete original defaults |
| Old saved object lacks exponent | Settings persistence | Keep quadratic behavior and existing numeric values |
| Static errors improve but downstream stability/invariants fail | Acceptance gate | Withhold opt-in model; no unsupported coefficient tuning |
| Source prop/units cannot be verified | Acquisition/fit | Exclude that table from acceptance and disclose reduced evidence |
| Browser/provider check blocked | Runtime verification | Record unverified checks; do not claim rollout passed |

## Analog and scope

The existing optional Actual rates implementation is the compatibility analog: additive core configuration, explicit legacy semantics, persistence coverage and source attribution. D1 touches `MotorModel`, `DronePhysics` hover normalization, physics types and a separate candidate constant, `SettingsPersistence`, `PhysicsSettings`, calibration provenance/scenarios/metrics/validation, affected tests and documentation. It adds the two explicit Advanced aircraft actions described above; no controller mode, browser recorder or new settings page. Physical parameters outside the static law stay unchanged. Real-flight trajectory accuracy, target dynamic identification and a default drag change remain open under [R1](../../ROADMAP.md).
