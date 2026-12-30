export type RocketboxSkeleton = 'female' | 'male';

export interface RocketboxPedestrianAsset {
  readonly name: string;
  readonly skeleton: RocketboxSkeleton;
  readonly file: string;
  readonly height: number;
}

export const ROCKETBOX_ANIMATION_FILES: Record<RocketboxSkeleton, string> = {
  female: 'models/pedestrians/rocketbox/rocketbox-anims-female.glb',
  male: 'models/pedestrians/rocketbox/rocketbox-anims-male.glb',
};

export const ROCKETBOX_PEDESTRIANS: readonly RocketboxPedestrianAsset[] = [
  {
    name: 'Female_Adult_01',
    skeleton: 'female',
    file: 'models/pedestrians/rocketbox/Female_Adult_01.glb',
    height: 1.66,
  },
  {
    name: 'Female_Adult_02',
    skeleton: 'female',
    file: 'models/pedestrians/rocketbox/Female_Adult_02.glb',
    height: 1.69,
  },
  {
    name: 'Female_Adult_07',
    skeleton: 'female',
    file: 'models/pedestrians/rocketbox/Female_Adult_07.glb',
    height: 1.64,
  },
  {
    name: 'Business_Female_04',
    skeleton: 'female',
    file: 'models/pedestrians/rocketbox/Business_Female_04.glb',
    height: 1.68,
  },
  {
    name: 'Male_Adult_01',
    skeleton: 'male',
    file: 'models/pedestrians/rocketbox/Male_Adult_01.glb',
    height: 1.78,
  },
  {
    name: 'Male_Adult_03',
    skeleton: 'male',
    file: 'models/pedestrians/rocketbox/Male_Adult_03.glb',
    height: 1.81,
  },
  {
    name: 'Male_Adult_07',
    skeleton: 'male',
    file: 'models/pedestrians/rocketbox/Male_Adult_07.glb',
    height: 1.75,
  },
  {
    name: 'Business_Male_04',
    skeleton: 'male',
    file: 'models/pedestrians/rocketbox/Business_Male_04.glb',
    height: 1.79,
  },
] as const;

export function pickRocketboxClipName(params: {
  speed: number;
  id: number;
  reacting: boolean;
}): 'walk' | 'stroll' | 'idle_look_around' | 'idle' {
  const { speed, id, reacting } = params;

  if (reacting) {
    return 'idle_look_around';
  }

  if (speed < 0.25) {
    return id % 2 === 0 ? 'idle_look_around' : 'idle';
  }

  if (speed < 1.25) {
    return 'stroll';
  }

  return 'walk';
}

export function getRocketboxAssetForIndex(index: number): RocketboxPedestrianAsset {
  const length = ROCKETBOX_PEDESTRIANS.length;
  const normalizedIndex = ((index % length) + length) % length;
  return ROCKETBOX_PEDESTRIANS[normalizedIndex]!;
}

/**
 * Mixes pedestrian id, modelIndex, and colorIndex so nearby spawned pedestrians
 * distribute evenly across all 8 avatars instead of repeating on `id % 8`.
 */
export function pickRocketboxTemplateIndex(
  id: number,
  modelIndex = 0,
  colorIndex = 0,
): number {
  const mixed = (
    Math.imul(id | 0, 2654435761) ^
    Math.imul((modelIndex | 0) + 1, 2246822519) ^
    Math.imul((colorIndex | 0) + 1, 3266489917)
  ) >>> 0;
  return mixed % ROCKETBOX_PEDESTRIANS.length;
}