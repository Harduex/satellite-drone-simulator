// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { SettingsPersistence } from '../SettingsPersistence';
import { DEFAULT_DRONE_CONFIG } from '../../core/physics/droneConfig';
const key = 'fpvsim_physics_config';
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
it.each([
  { mass: .55, kT: 8.5e-6, maxThrottleRpm: 24000 },
  { ...DEFAULT_DRONE_CONFIG, mass: .8, motorTimeConstant: .05, inertia: { xx: .5 } },
  { schemaVersion: 1, overrides: { mass: .8, kT: 9e-8, rotorInertia: .1 } },
])('ignores every saved physical override: %j', saved => {
  localStorage.setItem(key, JSON.stringify(saved));
  expect(SettingsPersistence.readPhysicsConfig()).toEqual(DEFAULT_DRONE_CONFIG);
  expect(localStorage.getItem(`${key}_legacy`)).toBeNull();
});
it.each([false, true])('recovers allowed environment preferences from old envelope %s', envelope => {
  const saved = { mass: .8, windSpeed: 4, windDirection: 90, windGustStrength: 1, gentleWind: true, spawnAltitude: 12 };
  localStorage.setItem(key, JSON.stringify(envelope ? { schemaVersion: 1, overrides: saved } : saved));
  expect(SettingsPersistence.readPhysicsConfig()).toEqual({ ...DEFAULT_DRONE_CONFIG,
    windSpeed: 4, windDirection: 90, windGustStrength: 1, gentleWind: true, spawnAltitude: 12 });
});
it('writes only environment preferences without reading or creating a backup', () => {
  localStorage.setItem(key, '{');
  SettingsPersistence.writePhysicsConfig({ ...DEFAULT_DRONE_CONFIG, mass: .8, spawnAltitude: 9 });
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ gentleWind: true, windSpeed: 1.5,
    windDirection: DEFAULT_DRONE_CONFIG.windDirection, windGustStrength: .35, spawnAltitude: 9 });
  expect(localStorage.getItem(`${key}_legacy`)).toBeNull();
  expect(SettingsPersistence.readPhysicsConfig().mass).toBe(.644);
});
it('owns defaults and never consumes existing backup data', () => {
  localStorage.setItem(`${key}_legacy`, JSON.stringify({ mass: 9 }));
  const first = SettingsPersistence.readPhysicsConfig(); first.inertia.xx = 99;
  expect(SettingsPersistence.readPhysicsConfig()).toEqual(DEFAULT_DRONE_CONFIG);
});
it.each(['{', 'null', '[]', '{"schemaVersion":99,"overrides":{"spawnAltitude":9}}',
  '{"spawnAltitude":-1,"windSpeed":"4"}'])('uses safe defaults on malformed storage %s', raw => {
  localStorage.setItem(key, raw);
  expect(SettingsPersistence.readPhysicsConfig()).toEqual(DEFAULT_DRONE_CONFIG);
});
