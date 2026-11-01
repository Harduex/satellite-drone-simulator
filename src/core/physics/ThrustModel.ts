import type { PhysicsConfig } from './types';

export function validateThrustModel(config: PhysicsConfig): void {
  const exponent = config.thrustRpmExponent === undefined ? 2 : config.thrustRpmExponent;
  if (!Number.isFinite(exponent) || exponent <= 0) throw new Error('Thrust RPM exponent must be finite and positive');
  if (exponent !== 2 && (!Number.isFinite(config.thrustReferenceRpm) || config.thrustReferenceRpm! <= 0)) {
    throw new Error('Nonquadratic thrust requires a finite positive reference RPM');
  }
}

/** Configuration is validated at model construction/configuration boundaries. */
export function thrustFromRpm(rpm: number, config: PhysicsConfig): number {
  const exponent = config.thrustRpmExponent ?? 2;
  if (exponent === 2) return config.kT * rpm * rpm;
  const reference = config.thrustReferenceRpm!;
  return config.kT * reference * reference * Math.pow(rpm / reference, exponent);
}

export function rpmForThrust(thrust: number, config: PhysicsConfig): number {
  const exponent = config.thrustRpmExponent ?? 2;
  if (exponent === 2) return Math.sqrt(thrust / config.kT);
  const reference = config.thrustReferenceRpm!;
  return reference * Math.pow(thrust / (config.kT * reference * reference), 1 / exponent);
}
