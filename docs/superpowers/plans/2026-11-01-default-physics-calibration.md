# Automatic physics calibration implementation plan

> **For agentic workers:** Use superpowers:executing-plans inline. Track the evidence below.

**Goal:** Launch with supported calibrated physics automatically, preserving custom settings.
**Architecture:** Canonical static-fit defaults, atomic versioned propulsion overrides, existing offline calibration and browser runtime.
**Tech Stack:** TypeScript, React, Zustand, Vitest, Vite; Python for offline data analysis. No added dependencies.
**Spec:** [Approved design](../specs/2026-11-01-default-physics-calibration-design.md).

## Global constraints

Work on master; local commits only. Preserve 500Hz, deterministic replay, preferences, existing telemetry and zero-allocation stepping. No activation UI. Only measured corrections; keep unsupported coefficients unchanged.

## Review focus

Historical partial saves, custom propulsion groups, invalid thrust pairs with valid unrelated tuning, storage failures/future schemas, and reset/reload retaining obsolete optional fields.

## Tasks and evidence ledger

### T1 — Baseline and evidence assessment

- [x] Preserve baseline using `node scripts/calibrate-physics.mjs --output=.local/final-calibration/baseline --verify` (758 tests and build expected).
- [x] Examine primary-source and acquired measurements for every dynamic component; record acceptance/rejection and independence. Preserve baseline controlled performance fixture.

### T2 — Automatic defaults and migration

Files: `MeasuredPropulsion.ts`, `droneConfig.ts`, new `store/PhysicsSettingsMigration.ts`, `SettingsPersistence.ts`, calibration runner/provenance and affected tests.
Interfaces: canonical measured/historical propulsion constants; pure `resolvePhysicsSettings(saved: unknown): PhysicsConfig`, `physicsOverrides(config: PhysicsConfig): Partial<PhysicsConfig>`; existing persistence read/write signatures unchanged.

- [x] Write tests for automatic defaults, three historical tuples, partial/custom legacy semantics, sparse roundtrip, malformed pairs preserving mass, nested ownership, backup/idempotence/write failure/future schemas.
- [x] Observe failing tests, implement the approved contract, run affected tests.
- [x] Keep original offline comparisons anchored to historical constants and identical original-generated inputs; default report uses current defaults.
- [x] Test measured provenance and default replay metadata.

### T3 — Remove activation UI

Files: `PhysicsSettings.tsx`, associated CSS and tests.

- [x] Replace apply/restore tests with assertions that activation controls are absent and full reset restores the calibrated tuple, preserving controller mapping/rates.
- [x] Observe failure; remove controls and unused CSS/imports; run tests.

### T4 — Complete verification and report

- [x] Full tests/build and original-versus-default calibration reports with separate F40/GT holdouts; fixed-input deterministic/convergence/controller checks.
- [ ] Foreground paired CPU/FPS/1% low trials and supported allocation/GC measurements; actual application flights, migration/reset/reload/export checks.
- [x] Fresh whole-change review, fix substantive findings, rerun affected checks.
- [x] Update existing evidence, README/index/roadmap and as-built design with measured results/limits.
- [ ] Inspect complete staged diff/list/identity, verify scanner with synthetic secret and run redacted staged scan; commit verified changes locally.

## Rulings

The approved scope authorizes continuous inline execution; no additional execution-method approval. Product defaults, migration and reset form one coupled local commit after automated, measured-data, performance and settings verification. Hardware-dependent flight sign-off remains explicitly pending; that local commit is not a completion claim. Research artifacts remain ignored under `.local/`.

## Verification ledger

- Baseline: 758 tests, build passed; original 17-scenario trajectory baseline preserved.
- Migration: first 11 new tests observed failing, then passed. Incomplete-group/type regression observed failing, then passed. UI removal/reset tests observed failing, then passed. Existing hover assertions now invert the active law without relaxing limits.
- Review R1: malformed/future source read-write recovery reproduced with two failing tests; exact raw backup before explicit rewrite fixed it. 15 migration tests pass; reviewer confirmed no remaining important defects.
- Release: 771 tests and build passed. Subsequent removal of unused old UI predicate verified with 35 affected tests and a final build.
- Static source RPM RMS 2.013354% -> 1.355377%; F40 holdout RMS 5.053962% -> 4.465475%; GT sensitivity 11.144021% -> 10.922218%. No other numerical coefficients changed. Original offline mode: zero position differences across all 17 baseline scenarios.
- CPU: +0.108467ms/s. Foreground 1280x720 paired fixture: 59.963183 -> 59.962947 FPS; 57.105240 -> 57.768802 1% lows; no hidden trials/dropped time or tile-memory change. Separate Node allocation/GC observations and limitations are recorded in the research document.
- Production settings: no activation UI; mass edit survives reload; reset restores default mass/model. Connected BETAFPV radio takes priority and prevents independent keyboard maneuvers; flight paused, mappings preserved, independent keyboard maneuver checks remain pending hardware disconnection.
- Ruling: reuse existing numeric merge through a small shared SettingsValues module rather than introducing a persistence import cycle. Enforce matching scalar types at that boundary.
