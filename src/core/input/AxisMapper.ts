import type { StickInputs } from "../physics/types";

export interface AxisChannelConfig {
  axis: number;
  inverted: boolean;
  deadzone?: number; // 0.00–0.30, defaults to DEFAULT_DEADZONE
  centerOffset?: number; // raw center value, defaults to 0.0
  min?: number; // physical min value, defaults to -1.0
  max?: number; // physical max value, defaults to 1.0
}

export interface AxisMapping {
  throttle: AxisChannelConfig;
  roll: AxisChannelConfig;
  pitch: AxisChannelConfig;
  yaw: AxisChannelConfig;
}

const STORAGE_KEY = "fpvsim_controller_config";
export const DEFAULT_DEADZONE = 0.05;

interface NormalizedChannel {
  axis: number;
  inverted: boolean;
  deadzone: number;
  centerOffset: number;
  min: number;
  max: number;
  spanPlusInv: number;
  spanMinusInv: number;
}

export function normalizeAxisValue(
  raw: number,
  centerOffset = 0,
  min = -1,
  max = 1
): number {
  const c = centerOffset;
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const delta = raw - c;
  if (delta >= 0) {
    const span = Math.max(1e-4, hi - c);
    return Math.min(1, delta / span);
  }
  const span = Math.max(1e-4, c - lo);
  return Math.max(-1, delta / span);
}

function normalizeChannel(ch: AxisChannelConfig): NormalizedChannel {
  const centerOffset = ch.centerOffset ?? 0;
  const rawMin = ch.min ?? -1;
  const rawMax = ch.max ?? 1;
  const min = Math.min(rawMin, rawMax);
  const max = Math.max(rawMin, rawMax);
  const spanPlus = Math.max(1e-4, max - centerOffset);
  const spanMinus = Math.max(1e-4, centerOffset - min);

  return {
    axis: ch.axis,
    inverted: ch.inverted,
    deadzone: ch.deadzone ?? DEFAULT_DEADZONE,
    centerOffset,
    min,
    max,
    spanPlusInv: 1 / spanPlus,
    spanMinusInv: 1 / spanMinus,
  };
}

export class AxisMapper {
  private tCh: NormalizedChannel;
  private rCh: NormalizedChannel;
  private pCh: NormalizedChannel;
  private yCh: NormalizedChannel;
  private _stickOut: StickInputs = { throttle: 0, roll: 0, pitch: 0, yaw: 0 };

  constructor(mapping: AxisMapping) {
    this.tCh = normalizeChannel(mapping.throttle);
    this.rCh = normalizeChannel(mapping.roll);
    this.pCh = normalizeChannel(mapping.pitch);
    this.yCh = normalizeChannel(mapping.yaw);
  }

  /** Map raw gamepad axes to normalized stick inputs (shared mutable buffer) */
  map(rawAxes: ArrayLike<number>): StickInputs {
    const rawThrottle = this.readAxis(rawAxes, this.tCh);
    const rawRoll = this.readAxis(rawAxes, this.rCh);
    const rawPitch = this.readAxis(rawAxes, this.pCh);
    const rawYaw = this.readAxis(rawAxes, this.yCh);

    this._stickOut.throttle = Math.max(0, Math.min(1, (applyDeadband(rawThrottle, this.tCh.deadzone) + 1) / 2));
    this._stickOut.roll = applyDeadband(rawRoll, this.rCh.deadzone);
    this._stickOut.pitch = applyDeadband(rawPitch, this.pCh.deadzone);
    this._stickOut.yaw = applyDeadband(rawYaw, this.yCh.deadzone);
    return this._stickOut;
  }

  private readAxis(axes: ArrayLike<number>, ch: NormalizedChannel): number {
    const raw = axes[ch.axis] ?? ch.centerOffset;
    const delta = raw - ch.centerOffset;
    const norm = delta >= 0
      ? Math.min(1, delta * ch.spanPlusInv)
      : Math.max(-1, delta * ch.spanMinusInv);
    return ch.inverted ? -norm : norm;
  }

  static loadFromStorage(): AxisMapping | null {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (!stored) return null;
      return JSON.parse(stored) as AxisMapping;
    } catch {
      return null;
    }
  }

  static saveToStorage(mapping: AxisMapping): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(mapping));
  }
}

function applyDeadband(value: number, deadzone: number): number {
  if (Math.abs(value) < deadzone) return 0;
  const sign = value > 0 ? 1 : -1;
  return sign * (Math.abs(value) - deadzone) / (1 - deadzone);
}
