import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  buildEnuRoadSegments,
  buildEnuWalkingGraph,
  computePedestrianDroneReaction,
  createInstancedTreesGroup,
  normalizeCarModel,
} from '../FpvMapLivingWorld';

describe('FpvMapLivingWorld helpers', () => {
  it('converts y-up-meters roads into ENU RoadSegments', () => {
    const segs = buildEnuRoadSegments([
      { id: 'r1', points: [[0, 1, 10], [20, 1, -10]], roadClass: 'primary', oneway: 1 },
    ]);
    expect(segs.length).toBe(1);
    expect(segs[0]!.points[0]).toEqual({ x: 0, y: -10, z: 1 });
    expect(segs[0]!.points[1]).toEqual({ x: 20, y: 10, z: 1 });
    expect(segs[0]!.roadClass).toBe('primary');
    expect(segs[0]!.oneway).toBe(1);
  });

  it('builds a connected bidirectional ENU WalkingGraph from y-up paths', () => {
    const graph = buildEnuWalkingGraph([
      { id: 'p1', points: [[0, 0, 0], [10, 0, 0], [10, 0, -10]] },
    ]);
    // 2 segments * 2 directions = 4 directed walking edges
    expect(graph.edges.size).toBe(4);
    const outgoingCount = [...graph.edges.values()].filter((e) => e.outgoing.length > 0).length;
    expect(outgoingCount).toBeGreaterThanOrEqual(2);
  });

  it('builds two instanced meshes (trunks + foliage) for trees in Three.js Y-up space', () => {
    const group = createInstancedTreesGroup([
      { x: 5, y: 0, z: -8, height: 10, radius: 3.5, kind: 0 },
      { x: -12, y: 0.5, z: 4, height: 7, radius: 2.5, kind: 1 },
    ]);
    expect(group).not.toBeNull();
    const meshes = group!.children.filter((c) => (c as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
    expect(meshes.length).toBe(2);
    expect(meshes[0]!.count).toBe(2);
    expect(meshes[1]!.count).toBe(2);
  });

  it('normalizes both Y-up/+Z-forward and Z-up/+X-forward car GLBs to upright +Z-forward grounded wrappers', () => {
    // 1. Kenney style (sedan: width=1.5 X, height=1.45 Y, length=2.55 Z, +Z front, +Y up)
    const kenney = new THREE.Group();
    const kenneyBox = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.45, 2.55));
    kenneyBox.position.set(0, 0.725, 0);
    kenney.add(kenneyBox);
    const kenneyFront = new THREE.Vector3(0, 0.5, 1.275);
    const kenneyUp = new THREE.Vector3(0, 1.45, 0);
    const kw = normalizeCarModel(kenney, 4.3);
    kw.updateMatrixWorld(true);
    const kb = new THREE.Box3().setFromObject(kw);
    const ks = new THREE.Vector3();
    kb.getSize(ks);
    expect(ks.z).toBeCloseTo(4.3, 2);
    expect(ks.x).toBeLessThan(ks.z);
    expect(ks.y).toBeLessThan(ks.z);
    expect(kb.min.y).toBeCloseTo(0, 3);
    const kfWorld = kenneyFront.clone().applyMatrix4(kenney.matrixWorld).normalize();
    const kuWorld = kenneyUp.clone().applyMatrix4(kenney.matrixWorld).normalize();
    expect(kfWorld.z).toBeGreaterThan(0.8);
    expect(kuWorld.y).toBeGreaterThan(0.99);

    // 2. Custom Blender style (audi-a3: length=4.34 X, width=1.82 Y, height=1.46 Z, +X front, +Z up)
    const custom = new THREE.Group();
    const customBox = new THREE.Mesh(new THREE.BoxGeometry(4.34, 1.82, 1.46));
    customBox.position.set(0, 0, 0.73);
    custom.add(customBox);
    const customFront = new THREE.Vector3(2.17, 0, 0);
    const customUp = new THREE.Vector3(0, 0, 1.46);
    const cw = normalizeCarModel(custom, 4.34);
    cw.updateMatrixWorld(true);
    const cb = new THREE.Box3().setFromObject(cw);
    const cs = new THREE.Vector3();
    cb.getSize(cs);
    expect(cs.z).toBeCloseTo(4.34, 2);
    expect(cs.x).toBeCloseTo(1.82, 2);
    expect(cs.y).toBeCloseTo(1.46, 2);
    expect(cb.min.y).toBeCloseTo(0, 3);
    const cfWorld = customFront.clone().applyMatrix4(custom.matrixWorld);
    const cuWorld = customUp.clone().applyMatrix4(custom.matrixWorld);
    expect(cfWorld.z).toBeCloseTo(2.17, 2);
    expect(cuWorld.y).toBeCloseTo(1.46, 2);

    // 3. Verify heading rotation maps +Z nose to North (-Z) at heading=0 and East (+X) at heading=pi/2
    const forward = new THREE.Vector3(0, 0, 1);
    cw.rotation.set(0, Math.PI - 0, 0);
    cw.updateMatrixWorld(true);
    const north = forward.clone().applyQuaternion(cw.quaternion);
    expect(north.x).toBeCloseTo(0, 3);
    expect(north.z).toBeCloseTo(-1, 3);

    cw.rotation.set(0, Math.PI - Math.PI / 2, 0);
    cw.updateMatrixWorld(true);
    const east = forward.clone().applyQuaternion(cw.quaternion);
    expect(east.x).toBeCloseTo(1, 3);
    expect(east.z).toBeCloseTo(0, 3);
    // 4. Verify forwardSign = -1 flips a -Z-front Y-up car so its nose faces +Z
    const flipped = new THREE.Group();
    const flippedBox = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.4, 4.5));
    flippedBox.position.set(0, 0.7, 0);
    flipped.add(flippedBox);
    const flippedFront = new THREE.Vector3(0, 0.5, -2.25);
    const fw = normalizeCarModel(flipped, 4.5, -1);
    fw.updateMatrixWorld(true);
    const ffWorld = flippedFront.clone().applyMatrix4(flipped.matrixWorld).normalize();
    expect(ffWorld.z).toBeGreaterThan(0.8);
  });

  it('computes pedestrian dodge/duck reaction only when drone buzzes inside radius', () => {
    expect(computePedestrianDroneReaction(0, 0, 1, 50, 0, 5)).toBeNull();
    const close = computePedestrianDroneReaction(5, 0, 1, 0, 0, 1);
    expect(close).not.toBeNull();
    expect(close!.offsetX).toBeGreaterThan(0); // Steps away from drone at x=0
    expect(close!.duckScaleY).toBeLessThan(1); // Ducks down slightly
    expect(close!.heading).toBeCloseTo(-Math.PI / 2, 2); // Faces drone at -X
  });
});
