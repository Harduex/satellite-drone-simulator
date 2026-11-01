# Measured Propulsion Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline, test first, with a fresh review of the completed change.

**Goal:** Ship the approved opt-in measured-static propulsion model, preserving original defaults and valid saved settings.
**Architecture:** Pure core force/inverse functions and a separate fitted tuple feed the existing MotorModel and hover normalization. Existing settings expose explicit apply/restore; calibration validates actual engine behavior against measured tables.
**Tech Stack:** TypeScript, React, Zustand, Vitest, existing Vite/Node calibration runner. No added dependencies.
**Spec:** [Approved design](../specs/2026-10-31-measured-propulsion-design.md), approved 2026-10-31.

## Global constraints

- Work on master; original defaults and 500Hz architecture stay intact.
- No default rollout; label static fit experimental and flight dynamics unvalidated.
- No fitting lag, drag, inertia, torque, sag or controller parameters.
- Public-safe local commits only; downloaded datasets/logs stay ignored.
- Candidate CPU budget ≤0.25ms added per simulated second; investigate repeatable >3% average-FPS loss.

## Review focus

- Partial old saves merge against complete original tuple; invalid optional pairs cannot create a hybrid.
- Reset must explicitly clear optional fields because setPhysicsConfig merges.
- Linearized thrust and hover normalization must invert the non-quadratic law.
- Mutable live config changes invalidate cached calculations without allocations per tick.
- Static improvement must not be advertised as validated transient/trajectory accuracy.

## Task 1 — Core and measured static evidence

Files: create `src/core/physics/ThrustModel.ts` and `MeasuredPropulsion.ts`; modify `types.ts`, `MotorModel.ts`, `DronePhysics.ts`; add focused core tests. Extend existing calibration modules/tests as needed.

- [x] Write/run failing tests for independent reference force/inverse values, zero, legacy parity, malformed pairs, config updates, linearized command and measured RPM/force errors.
- [x] Implement `thrustFromRpm(rpm, config)`, `rpmForThrust(thrust, config)`, `validateThrustModel(config)`; keep quadratic arithmetic fast. Export the full-precision five-field `MEASURED_STATIC_PROPULSION` tuple and original restoration tuple from `MeasuredPropulsion.ts`.
- [x] Integrate cached validation/hover calculations in existing models; preserve direct mutable config behavior and non-propulsion defaults.
- [x] Add optional-field replay validation/provenance and candidate metadata. Check actual 500Hz MotorModel settling: RPM RMS ≤1.36%, max ≤2.53%; unchanged steady command thrust with sag disabled.
- [x] Run affected core tests and typecheck. Inspect staged changes, run scanner/self-test, commit verified core milestone locally.

## Task 2 — Explicit adoption and persistence

Files: `SettingsPersistence.ts`, `PhysicsSettings.tsx`/CSS, focused store and UI tests.

- [x] Write/run failing tests for old partial/full saves, new pair roundtrip, corrupt-pair fallback, apply/restore and reset retaining no experimental fields.
- [x] Parse optional numeric model fields explicitly and enforce the shared validation contract; preserve legacy base and saved values.
- [x] Add accessible apply/restore actions using existing settings styles/store. Apply all five fitted values atomically; restore only original propulsion values. Show exact-fit/custom state without changing unrelated settings. Full reset explicitly restores the quadratic pair.
- [x] Run affected store/UI tests and build; locally commit after public-safety checks.

## Task 3 — Measurement, review and runtime gate

- [x] Reproduce source-table fit and holdout metrics with the actual implementation; preserve baseline. Generate before/after reports, parameter provenance and sensitivity for raw/linearized command, low command, transients, yaw, inflow and sag. Mark unsupported dynamics unvalidated.
- [x] Run full test suite and build. Inspect real browser: loads/search/launch, apply/persist/restore, takeoff/travel/turn, pause/export and console. Preserve radio mappings and original settings; do not manage the user's dev server.
- [x] Benchmark original/candidate under identical warmed foreground scene and seeded inputs: FPS, 1% lows and core CPU. Keep full capture offline.
- [x] Fresh whole-change review, resolve real findings, rerun affected checks. Update report/design/roadmap with observed results and limits; commit verified changes locally after staged diff/metadata/scanner/self-test checks. No push.

## Execution ledger

- Baseline revision: `e300141`; preserved real-data baseline at preceding `2288063` has 728 passing tests/build. No product changes between those revisions.
- Approval covers D1 only. Dynamic/default rollout is outside scope.

- Ruling: commit the coupled core/settings/calibration change after the runtime gate rather than separate partial milestones; review and full-suite evidence cover the integrated behavior.
- Review R1/R2 reproduced and fixed: owned default configurations prevent live tuning from changing original defaults; complete-tuple detection identifies custom quadratic propulsion.
- Final automated suite: 758 passed, zero failed; typecheck/build passed. Baseline original and measured-static artifacts remain separate.
- Browser adoption/reload/restore/reset verified in isolated production preview; original localhost profile contains custom propulsion and was left untouched. Flight checked with calm air, population off and God mode on.

- Runtime gate: all eight visible 20s paired trials valid; average FPS 56.514 original / 56.559 measured-static, 1% lows 40.681 / 42.809. Added core CPU 0.115386ms/s. Original core final state parity exact; all 17 original replays have zero baseline position differences.
- Export action exercised in browser; candidate file retrieval remains unverified due browser download tooling. Complete export tuple is covered by a passing regression test.
- Temporary production preview stopped; user dev server left running. No new reusable skill was needed; domain/measurement caveats are captured in experiment documentation.
