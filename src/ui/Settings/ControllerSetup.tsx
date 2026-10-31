import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useStore } from '../../store';
import { RADIO_PRESETS, matchPreset } from '../../core/input/RadioPresets';
import type { AxisMapping, AxisChannelConfig } from '../../core/input/AxisMapper';
import { DEFAULT_DEADZONE, AxisMapper, normalizeAxisValue } from '../../core/input/AxisMapper';
import { colors } from '../theme';
import { Slider, SettingsPanelHeader } from './shared';
import css from './ControllerSetup.module.css';
import { DualStickCrosshair } from '../StickDisplay';
import type { StickTarget } from '../StickDisplay';
import { RatesSettings } from './RatesSettings';

/**
 * Guided Stick Calibration hold timeout in seconds.
 * Adjust this top-level constant to change how long each stick direction or center must be held.
 */
export const GUIDED_HOLD_DURATION_SECONDS = 2.0;
export const GUIDED_HOLD_DURATION_MS = GUIDED_HOLD_DURATION_SECONDS * 1000;

// Aliases for convenience / backwards compatibility
export const HOLD_DURATION_SECONDS = GUIDED_HOLD_DURATION_SECONDS;
export const HOLD_DURATION_MS = GUIDED_HOLD_DURATION_MS;

interface Props {
  onClose: () => void;
}

type WizardStep = 'detect' | 'calibrate' | 'verify' | 'deadzones';
type Channel = 'throttle' | 'yaw' | 'pitch' | 'roll';

const STAGE_LABELS = ['Detect', 'Calibrate', 'Verify', 'Config'];

function getStageNumber(step: WizardStep): number {
  switch (step) {
    case 'detect': return 1;
    case 'calibrate': return 2;
    case 'verify': return 3;
    case 'deadzones': return 4;
  }
}

export type GuidedStepId =
  | 'center'
  | 'throttle-up'
  | 'throttle-down'
  | 'yaw-left'
  | 'yaw-right'
  | 'pitch-up'
  | 'pitch-down'
  | 'roll-left'
  | 'roll-right';

export interface GuidedStepConfig {
  id: GuidedStepId;
  label: string;
  title: string;
  instruction: string;
  targetStick: 'left' | 'right' | 'both';
  leftTarget: { x: number; y: number } | null;
  rightTarget: { x: number; y: number } | null;
  channel?: Channel;
  direction?: 'up' | 'down' | 'left' | 'right';
}

export const GUIDED_STEPS: GuidedStepConfig[] = [
  {
    id: 'center',
    label: 'CTR',
    title: 'Center Position',
    instruction: 'Move sticks, then release to center (hands off)',
    targetStick: 'both',
    leftTarget: { x: 0, y: 0.5 },
    rightTarget: { x: 0, y: 0 },
  },
  {
    id: 'throttle-up',
    label: 'THR ▲',
    title: 'Throttle Full Up',
    instruction: 'Move Left Stick fully UP and hold at stop',
    targetStick: 'left',
    leftTarget: { x: 0, y: 1.0 },
    rightTarget: null,
    channel: 'throttle',
    direction: 'up',
  },
  {
    id: 'throttle-down',
    label: 'THR ▼',
    title: 'Throttle Zero',
    instruction: 'Move Left Stick fully DOWN and hold at stop',
    targetStick: 'left',
    leftTarget: { x: 0, y: 0.0 },
    rightTarget: null,
    channel: 'throttle',
    direction: 'down',
  },
  {
    id: 'yaw-left',
    label: 'YAW ◀',
    title: 'Yaw Full Left',
    instruction: 'Move Left Stick fully LEFT and hold at stop',
    targetStick: 'left',
    leftTarget: { x: -1.0, y: 0.5 },
    rightTarget: null,
    channel: 'yaw',
    direction: 'left',
  },
  {
    id: 'yaw-right',
    label: 'YAW ▶',
    title: 'Yaw Full Right',
    instruction: 'Move Left Stick fully RIGHT and hold at stop',
    targetStick: 'left',
    leftTarget: { x: 1.0, y: 0.5 },
    rightTarget: null,
    channel: 'yaw',
    direction: 'right',
  },
  {
    id: 'pitch-up',
    label: 'PIT ▲',
    title: 'Pitch Full Forward',
    instruction: 'Move Right Stick fully FORWARD and hold at stop',
    targetStick: 'right',
    leftTarget: null,
    rightTarget: { x: 0, y: 1.0 },
    channel: 'pitch',
    direction: 'up',
  },
  {
    id: 'pitch-down',
    label: 'PIT ▼',
    title: 'Pitch Full Back',
    instruction: 'Move Right Stick fully BACK and hold at stop',
    targetStick: 'right',
    leftTarget: null,
    rightTarget: { x: 0, y: -1.0 },
    channel: 'pitch',
    direction: 'down',
  },
  {
    id: 'roll-left',
    label: 'ROL ◀',
    title: 'Roll Full Left',
    instruction: 'Move Right Stick fully LEFT and hold at stop',
    targetStick: 'right',
    leftTarget: null,
    rightTarget: { x: -1.0, y: 0 },
    channel: 'roll',
    direction: 'left',
  },
  {
    id: 'roll-right',
    label: 'ROL ▶',
    title: 'Roll Full Right',
    instruction: 'Move Right Stick fully RIGHT and hold at stop',
    targetStick: 'right',
    leftTarget: null,
    rightTarget: { x: 1.0, y: 0 },
    channel: 'roll',
    direction: 'right',
  },
];

/** Map axes for visual display using calibrated endpoints */
function mapForDisplay(mapping: AxisMapping, rawAxes: number[]) {
  const readChannel = (ch: AxisChannelConfig) => {
    const raw = rawAxes[ch.axis] ?? ch.centerOffset ?? 0;
    const norm = normalizeAxisValue(raw, ch.centerOffset ?? 0, ch.min ?? -1, ch.max ?? 1);
    return ch.inverted ? -norm : norm;
  };
  const throttleNorm = readChannel(mapping.throttle);
  return {
    throttle: Math.max(0, Math.min(1, (throttleNorm + 1) / 2)),
    yaw: readChannel(mapping.yaw),
    pitch: readChannel(mapping.pitch),
    roll: readChannel(mapping.roll),
  };
}

export function ControllerSetup({ onClose }: Props) {
  const [step, setStep] = useState<WizardStep>('detect');
  const [gamepad, setGamepad] = useState<Gamepad | null>(null);
  const [liveAxes, setLiveAxes] = useState<number[]>([]);
  const [centerOffsets, setCenterOffsets] = useState<number[]>([]);
  const [selectedPreset, setSelectedPreset] = useState<string>('Generic');
  const [guidedIndex, setGuidedIndex] = useState(0);
  const [targetReached, setTargetReached] = useState(false);
  const [holdProgress, setHoldProgress] = useState(0);
  const [holdRemaining, setHoldRemaining] = useState(HOLD_DURATION_SECONDS);
  const [hasInitialMotion, setHasInitialMotion] = useState(false);

  // Load saved mapping from localStorage on mount
  const [mapping, setMapping] = useState<Partial<AxisMapping>>(() => {
    const saved = AxisMapper.loadFromStorage();
    return saved ?? {};
  });

  // Track calibration endpoint drafts during guided steps
  const endpointsRef = useRef<Record<Channel, {
    rawPos: number;
    rawNeg: number;
    axis: number;
    inverted: boolean;
    axisLocked: boolean;
  }>>({
    throttle: { rawPos: 1, rawNeg: -1, axis: 1, inverted: true, axisLocked: false },
    yaw: { rawPos: 1, rawNeg: -1, axis: 0, inverted: false, axisLocked: false },
    pitch: { rawPos: 1, rawNeg: -1, axis: 2, inverted: true, axisLocked: false },
    roll: { rawPos: 1, rawNeg: -1, axis: 3, inverted: true, axisLocked: false },
  });

  const pollRef = useRef<number | null>(null);
  const holdStartTimeRef = useRef<number | null>(null);
  const stillFramesRef = useRef(0);
  const debounceFramesRef = useRef(0);
  const hasInitialMotionRef = useRef(false);
  const lastAxesRef = useRef<number[]>([]);

  // ── Gamepad polling at rAF rate ──
  useEffect(() => {
    const poll = () => {
      const gamepads = navigator.getGamepads();
      for (const gp of gamepads) {
        if (gp && gp.axes.length >= 4) {
          setGamepad(gp);
          setLiveAxes(Array.from(gp.axes));
          break;
        }
      }
      pollRef.current = requestAnimationFrame(poll);
    };
    poll();
    return () => {
      if (pollRef.current !== null) cancelAnimationFrame(pollRef.current);
    };
  }, []);

  // ── Auto-select matching preset when gamepad first connects ──
  useEffect(() => {
    if (gamepad && step === 'detect') {
      const preset = matchPreset(gamepad.id);
      if (preset) setSelectedPreset(preset);
    }
  }, [gamepad, step]);

  // Construct active mapping for display/verification
  const activeMapping = useMemo<AxisMapping>(() => {
    const preset = RADIO_PRESETS[selectedPreset] ?? RADIO_PRESETS['Generic']!;
    const resolveChannel = (ch: Channel): AxisChannelConfig => {
      const cur = mapping[ch];
      const def = preset[ch];
      const axis = cur?.axis ?? def.axis;
      return {
        axis,
        inverted: cur?.inverted ?? def.inverted,
        deadzone: cur?.deadzone ?? DEFAULT_DEADZONE,
        centerOffset: cur?.centerOffset ?? centerOffsets[axis] ?? 0,
        min: cur?.min ?? -1,
        max: cur?.max ?? 1,
      };
    };
    return {
      throttle: resolveChannel('throttle'),
      yaw: resolveChannel('yaw'),
      pitch: resolveChannel('pitch'),
      roll: resolveChannel('roll'),
    };
  }, [mapping, selectedPreset, centerOffsets]);

  // Visual stick positions (dynamic during calibration so dot always tracks physical stick)
  const mappedInputs = useMemo(() => {
    if (liveAxes.length < 4) return null;
    if (step === 'calibrate') {
      const getNorm = (ch: Channel): number => {
        const draft = endpointsRef.current[ch];
        const axis = draft.axis;
        const raw = liveAxes[axis] ?? 0;
        const center = centerOffsets[axis] ?? 0;
        const displacement = raw - center;
        const effective = draft.inverted ? -displacement : displacement;
        return Math.max(-1, Math.min(1, effective / 0.75));
      };
      const thrRaw = getNorm('throttle');
      return {
        throttle: Math.max(0, Math.min(1, (thrRaw + 1) / 2)),
        yaw: getNorm('yaw'),
        pitch: getNorm('pitch'),
        roll: getNorm('roll'),
      };
    }
    return mapForDisplay(activeMapping, liveAxes);
  }, [step, activeMapping, liveAxes, centerOffsets]);

  // Advance guided calibration step
  const advanceGuidedStep = useCallback(() => {
    const curConfig = GUIDED_STEPS[guidedIndex];
    if (!curConfig) return;

    if (curConfig.id === 'center') {
      setCenterOffsets(Array.from(liveAxes));
    } else if (curConfig.channel) {
      const ch = curConfig.channel;
      const chDraft = endpointsRef.current[ch];
      chDraft.axisLocked = true; // Lock axis after first motion confirms it

      if (curConfig.direction === 'down' || curConfig.direction === 'right') {
        const min = Math.min(chDraft.rawPos, chDraft.rawNeg);
        const max = Math.max(chDraft.rawPos, chDraft.rawNeg);
        const center = centerOffsets[chDraft.axis] ?? 0;

        setMapping(prev => ({
          ...prev,
          [ch]: {
            axis: chDraft.axis,
            inverted: chDraft.inverted,
            deadzone: prev[ch]?.deadzone ?? DEFAULT_DEADZONE,
            centerOffset: center,
            min,
            max,
          },
        }));
      }
    }

    holdStartTimeRef.current = null;
    stillFramesRef.current = 0;
    hasInitialMotionRef.current = false;
    setHasInitialMotion(false);
    debounceFramesRef.current = 15; // 250ms transition debounce prevents accidental triggers
    setTargetReached(false);
    setHoldProgress(0);
    setHoldRemaining(HOLD_DURATION_SECONDS);

    if (guidedIndex < GUIDED_STEPS.length - 1) {
      setGuidedIndex(guidedIndex + 1);
    } else {
      setStep('verify');
    }
  }, [guidedIndex, liveAxes, centerOffsets]);

  // ── Automatic motion detection and step continuation with hold delay ──
  useEffect(() => {
    if (step !== 'calibrate' || liveAxes.length < 4) return;
    const curConfig = GUIDED_STEPS[guidedIndex];
    if (!curConfig) return;

    // Transition debounce: ignore inputs briefly when advancing steps
    if (debounceFramesRef.current > 0) {
      debounceFramesRef.current--;
      lastAxesRef.current = Array.from(liveAxes);
      holdStartTimeRef.current = null;
      setTargetReached(false);
      setHoldProgress(0);
      setHoldRemaining(HOLD_DURATION_SECONDS);
      return;
    }

    // Velocity (motion) calculation per axis
    let maxOverallVel = 0;
    const velocities = liveAxes.map((val, i) => {
      const prev = lastAxesRef.current[i] ?? val;
      const v = Math.abs(val - prev);
      if (v > maxOverallVel) maxOverallVel = v;
      return v;
    });
    lastAxesRef.current = Array.from(liveAxes);

    let isReached = false;

    if (curConfig.id === 'center') {
      // ── Step 0: Center (Hands off) ──
      // Do not count initial motionless position as proper; wait for movement first!
      if (!hasInitialMotionRef.current) {
        if (maxOverallVel > 0.035) {
          hasInitialMotionRef.current = true;
          setHasInitialMotion(true);
        }
        stillFramesRef.current = 0;
        holdStartTimeRef.current = null;
        setTargetReached(false);
        setHoldProgress(0);
        setHoldRemaining(HOLD_DURATION_SECONDS);
        return;
      }

      // Movement detected: now wait for sticks to settle still at center
      if (maxOverallVel < 0.02) {
        stillFramesRef.current++;
        if (stillFramesRef.current >= 8) {
          isReached = true;
        }
      } else {
        stillFramesRef.current = 0;
      }
    } else if (curConfig.channel && curConfig.direction) {
      // ── Steps 1-8: Directional Extents ──
      const ch = curConfig.channel;
      const dir = curConfig.direction;
      const isFirstOfChannel = dir === 'up' || dir === 'left';

      let axis = endpointsRef.current[ch].axis;
      if (isFirstOfChannel && !endpointsRef.current[ch].axisLocked) {
        // Find dominant moving axis excluding already locked channels
        const lockedAxes = new Set<number>();
        for (const [otherCh, draft] of Object.entries(endpointsRef.current)) {
          if (otherCh !== ch && draft.axisLocked) {
            lockedAxes.add(draft.axis);
          }
        }

        let maxDisp = 0;
        let dominantAxis = axis;
        for (let i = 0; i < liveAxes.length; i++) {
          if (lockedAxes.has(i)) continue;
          const center = centerOffsets[i] ?? 0;
          const disp = Math.abs((liveAxes[i] ?? 0) - center);
          if (disp > maxDisp) {
            maxDisp = disp;
            dominantAxis = i;
          }
        }

        if (maxDisp >= 0.25) {
          axis = dominantAxis;
          endpointsRef.current[ch].axis = axis;
        }
      }

      const rawVal = liveAxes[axis] ?? 0;
      const center = centerOffsets[axis] ?? 0;
      const displacement = rawVal - center;
      const axisVel = velocities[axis] ?? 0;

      // Stick must be displaced at physical stop AND movement must stop at the stop!
      const isDisplaced = Math.abs(displacement) >= 0.25;
      const isMovementStopped = axisVel < 0.025;

      if (isDisplaced && isMovementStopped) {
        if (isFirstOfChannel) {
          // Detect inversion from physical displacement
          if (dir === 'up') {
            endpointsRef.current[ch].inverted = displacement < 0;
            endpointsRef.current[ch].rawPos = rawVal;
          } else {
            endpointsRef.current[ch].inverted = displacement > 0;
            endpointsRef.current[ch].rawNeg = rawVal;
          }
          isReached = true;
        } else {
          // Opposite direction verification
          const inverted = endpointsRef.current[ch].inverted;
          const effective = inverted ? -displacement : displacement;
          const expectedPositive = dir === 'right';
          const inExpectedDirection = expectedPositive ? effective > 0.25 : effective < -0.25;

          if (inExpectedDirection) {
            isReached = true;
            if (dir === 'down') {
              endpointsRef.current[ch].rawNeg = rawVal;
            } else {
              endpointsRef.current[ch].rawPos = rawVal;
            }
          }
        }
      }
    }

    if (isReached) {
      const now = performance.now();
      if (holdStartTimeRef.current === null) {
        holdStartTimeRef.current = now;
      }
      const elapsedMs = Math.max(0, now - holdStartTimeRef.current);
      const progress = Math.min(1, elapsedMs / HOLD_DURATION_MS);
      const remaining = Math.max(0, (HOLD_DURATION_MS - elapsedMs) / 1000);

      setTargetReached(true);
      setHoldProgress(progress);
      setHoldRemaining(remaining);

      if (elapsedMs >= HOLD_DURATION_MS) {
        advanceGuidedStep();
      }
    } else {
      holdStartTimeRef.current = null;
      setTargetReached(false);
      setHoldProgress(0);
      setHoldRemaining(HOLD_DURATION_SECONDS);
    }
  }, [step, guidedIndex, liveAxes, centerOffsets, advanceGuidedStep]);

  // ── Handlers ──
  const handleStartGuided = () => {
    const preset = RADIO_PRESETS[selectedPreset] ?? RADIO_PRESETS['Generic']!;
    setMapping({ ...preset });
    setCenterOffsets(new Array(liveAxes.length).fill(0));
    setGuidedIndex(0);
    holdStartTimeRef.current = null;
    stillFramesRef.current = 0;
    debounceFramesRef.current = 10;
    hasInitialMotionRef.current = false;
    setHasInitialMotion(false);
    lastAxesRef.current = Array.from(liveAxes);
    endpointsRef.current = {
      throttle: { axis: preset.throttle.axis, inverted: preset.throttle.inverted, rawPos: 1, rawNeg: -1, axisLocked: false },
      yaw: { axis: preset.yaw.axis, inverted: preset.yaw.inverted, rawPos: 1, rawNeg: -1, axisLocked: false },
      pitch: { axis: preset.pitch.axis, inverted: preset.pitch.inverted, rawPos: 1, rawNeg: -1, axisLocked: false },
      roll: { axis: preset.roll.axis, inverted: preset.roll.inverted, rawPos: 1, rawNeg: -1, axisLocked: false },
    };
    setTargetReached(false);
    setHoldProgress(0);
    setHoldRemaining(HOLD_DURATION_SECONDS);
    setStep('calibrate');
  };

  const handleUsePreset = () => {
    const preset = RADIO_PRESETS[selectedPreset];
    if (preset) {
      setMapping({ ...preset });
      setCenterOffsets(new Array(liveAxes.length).fill(0));
      setStep('verify');
    }
  };

  const handleDeadzoneChange = (channel: Channel, value: number) => {
    setMapping(prev => ({
      ...prev,
      [channel]: { ...prev[channel]!, deadzone: value },
    }));
  };

  const handleSave = () => {
    if (mapping.throttle && mapping.yaw && mapping.pitch && mapping.roll) {
      const fullMapping = mapping as AxisMapping;
      AxisMapper.saveToStorage(fullMapping);
      useStore.getState().setAxisMapping(fullMapping);
    }
    onClose();
  };

  const currentStage = getStageNumber(step);
  const currentGuidedConfig = GUIDED_STEPS[guidedIndex]!;

  const leftTargetProp: StickTarget | null =
    step === 'calibrate' && currentGuidedConfig.leftTarget
      ? { ...currentGuidedConfig.leftTarget, reached: targetReached }
      : null;

  const rightTargetProp: StickTarget | null =
    step === 'calibrate' && currentGuidedConfig.rightTarget
      ? { ...currentGuidedConfig.rightTarget, reached: targetReached }
      : null;

  return (
    <div>
      <SettingsPanelHeader title="Controller Setup" onClose={onClose} />

      {/* Gamepad connection status */}
      <div className={css.gamepadStatus}>
        <div
          className={css.statusDot}
          style={{ background: gamepad ? colors.primary : colors.error }}
        />
        <span className={css.statusLabel}>
          {gamepad ? gamepad.id : 'No controller detected — plug in via USB'}
        </span>
      </div>

      {/* Main wizard progress */}
      <StepIndicator currentStage={currentStage} />

      {/* ── Step 1: Detect ── */}
      {step === 'detect' && (
        <div className={css.stepPanel}>
          <h3 className={css.stepTitle}>Connect Controller</h3>
          {gamepad ? (
            <>
              <p className={css.hint}>
                Run guided calibration for precision endpoint & center scaling, or choose a quick preset.
              </p>
              <div className={css.presetRow}>
                <label className={css.presetLabel}>Preset:</label>
                <select
                  value={selectedPreset}
                  onChange={(e) => setSelectedPreset(e.target.value)}
                  className={css.selectInput}
                >
                  {Object.keys(RADIO_PRESETS).map(name => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </div>
              <div className={css.buttonRow}>
                <button onClick={handleStartGuided} className={css.accentButton}>
                  Start Guided Calibration
                </button>
                <button onClick={handleUsePreset} className={css.secondaryButton}>
                  Use Preset & Verify
                </button>
              </div>
            </>
          ) : (
            <p className={css.hint}>Waiting for controller connection...</p>
          )}
        </div>
      )}

      {/* ── Step 2: Guided Calibration ── */}
      {step === 'calibrate' && (
        <div className={css.stepPanel}>
          <h3 className={css.stepTitle}>Guided Stick Calibration</h3>

          {/* Sub-step pills */}
          <div className={css.guidedSubRow}>
            {GUIDED_STEPS.map((s, idx) => {
              const isCurrent = idx === guidedIndex;
              const isDone = idx < guidedIndex;
              return (
                <span
                  key={s.id}
                  className={css.guidedPill}
                  style={{
                    background: isCurrent ? colors.primary : isDone ? 'rgba(74, 222, 128, 0.2)' : colors.surface_container_high,
                    color: isCurrent ? colors.on_primary : isDone ? '#4ade80' : colors.on_surface,
                    fontWeight: isCurrent ? 700 : 400,
                  }}
                >
                  {s.label}
                </span>
              );
            })}
          </div>

          <div className={css.guidedStatusBox}>
            <div className={css.sectionLabel}>{currentGuidedConfig.title}</div>
            <p className={css.channelInstruction}>
              {currentGuidedConfig.instruction}
            </p>

            {/* Hold progress bar & timer */}
            <div className={css.holdTimerRow}>
              <div className={css.holdProgressBarTrack}>
                <div
                  className={css.holdProgressBarFill}
                  style={{
                    width: `${Math.round(holdProgress * 100)}%`,
                    background: targetReached ? '#4ade80' : 'var(--color-primary)',
                  }}
                />
              </div>
              <span className={`${css.timerBadge} ${targetReached ? css.timerBadgeActive : ''}`}>
                {holdRemaining.toFixed(1)}s
              </span>
            </div>

            <span className={`${css.holdStatus} ${targetReached ? css.holdStatusReached : css.holdStatusWaiting}`}>
              {currentGuidedConfig.id === 'center'
                ? !hasInitialMotion
                  ? 'Move sticks to begin calibration...'
                  : targetReached
                  ? `✓ Center steady (${holdRemaining.toFixed(1)}s remaining)`
                  : 'Release sticks (hands off) and hold still...'
                : targetReached
                ? `✓ Holding at stop (${holdRemaining.toFixed(1)}s remaining)`
                : 'Push stick all the way to stop and hold'}
            </span>
          </div>

          {/* Dual Stick Crosshairs with animated target circles */}
          {mappedInputs && (
            <DualStickCrosshair
              leftX={mappedInputs.yaw}
              leftY={mappedInputs.throttle}
              rightX={mappedInputs.roll}
              rightY={mappedInputs.pitch}
              size={150}
              leftTarget={leftTargetProp}
              rightTarget={rightTargetProp}
            />
          )}

          {/* Controls */}
          <div className={css.buttonRowMt}>
            <button onClick={advanceGuidedStep} className={css.accentButton}>
              Next
            </button>
            {guidedIndex > 0 && (
              <button onClick={() => setGuidedIndex(guidedIndex - 1)} className={css.secondaryButton}>
                Back
              </button>
            )}
            <button onClick={() => setStep('detect')} className={css.secondaryButton}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* ── Step 3: Verify ── */}
      {step === 'verify' && (
        <div className={css.stepPanel}>
          <h3 className={css.stepTitle}>Verify Mapping</h3>
          <p className={css.hint}>Move all sticks to physical stops to verify full 100% travel and centers.</p>
          {mappedInputs && (
            <DualStickCrosshair
              leftX={mappedInputs.yaw}
              leftY={mappedInputs.throttle}
              rightX={mappedInputs.roll}
              rightY={mappedInputs.pitch}
              size={150}
            />
          )}
          <MappingSummary mapping={mapping} />
          <div className={css.buttonRowMt}>
            <button onClick={() => setStep('deadzones')} className={css.accentButton}>Looks Good</button>
            <button onClick={handleStartGuided} className={css.secondaryButton}>Recalibrate Sticks</button>
          </div>
        </div>
      )}

      {/* ── Step 4: Deadzones & Rates ── */}
      {step === 'deadzones' && (
        <div className={css.stepPanel}>
          <h3 className={css.stepTitle}>Deadzones & Rates</h3>
          {mappedInputs && (
            <DualStickCrosshair
              leftX={mappedInputs.yaw}
              leftY={mappedInputs.throttle}
              rightX={mappedInputs.roll}
              rightY={mappedInputs.pitch}
              size={120}
            />
          )}
          <h4 className={css.sectionLabel}>Deadzones</h4>
          {(['throttle', 'yaw', 'pitch', 'roll'] as Channel[]).map(ch => (
            <Slider
              key={ch}
              label={ch.charAt(0).toUpperCase() + ch.slice(1)}
              value={(mapping[ch] as AxisChannelConfig)?.deadzone ?? DEFAULT_DEADZONE}
              min={0}
              max={0.30}
              step={0.01}
              labelWidth={80}
              onChange={(v) => handleDeadzoneChange(ch, v)}
            />
          ))}
          <button onClick={handleSave} className={css.saveButton}>
            Save & Close
          </button>
        </div>
      )}

      <RatesSettings />

      {/* Raw stick preview on detect step */}
      {step === 'detect' && gamepad && (
        <div className={css.rawPreviewMargin}>
          {mappedInputs && (
            <DualStickCrosshair
              leftX={mappedInputs.yaw}
              leftY={mappedInputs.throttle}
              rightX={mappedInputs.roll}
              rightY={mappedInputs.pitch}
              size={110}
            />
          )}
          <AxisBars axes={liveAxes} centerOffsets={centerOffsets} />
        </div>
      )}
    </div>
  );
}

// ── Step Progress Indicator ───────────────────────────────
function StepIndicator({ currentStage }: { currentStage: number }) {
  return (
    <div className={css.stepIndicatorRow}>
      {STAGE_LABELS.map((label, i) => {
        const stageNum = i + 1;
        const isActive = stageNum === currentStage;
        const isCompleted = stageNum < currentStage;
        return (
          <div key={label} className={css.stepItem}>
            <div className={css.stepColumn}>
              <div
                className={css.stepCircle}
                style={{
                  background: isActive ? colors.primary : 'transparent',
                  color: isActive ? colors.on_primary : isCompleted ? colors.primary : colors.surface_container_highest,
                  border: `2px solid ${isActive ? colors.primary : isCompleted ? colors.primary : colors.surface_container_highest}`,
                }}
              >
                {isCompleted ? '\u2713' : stageNum}
              </div>
              <span
                className={css.stepLabel}
                style={{
                  color: isActive ? colors.primary : isCompleted ? colors.primary : colors.surface_container_highest,
                }}
              >
                {label}
              </span>
            </div>
            {i < STAGE_LABELS.length - 1 && (
              <div
                className={css.stepConnector}
                style={{
                  background: stageNum < currentStage ? colors.primary : colors.surface_container_highest,
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── Axis Bars Visualizer ──────────────────────────────────
function AxisBars({ axes, centerOffsets }: { axes: number[]; centerOffsets: number[] }) {
  return (
    <div className={css.axisBarsRow}>
      {axes.map((val, i) => {
        const center = centerOffsets[i] ?? 0;
        const adjusted = val - center;
        return (
          <div key={i} className={css.axisBarCol}>
            <div className={css.axisBarTrack}>
              <div
                className={css.axisBarFill}
                style={{
                  height: `${Math.min(100, Math.abs(adjusted) * 50)}%`,
                  transform: adjusted < 0 ? 'scaleY(-1) translateY(100%)' : undefined,
                }}
              />
              {center !== 0 && <div className={css.axisBarCenter} />}
            </div>
            <span className={css.axisBarLabel}>{i}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── Mapping Summary ───────────────────────────────────────
function MappingSummary({ mapping }: { mapping: Partial<AxisMapping> }) {
  const channels: Channel[] = ['throttle', 'yaw', 'pitch', 'roll'];
  return (
    <div className={css.mappingSummary}>
      {channels.map(ch => {
        const config = mapping[ch] as AxisChannelConfig | undefined;
        const hasRange = config?.min !== undefined && config?.max !== undefined;
        return (
          <div key={ch}>
            <span className={css.mappingChannelLabel}>{ch.toUpperCase()}</span>: Axis {config?.axis ?? '?'}
            {config?.inverted ? ' (Inv)' : ''}
            {hasRange && (
              <span className={css.endpointLabel}>
                {' '}[{config!.min!.toFixed(2)}, {config!.max!.toFixed(2)}]
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
