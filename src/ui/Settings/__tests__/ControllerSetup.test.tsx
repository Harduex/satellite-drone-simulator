// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControllerSetup, GUIDED_STEPS } from '../ControllerSetup';
import { useStore } from '../../../store';
import { AxisMapper } from '../../../core/input/AxisMapper';

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let nowTime: number;

function mockGamepad(id = 'BetaFPV LiteRadio 2 SE', axes = [0, 0, 0, 0]): Gamepad {
  return {
    id,
    axes,
    buttons: [],
    connected: true,
    index: 0,
    mapping: 'standard',
    timestamp: performance.now(),
    hapticActuators: [],
    vibrationActuator: null,
  } as unknown as Gamepad;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  frames = new Map();
  nextFrame = 0;
  nowTime = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => nowTime);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.set(++nextFrame, cb);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));

  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  localStorage.clear();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function flushFrames(count = 1, deltaMs = 100) {
  for (let i = 0; i < count; i++) {
    nowTime += deltaMs;
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(cb => cb(nowTime));
  }
}

function findButton(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label));
}

describe('ControllerSetup', () => {
  it('renders controller setup and shows waiting status when no gamepad connected', () => {
    vi.stubGlobal('navigator', { getGamepads: () => [] });
    act(() => root.render(<ControllerSetup onClose={vi.fn()} />));

    expect(host.textContent).toContain('Controller Setup');
    expect(host.textContent).toContain('No controller detected — plug in via USB');
    expect(host.textContent).toContain('Waiting for controller connection...');
  });

  it('detects gamepad and suggests matching preset', () => {
    const gp = mockGamepad('BETAFPV LiteRadio');
    vi.stubGlobal('navigator', { getGamepads: () => [gp] });

    act(() => root.render(<ControllerSetup onClose={vi.fn()} />));

    expect(host.textContent).toContain('BETAFPV LiteRadio');
    expect(host.textContent).toContain('Start Guided Calibration');
    expect(host.textContent).toContain('Use Preset & Verify');

    const select = host.querySelector('select');
    expect(select?.value).toBe('BETAFPV');
  });

  it('navigates to guided calibration and steps through all guided movements', () => {
    const gp = mockGamepad('BETAFPV LiteRadio', [0, 0, 0, 0]);
    vi.stubGlobal('navigator', { getGamepads: () => [gp] });

    act(() => root.render(<ControllerSetup onClose={vi.fn()} />));

    const startBtn = findButton('Start Guided Calibration');
    expect(startBtn).toBeDefined();

    act(() => startBtn!.click());

    // Should now be on step 2: Guided Stick Calibration
    expect(host.textContent).toContain('Guided Stick Calibration');
    expect(host.textContent).toContain(GUIDED_STEPS[0]!.title);

    // Step through each guided step using Next
    for (let i = 0; i < GUIDED_STEPS.length; i++) {
      expect(host.textContent).toContain(GUIDED_STEPS[i]!.instruction);
      const nextBtn = findButton('Next');
      expect(nextBtn).toBeDefined();
      act(() => nextBtn!.click());
    }

    // Should have transitioned to Verify step
    expect(host.textContent).toContain('Verify Mapping');
    expect(findButton('Looks Good')).toBeDefined();
    expect(findButton('Recalibrate Sticks')).toBeDefined();
  });

  it('waits for initial movement on Center step before recording center and advancing', () => {
    const axes = [0, 0, 0, 0];
    const gp = mockGamepad('BETAFPV LiteRadio', axes);
    vi.stubGlobal('navigator', { getGamepads: () => [gp] });

    act(() => root.render(<ControllerSetup onClose={vi.fn()} />));
    act(() => findButton('Start Guided Calibration')!.click());

    expect(host.textContent).toContain('Center Position');
    expect(host.textContent).toContain('Move sticks to begin calibration...');
    expect(host.textContent).toContain('2.0s');

    // 1. Initial motionless state: should NOT advance!
    for (let f = 0; f < 30; f++) {
      act(() => flushFrames(1, 100));
    }
    expect(host.textContent).toContain('Center Position');

    // 2. User moves stick (motion detected)
    axes[0] = 0.2;
    act(() => flushFrames(1, 100));

    // 3. User releases sticks back to center
    axes[0] = 0.0;
    // Settling stillness (8 frames), then 2.0s hold (20 frames * 100ms)
    for (let f = 0; f < 35; f++) {
      act(() => flushFrames(1, 100));
    }

    // Should have recorded center and automatically advanced to Throttle Full Up!
    expect(host.textContent).toContain('Throttle Full Up');
  });

  it('automatically continues when desired motion is performed without manual button click', () => {
    const axes = [0, 0, 0, 0];
    const gp = mockGamepad('BETAFPV LiteRadio', axes);
    vi.stubGlobal('navigator', { getGamepads: () => [gp] });

    act(() => root.render(<ControllerSetup onClose={vi.fn()} />));
    act(() => findButton('Start Guided Calibration')!.click());

    // Step 0: Center. Advance to Step 1 (Throttle Up)
    act(() => findButton('Next')!.click());
    expect(host.textContent).toContain('Throttle Full Up');

    // Flush transition debounce frames (15 frames)
    for (let f = 0; f < 15; f++) {
      act(() => flushFrames(1, 16));
    }

    // Simulate user deflecting throttle stick UP (axis 1 goes to -0.85)
    axes[1] = -0.85;

    // Frame 1: stick moves (axisVel > 0.025)
    act(() => flushFrames(1, 100));
    // Frame 2: stick stops at stop, hold timer starts
    act(() => flushFrames(1, 100));
    expect(host.textContent).toContain('Holding at stop');
    expect(host.textContent).toContain('remaining');

    // Finish 2s hold (20 more frames * 100ms = 2000ms)
    for (let f = 0; f < 25; f++) {
      act(() => flushFrames(1, 100));
    }

    // Should have automatically advanced to Throttle Zero (Step 2) without clicking Next!
    expect(host.textContent).toContain('Throttle Zero');
  });

  it('saves full calibrated mapping with endpoints to store on completion', () => {
    const gp = mockGamepad('RadioMaster Boxer', [0, 0, 0, 0]);
    vi.stubGlobal('navigator', { getGamepads: () => [gp] });
    const onClose = vi.fn();

    act(() => root.render(<ControllerSetup onClose={onClose} />));

    // Preset & Verify
    act(() => findButton('Use Preset & Verify')!.click());
    expect(host.textContent).toContain('Verify Mapping');

    // Looks Good -> Deadzones & Rates
    act(() => findButton('Looks Good')!.click());
    expect(host.textContent).toContain('Deadzones & Rates');

    // Save & Close
    act(() => findButton('Save & Close')!.click());
    expect(onClose).toHaveBeenCalledOnce();

    const stored = AxisMapper.loadFromStorage();
    expect(stored).not.toBeNull();
    expect(stored?.throttle).toBeDefined();
    expect(stored?.yaw).toBeDefined();
    expect(stored?.pitch).toBeDefined();
    expect(stored?.roll).toBeDefined();
    expect(useStore.getState().axisMapping).toEqual(stored);
  });
});
