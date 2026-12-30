export type RealisticCarCategory =
  | 'sedan'
  | 'suv'
  | 'coupe'
  | 'supercar'
  | 'pickup'
  | 'police'
  | 'taxi'
  | 'van'
  | 'bus';

export interface RealisticCarAsset {
  readonly name: string;
  readonly file: string;
  readonly length: number;
  readonly forwardSign: 1 | -1;
  readonly category: RealisticCarCategory;
}

export const REALISTIC_CARS: readonly RealisticCarAsset[] = [
  {
    name: '1990s-family-sedan',
    file: 'models/traffic/realistic/1990s-family-sedan.glb',
    length: 4.5,
    forwardSign: 1,
    category: 'sedan',
  },
  {
    name: '1990s-boxy-suv',
    file: 'models/traffic/realistic/1990s-boxy-suv.glb',
    length: 4.7,
    forwardSign: 1,
    category: 'suv',
  },
  {
    name: '1990s-tuner-coupe',
    file: 'models/traffic/realistic/1990s-tuner-coupe.glb',
    length: 4.4,
    forwardSign: 1,
    category: 'coupe',
  },
  {
    name: '1990s-supercar',
    file: 'models/traffic/realistic/1990s-supercar.glb',
    length: 4.5,
    forwardSign: 1,
    category: 'supercar',
  },
  {
    name: '1980s-square-body-pickup',
    file: 'models/traffic/realistic/1980s-square-body-pickup.glb',
    length: 5.3,
    forwardSign: 1,
    category: 'pickup',
  },
  {
    name: 'black-and-white-police-car',
    file: 'models/traffic/realistic/black-and-white-police-car.glb',
    length: 5.0,
    forwardSign: 1,
    category: 'police',
  },
  {
    name: 'vintage-yellow-taxi',
    file: 'models/traffic/realistic/vintage-yellow-taxi.glb',
    length: 4.9,
    forwardSign: 1,
    category: 'taxi',
  },
  {
    name: 'compact-cargo-van',
    file: 'models/traffic/realistic/compact-cargo-van.glb',
    length: 4.4,
    forwardSign: 1,
    category: 'van',
  },
  {
    name: 'airport-shuttle-bus',
    file: 'models/traffic/realistic/airport-shuttle-bus.glb',
    length: 7.6,
    forwardSign: 1,
    category: 'bus',
  },
] as const;

/**
 * Returns a RealisticCarAsset for the given index, wrapping safely using modulo arithmetic.
 * Works for negative and out‑of‑range indices.
 */
export function getRealisticCarForIndex(index: number): RealisticCarAsset {
  const len = REALISTIC_CARS.length;
  const wrapped = ((index % len) + len) % len;
  return REALISTIC_CARS[wrapped]!;
}

/**
 * Determines whether a car category is considered a sports car.
 * Only 'coupe' and 'supercar' are treated as sports cars.
 */
export function isSportsCarCategory(category: RealisticCarCategory): boolean {
  return category === 'coupe' || category === 'supercar';
}
