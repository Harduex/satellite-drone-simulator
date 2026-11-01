import type { PhysicsConfig } from "./types";
import { thrustFromRpm, validateThrustModel } from './ThrustModel';

export interface MotorState {
  rpm: number[]; // 4 motors current RPM
}

export class MotorModel {
  private config: PhysicsConfig;
  state: MotorState;
  // Pre-allocated buffers — returned by update()/getReactionTorques().
  // Callers must consume values before the next call (same physics step).
  private thrustBuffer: number[] = [0, 0, 0, 0];
  private reactionTorqueBuffer: number[] = [0, 0, 0, 0];
  // Cached Math.exp alpha values — only two possible results per config
  private cachedAlphaSpinUp = 0;
  private cachedAlphaSpinDown = 0;
  private cachedAlphaSag = 0;
  private cachedDt = 0;
  private cachedTimeConstant = 0;
  private cachedSpinDownFactor = 0;
  private cachedSagTimeConstant = 0;
  private filteredLoad = 0;
  private cachedThrustExponent: number | undefined;
  private cachedThrustReference: number | undefined;
  private inverseThrustExponent = 0.5;

  constructor(config: PhysicsConfig) {
    this.config = config;
    this.refreshThrustModel();
    this.state = { rpm: [0, 0, 0, 0] };
  }

  /**
   * Update motor RPMs from throttle commands [0,1] with asymmetric spin-up/down lag
   * and instantaneous internal-resistance voltage sag under multi-motor load.
   * Spin-up uses base motorTimeConstant, spin-down uses motorTimeConstant * motorSpinDownFactor.
   * Returns thrust (N) for each of the 4 motors (reused buffer).
   */
  update(throttleCommands: number[], dt: number): number[] {
    const { maxThrottleRpm, motorTimeConstant, motorSpinDownFactor } = this.config;
    if (this.config.thrustRpmExponent !== this.cachedThrustExponent || this.config.thrustReferenceRpm !== this.cachedThrustReference) {
      this.refreshThrustModel();
    }
    const responseExponent = Number.isFinite(this.config.motorResponseExponent) && this.config.motorResponseExponent! > 0
      ? this.config.motorResponseExponent! : 1;
    const sagAmount = Number.isFinite(this.config.loadVoltageSag) && this.config.loadVoltageSag! > 0
      ? Math.min(0.5, this.config.loadVoltageSag!) : 0;
    const sagTau = Number.isFinite(this.config.loadSagTimeConstant) && this.config.loadSagTimeConstant! > 0
      ? this.config.loadSagTimeConstant! : 0.18;

    if (dt !== this.cachedDt || motorTimeConstant !== this.cachedTimeConstant ||
      motorSpinDownFactor !== this.cachedSpinDownFactor || sagTau !== this.cachedSagTimeConstant) {
      this.cachedDt = dt;
      this.cachedTimeConstant = motorTimeConstant;
      this.cachedSpinDownFactor = motorSpinDownFactor;
      this.cachedSagTimeConstant = sagTau;
      this.cachedAlphaSpinUp = 1 - Math.exp(-dt / motorTimeConstant);
      this.cachedAlphaSpinDown = 1 - Math.exp(-dt / (motorTimeConstant * motorSpinDownFactor));
      this.cachedAlphaSag = 1 - Math.exp(-dt / sagTau);
    }

    const voltageScale = 1 - sagAmount * this.filteredLoad;
    const effectiveMaxRpm = maxThrottleRpm * voltageScale;
    let powerLoadSum = 0;

    for (let i = 0; i < 4; i++) {
      const cmd = Math.max(0, Math.min(1, throttleCommands[i] ?? 0));

      // Invert the active force law so linearized command requests linear thrust.
      const linearizedCmd = this.config.thrustLinearization !== false
        ? this.inverseThrustExponent === 0.5 ? Math.sqrt(cmd) : Math.pow(cmd, this.inverseThrustExponent)
        : Math.pow(cmd, responseExponent);
      const targetRpm = linearizedCmd * effectiveMaxRpm;
      const currentRpm = this.state.rpm[i] ?? 0;

      const isSpinningDown = targetRpm < currentRpm;
      const alpha = isSpinningDown ? this.cachedAlphaSpinDown : this.cachedAlphaSpinUp;

      const newRpm = currentRpm + alpha * (targetRpm - currentRpm);
      this.state.rpm[i] = newRpm;

      if (maxThrottleRpm > 0) {
        const normRpm = newRpm / maxThrottleRpm;
        powerLoadSum += normRpm * normRpm * normRpm;
      }

      this.thrustBuffer[i] = thrustFromRpm(newRpm, this.config);
    }

    this.filteredLoad += this.cachedAlphaSag * (Math.min(1, powerLoadSum / 4) - this.filteredLoad);

    return this.thrustBuffer;
  }

  /** Get reaction torque per motor for yaw computation (reused buffer) */
  getReactionTorques(): number[] {
    const { kQ } = this.config;
    for (let i = 0; i < 4; i++) {
      const rpm = this.state.rpm[i]!;
      this.reactionTorqueBuffer[i] = kQ * rpm * rpm;
    }
    return this.reactionTorqueBuffer;
  }

  private refreshThrustModel(): void {
    validateThrustModel(this.config);
    this.cachedThrustExponent = this.config.thrustRpmExponent;
    this.cachedThrustReference = this.config.thrustReferenceRpm;
    this.inverseThrustExponent = 1 / (this.config.thrustRpmExponent ?? 2);
  }

  reset(): void {
    this.state.rpm = [0, 0, 0, 0];
    this.filteredLoad = 0;
  }
}
