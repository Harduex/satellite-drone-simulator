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
  readonly nativeLength: number;
  readonly minY: number;
  readonly forwardSign: 1 | -1;
  readonly category: RealisticCarCategory;
}

export const REALISTIC_CARS: readonly RealisticCarAsset[] = [
  {
    name: '1990s-family-sedan',
    file: 'models/traffic/realistic/1990s-family-sedan.glb',
    length: 4.5,
    nativeLength: 1.8994,
    minY: -0.3306,
    forwardSign: 1,
    category: 'sedan',
  },
  {
    name: '1990s-boxy-suv',
    file: 'models/traffic/realistic/1990s-boxy-suv.glb',
    length: 4.7,
    nativeLength: 1.8949,
    minY: -0.4052,
    forwardSign: 1,
    category: 'suv',
  },
  {
    name: '1990s-tuner-coupe',
    file: 'models/traffic/realistic/1990s-tuner-coupe.glb',
    length: 4.4,
    nativeLength: 1.8973,
    minY: -0.3299,
    forwardSign: 1,
    category: 'coupe',
  },
  {
    name: '1990s-supercar',
    file: 'models/traffic/realistic/1990s-supercar.glb',
    length: 4.5,
    nativeLength: 1.9019,
    minY: -0.2754,
    forwardSign: 1,
    category: 'supercar',
  },
  {
    name: '1980s-square-body-pickup',
    file: 'models/traffic/realistic/1980s-square-body-pickup.glb',
    length: 5.3,
    nativeLength: 1.898,
    minY: -0.3613,
    forwardSign: 1,
    category: 'pickup',
  },
  {
    name: 'black-and-white-police-car',
    file: 'models/traffic/realistic/black-and-white-police-car.glb',
    length: 5.0,
    nativeLength: 1.8916,
    minY: -0.312,
    forwardSign: 1,
    category: 'police',
  },
  {
    name: 'vintage-yellow-taxi',
    file: 'models/traffic/realistic/vintage-yellow-taxi.glb',
    length: 4.9,
    nativeLength: 1.8998,
    minY: -0.2772,
    forwardSign: 1,
    category: 'taxi',
  },
  {
    name: 'compact-cargo-van',
    file: 'models/traffic/realistic/compact-cargo-van.glb',
    length: 4.4,
    nativeLength: 1.8975,
    minY: -0.4757,
    forwardSign: 1,
    category: 'van',
  },
  {
    name: 'airport-shuttle-bus',
    file: 'models/traffic/realistic/airport-shuttle-bus.glb',
    length: 7.6,
    nativeLength: 1.9091,
    minY: -0.3987,
    forwardSign: 1,
    category: 'bus',
  },
] as const;

const EVERYDAY_CAR_INDICES = [0, 1, 4, 5, 6, 7, 8] as const;

/**
 * Selects a realistic CC0 car asset for a TrafficSimulation frame, preserving
 * sports-car visual matching for fast driving indices (5, 6, 7).
 */
export function selectRealisticCarForFrame(
  modelIndex: number,
  id: number,
): { asset: RealisticCarAsset; assetIndex: number } {
  let assetIndex: number;
  if (modelIndex === 5) {
    assetIndex = 2; // 1990s-tuner-coupe
  } else if (modelIndex === 6) {
    assetIndex = 3; // 1990s-supercar
  } else if (modelIndex === 7) {
    assetIndex = Math.abs(id) % 2 === 0 ? 3 : 2;
  } else {
    const slot = ((modelIndex + id) % EVERYDAY_CAR_INDICES.length + EVERYDAY_CAR_INDICES.length) % EVERYDAY_CAR_INDICES.length;
    assetIndex = EVERYDAY_CAR_INDICES[slot]!;
  }
  return { asset: REALISTIC_CARS[assetIndex]!, assetIndex };
}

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
