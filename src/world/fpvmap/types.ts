export interface FpvMapSpawn {
  id: string;
  name: string;
  /** Exact 3D spawn position in y-up-meters: [x_east, y_up, z_south]. */
  position: [number, number, number];
  /** Clockwise compass bearing in degrees (0 = North -Z, 90 = East +X). */
  headingDeg: number;
}

export interface FpvMapBounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface FpvMapEnvironment {
  skyColor: string;
  horizonColor: string;
  groundColor: string;
  /** Vector in y-up-meters pointing toward the sun. */
  sunDirection: [number, number, number];
  sunColor: string;
  sunIntensity: number;
  ambientIntensity: number;
  fogNear: number;
  fogFar: number;
}

export interface FpvMapAssets {
  world: string;
  collision?: string;
  environment?: string;
}

export interface FpvMapManifest {
  formatVersion: 1;
  id: string;
  name: string;
  description: string;
  author: string;
  license: string;
  attribution: string;
  coordinateSystem: 'y-up-meters';
  bounds: FpvMapBounds | null;
  spawns: FpvMapSpawn[];
  environment: FpvMapEnvironment;
  assets: FpvMapAssets;
}

export interface ParsedFpvMap {
  manifest: FpvMapManifest;
  worldGlb: Uint8Array;
  collisionGlb: Uint8Array | null;
  environmentHdr: Uint8Array | null;
  byteLength: number;
  fileName?: string;
}
