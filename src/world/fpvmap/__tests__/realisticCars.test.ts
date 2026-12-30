import { describe, expect, test } from 'vitest';
import {
  REALISTIC_CARS,
  getRealisticCarForIndex,
  isSportsCarCategory,
  type RealisticCarCategory,
} from '../realisticCars';

describe('REALISTIC_CARS data integrity', () => {
  test('has exactly 9 entries', () => {
    expect(REALISTIC_CARS).toHaveLength(9);
  });

  test('names and files are unique', () => {
    const names = new Set<string>();
    const files = new Set<string>();
    for (const car of REALISTIC_CARS) {
      expect(names.has(car.name)).toBe(false);
      names.add(car.name);
      expect(files.has(car.file)).toBe(false);
      files.add(car.file);
    }
  });

  test('file paths match pattern', () => {
    const pattern = /^models\/traffic\/realistic\/[^/]+\.glb$/;
    for (const car of REALISTIC_CARS) {
      expect(pattern.test(car.file)).toBe(true);
    }
  });

  test('lengths are within realistic bounds', () => {
    for (const car of REALISTIC_CARS) {
      expect(car.length).toBeGreaterThanOrEqual(3.5);
      expect(car.length).toBeLessThanOrEqual(10);
    }
  });

  test('forwardSign is either 1 or -1', () => {
    for (const car of REALISTIC_CARS) {
      expect([1, -1]).toContain(car.forwardSign);
    }
  });
});

describe('getRealisticCarForIndex', () => {
  test('wraps positive indices', () => {
    expect(getRealisticCarForIndex(0)).toBe(REALISTIC_CARS[0]);
    expect(getRealisticCarForIndex(9)).toBe(REALISTIC_CARS[0]);
    expect(getRealisticCarForIndex(10)).toBe(REALISTIC_CARS[1]);
  });

  test('wraps negative indices', () => {
    expect(getRealisticCarForIndex(-1)).toBe(REALISTIC_CARS[8]);
    expect(getRealisticCarForIndex(-9)).toBe(REALISTIC_CARS[0]);
    expect(getRealisticCarForIndex(-10)).toBe(REALISTIC_CARS[8]);
  });
});

describe('isSportsCarCategory', () => {
  const sports: RealisticCarCategory[] = ['coupe', 'supercar'];
  const nonSports: RealisticCarCategory[] = [
    'sedan',
    'suv',
    'pickup',
    'police',
    'taxi',
    'van',
    'bus',
  ];

  test('returns true for sports categories', () => {
    for (const cat of sports) {
      expect(isSportsCarCategory(cat)).toBe(true);
    }
  });

  test('returns false for non‑sports categories', () => {
    for (const cat of nonSports) {
      expect(isSportsCarCategory(cat)).toBe(false);
    }
  });
});
