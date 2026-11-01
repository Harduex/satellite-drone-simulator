import type { PhysicsConfig } from '../core/physics/types';
import { DEFAULT_DRONE_CONFIG } from '../core/physics/droneConfig';
import { resolveWindConfig } from '../core/physics/WindConfig';

export type EnvironmentPreferences = Pick<PhysicsConfig,
  'gentleWind' | 'windSpeed' | 'windDirection' | 'windGustStrength' | 'spawnAltitude'>;

export function environmentPreferences(value: unknown): EnvironmentPreferences {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
  const wind = resolveWindConfig(source);
  const direction = source.windDirection;
  return {
    gentleWind: typeof source.gentleWind === 'boolean' ? source.gentleWind : DEFAULT_DRONE_CONFIG.gentleWind,
    ...wind,
    windDirection: typeof direction === 'number' && direction >= 0 && direction < 360 ? direction
      : direction === undefined ? DEFAULT_DRONE_CONFIG.windDirection : wind.windDirection,
    spawnAltitude: typeof source.spawnAltitude === 'number' && Number.isFinite(source.spawnAltitude)
      && source.spawnAltitude >= 2 && source.spawnAltitude <= 50 ? source.spawnAltitude : DEFAULT_DRONE_CONFIG.spawnAltitude,
  };
}

export function currentAircraft(preferences?: unknown): PhysicsConfig {
  return { ...DEFAULT_DRONE_CONFIG, inertia: { ...DEFAULT_DRONE_CONFIG.inertia },
    ...environmentPreferences(preferences ?? DEFAULT_DRONE_CONFIG) };
}
