import { describe, expect, it } from 'vitest';
import { generateParkedCars } from '../ParkedCars';
import type { RoadEdge } from '../TrafficTypes';

function makeEdge(
  id: string,
  roadClass: RoadEdge['roadClass'],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): RoadEdge {
  return {
    id,
    start: `${id}-a`,
    end: `${id}-b`,
    roadClass,
    bridge: false,
    layer: 0,
    points: [
      { x: x0, y: y0, z: 0 },
      { x: x1, y: y1, z: 0 },
    ],
    length: Math.hypot(x1 - x0, y1 - y0),
    outgoing: [],
  };
}

describe('generateParkedCars', () => {
  const center = { x: 0, y: 0, z: 0 };

  it('produces deterministic results for the same seed', () => {
    const edges = [makeEdge('m1', 'minor', 0, -50, 0, 50)];
    expect(generateParkedCars(edges, center, { seed: 42, maxCount: 5 })).toEqual(
      generateParkedCars(edges, center, { seed: 42, maxCount: 5 }),
    );
  });

  it('excludes motorway, trunk, and primary roads', () => {
    const edges = [
      makeEdge('mw', 'motorway', 0, -100, 0, 100),
      makeEdge('tr', 'trunk', 10, -100, 10, 100),
      makeEdge('pr', 'primary', 20, -100, 20, 100),
      makeEdge('sc', 'secondary', 50, -100, 50, 100),
    ];
    const cars = generateParkedCars(edges, center, { maxCount: 10, curbOffset: 2.6, seed: 7 });
    expect(cars.length).toBeGreaterThan(0);
    for (const car of cars) {
      // Northbound secondary edge at x=50 offset right (+2.6) -> x=52.6
      expect(car.pose.position.x).toBeCloseTo(52.6, 4);
    }
  });

  it('offsets to the right curb perpendicular to ENU heading', () => {
    // Northbound edge along y axis (heading = 0): right curb is +X
    const north = [makeEdge('n', 'minor', 0, -20, 0, 20)];
    const [nc] = generateParkedCars(north, center, { maxCount: 1, curbOffset: 3, seed: 1 });
    expect(nc!.pose.heading).toBeCloseTo(0, 5);
    expect(nc!.pose.position.x).toBeCloseTo(3, 4);

    // Eastbound edge along x axis (heading = pi/2): right curb is -Y
    const east = [makeEdge('e', 'minor', -20, 0, 20, 0)];
    const [ec] = generateParkedCars(east, center, { maxCount: 1, curbOffset: 3, seed: 1 });
    expect(ec!.pose.heading).toBeCloseTo(Math.PI / 2, 5);
    expect(ec!.pose.position.y).toBeCloseTo(-3, 4);
  });

  it('respects maxCount, radius, and spacing', () => {
    const edges = [makeEdge('s', 'tertiary', 0, -200, 0, 200)];
    const cars = generateParkedCars(edges, center, {
      maxCount: 8,
      radius: 60,
      spacing: 14,
      seed: 9,
    });
    expect(cars.length).toBeGreaterThan(0);
    expect(cars.length).toBeLessThanOrEqual(8);
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i]!.pose.position;
      expect(Math.hypot(a.x, a.y)).toBeLessThanOrEqual(60);
      for (let j = i + 1; j < cars.length; j++) {
        const b = cars[j]!.pose.position;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(14);
      }
    }
  });

  it('returns empty array for empty or short edges', () => {
    expect(generateParkedCars([], center)).toEqual([]);
    expect(generateParkedCars([makeEdge('short', 'minor', 0, 0, 10, 0)], center)).toEqual([]);
  });
});
