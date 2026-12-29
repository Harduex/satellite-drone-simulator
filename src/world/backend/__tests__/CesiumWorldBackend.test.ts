// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import * as Cesium from 'cesium';
import { CesiumWorldBackend } from '../CesiumWorldBackend';
import { createDefaultDroneState } from '../../../core/physics/types';

function makeMockViewer() {
  let preUpdateCb: (() => void) | null = null;
  const removePreUpdate = vi.fn(() => { preUpdateCb = null; });
  const entities = {
    add: vi.fn((opts: unknown) => ({ opts })),
    remove: vi.fn(),
  };
  const viewer = {
    entities,
    camera: {
      frustum: { fov: 1 },
      setView: vi.fn(),
      position: new Cesium.Cartesian3(),
    },
    canvas: document.createElement('canvas'),
    scene: {
      preUpdate: {
        addEventListener: vi.fn((cb: () => void) => {
          preUpdateCb = cb;
          return removePreUpdate;
        }),
      },
      postRender: {
        addEventListener: vi.fn(() => vi.fn()),
      },
    },
    cesiumWidget: {
      creditContainer: document.createElement('div'),
    },
  };
  return { viewer: viewer as unknown as Cesium.Viewer, triggerPreUpdate: () => preUpdateCb?.(), removePreUpdate };
}

describe('CesiumWorldBackend', () => {
  it('exposes id="cesium", subscribes to scene.preUpdate, prepares contacts, and cleans up on dispose', () => {
    const { viewer, triggerPreUpdate, removePreUpdate } = makeMockViewer();
    const enuFrame = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(2.2945, 48.8584, 50));
    const terrainSampler = {
      setExclusions: vi.fn(),
      getExclusions: vi.fn(() => []),
      getGroundHeight: vi.fn(() => 0),
      sampleSurfaceInto: vi.fn((_pos: unknown, out: { height: number; source: string }) => {
        out.height = 0;
        out.source = 'tiles';
      }),
    };

    const backend = new CesiumWorldBackend({
      viewer,
      enuFrame,
      terrainSampler: terrainSampler as never,
      spawnPosition: { x: 0, y: 0, z: 10 },
    });

    expect(backend.id).toBe('cesium');
    expect(backend.getEnuFrame()).toBe(enuFrame);

    const onFrame = vi.fn();
    const unsubscribe = backend.subscribeFrame(onFrame);
    triggerPreUpdate();
    expect(onFrame).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(removePreUpdate).toHaveBeenCalledTimes(1);

    const state = createDefaultDroneState({ x: 0, y: 0, z: 5 });
    const contact = backend.prepareContacts(state, 0.2, 1 / 60, 1);
    expect(contact.groundHeight).toBe(0);
    expect(contact.planes.length).toBeGreaterThanOrEqual(1);

    backend.reset();
    backend.dispose();
    expect(viewer.entities.remove).toHaveBeenCalled();
  });
});
