import css from "./StickDisplay.module.css";

export interface StickTarget {
  x: number;
  y: number;
  reached?: boolean;
}

export function isStickTargetReached(
  currentX: number,
  currentY: number,
  targetX: number,
  targetY: number,
  yIsThrottle = false,
  tolerance = 0.32
): boolean {
  const dx = currentX - targetX;
  const dy = yIsThrottle ? (currentY - targetY) * 2 : currentY - targetY;
  return Math.hypot(dx, dy) <= tolerance;
}

// ── Dual-Stick Crosshair ──────────────────────────────────
export function DualStickCrosshair({
  leftX,
  leftY,
  rightX,
  rightY,
  size = 140,
  leftTarget = null,
  rightTarget = null,
}: {
  leftX: number;
  leftY: number;
  rightX: number;
  rightY: number;
  size?: number;
  leftTarget?: StickTarget | null;
  rightTarget?: StickTarget | null;
}) {
  return (
    <div className={css.dualStickRow}>
      <div className={css.stickColumn}>
        <StickBox
          x={leftX}
          y={leftY}
          yIsThrottle={true}
          xLabel="YAW"
          yLabel="THR"
          size={size}
          target={leftTarget}
        />
        <div className={css.stickColumnLabel}>Left Stick</div>
      </div>
      <div className={css.stickColumn}>
        <StickBox
          x={rightX}
          y={rightY}
          yIsThrottle={false}
          xLabel="ROLL"
          yLabel="PITCH"
          size={size}
          target={rightTarget}
        />
        <div className={css.stickColumnLabel}>Right Stick</div>
      </div>
    </div>
  );
}

// ── Single Stick Box ──────────────────────────────────────
function StickBox({
  x,
  y,
  yIsThrottle,
  xLabel,
  yLabel,
  size,
  target = null,
}: {
  x: number;
  y: number;
  yIsThrottle: boolean;
  xLabel: string;
  yLabel: string;
  size: number;
  target?: StickTarget | null;
}) {
  // x: [-1,1], y: [0,1] for throttle or [-1,1] for pitch
  const dotX = ((x + 1) / 2) * size;
  const dotY = yIsThrottle ? (1 - y) * size : ((1 - y) / 2) * size;
  const centerY = yIsThrottle ? size : size / 2;

  // Target ring coordinates if active
  const targetDotX = target ? ((target.x + 1) / 2) * size : 0;
  const targetDotY = target
    ? yIsThrottle
      ? (1 - target.y) * size
      : ((1 - target.y) / 2) * size
    : 0;

  return (
    <div
      role="img"
      aria-label={`${xLabel} ${x.toFixed(2)}, ${yLabel} ${y.toFixed(2)}`}
      className={css.stickBoxWrapper}
      style={{ width: size + 20, height: size + 20 }}
    >
      {/* Background */}
      <div className={css.stickBoxBg} style={{ width: size, height: size }} />
      {/* Horizontal center line */}
      <div className={css.stickBoxHLine} style={{ top: 10 + centerY, width: size }} />
      {/* Vertical center line */}
      <div className={css.stickBoxVLine} style={{ left: 20 + size / 2, height: size }} />

      {/* Target indicator for guided calibration */}
      {target && (
        <div
          className={`${css.stickBoxTarget} ${target.reached ? css.stickBoxTargetReached : ''}`}
          style={{
            transform: `translate(${20 + targetDotX - 16}px, ${10 + targetDotY - 16}px)`,
          }}
        >
          <div className={css.stickBoxTargetInner} />
        </div>
      )}

      {/* Dot — uses transform for GPU-composited positioning */}
      <div
        className={css.stickBoxDot}
        style={{ transform: `translate(${20 + dotX - 6}px, ${10 + dotY - 6}px)` }}
      />
      {/* X label (below box) */}
      <span className={css.stickBoxXLabel} style={{ left: 20 + size / 2 }}>
        {xLabel}
      </span>
      {/* Y label (left of box, rotated) */}
      <span className={css.stickBoxYLabel} style={{ top: 10 + size / 2 }}>
        {yLabel}
      </span>
    </div>
  );
}
