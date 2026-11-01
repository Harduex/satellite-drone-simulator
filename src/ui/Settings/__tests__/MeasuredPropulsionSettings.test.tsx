// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PhysicsSettings } from '../PhysicsSettings';
import { useStore } from '../../../store';
import { DEFAULT_DRONE_CONFIG } from '../../../core/physics/droneConfig';

let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
const initial = useStore.getState();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useStore.setState({ physicsConfig: { ...DEFAULT_DRONE_CONFIG, mass: .8, motorTimeConstant: .03 } });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  act(() => root.render(<PhysicsSettings />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); useStore.setState(initial); localStorage.clear(); vi.unstubAllGlobals(); });
function click(text: string) {
  const button = [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text));
  expect(button).toBeDefined(); act(() => button!.click());
}
it('has no calibration activation or restore controls', () => {
  expect(host.textContent).not.toContain('Apply measured');
  expect(host.textContent).not.toContain('Restore original');
  expect(host.textContent).not.toContain('experimental');
});
it('offers spawn and environment reset without physical tuning', () => {
  expect(host.textContent).not.toMatch(/Mass|Drag Coeff|Motor Lag|Aircraft tuning/);
  expect(host.textContent).toContain('Spawn Alt.');
  const mapping = useStore.getState().axisMapping, rates = useStore.getState().rates;
  click('Reset flight preferences');
  expect(useStore.getState().axisMapping).toBe(mapping);
  expect(useStore.getState().rates).toBe(rates);
});
