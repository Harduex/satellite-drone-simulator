import { describe, expect, it } from 'vitest';
import { DEFAULT_DRONE_CONFIG, DEFAULT_RATES } from '../droneConfig';
import { BlackboxLogger } from '../BlackboxLogger';
import { MotorModel } from '../MotorModel';
import { DronePhysics } from '../DronePhysics';
import { createDefaultDroneState } from '../types';
import { thrustFromRpm, rpmForThrust } from '../ThrustModel';
import { MOTOR_BENCH } from '../../calibration/ParameterProvenance';

const measured = () => ({ ...DEFAULT_DRONE_CONFIG, loadVoltageSag: 0 });

describe('measured static propulsion', () => {
  it('retains the full propulsion tuple in ordinary flight export metadata', () => {
    const logger = new BlackboxLogger();
    const config = measured();
    logger.recordStep(.002, { throttle: .2, roll: 0, pitch: 0, yaw: 0 }, createDefaultDroneState(100),
      { m1: .2, m2: .2, m3: .2, m4: .2 }, [11120, 11120, 11120, 11120], 0);
    const json = JSON.parse(JSON.stringify(logger.exportReport(config, DEFAULT_RATES)));
    expect(json.physicsConfig).toMatchObject(config);
    expect(json.sampleRateHz).toBe(100);
    expect(json.sampleCount).toBe(1);
  });
  it('matches an independent cubic reference and inverse, including zero', () => {
    const config = { ...DEFAULT_DRONE_CONFIG, kT: 0.01, thrustRpmExponent: 3, thrustReferenceRpm: 100 };
    expect(thrustFromRpm(50, config)).toBe(12.5);
    expect(rpmForThrust(12.5, config)).toBeCloseTo(50, 12);
    expect(thrustFromRpm(0, config)).toBe(0);
    expect(rpmForThrust(0, config)).toBe(0);
    expect(thrustFromRpm(100, { ...DEFAULT_DRONE_CONFIG, kT: .01, thrustRpmExponent: 2 })).toBe(100);
  });

  it.each([0, -1, NaN, Infinity])('rejects invalid exponent %s on direct construction', exponent => {
    expect(() => new MotorModel({ ...DEFAULT_DRONE_CONFIG, thrustRpmExponent: exponent, thrustReferenceRpm: 30527 })).toThrow();
  });

  it.each([undefined, 0, -1, NaN, Infinity])('rejects nonquadratic models without valid reference %s', reference => {
    expect(() => new MotorModel({ ...DEFAULT_DRONE_CONFIG, thrustRpmExponent: 2.1, thrustReferenceRpm: reference })).toThrow();
  });

  it('validates a changed live config and observes a restored quadratic model', () => {
    const config = measured(); const motor = new MotorModel(config);
    motor.update([.3, .3, .3, .3], .002);
    config.thrustReferenceRpm = 0;
    expect(() => motor.update([.3, .3, .3, .3], .002)).toThrow();
    config.thrustRpmExponent = 2;
    const thrust = motor.update([.3, .3, .3, .3], .002)[0]!;
    expect(thrust).toBe(config.kT * motor.state.rpm[0]! * motor.state.rpm[0]!);
  });

  it('matches measured static RPM bounds and the analytic command thrust curve at 500Hz', () => {
    let squaredError = 0, maxError = 0;
    for (const point of MOTOR_BENCH) {
      const candidate = new MotorModel(measured());
      const input = Array(4).fill(point.command);
      let newThrust = 0;
      for (let i = 0; i < 1000; i++) {
        newThrust = candidate.update(input, .002)[0]!;
      }
      const error = 100 * (candidate.state.rpm[0]! / point.rpm - 1);
      squaredError += error * error; maxError = Math.max(maxError, Math.abs(error));
      expect(newThrust).toBeCloseTo(18.0788159426 * point.command ** 1.3, 8);
    }
    expect(Math.sqrt(squaredError / MOTOR_BENCH.length)).toBeLessThan(1.36);
    expect(maxError).toBeLessThan(2.53);

  });

  it.each([.01, .1, .4, 1])('preserves linearized static thrust at command %s', command => {
    const motor = new MotorModel({ ...measured(), thrustLinearization: true });
    let thrust = 0;
    for (let i = 0; i < 1000; i++) thrust = motor.update(Array(4).fill(command), .002)[0]!;
    expect(thrust).toBeCloseTo(18.0788159426 * command, 10);
  });
  it('normalizes rotor drag at the nonquadratic hover RPM and refreshes after a mass change', () => {
    const config = { ...measured(), dragCoefficient: 0, rotorDragCoefficient: .2 };
    const physics = new DronePhysics(config);
    for (const mass of [.644, .8]) {
      physics.updateConfig({ mass });
      const state = createDefaultDroneState(100); state.velocity.x = 1;
      const rpm = rpmForThrust(mass * 9.81 / 4, config);
      physics.getMotorModel().state.rpm.fill(rpm);
      const command = Math.pow(rpm / config.maxThrottleRpm, 1 / config.motorResponseExponent!);
      const next = physics.step(state, { m1: command, m2: command, m3: command, m4: command }, .002);
      expect(next.velocity.x).toBeCloseTo(1 - .2 / mass * .002, 12);
    }
  });
});
