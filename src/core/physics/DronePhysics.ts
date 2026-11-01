import type {
  DroneState,
  MotorCommands,
  PhysicsConfig,
  Quaternion,
  Vector3,
} from "./types";
import {
  MOTOR_LAYOUT,
  quatMultiplyInto,
  quatNormalizeInto,
  quatRotateVectorInto,
  v3AddInto,
  v3CrossInto,
  v3ScaleInto,
  v3Set,
} from "./types";
import { MotorModel } from "./MotorModel";
import { rpmForThrust } from './ThrustModel';
import { computeAngularDragInto, computeTranslationalDragInto } from "./DragModel";

const GRAVITY = 9.81; // m/s²

// ── Scratch objects for step() ─────────────────────────
// Reused every step to avoid GC pressure. Safe because step()
// is synchronous and single-threaded.
const _thrustBody: Vector3 = { x: 0, y: 0, z: 0 };
const _thrustWorld: Vector3 = { x: 0, y: 0, z: 0 };
const _gravity: Vector3 = { x: 0, y: 0, z: 0 };
const _drag: Vector3 = { x: 0, y: 0, z: 0 };
const _netForce: Vector3 = { x: 0, y: 0, z: 0 };
const _temp1: Vector3 = { x: 0, y: 0, z: 0 };
const _motorTorque: Vector3 = { x: 0, y: 0, z: 0 };
const _angDrag: Vector3 = { x: 0, y: 0, z: 0 };
const _Iomega: Vector3 = { x: 0, y: 0, z: 0 };
const _gyro: Vector3 = { x: 0, y: 0, z: 0 };
const _netTorque: Vector3 = { x: 0, y: 0, z: 0 };
const _angAccel: Vector3 = { x: 0, y: 0, z: 0 };
const _linAccel: Vector3 = { x: 0, y: 0, z: 0 };
const _newVel: Vector3 = { x: 0, y: 0, z: 0 };
const _newPos: Vector3 = { x: 0, y: 0, z: 0 };
const _newAngVel: Vector3 = { x: 0, y: 0, z: 0 };
const _omegaQuat: Quaternion = { w: 0, x: 0, y: 0, z: 0 };
const _qDot: Quaternion = { w: 0, x: 0, y: 0, z: 0 };
const _preNormQuat: Quaternion = { w: 0, x: 0, y: 0, z: 0 };
const _newQuat: Quaternion = { w: 0, x: 0, y: 0, z: 0 };
const _aeroConjQuat: Quaternion = { w: 1, x: 0, y: 0, z: 0 };
const _bodyAirVel: Vector3 = { x: 0, y: 0, z: 0 };

/**
 * Quadrotor physics engine.
 * Computes forces and torques from motor thrusts, integrates state using Euler method.
 * Coordinate convention: ENU (East-North-Up), Z is up.
 *
 * Motor layout (X config, PRD §6.2):
 *   M1(CCW) --- M2(CW)      front
 *      \       /
 *       \     /
 *   M4(CW) --- M3(CCW)      back
 *
 * Motor positions relative to CoM:
 *   M1: (-d, +d, 0)  front-left
 *   M2: (+d, +d, 0)  front-right
 *   M3: (+d, -d, 0)  back-right
 *   M4: (-d, -d, 0)  back-left
 * where d = armLength * cos(45°)
 */
export class DronePhysics {
  private config: PhysicsConfig;
  private motorModel: MotorModel;
  private motorArmOffset: number; // armLength * cos(45°)
  private throttleBuffer: number[] = [0, 0, 0, 0];
  private inflowThrustBuffer: number[] = [0, 0, 0, 0];
  private readonly airVelocity: Vector3 = { x: 0, y: 0, z: 0 };
  private propwashPhase = 0;
  private lastPropwashIntensity = 0;
  private hoverRpm = 0;
  private hoverMass = NaN;
  private hoverKt = NaN;
  private hoverExponent: number | undefined;
  private hoverReference: number | undefined;

  constructor(config: PhysicsConfig) {
    this.config = config;
    this.motorModel = new MotorModel(config);
    this.motorArmOffset = config.armLength * Math.cos(Math.PI / 4);
  }

  /**
   * Advance physics by dt seconds.
   * Uses Euler integration (upgrade to RK4 later if needed).
   * All intermediate math uses pre-allocated scratch objects — the only
   * allocation is the returned DroneState.
   * @param groundHeight Dynamic ground floor in ENU Z coords (from terrain sampler)
   * @param wind Air velocity in world ENU m/s; omitted means calm air
   */
  step(state: DroneState, motors: MotorCommands, dt: number, groundHeight: number = 0, wind?: Vector3): DroneState {
    return this.stepInto(state, motors, dt, groundHeight, {
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      quaternion: { w: 1, x: 0, y: 0, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 0 },
    }, wind);
  }

  stepInto(state: DroneState, motors: MotorCommands, dt: number, groundHeight: number, out: DroneState, wind?: Vector3, resolveGround = true): DroneState {
    v3Set(this.airVelocity,
      state.velocity.x - (wind?.x ?? 0),
      state.velocity.y - (wind?.y ?? 0),
      state.velocity.z - (wind?.z ?? 0));
    this.throttleBuffer[0] = motors.m1;
    this.throttleBuffer[1] = motors.m2;
    this.throttleBuffer[2] = motors.m3;
    this.throttleBuffer[3] = motors.m4;
    const thrusts = this.applyAeroThrustEffects(
      this.motorModel.update(this.throttleBuffer, dt),
      state.quaternion,
      state.angularVelocity,
      state.position.z - groundHeight,
      dt,
    );
    const reactionTorques = this.motorModel.getReactionTorques();

    // ── Compute net force in body frame ───────────────────
    const t1 = thrusts[0]!;
    const t2 = thrusts[1]!;
    const t3 = thrusts[2]!;
    const t4 = thrusts[3]!;

    // Total thrust along body Z axis (up)
    const totalThrust = t1 + t2 + t3 + t4;
    v3Set(_thrustBody, 0, 0, totalThrust);

    // Rotate thrust to world frame
    quatRotateVectorInto(state.quaternion, _thrustBody, _thrustWorld);

    // Gravity (world frame, Z is up in ENU)
    v3Set(_gravity, 0, 0, -this.config.mass * GRAVITY);

    // Translational drag (direction-dependent, body-frame aware)
    const rpms = this.motorModel.state.rpm;
    if (this.hoverMass !== this.config.mass || this.hoverKt !== this.config.kT ||
        this.hoverExponent !== this.config.thrustRpmExponent || this.hoverReference !== this.config.thrustReferenceRpm) {
      this.hoverRpm = rpmForThrust(this.config.mass * GRAVITY / 4, this.config);
      this.hoverMass = this.config.mass; this.hoverKt = this.config.kT;
      this.hoverExponent = this.config.thrustRpmExponent; this.hoverReference = this.config.thrustReferenceRpm;
    }
    const coefficient = this.config.rotorDragCoefficient ?? 0;
    const rotorDrag = Number.isFinite(coefficient) && coefficient > 0
      ? coefficient * (rpms[0]! + rpms[1]! + rpms[2]! + rpms[3]!) / (4 * this.hoverRpm) : 0;
    computeTranslationalDragInto(this.airVelocity, state.quaternion, this.config, _drag, rotorDrag);

    // Net force = thrust + gravity + drag
    v3AddInto(_thrustWorld, _gravity, _temp1);
    v3AddInto(_temp1, _drag, _netForce);

    // ── Compute net torque in body frame (via MOTOR_LAYOUT) ──
    const d = this.motorArmOffset;
    let rollTorque = 0;
    let pitchTorque = 0;
    let yawTorque = 0;
    let netRotorRpm = 0;

    for (let i = 0; i < 4; i++) {
      const motor = MOTOR_LAYOUT[i]!;
      const thrust = thrusts[i]!;
      const reaction = reactionTorques[i]!;

      // r × F = (y*T, -x*T, 0): left-side lift rolls the right side down.
      rollTorque -= thrust * motor.posX * d;
      // Pitch torque: thrust * posY * d (front motors → positive pitch around X)
      pitchTorque += thrust * motor.posY * d;
      // The airframe reaction opposes the propeller's spin.
      yawTorque -= reaction * motor.spin;
      netRotorRpm += rpms[i]! * motor.spin;
    }

    // Propwash turbulent torque shimmer when descending through own wake
    const turbAmp = this.config.propwashTurbulence ?? 0;
    if (this.lastPropwashIntensity > 0 && Number.isFinite(turbAmp) && turbAmp > 0) {
      const weight = this.config.mass * GRAVITY;
      const thrustScale = weight > 0 ? Math.min(2, totalThrust / weight) : 0;
      const amp = turbAmp * this.lastPropwashIntensity * thrustScale;
      pitchTorque += amp * (Math.sin(this.propwashPhase) + 0.5 * Math.sin(this.propwashPhase * 2.3 + 1.1));
      rollTorque += amp * (Math.cos(this.propwashPhase * 1.37 + 0.7) + 0.5 * Math.cos(this.propwashPhase * 2.9 - 0.4));
    }

    // Body frame: X=right(pitch axis), Y=forward(roll axis), Z=up(yaw axis)
    v3Set(_motorTorque, pitchTorque, rollTorque, yawTorque);

    // Angular drag
    computeAngularDragInto(state.angularVelocity, _angDrag);

    // Gyroscopic effect: omega × (I * omega + L_rotors)
    const { xx, yy, zz } = this.config.inertia;
    const omega = state.angularVelocity;
    const rotorInertia = Number.isFinite(this.config.rotorInertia) && this.config.rotorInertia! > 0
      ? this.config.rotorInertia! : 0;
    const rotorLz = rotorInertia * netRotorRpm * (Math.PI / 30);
    v3Set(_Iomega, xx * omega.x, yy * omega.y, zz * omega.z + rotorLz);
    v3CrossInto(omega, _Iomega, _gyro);

    // Net torque = motor torques + angular drag - gyroscopic
    v3AddInto(_motorTorque, _angDrag, _temp1);
    v3ScaleInto(_gyro, -1, _gyro);
    v3AddInto(_temp1, _gyro, _netTorque);

    // ── Angular acceleration ──────────────────────────────
    // alpha = I_inv * netTorque (diagonal inertia tensor)
    v3Set(_angAccel, _netTorque.x / xx, _netTorque.y / yy, _netTorque.z / zz);

    // ── Linear acceleration ───────────────────────────────
    v3ScaleInto(_netForce, 1 / this.config.mass, _linAccel);

    // ── Euler integration ─────────────────────────────────
    // Velocity
    v3ScaleInto(_linAccel, dt, _temp1);
    v3AddInto(state.velocity, _temp1, _newVel);

    // Position
    v3ScaleInto(state.velocity, dt, _temp1);
    v3AddInto(state.position, _temp1, _newPos);

    // Angular velocity (body frame)
    v3ScaleInto(_angAccel, dt, _temp1);
    v3AddInto(state.angularVelocity, _temp1, _newAngVel);

    // Quaternion kinematics: q_dot = 0.5 * q * [0, omega_body]
    // q rotates body→world, so omega_body is applied on the right.
    _omegaQuat.w = 0;
    _omegaQuat.x = state.angularVelocity.x;
    _omegaQuat.y = state.angularVelocity.y;
    _omegaQuat.z = state.angularVelocity.z;
    quatMultiplyInto(state.quaternion, _omegaQuat, _qDot);

    _preNormQuat.w = state.quaternion.w + 0.5 * _qDot.w * dt;
    _preNormQuat.x = state.quaternion.x + 0.5 * _qDot.x * dt;
    _preNormQuat.y = state.quaternion.y + 0.5 * _qDot.y * dt;
    _preNormQuat.z = state.quaternion.z + 0.5 * _qDot.z * dt;
    quatNormalizeInto(_preNormQuat, _newQuat);

    // ── Hard altitude floor at dynamic ground height (terrain + buildings) ──
    let fpX = _newPos.x, fpY = _newPos.y, fpZ = _newPos.z;
    let fvX = _newVel.x, fvY = _newVel.y, fvZ = _newVel.z;
    let favX = _newAngVel.x, favY = _newAngVel.y, favZ = _newAngVel.z;

    // Pre-integration check: if on ground with downward velocity, kill immediately
    if (resolveGround && ((state.position.z <= groundHeight && _newVel.z < 0) || _newPos.z < groundHeight)) {
      fpZ = groundHeight;
      fvX = 0; fvY = 0; fvZ = 0;
      favX = 0; favY = 0; favZ = 0;
    }

    // Write final values into pre-allocated output — zero allocation
    out.position.x = fpX; out.position.y = fpY; out.position.z = fpZ;
    out.velocity.x = fvX; out.velocity.y = fvY; out.velocity.z = fvZ;
    out.quaternion.w = _newQuat.w; out.quaternion.x = _newQuat.x;
    out.quaternion.y = _newQuat.y; out.quaternion.z = _newQuat.z;
    out.angularVelocity.x = favX; out.angularVelocity.y = favY; out.angularVelocity.z = favZ;
    return out;
  }

  /**
   * Adjusts static bench thrust for four aerodynamic effects:
   * 1. Per-motor axial + rotational inflow: T = T_static * (1 - v_local_axial / v_pitch).
   * 2. Front-to-rear tandem rotor wake interference during edgewise translation.
   * 3. Descent propwash / vortex ring wake (plus high-descent dive pull-out wake).
   * 4. Ground effect cushion within ~2 rotor diameters of the surface beneath the drone.
   */
  private applyAeroThrustEffects(
    thrusts: number[],
    q: Quaternion,
    omega: Vector3,
    clearance: number,
    dt: number,
  ): number[] {
    const pitch = this.config.propellerPitch;
    const hasInflow = pitch !== undefined && Number.isFinite(pitch) && pitch > 0;

    // Transform air velocity into body frame (zero-alloc)
    _aeroConjQuat.w = q.w;
    _aeroConjQuat.x = -q.x;
    _aeroConjQuat.y = -q.y;
    _aeroConjQuat.z = -q.z;
    quatRotateVectorInto(_aeroConjQuat, this.airVelocity, _bodyAirVel);

    const axial = _bodyAirVel.z;
    const latSq = _bodyAirVel.x * _bodyAirVel.x + _bodyAirVel.y * _bodyAirVel.y;
    const upZ = 1 - 2 * (q.x * q.x + q.y * q.y);

    const propwashLoss = Number.isFinite(this.config.propwashThrustLoss) && this.config.propwashThrustLoss! > 0
      ? Math.min(0.5, this.config.propwashThrustLoss!) : 0;

    let vortexRingIntensity = 0;
    let wakeTurbulenceIntensity = 0;
    if (hasInflow && propwashLoss > 0 && axial < -0.5 && axial > -28.0) {
      if (axial > -7.0 && latSq < 25) {
        const latFactor = Math.max(0, 1 - latSq / 25);
        const vortexRingBell = Math.exp(-((axial + 2.5) * (axial + 2.5)) / 3.2);
        vortexRingIntensity = vortexRingBell * latFactor;
      }
      // During steep descents / dive pull-outs (axial < -4 m/s), tilted recovery projects
      // vertical sink onto body Y; allow lateral speed up to ~22 m/s proportional to sink rate.
      const diveMaxLatSq = 25 + Math.max(0, -axial - 4.0) * 35;
      if (latSq < diveMaxLatSq) {
        const diveLatFactor = Math.max(0, 1 - latSq / diveMaxLatSq);
        const diveCatchTail = 0.55 * Math.exp(-((axial + 11.0) * (axial + 11.0)) / 110.0);
        wakeTurbulenceIntensity = Math.min(1, vortexRingIntensity + diveCatchTail * diveLatFactor);
      } else {
        wakeTurbulenceIntensity = vortexRingIntensity;
      }
      if (wakeTurbulenceIntensity > 0) {
        this.propwashPhase += dt * 55;
      }
    }
    this.lastPropwashIntensity = wakeTurbulenceIntensity;
    const wakeScale = 1 - propwashLoss * vortexRingIntensity;

    // Ground effect cushion when upright near the ground
    const geStrength = Number.isFinite(this.config.groundEffectStrength) && this.config.groundEffectStrength! > 0
      ? Math.min(0.5, this.config.groundEffectStrength!) : 0;
    const rotorDiam = Number.isFinite(this.config.rotorDiameter) && this.config.rotorDiameter! > 0
      ? this.config.rotorDiameter! : 0.13;
    let groundScale = 1;
    if (geStrength > 0 && upZ > 0.2 && clearance >= 0 && clearance < rotorDiam * 2.5) {
      const normH = Math.max(0.25, clearance / rotorDiam);
      const ratio = 1 / (4 * normH);
      groundScale = 1 + Math.min(geStrength, ratio * ratio) * upZ;
    }

    if (!hasInflow && wakeScale === 1 && groundScale === 1) return thrusts;

    // Front-to-rear tandem rotor wake interference when translating along longitudinal Y axis
    const fwdSpeed = Math.abs(_bodyAirVel.y);
    let tandemWakeBase = 0;
    if (hasInflow && fwdSpeed > 1.5 && Math.abs(axial) < 8.0) {
      const fwdRamp = Math.min(1, (fwdSpeed - 1.5) / 5.0) * Math.exp(-fwdSpeed / 35.0);
      const axialOverlap = Math.exp(-((axial - 0.5) * (axial - 0.5)) / 8.0);
      tandemWakeBase = 0.055 * fwdRamp * axialOverlap;
    }

    const d = this.motorArmOffset;
    const baseAxial = Math.max(0, axial);
    const rpms = this.motorModel.state.rpm;
    for (let i = 0; i < 4; i++) {
      let factor = wakeScale * groundScale;
      if (hasInflow) {
        const motor = MOTOR_LAYOUT[i]!;
        const pitchSpeed = pitch! * rpms[i]! / 60;
        // Per-motor local axial velocity includes rotational velocity (omega × r)_z
        const rotAxial = d * (omega.x * motor.posY - omega.y * motor.posX);
        const localAxial = baseAxial + rotAxial;
        const inflowFactor = pitchSpeed > 0
          ? Math.min(1.15, Math.max(0, 1 - localAxial / pitchSpeed))
          : 0;
        factor *= inflowFactor;

        if (tandemWakeBase > 0 && motor.posY * _bodyAirVel.y < 0) {
          factor *= 1 - tandemWakeBase;
        }
      }
      this.inflowThrustBuffer[i] = thrusts[i]! * factor;
    }
    return this.inflowThrustBuffer;
  }

  getMotorModel(): MotorModel {
    return this.motorModel;
  }

  updateConfig(partial: Partial<PhysicsConfig>): void {
    Object.assign(this.config, partial);
    this.motorArmOffset = this.config.armLength * Math.cos(Math.PI / 4);
  }

  reset(): void {
    this.motorModel.reset();
    this.propwashPhase = 0;
    this.lastPropwashIntensity = 0;
  }
}
