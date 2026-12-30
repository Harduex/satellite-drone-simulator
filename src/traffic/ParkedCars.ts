import type { Point3, RoadEdge, VehiclePose } from './TrafficTypes';
import { poseOnEdge } from './RoadGraph';

export interface ParkedCar {
  readonly id: number;
  readonly pose: VehiclePose;
  readonly modelIndex: number;
}

export interface ParkedCarsOptions {
  readonly radius?: number;
  readonly maxCount?: number;
  readonly spacing?: number;
  readonly curbOffset?: number;
  readonly seed?: number;
  readonly modelCount?: number;
}

const ELIGIBLE_CLASSES = new Set<RoadEdge['roadClass']>(['minor', 'tertiary', 'secondary']);

/**
 * Deterministically places stationary curb-side parked cars along eligible road edges
 * without blocking single-centerline moving traffic.
 */
export function generateParkedCars(
  edges: readonly RoadEdge[],
  center: Point3,
  opts: ParkedCarsOptions = {},
): ParkedCar[] {
  const radius = opts.radius ?? 350;
  const maxCount = opts.maxCount ?? 45;
  const spacing = opts.spacing ?? 10;
  const curbOffset = opts.curbOffset ?? 2.6;
  const seed = opts.seed ?? 1337;
  const modelCount = Math.max(1, opts.modelCount ?? 9);

  let s = seed >>> 0;
  const rand = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };

  const eligible = edges.filter((e) => ELIGIBLE_CLASSES.has(e.roadClass) && e.length >= 14);
  if (eligible.length === 0) return [];

  const results: ParkedCar[] = [];
  const maxAttempts = maxCount * 10;

  for (let attempt = 0; attempt < maxAttempts && results.length < maxCount; attempt++) {
    const edge = eligible[Math.floor(rand() * eligible.length)]!;
    const minDist = 4;
    const maxDist = edge.length - 4;
    if (maxDist <= minDist) continue;
    const distance = minDist + rand() * (maxDist - minDist);
    const basePose = poseOnEdge(edge, distance);
    const heading = basePose.heading;
    // ENU heading is clockwise from north (+Y), so right-hand lateral vector is (cos h, -sin h).
    const pos: Point3 = {
      x: basePose.position.x + Math.cos(heading) * curbOffset,
      y: basePose.position.y - Math.sin(heading) * curbOffset,
      z: basePose.position.z,
    };
    if (Math.hypot(pos.x - center.x, pos.y - center.y) > radius) continue;
    if (results.some((other) => Math.hypot(pos.x - other.pose.position.x, pos.y - other.pose.position.y) < spacing)) {
      continue;
    }
    results.push({
      id: results.length,
      pose: {
        position: pos,
        heading,
        pitch: basePose.pitch,
      },
      modelIndex: Math.floor(rand() * modelCount),
    });
  }

  return results;
}
