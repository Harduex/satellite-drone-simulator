import { describe, expect, it } from 'vitest';
import type { Point3 } from '../TrafficTypes';
import {
  computeVehicleHazardDistance,
  findOncomingVehicleHeading,
  findSocialIdleHeading,
} from '../environmentHazards';

const P = (x: number, y: number, z = 0): Point3 => ({ x, y, z });

describe('computeVehicleHazardDistance', () => {
  it('measures forward distance to a pedestrian ahead', () => {
    // car at origin facing +y (heading 0), length 4 -> bumper at y=2
    expect(computeVehicleHazardDistance(P(0, 0), 0, 4, null, [P(0, 6)])).toBeCloseTo(4);
  });
  it('ignores points out of lateral/forward/vertical range', () => {
    expect(computeVehicleHazardDistance(P(0, 0), 0, 4, null, [P(5, 6)])).toBe(Infinity);
    expect(computeVehicleHazardDistance(P(0, 0), 0, 4, null, [P(0, 1)])).toBe(Infinity);
    expect(computeVehicleHazardDistance(P(0, 0), 0, 4, null, [P(0, 6, 5)])).toBe(Infinity);
  });
  it('includes the drone and picks the minimum', () => {
    expect(computeVehicleHazardDistance(P(0, 0), 0, 4, P(0, 4), [P(0, 8)])).toBeCloseTo(2);
  });
  it('ignores sidewalk pedestrians outside the 1.1m lane corridor while still detecting drones up to 1.8m', () => {
    expect(computeVehicleHazardDistance(P(0, 0), 0, 4, null, [P(1.6, 6)])).toBe(Infinity);
    expect(computeVehicleHazardDistance(P(0, 0), 0, 4, null, [P(0.8, 6)])).toBeCloseTo(4);
    expect(computeVehicleHazardDistance(P(0, 0), 0, 4, P(1.5, 6), [])).toBeCloseTo(4);
  });
});

describe('findOncomingVehicleHeading', () => {
  const v = (x: number, y: number, heading: number, speed = 2, length = 4) => ({
    position: P(x, y),
    heading,
    speed,
    length,
  });
  it('returns heading toward a vehicle approaching the pedestrian', () => {
    // ped at (0,10), vehicle at (0,6) facing +y (toward ped), bumper at y=8
    expect(findOncomingVehicleHeading(P(0, 10), [v(0, 6, 0)])).toBeCloseTo(Math.PI);
  });
  it('returns null for slow, far, or wide vehicles', () => {
    expect(findOncomingVehicleHeading(P(0, 10), [v(0, 6, 0, 0.5)])).toBeNull();
    expect(findOncomingVehicleHeading(P(0, 10), [v(0, 6, 0, 1.0)])).toBeNull();
    expect(findOncomingVehicleHeading(P(0, 10), [v(0, 20, 0)])).toBeNull();
    expect(findOncomingVehicleHeading(P(0, 10), [v(2.0, 6, 0)])).toBeNull();
    expect(findOncomingVehicleHeading(P(0, 10), [v(5, 6, 0)])).toBeNull();
  });
});

describe('findSocialIdleHeading', () => {
  const peer = (id: number, x: number, y: number, speed = 0) => ({
    id,
    position: P(x, y),
    speed,
  });
  it('returns ENU heading toward the nearest idle peer', () => {
    // peer 2 at (1,0) is due East -> ENU heading = pi/2
    expect(findSocialIdleHeading(1, P(0, 0), [peer(2, 1, 0), peer(3, 0, 3)])).toBeCloseTo(Math.PI / 2);
  });
  it('ignores self, moving, too-close, and too-far peers', () => {
    expect(findSocialIdleHeading(1, P(0, 0), [peer(1, 1, 0)])).toBeNull();
    expect(findSocialIdleHeading(1, P(0, 0), [peer(2, 1, 0, 0.5)])).toBeNull();
    expect(findSocialIdleHeading(1, P(0, 0), [peer(2, 0.2, 0)])).toBeNull();
    expect(findSocialIdleHeading(1, P(0, 0), [peer(2, 4, 0)])).toBeNull();
  });
});