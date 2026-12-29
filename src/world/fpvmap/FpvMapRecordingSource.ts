import { getRecordingDimensions, type RecordingFrameSource } from '../RecordingFrameSource';

export function createFpvMapRecordingFrameSource(
  sourceCanvas: HTMLCanvasElement,
  subscribePostRender: (cb: () => void) => () => void,
  attributionText?: string,
): RecordingFrameSource {
  const dimensions = getRecordingDimensions(sourceCanvas.width, sourceCanvas.height);
  const canvas = document.createElement('canvas');
  canvas.width = dimensions.width;
  canvas.height = dimensions.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Video capture is unavailable in this browser.');
  }

  const label = attributionText?.trim() ?? '';
  let disposed = false;
  let error: string | null = null;
  let lastFrame = -Infinity;

  const drawFrame = () => {
    if (disposed || error) return;
    const now = performance.now();
    if (now - lastFrame < 1000 / 60) return;
    lastFrame = now;

    try {
      const scale = Math.min(canvas.width / sourceCanvas.width, canvas.height / sourceCanvas.height);
      const w = sourceCanvas.width * scale;
      const h = sourceCanvas.height * scale;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(sourceCanvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);

      if (label) {
        const fontSize = Math.max(12, Math.round(canvas.height / 64));
        ctx.font = `${fontSize}px sans-serif`;
        const padX = 10;
        const padY = 6;
        const textWidth = ctx.measureText(label).width;
        const boxW = textWidth + padX * 2;
        const boxH = fontSize + padY * 2;
        const bx = canvas.width - boxW - 12;
        const by = canvas.height - boxH - 12;
        ctx.fillStyle = 'rgba(18, 18, 19, 0.72)';
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.fillStyle = '#f0eeeb';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(label, bx + padX, by + padY);
      }
    } catch {
      error = 'The flight view could not be captured.';
    }
  };

  const unsubscribe = subscribePostRender(drawFrame);

  return {
    canvas,
    get error() {
      return error;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
    },
  };
}
