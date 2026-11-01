// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { SettingsPersistence } from '../SettingsPersistence';
import { DEFAULT_DRONE_CONFIG } from '../../core/physics/droneConfig';
import { DronePhysics } from '../../core/physics/DronePhysics';

afterEach(() => localStorage.clear());
it('owns defaults so live physics updates cannot change the original profile', () => {
  localStorage.clear();
  const original = structuredClone(DEFAULT_DRONE_CONFIG);
  try {
    const config = SettingsPersistence.readPhysicsConfig();
    const physics = new DronePhysics(config);
    physics.updateConfig({ mass: .8, kT: 3e-8 });
    expect(DEFAULT_DRONE_CONFIG).toEqual(original);
    expect(SettingsPersistence.readPhysicsConfig()).toEqual(original);
    expect(config.inertia).not.toBe(DEFAULT_DRONE_CONFIG.inertia);
  } finally {
    Object.assign(DEFAULT_DRONE_CONFIG, original);
  }
});
