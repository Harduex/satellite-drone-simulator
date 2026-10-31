import { describe, expect, it } from "vitest";
import { isStickTargetReached } from "../StickDisplay";

describe("isStickTargetReached", () => {
  it("detects stick inside center tolerance", () => {
    expect(isStickTargetReached(0, 0, 0, 0, false)).toBe(true);
    expect(isStickTargetReached(0.1, -0.1, 0, 0, false)).toBe(true);
    expect(isStickTargetReached(0.4, 0, 0, 0, false)).toBe(false);
  });

  it("detects pitch and roll stick targets", () => {
    // Pitch full UP (target y = 1.0)
    expect(isStickTargetReached(0, 0.95, 0, 1.0, false)).toBe(true);
    expect(isStickTargetReached(0, 0.5, 0, 1.0, false)).toBe(false);

    // Roll full RIGHT (target x = 1.0)
    expect(isStickTargetReached(0.9, 0, 1.0, 0, false)).toBe(true);
    expect(isStickTargetReached(-0.9, 0, 1.0, 0, false)).toBe(false);
  });

  it("scales throttle axis correctly when yIsThrottle is true", () => {
    // Throttle range is [0, 1]. Target is full UP (1.0).
    // Current at 0.9: dy = (0.9 - 1.0)*2 = -0.2 <= 0.32 -> true
    expect(isStickTargetReached(0, 0.9, 0, 1.0, true)).toBe(true);

    // Current at 0.5: dy = (0.5 - 1.0)*2 = -1.0 > 0.32 -> false
    expect(isStickTargetReached(0, 0.5, 0, 1.0, true)).toBe(false);

    // Target is full DOWN (0.0). Current at 0.05: dy = 0.1 <= 0.32 -> true
    expect(isStickTargetReached(0, 0.05, 0, 0.0, true)).toBe(true);
  });
});
