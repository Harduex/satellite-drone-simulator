import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  buildEnuRoadSegments,
  buildEnuWalkingGraph,
  createInstancedTreesGroup,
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
});
