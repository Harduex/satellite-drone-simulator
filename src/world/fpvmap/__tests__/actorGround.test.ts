import { describe, it, expect } from 'vitest';
import {
  ActorGroundResolver,
  updateActorGround,
  computeRoadSlopePitch,
  type GroundTrackerState,
  type SurfaceSamplerFn,
} from '../actorGround';

describe('ActorGroundResolver', () => {
  it('height-bucketed cache separates bridge (z=25) from road below (z=10) at same (x,y)', () => {
    // Sampler returns different Z values based on maxZ hint:
    // - If maxZ is near 25 (bridge level), return 25
    // - If maxZ is near 10 (road level), return 10
    const sample: SurfaceSamplerFn = (_x, _y, maxZ) => {
      if (maxZ >= 20) return 25; // bridge
      return 10; // road
    };

    const resolver = new ActorGroundResolver(sample);

    // Sample at same (x,y) but different hintZ levels
    const bridgeZ = resolver.sampleGround(100, 200, 25);
    const roadZ = resolver.sampleGround(100, 200, 10);

    expect(bridgeZ).toBe(25);
    expect(roadZ).toBe(10);

    // Verify cache separation by sampling again – should return cached values
    expect(resolver.sampleGround(100, 200, 25)).toBe(25);
    expect(resolver.sampleGround(100, 200, 10)).toBe(10);
  });

  it('seam fallback recovers ground when center ray misses but offset hits', () => {
    // Center ray misses (returns null), but offset at (0.45, 0) hits
    const sample: SurfaceSamplerFn = (x, y, _maxZ) => {
      // Center point (100, 200) returns null
      if (x === 100 && y === 200) return null;
      // Offset (100.45, 200) returns 15
      if (Math.abs(x - 100.45) < 0.01 && Math.abs(y - 200) < 0.01) return 15;
      return null;
    };

    const resolver = new ActorGroundResolver(sample);
    const result = resolver.sampleGround(100, 200, 15);

    expect(result).toBe(15);
  });

  it('returns hintZ when no sampler is provided', () => {
    const resolver = new ActorGroundResolver();
    expect(resolver.sampleGround(10, 20, 30)).toBe(30);
  });
});

describe('updateActorGround', () => {
  it('holds visibility for <= 1.2s on transient seam miss (no blink!)', () => {
    const state: GroundTrackerState = {
      lastGroundZ: 10,
      smoothedZ: 10,
      missingSec: 0,
    };

    // Simulate a transient miss for 1.0s (within grace period)
    const result = updateActorGround(state, null, 1.0, 1.2);
    expect(result.visible).toBe(true);
    expect(result.z).toBe(10);
    expect(state.missingSec).toBe(1.0);
  });

  it('hides only after > 1.2s of missing ground', () => {
    const state: GroundTrackerState = {
      lastGroundZ: 10,
      smoothedZ: 10,
      missingSec: 0,
    };

    // Simulate a miss for 1.5s (exceeds grace period)
    const result = updateActorGround(state, null, 1.5, 1.2);
    expect(result.visible).toBe(false);
    expect(result.z).toBe(10);
    expect(state.missingSec).toBe(1.5);
  });

  it('smooth vertical lerp without snap for small changes', () => {
    const state: GroundTrackerState = {
      lastGroundZ: 10,
      smoothedZ: 10,
      missingSec: 0,
    };

    // Small change: 10 -> 10.5 (delta = 0.5, well under 2.5m threshold)
    const result = updateActorGround(state, 10.5, 0.05);
    expect(result.visible).toBe(true);
    expect(result.z).toBeGreaterThan(10);
    expect(result.z).toBeLessThan(10.5);
  });

  it('snaps immediately for large height jumps (> 2.5m)', () => {
    const state: GroundTrackerState = {
      lastGroundZ: 10,
      smoothedZ: 10,
      missingSec: 0,
    };
    const result = updateActorGround(state, 14, 0.05);
    expect(result.visible).toBe(true);
    expect(result.z).toBe(14);
  });

  it('discards out-of-range primary hits when all seam offsets also miss', () => {
    const resolver = new ActorGroundResolver(() => 90);
    expect(resolver.sampleGround(10, 20, 10)).toBeNull();
  });
});

describe('computeRoadSlopePitch', () => {
  it('computes uphill and downhill slope pitch clamped to +-0.38 rad', () => {
    // Northbound (heading = 0 -> +Y): z increases with y
    const uphill = computeRoadSlopePitch((_x, y) => y * 0.1, 0, 0, 0, 0, 2);
    expect(uphill).toBeCloseTo(Math.atan2(0.4, 4), 4);

    const downhill = computeRoadSlopePitch((_x, y) => -y * 0.1, 0, 0, 0, 0, 2);
    expect(downhill).toBeCloseTo(Math.atan2(-0.4, 4), 4);

    const steep = computeRoadSlopePitch((_x, y) => y * 1.0, 0, 0, 0, 0, 2);
    expect(steep).toBe(0.38);

    expect(computeRoadSlopePitch(undefined, 0, 0, 0, 0)).toBe(0);
    expect(computeRoadSlopePitch(() => null, 0, 0, 0, 0)).toBe(0);
  });
});