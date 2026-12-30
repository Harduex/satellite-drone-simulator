import { describe, it, expect } from 'vitest';
import {
  ROCKETBOX_PEDESTRIANS,
  ROCKETBOX_ANIMATION_FILES,
  RocketboxSkeleton,
  pickRocketboxClipName,
  getRocketboxAssetForIndex,
  pickRocketboxTemplateIndex,
  stripRocketboxRootMotion,
} from '../rocketboxPedestrians';

describe('ROCKETBOX_PEDESTRIANS', () => {
  it('contains exactly 8 entries', () => {
    expect(ROCKETBOX_PEDESTRIANS).toHaveLength(8);
  });

  it('has correct entries with proper structure', () => {
    const expectedEntries: ReadonlyArray<{
      name: string;
      skeleton: RocketboxSkeleton;
      height: number;
    }> = [
      { name: 'Female_Adult_01', skeleton: 'female', height: 1.66 },
      { name: 'Female_Adult_02', skeleton: 'female', height: 1.69 },
      { name: 'Female_Adult_07', skeleton: 'female', height: 1.64 },
      { name: 'Business_Female_04', skeleton: 'female', height: 1.68 },
      { name: 'Male_Adult_01', skeleton: 'male', height: 1.78 },
      { name: 'Male_Adult_03', skeleton: 'male', height: 1.81 },
      { name: 'Male_Adult_07', skeleton: 'male', height: 1.75 },
      { name: 'Business_Male_04', skeleton: 'male', height: 1.79 },
    ];

    ROCKETBOX_PEDESTRIANS.forEach((asset, index) => {
      const expected = expectedEntries[index]!;
      expect(asset.name).toBe(expected.name);
      expect(asset.skeleton).toBe(expected.skeleton);
      expect(asset.height).toBe(expected.height);
      expect(asset.file).toBe(`models/pedestrians/rocketbox/${expected.name}.glb`);
    });
  });

  it('has both female and male skeletons present', () => {
    const skeletons = new Set(ROCKETBOX_PEDESTRIANS.map((a) => a.skeleton));
    expect(skeletons.has('female')).toBe(true);
    expect(skeletons.has('male')).toBe(true);
    expect(skeletons.size).toBe(2);
  });

  it('has 4 female and 4 male entries', () => {
    const femaleCount = ROCKETBOX_PEDESTRIANS.filter((a) => a.skeleton === 'female').length;
    const maleCount = ROCKETBOX_PEDESTRIANS.filter((a) => a.skeleton === 'male').length;
    expect(femaleCount).toBe(4);
    expect(maleCount).toBe(4);
  });
});

describe('ROCKETBOX_ANIMATION_FILES', () => {
  it('has correct entries for both skeletons', () => {
    expect(ROCKETBOX_ANIMATION_FILES.female).toBe(
      'models/pedestrians/rocketbox/rocketbox-anims-female.glb'
    );
    expect(ROCKETBOX_ANIMATION_FILES.male).toBe(
      'models/pedestrians/rocketbox/rocketbox-anims-male.glb'
    );
  });
});

describe('pickRocketboxClipName', () => {
  it('returns idle_look_around when reacting is true', () => {
    expect(pickRocketboxClipName({ speed: 0, id: 0, reacting: true })).toBe('idle_look_around');
    expect(pickRocketboxClipName({ speed: 2, id: 5, reacting: true })).toBe('idle_look_around');
    expect(pickRocketboxClipName({ speed: 0.5, id: 1, reacting: true })).toBe('idle_look_around');
  });

  it('returns idle_look_around when speed < 0.25 and id is even', () => {
    expect(pickRocketboxClipName({ speed: 0, id: 0, reacting: false })).toBe('idle_look_around');
    expect(pickRocketboxClipName({ speed: 0.1, id: 2, reacting: false })).toBe('idle_look_around');
    expect(pickRocketboxClipName({ speed: 0.24, id: 100, reacting: false })).toBe('idle_look_around');
  });

  it('returns idle when speed < 0.25 and id is odd', () => {
    expect(pickRocketboxClipName({ speed: 0, id: 1, reacting: false })).toBe('idle');
    expect(pickRocketboxClipName({ speed: 0.1, id: 3, reacting: false })).toBe('idle');
    expect(pickRocketboxClipName({ speed: 0.24, id: 101, reacting: false })).toBe('idle');
  });

  it('returns stroll when speed >= 0.25 and < 1.25', () => {
    expect(pickRocketboxClipName({ speed: 0.25, id: 0, reacting: false })).toBe('stroll');
    expect(pickRocketboxClipName({ speed: 0.5, id: 5, reacting: false })).toBe('stroll');
    expect(pickRocketboxClipName({ speed: 1.0, id: 1, reacting: false })).toBe('stroll');
    expect(pickRocketboxClipName({ speed: 1.24, id: 10, reacting: false })).toBe('stroll');
  });

  it('returns walk when speed >= 1.25', () => {
    expect(pickRocketboxClipName({ speed: 1.25, id: 0, reacting: false })).toBe('walk');
    expect(pickRocketboxClipName({ speed: 1.5, id: 5, reacting: false })).toBe('walk');
    expect(pickRocketboxClipName({ speed: 3.0, id: 1, reacting: false })).toBe('walk');
  });
});

describe('getRocketboxAssetForIndex', () => {
  it('returns correct asset for valid indices 0-7', () => {
    for (let i = 0; i < 8; i++) {
      const asset = getRocketboxAssetForIndex(i);
      expect(asset).toBe(ROCKETBOX_PEDESTRIANS[i]);
    }
  });

  it('wraps around for indices >= length', () => {
    expect(getRocketboxAssetForIndex(8)).toBe(ROCKETBOX_PEDESTRIANS[0]);
    expect(getRocketboxAssetForIndex(9)).toBe(ROCKETBOX_PEDESTRIANS[1]);
    expect(getRocketboxAssetForIndex(15)).toBe(ROCKETBOX_PEDESTRIANS[7]);
    expect(getRocketboxAssetForIndex(16)).toBe(ROCKETBOX_PEDESTRIANS[0]);
    expect(getRocketboxAssetForIndex(100)).toBe(ROCKETBOX_PEDESTRIANS[4]); // 100 % 8 = 4
  });

  it('wraps around for negative indices', () => {
    expect(getRocketboxAssetForIndex(-1)).toBe(ROCKETBOX_PEDESTRIANS[7]);
    expect(getRocketboxAssetForIndex(-2)).toBe(ROCKETBOX_PEDESTRIANS[6]);
    expect(getRocketboxAssetForIndex(-8)).toBe(ROCKETBOX_PEDESTRIANS[0]);
    expect(getRocketboxAssetForIndex(-9)).toBe(ROCKETBOX_PEDESTRIANS[7]);
    expect(getRocketboxAssetForIndex(-100)).toBe(ROCKETBOX_PEDESTRIANS[4]); // -100 % 8 = 4 (in positive modulo)
  });

  it('returns a valid RocketboxPedestrianAsset for any integer', () => {
    const testIndices = [-1000, -50, -1, 0, 1, 50, 1000];
    testIndices.forEach((index) => {
      const asset = getRocketboxAssetForIndex(index);
      expect(ROCKETBOX_PEDESTRIANS).toContain(asset);
      expect(typeof asset.name).toBe('string');
      expect(['female', 'male']).toContain(asset.skeleton);
      expect(typeof asset.file).toBe('string');
      expect(typeof asset.height).toBe('number');
      expect(asset.height).toBeGreaterThan(0);
    });
  });
});

describe('pickRocketboxTemplateIndex', () => {
  it('returns indices within 0..7 and diversifies consecutive ids', () => {
    const firstEight = Array.from({ length: 8 }, (_, id) => pickRocketboxTemplateIndex(id, 0, 0));
    for (const idx of firstEight) {
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(ROCKETBOX_PEDESTRIANS.length);
    }
    // Consecutive IDs 0 and 8 must not automatically collide as in `id % 8`
    const strideEight = Array.from({ length: 8 }, (_, k) => pickRocketboxTemplateIndex(k * 8, k % 4, k % 6));
    expect(new Set(strideEight).size).toBeGreaterThan(1);
    expect(pickRocketboxTemplateIndex(42, 2, 3)).toBe(pickRocketboxTemplateIndex(42, 2, 3));
  });
});

describe('stripRocketboxRootMotion', () => {
  it('locks horizontal X/Z translation on pelvis position track while preserving Y bounce', () => {
    const clip = {
      tracks: [
        {
          name: 'Bip01_Pelvis.position',
          values: new Float32Array([0.0, 0.917, 0.0, 0.02, 0.945, 0.72, 0.01, 0.917, 1.456]),
        },
        {
          name: 'Bip01_Pelvis.quaternion',
          values: new Float32Array([0, 0, 0, 1, 0.1, 0.2, 0.3, 0.9]),
        },
        {
          name: 'Bip01_L_Thigh.position',
          values: new Float32Array([0.1, 0.8, 0.0, 0.1, 0.8, 0.3]),
        },
      ],
    };
    stripRocketboxRootMotion(clip);
    // Pelvis X/Z locked to frame 0 (0.0, 0.0), Y bounce preserved (0.917, 0.945, 0.917)
    expect(Array.from(clip.tracks[0]!.values)).toEqual([
      0.0, expect.closeTo(0.917, 3), 0.0,
      0.0, expect.closeTo(0.945, 3), 0.0,
      0.0, expect.closeTo(0.917, 3), 0.0,
    ]);
    // Quaternion and non-pelvis tracks untouched
    expect(clip.tracks[1]!.values[4]).toBeCloseTo(0.1, 3);
    expect(clip.tracks[2]!.values[5]).toBeCloseTo(0.3, 3);
  });

  it('handles empty tracks and short value arrays safely', () => {
    expect(() => stripRocketboxRootMotion({ tracks: [] })).not.toThrow();
    expect(() => stripRocketboxRootMotion({ tracks: [{ name: 'Bip01 Pelvis.position', values: [] }] })).not.toThrow();
  });
});