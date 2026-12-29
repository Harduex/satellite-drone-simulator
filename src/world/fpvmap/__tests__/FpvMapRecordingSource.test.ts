// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createFpvMapRecordingFrameSource } from '../FpvMapRecordingSource';

function mockCanvasContext() {
  const ctx = {
    fillStyle: '',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 80 })),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  return ctx;
}

describe('createFpvMapRecordingFrameSource', () => {
  it('captures frames on postRender, draws optional attribution, and unsubscribes on dispose', () => {
    const ctx = mockCanvasContext();
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 1280;
    sourceCanvas.height = 720;

    let postRenderCb: (() => void) | null = null;
    const triggerPostRender = () => { postRenderCb?.(); };
    const unsubscribe = vi.fn(() => { postRenderCb = null; });
    const subscribePostRender = (cb: () => void) => {
      postRenderCb = cb;
      return unsubscribe;
    };

    const source = createFpvMapRecordingFrameSource(sourceCanvas, subscribePostRender, 'Sample Courtyard · CC0-1.0');
    expect(source.canvas.width).toBe(1280);
    expect(source.canvas.height).toBe(720);
    expect(source.error).toBeNull();

    triggerPostRender();
    expect(ctx.drawImage).toHaveBeenCalled();
    expect(ctx.fillText).toHaveBeenCalledWith(
      'Sample Courtyard · CC0-1.0',
      expect.any(Number),
      expect.any(Number),
    );

    source.dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('records clean frames with no text overlay when attribution is empty', () => {
    const ctx = mockCanvasContext();
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 640;
    sourceCanvas.height = 360;

    let postRenderCb: (() => void) | null = null;
    const triggerPostRender = () => { postRenderCb?.(); };
    const source = createFpvMapRecordingFrameSource(sourceCanvas, (cb) => {
      postRenderCb = cb;
      return () => { postRenderCb = null; };
    });

    triggerPostRender();
    expect(ctx.drawImage).toHaveBeenCalled();
    expect(ctx.fillText).not.toHaveBeenCalled();

    source.dispose();
    vi.restoreAllMocks();
  });
});
