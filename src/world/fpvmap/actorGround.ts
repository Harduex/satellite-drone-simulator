// src/world/fpvmap/actorGround.ts
// Pure TypeScript implementation – no external imports.

export type SurfaceSamplerFn = (x: number, y: number, maxZ: number) => number | null;

export interface GroundTrackerState {
  lastGroundZ: number | null;
  smoothedZ: number | null;
  missingSec: number;
}

/**
 * Resolves ground height for an actor using a surface sampler.
 * Caches results using a height‑bucketed key to avoid cross‑contamination
 * between bridges/overpasses and streets below.
 */
export class ActorGroundResolver {
  private cache = new Map<string, number | null>();

  constructor(
    private readonly sample?: SurfaceSamplerFn,
    private readonly maxCache = 6000,
  ) {}

  /** Sample ground at (x, y) with a hint Z. */
  sampleGround(x: number, y: number, hintZ: number): number | null {
    // If no sampler is provided, fall back to the hint.
    if (!this.sample) return hintZ;

    // Height-bucketed cache key (6m buckets) separates bridges/overpasses from streets below.
    const key = `${Math.round(x)}:${Math.round(y)}:${Math.round(hintZ / 6)}`;
    if (this.cache.has(key)) return this.cache.get(key)!;

    // Primary probe – raise the ray slightly above the hint.
    const probeHint = hintZ + 4.5;
    let hit = this.sample(x, y, probeHint);
    if (hit !== null && Math.abs(hit - hintZ) > 12) {
      hit = null;
    }

    // If the primary probe misses or is out of bounds, try small lateral offsets around seams.
    if (hit === null) {
      const offsets: [number, number][] = [
        [0.45, 0],
        [-0.45, 0],
        [0, 0.45],
        [0, -0.45],
      ];
      for (const [ox, oy] of offsets) {
        const candidate = this.sample(x + ox, y + oy, probeHint);
        if (candidate !== null && Math.abs(candidate - hintZ) <= 12) {
          hit = candidate;
          break;
        }
      }
    }

    // Store the result (including null) in the cache.
    this.cache.set(key, hit);
    if (this.cache.size > this.maxCache) this.cache.clear();
    return hit;
  }
}

/**
 * Update the ground tracking state based on a newly sampled Z value.
 * Returns the current Z to use for the actor and whether the ground is visible.
 */
export function updateActorGround(
  state: GroundTrackerState,
  sampledZ: number | null,
  dt: number,
  holdGraceSec = 1.2,
): { z: number; visible: boolean } {
  if (sampledZ !== null) {
    state.lastGroundZ = sampledZ;
    state.missingSec = 0;
    if (state.smoothedZ === null || Math.abs(sampledZ - state.smoothedZ) > 2.5) {
      state.smoothedZ = sampledZ;
    } else {
      const alpha = 1 - Math.exp(-12 * Math.max(0, dt));
      state.smoothedZ += (sampledZ - state.smoothedZ) * alpha;
    }
    return { z: state.smoothedZ, visible: true };
  } else {
    state.missingSec += Math.max(0, dt);
    if (state.lastGroundZ !== null && state.missingSec <= holdGraceSec) {
      return { z: state.smoothedZ ?? state.lastGroundZ, visible: true };
    }
    return { z: state.smoothedZ ?? state.lastGroundZ ?? 0, visible: false };
  }
}

/**
 * Compute the road slope (pitch) at a point using forward/backward samples.
 * Returns a radian pitch clamped to roughly ±22° (≈0.38 rad).
 */
export function computeRoadSlopePitch(
  sample: SurfaceSamplerFn | undefined,
  x: number,
  y: number,
  heading: number,
  centerZ: number,
  halfSpan = 1.8,
): number {
  if (!sample) return 0;
  const dx = Math.sin(heading) * halfSpan;
  const dy = Math.cos(heading) * halfSpan;
  const probeHint = centerZ + 3;
  const front = sample(x + dx, y + dy, probeHint);
  const back = sample(x - dx, y - dy, probeHint);
  if (
    front === null ||
    back === null ||
    Math.abs(front - centerZ) > 2.5 ||
    Math.abs(back - centerZ) > 2.5
  ) {
    return 0;
  }
  const pitch = Math.atan2(front - back, 2 * halfSpan);
  const maxPitch = 0.38; // ≈22 degrees
  return Math.max(-maxPitch, Math.min(maxPitch, pitch));
}
