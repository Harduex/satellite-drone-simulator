import { describe, expect, it } from 'vitest';
import { createDefaultDroneState } from '../../../core/physics/types';
import { DEFAULT_DRONE_CONFIG } from '../../../core/physics/droneConfig';
import { SurfaceContact } from '../../../core/physics/SurfaceContact';
import { MeshCollider } from '../MeshCollider';

function pushQuad(
  arr: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
): void {
  arr.push(...a, ...b, ...c, ...a, ...c, ...d);
}

describe('MeshCollider', () => {
  it('returns an upward contact plane and groundHeight on a horizontal floor', () => {
    const verts: number[] = [];
    pushQuad(verts, [-20, -20, 0], [20, -20, 0], [20, 20, 0], [-20, 20, 0]);
    const collider = new MeshCollider(new Float32Array(verts), -10);

    const state = createDefaultDroneState({ x: 0, y: 0, z: 0.25 });
    const frame = collider.prepareContacts(state, 0.2, 1 / 60);
    expect(frame.groundHeight).toBeCloseTo(0, 5);
    expect(frame.planes.length).toBeGreaterThanOrEqual(1);
    expect(frame.planes[0]!.normal.z).toBeCloseTo(1, 4);
    expect(frame.planes[0]!.point.z).toBeCloseTo(0, 4);
  });

  it('orients contact normals double-sided toward the approaching drone on thin vertical walls', () => {
    const verts: number[] = [];
    // Thin vertical wall at x = 10, spanning y in [-10, 10], z in [0, 10]
    pushQuad(verts, [10, -10, 0], [10, 10, 0], [10, 10, 10], [10, -10, 10]);
    const collider = new MeshCollider(new Float32Array(verts), 0);

    // Approaching from West (x = 9.7) -> normal should point -X
    const west = createDefaultDroneState({ x: 9.7, y: 0, z: 4 });
    const frameW = collider.prepareContacts(west, 0.2, 1 / 60);
    expect(frameW.planes.length).toBe(1);
    expect(frameW.planes[0]!.normal.x).toBeCloseTo(-1, 4);

    // Approaching from East (x = 10.3) -> normal should point +X
    const east = createDefaultDroneState({ x: 10.3, y: 0, z: 4 });
    const frameE = collider.prepareContacts(east, 0.2, 1 / 60);
    expect(frameE.planes.length).toBe(1);
    expect(frameE.planes[0]!.normal.x).toBeCloseTo(1, 4);
  });

  it('detects archway ceiling underside while resolving groundHeight to the floor below', () => {
    const verts: number[] = [];
    // Floor at z = 0
    pushQuad(verts, [-10, -10, 0], [10, -10, 0], [10, 10, 0], [-10, 10, 0]);
    // Archway ceiling at z = 6
    pushQuad(verts, [-5, -5, 6], [5, -5, 6], [5, 5, 6], [-5, 5, 6]);
    const collider = new MeshCollider(new Float32Array(verts), 0);

    const underArch = createDefaultDroneState({ x: 0, y: 0, z: 5.75 });
    const frame = collider.prepareContacts(underArch, 0.2, 1 / 60);
    expect(frame.groundHeight).toBeCloseTo(0, 4);
    expect(frame.planes.some((p) => p.normal.z < -0.95 && Math.abs(p.point.z - 6) < 0.05)).toBe(true);
  });

  it('produces tilted unit normals on a 45-degree sloped roof', () => {
    const verts: number[] = [];
    // Slope rising from z=0 at y=0 to z=10 at y=10
    pushQuad(verts, [-5, 0, 0], [5, 0, 0], [5, 10, 10], [-5, 10, 10]);
    const collider = new MeshCollider(new Float32Array(verts), 0);

    const aboveSlope = createDefaultDroneState({ x: 0, y: 5, z: 5.3 });
    const frame = collider.prepareContacts(aboveSlope, 0.2, 1 / 60);
    expect(frame.planes.length).toBeGreaterThanOrEqual(1);
    const n = frame.planes[0]!.normal;
    expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 5);
    expect(n.y).toBeCloseTo(-Math.SQRT1_2, 3);
    expect(n.z).toBeCloseTo(Math.SQRT1_2, 3);
  });

  it('finds a collision-free recovery position near a wall or roof via findClearPosition', () => {
    const verts: number[] = [];
    pushQuad(verts, [-10, -10, 0], [10, -10, 0], [10, 10, 0], [-10, 10, 0]);
    pushQuad(verts, [0, -10, 0], [0, 10, 0], [0, 10, 8], [0, -10, 8]);
    const collider = new MeshCollider(new Float32Array(verts), 0);

    const out = { x: 0, y: 0, z: 0 };
    const found = collider.findClearPosition({ x: 0.02, y: 0, z: 2 }, 0.2, out);
    expect(found).toBe(true);
    // The recovered position must have zero overlap
    const check = collider.prepareContacts(createDefaultDroneState(out), 0.2, 1 / 60);
    expect(check.overlap).toBe(false);
  });

  it('does not create phantom invisible walls below an archway lip when resolved by SurfaceContact', () => {
    const verts: number[] = [];
    // Bridge south vertical face at y = 5.8, spanning x in [-8, 8], z in [6, 8.5]
    pushQuad(verts, [-8, 5.8, 6], [8, 5.8, 6], [8, 5.8, 8.5], [-8, 5.8, 8.5]);
    // Bridge underside at z = 6, spanning y in [5.8, 10.2]
    pushQuad(verts, [-8, 5.8, 6], [8, 5.8, 6], [8, 10.2, 6], [-8, 10.2, 6]);
    const collider = new MeshCollider(new Float32Array(verts), 0);
    const solver = new SurfaceContact(DEFAULT_DRONE_CONFIG);

    // Drone flying North (+Y) at z = 5.35 (0.65m clear below bridge bottom) passing y = 5.8
    const prev = createDefaultDroneState({ x: 0, y: 5.5, z: 5.35 });
    prev.velocity = { x: 0, y: 8, z: 0 };
    const next = createDefaultDroneState({ x: 0, y: 5.85, z: 5.35 });
    next.velocity = { x: 0, y: 8, z: 0 };

    const frame = collider.prepareContacts(prev, 0.2, 1 / 60);
    const res = solver.resolve(prev, next, frame.planes, 1 / 500);
    expect(res.supported).toBe(false);
    expect(res.impactSpeed).toBe(0);
    expect(next.velocity.y).toBeCloseTo(8, 4);
  });

  it('retains full collision coverage on oversized (>512m) ground triangles', () => {
    const verts: number[] = [];
    // 1200m x 1200m ground plane quad
    pushQuad(verts, [-600, -600, 0], [600, -600, 0], [600, 600, 0], [-600, 600, 0]);
    const collider = new MeshCollider(new Float32Array(verts), -50);

    // Far corner past min + 512m
    const farState = createDefaultDroneState({ x: 500, y: 500, z: 0.25 });
    const frame = collider.prepareContacts(farState, 0.2, 1 / 60);
    expect(frame.groundHeight).toBeCloseTo(0, 4);
    expect(frame.planes.length).toBeGreaterThanOrEqual(1);
    expect(frame.planes[0]!.normal.z).toBeCloseTo(1, 4);
  });

  it('never teleports a crashed drone inside a hollow closed building during findClearPosition', () => {
    const verts: number[] = [];
    // Closed hollow building box x in [16, 32], y in [-12, 12], z in [0, 14]
    pushQuad(verts, [16, -12, 0], [16, 12, 0], [16, 12, 14], [16, -12, 14]); // West wall
    pushQuad(verts, [32, -12, 0], [32, 12, 0], [32, 12, 14], [32, -12, 14]); // East wall
    pushQuad(verts, [16, -12, 0], [32, -12, 0], [32, -12, 14], [16, -12, 14]); // South wall
    pushQuad(verts, [16, 12, 0], [32, 12, 0], [32, 12, 14], [16, 12, 14]); // North wall
    pushQuad(verts, [16, -12, 14], [32, -12, 14], [32, 12, 14], [16, 12, 14]); // Roof
    const collider = new MeshCollider(new Float32Array(verts), 0);

    const out = { x: 0, y: 0, z: 0 };
    const found = collider.findClearPosition({ x: 15.95, y: 0, z: 2 }, 0.2, out);
    expect(found).toBe(true);
    const insideBuilding = out.x > 16 && out.x < 32 && out.y > -12 && out.y < 12 && out.z < 14;
    expect(insideBuilding).toBe(false);
  });
});
