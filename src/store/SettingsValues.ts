/** Merge a persisted partial object into typed defaults, keeping only valid fields. */
export function mergeNumericPartial<T>(persisted: unknown, defaults: T): T {
  if (!persisted || typeof persisted !== "object") return defaults;
  const src = persisted as Record<string, unknown>;
  const result = { ...(defaults as Record<string, unknown>) };
  for (const key of Object.keys(result)) {
    const stored = src[key];
    if (typeof result[key] === 'number' && typeof stored === "number" && Number.isFinite(stored)) {
      result[key] = stored;
    } else if (typeof result[key] === 'boolean' && typeof stored === "boolean") {
      result[key] = stored;
    } else if (stored !== null && typeof stored === "object" && typeof result[key] === "object" && result[key] !== null) {
      result[key] = mergeNumericPartial(stored, result[key]);
    }
  }
  return result as T;
}
