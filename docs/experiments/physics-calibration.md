# Physics calibration

P1 provides offline deterministic replay, full-rate export and optional Actual rates. The [automatic-default design](../superpowers/specs/2026-11-01-default-physics-calibration-design.md) integrates the supported measured static fit into ordinary flight. The [real-flight identification study](real-flight-identification.md) records actual acquired data, errors and the remaining dynamic limitations.

## Automatic measured static propulsion

Every flight uses one canonical calibrated aircraft. Saved physical coefficients, including custom values, cannot override current defaults. There are no calibration activation controls, aircraft coefficient sliders, historical runtime profiles or physical backup/migration registry. Only wind and spawn preferences are recovered from old plain objects or schema-1 envelopes; writes contain those five fields only. Rates, controller mappings, camera and other nonphysical preferences retain their storage. No reset is needed to activate physics. See the [canonical-aircraft design](../superpowers/specs/2026-11-01-physics-research-cleanup-design.md).

The force law is `T = kT * referenceRpm² * (rpm / referenceRpm)^exponent`, with its inverse used for linearized thrust and hover normalization. The default exponent is 2.1003802590168905 and reference is 30527 RPM. Direct custom configurations with an omitted exponent retain quadratic semantics. Fitted RPM changes influence yaw reaction, inflow, drag normalization, sag response and rotor gyroscopic effects; those responses remain unvalidated against matched target flights.

Compare current physics against an externally preserved baseline using the commands below. Historical coefficients are available through Git, not a runtime profile flag. When `--baseline` is supplied, recorded inputs, rates, seed, timestep, initial state, effects and ground height are reused exactly. Main physics comparisons reject changed rates or ground height. Actual Rates scenarios are reported separately. Validation-bench before metrics are null when no external baseline is supplied.

Optional repeatable `--validation-bench=<ignored-file.json>` arguments add separate measured-RPM-to-thrust checks. Input shape: `{ "source": "https://manufacturer.example/test", "rights": "source rights note", "points": [{ "rpm": 16928, "thrustG": 558.6 }] }`. Points must be finite/positive and nonempty. These checks are not command, transient or flight validation. The report records actual selected parameters/provenance and the source/rights note, while raw source copies remain local. Numeric changes unsupported by the fitted tuple are labeled supplied configuration values, not factory measurements.

## Run and compare

```sh
npm run calibrate -- --output=.local/calibration/before --verify
# Make a candidate change, then compare identical experiments:
npm run calibrate -- --output=.local/calibration/after --baseline=.local/calibration/before --verify
```

The equivalent direct command is `node scripts/calibrate-physics.mjs` with the same arguments.
Outputs must be Git-ignored. Preserve the baseline directory; output and baseline cannot be the same directory.
No network, provider credentials or optional datasets are needed. Existing Vite loads development TypeScript; no dependencies were added.

| Artifact | Contents |
| --- | --- |
| `report.json` | Source revision/dirty flag, machine/runtime, full configurations, parameter provenance, measured static errors, synthetic summaries, baseline differences, convergence, core timing, memory observations and verification status |
| `report.md` | Short generated interpretation and limits |
| `replays.json` | All raw samples and metadata for every scenario; input to subsequent baseline comparison |
| `<scenario>.csv` | Every step as decimal round-trip double precision; column names encode units |
| `tests.json`, `tests.log`, `build.log` | Actual verification output when `--verify` is supplied; without it, report explicitly says verification was not run |

The command returns failure for failed verification, nondeterministic runs, incompatible baselines or static errors outside the existing 6% RPM / 10% thrust limits. Timing variation and synthetic trajectory changes are reported, not interpreted as measured realism improvements. A failed build/test must not be described as passing based on another report.

## Replay contract

`src/core/calibration/FlightReplay.ts` exposes `replayFlight(ReplayOptions)` and `replayToCsv(report)`. Provide a complete `PhysicsConfig`, `RatesConfig`, `DroneState` and one input sample for each timestep. Input kind is explicitly `sticks` or `motors`. The default dt is 0.002s; alternative dt is for convergence experiments.

Without `--baseline`, use `--input=<scenario.json>` to append a custom `ReplayOptions` JSON scenario. For example, create it from the existing typed scenario definitions in `src/core/calibration/Scenarios.ts`; the generated `replays.json` contains complete effective settings and per-step input values. Custom-baseline comparisons require the same scenario set and identical inputs/initial conditions.

Each invocation constructs fresh motors at zero RPM, empty controller filters/integrators, reset propwash phase and seeded wind. Initial state means rigid-body position/velocity/orientation/rates, **not** a snapshot of warmed motor or filter state. To reproduce warmed operation, include its input history. This is a standalone numerical replay, not replay of Cesium collision geometry, browser USB delivery or the rounded browser blackbox.

Export contains initial state separately, then one sample after each completed step. Sample N has time `N * dt`; its input acted during the preceding dt. There is no decimation, Float32 conversion or ring-buffer truncation. JSON preserves ordinary finite JavaScript-number round-trip precision; CSV uses the same unrounded numbers. Sticks are absent (`null` / blank CSV fields) for direct motor experiments.

`effects` independently controls wind, flat-ground contact, ground cushion, propwash, inflow and load sag. Disabling inflow also disables its associated tandem-wake calculation. `requestedPhysicsConfig` records supplied values; `physicsConfig` records effective experiment values. Contact is the core flat-ground approximation, not the live world's sampled multi-plane surface system. Replay allocations occur in development capture only; the browser keeps its existing logger and ping-pong loop.

| Quantity | Convention |
| --- | --- |
| Position / velocity / wind | ENU meters / m/s; x east, y north, z up |
| Orientation | Unit quaternion `[w,x,y,z]`, body to world |
| Body angular velocity | rad/s, `[x pitch, y roll, z yaw]` |
| Positive sticks | roll → +body Y; forward pitch → −body X; right yaw → −body Z |
| Motors / RPM | M1 front-left CCW, M2 front-right CW, M3 back-right CCW, M4 back-left CW; modeled mechanical RPM |

Betaflight/Blackbox values require an explicit verified transform before import. This tool does not assume FRD/NED matches ENU, or that ESC command is measured RPM. Invalid/nonfinite inputs and non-unit initial quaternions are rejected.

## Evidence and provenance

`ParameterProvenance.ts` covers every configurable physics field and identifies fixed physical/model coefficients. Units, source, method, confidence and uncertainty are separate from parameter values. Hardware uncertainty remains unknown where no repeat measurements exist. Confidence labels are qualitative, not statistical confidence intervals.

The five [manufacturer measurements](https://www.ligpower.com/product/f60prov-fpv-motor.html) are F60 Pro V 1750KV + T5147-3 at 24.8–25.2V, 20/40/60/80/100% bench throttle. The report settles the actual MotorModel for two seconds with load sag disabled, isolating the static prop/motor curve. Baseline maximum errors are approximately 3.67% RPM and 4.17% thrust. Bench throttle equivalence to internal ESC command is an assumption; hover below 20% is extrapolated. These points do not measure lag, drag, vehicle inertia, torque, controller transients or propwash.

Synthetic scenarios cover hover command, motor step up/down, climb, coast, wind, propwash, near-ground and inverted flight, plus positive/negative axis pulses at 10/21/50% throttle. Before/after differences compare identical input sequences and metadata. They are regression errors against a simulation, not prediction errors against real flights. Position, velocity and attitude differences are reported at 0.1/0.25/0.5/1/2s when the run covers them. Quaternion error treats q and −q as the same orientation.

Gravity, motor `r × F`, yaw reaction and inverted thrust reuse the existing rigid-body tests. Replay adds precision, isolation, validation and ballistic Euler convergence tests. The actual GameLoop suite exercises 10/30/60/120 FPS, fractional steps, pause and 200ms/long stalls. The report also compares a common synthetic control pulse at 250/500/1000Hz to 2000Hz. This is a numerical diagnostic, not authority to replace the integrator.

Core p50/p95/p99 measure individual controller+physics steps after warmup. Timer/JIT/GC overhead is included. Scene queries, input devices, logging and rendering are excluded. Heap deltas are observations, not allocation-per-tick estimates or proof of no leak. Browser frame performance requires separate foreground flight measurements; the generated report explicitly leaves it unmeasured.

## Optional Actual rates

Settings → Controller → Flight rates is available without a connected radio. Original polynomial rates and saved `rollRate`/`pitchRate`/`yawRate`/`expo` keep their semantics. Actual settings live separately per axis; model switching retains both sets. The opt-in starting values are preferences, not identified hardware parameters.

For normalized stick x, center sensitivity c, maximum m and expo e, the curve is `c*x + max(0,m-c)*abs(x)*x*((1-e)+e*x^4)`, in deg/s. This independently expresses the [documented Actual rate model](https://betaflight.com/docs/wiki/guides/current/Rate-Calculator), cross-checked against [Betaflight's reference calculation](https://github.com/betaflight/betaflight/blob/master/src/main/fc/rc.c). Tests pin center slope, endpoints, symmetry, monotonicity and per-axis control signs. Existing RC smoothing, PID gains and output limits remain in effect; this does not claim Betaflight firmware/filter parity.

## Recording overhead experiment — 2026-10-31

P1: At revision `46dac6c`, a production Vite build included 1,336 modules and **no modules from `core/calibration`**. Deterministic replay and full 500Hz snapshots run only through explicit development calls, not during gameplay. `GameLoop` retains the existing 100Hz `BlackboxLogger`: every fifth physics step writes into a fixed 6,000 × 27 × 4-byte Float32 ring (648,000 bytes). Export formatting and object creation happen on demand.

P2: Eight foreground browser trials compared that existing logger enabled/disabled, in OFF/ON/ON/OFF/ON/OFF/OFF/ON order. Each ran the same 10,000 physics steps (20 simulated seconds), default drone/rates, seed 1729 and repeated four-second stick sequence. The fixture used the actual controller, physics, wind, Cesium manager, tile loader and FPV camera at 1280 × 720, DPR 1. A route warmup preceded cache-only rendering. All final states matched exactly; no trial was hidden or dropped simulation time. Loaded tiles remained 477, with zero pending/processing requests and constant 271,852,191-byte tile memory. No error-level console messages were captured.

| Measurement, mean across trials | Recording OFF | Existing 100Hz recording ON |
| --- | ---: | ---: |
| Average FPS | 56.813 | 56.804 |
| 1% low FPS | 54.053 | 54.467 |
| Browser controller/physics/wind batch time, ms per simulated second | 1.079 | 1.125 |
| Node core wall time, µs per physics step | 0.388 | 0.402 |
| V8 sampled allocated bytes per 500,000 steps | 129,100,112 | 129,371,844 |
| Sampled bytes attributed to logger call stacks | 0 | 0 |
| Unprofiled Node GC events per 1,000,000 steps | 73 | 73 |
| Unprofiled Node GC time, ms per 1,000,000 steps | 5.309 | 5.321 |

FPS is frame count divided by elapsed frame time. Each trial's 1% low is the reciprocal of the mean slowest ceil(1%) frame intervals; table values average trial metrics. Average FPS ranges overlapped: OFF 56.723–56.880, ON 56.729–56.842. The 0.017% average difference provides no evidence of noticeable FPS loss in this fixture. Browser batch timing includes timer/JIT/GC effects; its difference is 0.046ms per simulated second. Separate Node timing resolves approximately 0.007ms per simulated second of logger overhead. These are observations, not device-independent guarantees.

P3: Core profiling used production-style Vite-bundled modules on an i5-13600KF, Node 22.13.1 / V8 12.4.254.21. Twelve alternating CPU trials ran one million steps each after warmup, without allocation sampling. Four separate allocation trials used V8's 512-byte sampling interval, including subsequently collected objects; an allocating positive control verified detection. Eight further GC trials used `PerformanceObserver`, without heap sampling, with forced pre-trial GC excluded and `--min-semi-space-size=4 --max-semi-space-size=4` to control young-heap sizing. Sampling estimates are not exact allocation counts; the 0.21% difference does not establish logger allocation. Explicit offline capture of 30,000 full samples took 58.2ms and observed a 31.9MB heap increase; that heap delta is not an allocation total or a gameplay cost.

P4: This controlled core-plus-render fixture omits React, hardware input, world contacts and population equally in both cases. Whole-browser allocations and GC could not be profiled with the available browser API; Node results must not be represented as those measurements. No gameplay optimization or recording switch was justified by the observed cost. Existing blackbox exports remain available, full 500Hz replay stays offline, and physical parameters are unchanged. Raw results, diagnostic fixture and screenshots remain ignored local artifacts.

## Remaining validation

F1: No matched real-flight train/holdout recordings were supplied. The report leaves their errors and confidence intervals null. Obtain time-aligned sticks, setpoints, gyro, mechanical RPM, voltage/current, known airframe geometry/mass and independent velocity/position before fitting dynamic coefficients.

F2: Live browser checks passed on localhost in the foreground in-app browser: location autocomplete and launch, bounded keyboard throttle ramp, powered ascent, horizontal travel, yaw turn, Escape pause/resume and optional Actual-rate flight. The observed route reached 195m from home, 24.5m AGL and heading 23°. Original Polynomial rates and diagnostics visibility were restored, and the flight was left paused.

F3: Active-flight diagnostics showed approximately 60 FPS with traffic/pedestrians off. One 600-render Polynomial window reported median/p95/p99 16.8/23.8/24.3ms; a 319-render Actual window reported 16.7/23.2/24.9ms with recent tile requests. These observations establish usable flight for this scene; no paired pre-change browser baseline exists, so they do not prove zero FPS regression across devices or scenes. Screenshots and detailed measurements remain ignored local artifacts.

F4: No error-level console messages were captured. Nonfatal Google warnings remain: duplicate loader options, legacy autocomplete guidance and an elevation-service permission denial. The scene and flight continued despite that denial. Provider permissions are separate from physics calibration.

Rollback: select Polynomial to restore original rates; remove the optional rates configuration only when intentionally resetting it. Physical defaults are unchanged. Development reports and raw telemetry stay ignored.
