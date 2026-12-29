import type { DroneState, Vector3 } from '../../core/physics/types';
import { createContactPlane, type ContactPlane } from '../../core/physics/SurfaceContact';
import type { ContactFrame } from '../backend/IWorldBackend';

const MAX_PLANES = 8;
const DEFAULT_CELL_SIZE = 4;

interface CandidateContact {
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  distSq: number;
  planeRadius: number;
}

function cellKey3(ix: number, iy: number, iz: number): string {
  return `${ix},${iy},${iz}`;
}

function cellKey2(ix: number, iy: number): string {
  return `${ix},${iy}`;
}

/**
 * Exact closest point on triangle ABC to point P (Ericson, Real-Time Collision Detection §5.1.5).
 * Writes result into out[0..2].
 */
function closestPointOnTriangle(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  out: Float64Array,
): void {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    out[0] = ax; out[1] = ay; out[2] = az;
    return;
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    out[0] = bx; out[1] = by; out[2] = bz;
    return;
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out[0] = ax + v * abx; out[1] = ay + v * aby; out[2] = az + v * abz;
    return;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    out[0] = cx; out[1] = cy; out[2] = cz;
    return;
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    out[0] = ax + w * acx; out[1] = ay + w * acy; out[2] = az + w * acz;
    return;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    out[0] = bx + w * (cx - bx); out[1] = by + w * (cy - by); out[2] = bz + w * (cz - bz);
    return;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  out[0] = ax + abx * v + acx * w;
  out[1] = ay + aby * v + acy * w;
  out[2] = az + abz * v + acz * w;
}

/**
 * Downward vertical ray test at (qx, qy) from z <= maxZ against triangle ABC in ENU.
 * Returns intersection Z or -Infinity if missed.
 */
function rayDownTriangleZ(
  qx: number, qy: number, maxZ: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const v0x = cx - ax, v0y = cy - ay;
  const v1x = bx - ax, v1y = by - ay;
  const v2x = qx - ax, v2y = qy - ay;

  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;

  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-10) return -Infinity;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  if (u < -1e-5 || u > 1 + 1e-5) return -Infinity;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  if (v < -1e-5 || u + v > 1 + 1e-5) return -Infinity;

  const z = az + u * (cz - az) + v * (bz - az);
  return z <= maxZ + 0.05 ? z : -Infinity;
}

export class MeshCollider {
  readonly triangleCount: number;
  private readonly verts: Float32Array;
  private readonly fallbackFloorZ: number;
  private readonly invCell: number;
  private readonly grid3 = new Map<string, number[]>();
  private readonly grid2 = new Map<string, number[]>();
  private readonly visitedStamp: Uint32Array;
  private stamp = 0;

  private readonly pool: ContactPlane[] = Array.from({ length: MAX_PLANES }, () => createContactPlane());
  private readonly activePlanes: ContactPlane[] = [];
  private readonly candidates: CandidateContact[] = Array.from({ length: 32 }, () => ({
    px: 0, py: 0, pz: 0, nx: 0, ny: 0, nz: 1, distSq: Infinity, planeRadius: 2,
  }));
  private readonly closestBuf = new Float64Array(3);
  private readonly resultFrame: {
    planes: ContactPlane[];
    groundHeight: number | null;
    overlap: boolean;
  } = { planes: [], groundHeight: null, overlap: false };

  constructor(
    trianglesEnu: Float32Array,
    fallbackFloorZ: number,
    cellSize = DEFAULT_CELL_SIZE,
  ) {
    this.verts = trianglesEnu;
    this.triangleCount = Math.floor(trianglesEnu.length / 9);
    this.fallbackFloorZ = fallbackFloorZ;
    this.invCell = 1 / Math.max(0.5, cellSize);
    this.visitedStamp = new Uint32Array(this.triangleCount);

    for (let t = 0; t < this.triangleCount; t++) {
      const i = t * 9;
      const ax = trianglesEnu[i]!, ay = trianglesEnu[i + 1]!, az = trianglesEnu[i + 2]!;
      const bx = trianglesEnu[i + 3]!, by = trianglesEnu[i + 4]!, bz = trianglesEnu[i + 5]!;
      const cx = trianglesEnu[i + 6]!, cy = trianglesEnu[i + 7]!, cz = trianglesEnu[i + 8]!;

      // Skip degenerate zero-area triangles
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      if (nx * nx + ny * ny + nz * nz < 1e-10) continue;

      const minX = Math.floor(Math.min(ax, bx, cx) * this.invCell);
      const maxX = Math.floor(Math.max(ax, bx, cx) * this.invCell);
      const minY = Math.floor(Math.min(ay, by, cy) * this.invCell);
      const maxY = Math.floor(Math.max(ay, by, cy) * this.invCell);
      const minZ = Math.floor(Math.min(az, bz, cz) * this.invCell);
      const maxZ = Math.floor(Math.max(az, bz, cz) * this.invCell);

      // Guard against gigantic single triangles creating millions of cells: clamp span per axis
      const sx0 = minX, sx1 = Math.min(maxX, minX + 128);
      const sy0 = minY, sy1 = Math.min(maxY, minY + 128);
      const sz0 = minZ, sz1 = Math.min(maxZ, minZ + 64);

      for (let ix = sx0; ix <= sx1; ix++) {
        for (let iy = sy0; iy <= sy1; iy++) {
          const k2 = cellKey2(ix, iy);
          let col = this.grid2.get(k2);
          if (!col) { col = []; this.grid2.set(k2, col); }
          col.push(t);
          for (let iz = sz0; iz <= sz1; iz++) {
            const k3 = cellKey3(ix, iy, iz);
            let bucket = this.grid3.get(k3);
            if (!bucket) { bucket = []; this.grid3.set(k3, bucket); }
            bucket.push(t);
          }
        }
      }
    }
  }

  getFallbackGroundHeight(): number {
    return this.fallbackFloorZ;
  }

  private nextStamp(): number {
    this.stamp++;
    if (this.stamp === 0xffffffff) {
      this.visitedStamp.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }

  private sampleGroundHeight(x: number, y: number, maxZ: number): number | null {
    const ix = Math.floor(x * this.invCell);
    const iy = Math.floor(y * this.invCell);
    const col = this.grid2.get(cellKey2(ix, iy));
    if (!col || col.length === 0) return null;

    let bestZ = -Infinity;
    const v = this.verts;
    for (let k = 0; k < col.length; k++) {
      const i = col[k]! * 9;
      const z = rayDownTriangleZ(
        x, y, maxZ,
        v[i]!, v[i + 1]!, v[i + 2]!,
        v[i + 3]!, v[i + 4]!, v[i + 5]!,
        v[i + 6]!, v[i + 7]!, v[i + 8]!,
      );
      if (z > bestZ) bestZ = z;
    }
    return Number.isFinite(bestZ) ? bestZ : null;
  }

  private minDistanceSqAt(px: number, py: number, pz: number, searchRadius: number): number {
    const stamp = this.nextStamp();
    const minX = Math.floor((px - searchRadius) * this.invCell);
    const maxX = Math.floor((px + searchRadius) * this.invCell);
    const minY = Math.floor((py - searchRadius) * this.invCell);
    const maxY = Math.floor((py + searchRadius) * this.invCell);
    const minZ = Math.floor((pz - searchRadius) * this.invCell);
    const maxZ = Math.floor((pz + searchRadius) * this.invCell);

    let minDistSq = Infinity;
    const v = this.verts;
    const closest = this.closestBuf;

    for (let ix = minX; ix <= maxX; ix++) {
      for (let iy = minY; iy <= maxY; iy++) {
        for (let iz = minZ; iz <= maxZ; iz++) {
          const bucket = this.grid3.get(cellKey3(ix, iy, iz));
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const t = bucket[k]!;
            if (this.visitedStamp[t] === stamp) continue;
            this.visitedStamp[t] = stamp;

            const i = t * 9;
            closestPointOnTriangle(
              px, py, pz,
              v[i]!, v[i + 1]!, v[i + 2]!,
              v[i + 3]!, v[i + 4]!, v[i + 5]!,
              v[i + 6]!, v[i + 7]!, v[i + 8]!,
              closest,
            );
            const dx = px - closest[0]!;
            const dy = py - closest[1]!;
            const dz = pz - closest[2]!;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < minDistSq) minDistSq = d2;
          }
        }
      }
    }
    return minDistSq;
  }

  prepareContacts(state: DroneState, contactRadius: number, wallDt: number): ContactFrame {
    const px = state.position.x;
    const py = state.position.y;
    const pz = state.position.z;
    const speed = Math.hypot(state.velocity.x, state.velocity.y, state.velocity.z);
    const queryRadius = contactRadius + Math.max(0.6, speed * wallDt * 2.5);
    const queryRadiusSq = queryRadius * queryRadius;

    const stamp = this.nextStamp();
    const minX = Math.floor((px - queryRadius) * this.invCell);
    const maxX = Math.floor((px + queryRadius) * this.invCell);
    const minY = Math.floor((py - queryRadius) * this.invCell);
    const maxY = Math.floor((py + queryRadius) * this.invCell);
    const minZ = Math.floor((pz - queryRadius) * this.invCell);
    const maxZ = Math.floor((pz + queryRadius) * this.invCell);

    let candidateCount = 0;
    let minDistSq = Infinity;
    const v = this.verts;
    const closest = this.closestBuf;

    for (let ix = minX; ix <= maxX; ix++) {
      for (let iy = minY; iy <= maxY; iy++) {
        for (let iz = minZ; iz <= maxZ; iz++) {
          const bucket = this.grid3.get(cellKey3(ix, iy, iz));
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const t = bucket[k]!;
            if (this.visitedStamp[t] === stamp) continue;
            this.visitedStamp[t] = stamp;

            const i = t * 9;
            const ax = v[i]!, ay = v[i + 1]!, az = v[i + 2]!;
            const bx = v[i + 3]!, by = v[i + 4]!, bz = v[i + 5]!;
            const cx = v[i + 6]!, cy = v[i + 7]!, cz = v[i + 8]!;

            closestPointOnTriangle(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, closest);
            const qx = closest[0]!, qy = closest[1]!, qz = closest[2]!;
            const dx = px - qx, dy = py - qy, dz = pz - qz;
            const distSq = dx * dx + dy * dy + dz * dz;
            if (distSq > queryRadiusSq) continue;
            if (distSq < minDistSq) minDistSq = distSq;

            // Compute face unit normal, then orient double-sided toward the approaching drone.
            const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
            const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
            let nx = e1y * e2z - e1z * e2y;
            let ny = e1z * e2x - e1x * e2z;
            let nz = e1x * e2y - e1y * e2x;
            const nLen = Math.hypot(nx, ny, nz);
            if (nLen < 1e-8) continue;
            nx /= nLen; ny /= nLen; nz /= nLen;

            const sideDot = dx * nx + dy * ny + dz * nz;
            if (sideDot < -1e-6) {
              nx = -nx; ny = -ny; nz = -nz;
            } else if (Math.abs(sideDot) <= 1e-6 && distSq > 1e-10) {
              // Edge/vertex contact nearly coplanar with face: point normal along drone - closest.
              const dLen = Math.sqrt(distSq);
              nx = dx / dLen; ny = dy / dLen; nz = dz / dLen;
            }

            // Deduplicate coplanar contacts (same normal & plane offset)
            const offset = nx * qx + ny * qy + nz * qz;
            let merged = false;
            for (let c = 0; c < candidateCount; c++) {
              const existing = this.candidates[c]!;
              const nd = existing.nx * nx + existing.ny * ny + existing.nz * nz;
              if (nd > 0.96) {
                const existingOffset = existing.nx * existing.px + existing.ny * existing.py + existing.nz * existing.pz;
                if (Math.abs(existingOffset - offset) < 0.08) {
                  if (distSq < existing.distSq) {
                    existing.px = qx; existing.py = qy; existing.pz = qz;
                    existing.nx = nx; existing.ny = ny; existing.nz = nz;
                    existing.distSq = distSq;
                  }
                  merged = true;
                  break;
                }
              }
            }

            if (!merged) {
              if (candidateCount < this.candidates.length) {
                const slot = this.candidates[candidateCount++]!;
                slot.px = qx; slot.py = qy; slot.pz = qz;
                slot.nx = nx; slot.ny = ny; slot.nz = nz;
                slot.distSq = distSq;
                slot.planeRadius = Math.max(queryRadius * 2, 2.5);
              } else {
                // Replace farthest candidate if closer
                let worstIdx = 0;
                let worstDist = this.candidates[0]!.distSq;
                for (let c = 1; c < candidateCount; c++) {
                  if (this.candidates[c]!.distSq > worstDist) {
                    worstDist = this.candidates[c]!.distSq;
                    worstIdx = c;
                  }
                }
                if (distSq < worstDist) {
                  const slot = this.candidates[worstIdx]!;
                  slot.px = qx; slot.py = qy; slot.pz = qz;
                  slot.nx = nx; slot.ny = ny; slot.nz = nz;
                  slot.distSq = distSq;
                  slot.planeRadius = Math.max(queryRadius * 2, 2.5);
                }
              }
            }
          }
        }
      }
    }

    // Insertion-sort candidates by distSq ascending (small N <= 32, zero allocations)
    for (let i = 1; i < candidateCount; i++) {
      const key = this.candidates[i]!;
      let j = i - 1;
      while (j >= 0 && this.candidates[j]!.distSq > key.distSq) {
        this.candidates[j + 1] = this.candidates[j]!;
        j--;
      }
      this.candidates[j + 1] = key;
    }

    this.activePlanes.length = 0;
    const planeCount = Math.min(candidateCount, MAX_PLANES);
    for (let i = 0; i < planeCount; i++) {
      const c = this.candidates[i]!;
      const plane = this.pool[i]!;
      plane.point.x = c.px;
      plane.point.y = c.py;
      plane.point.z = c.pz;
      plane.normal.x = c.nx;
      plane.normal.y = c.ny;
      plane.normal.z = c.nz;
      plane.radius = c.planeRadius;
      plane.minZ = undefined;
      plane.maxZ = undefined;
      this.activePlanes.push(plane);
    }

    const groundHeight = this.sampleGroundHeight(px, py, pz);
    const overlapThreshold = contactRadius * 0.15;
    this.resultFrame.planes = this.activePlanes;
    this.resultFrame.groundHeight = groundHeight;
    this.resultFrame.overlap = minDistSq < overlapThreshold * overlapThreshold;
    return this.resultFrame;
  }

  findClearPosition(candidate: Vector3, contactRadius: number, out: Vector3): boolean {
    const clearance = contactRadius + 0.35;
    const clearanceSq = clearance * clearance;

    const testPoint = (x: number, y: number, z: number): boolean => {
      if (this.minDistanceSqAt(x, y, z, clearance + 0.25) >= clearanceSq) {
        out.x = x;
        out.y = y;
        out.z = z;
        return true;
      }
      return false;
    };

    if (testPoint(candidate.x, candidate.y, candidate.z)) return true;

    const zOffsets = [0, 1, 2, 4, 8, 16];
    const rings = [0, 2, 4];
    const dirs = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [0.707, 0.707], [-0.707, 0.707], [0.707, -0.707], [-0.707, -0.707],
    ];

    for (const dz of zOffsets) {
      for (const r of rings) {
        if (r === 0) {
          if (dz > 0 && testPoint(candidate.x, candidate.y, candidate.z + dz)) return true;
        } else {
          for (const [dx, dy] of dirs) {
            if (testPoint(candidate.x + dx! * r, candidate.y + dy! * r, candidate.z + dz)) return true;
          }
        }
      }
    }

    return false;
  }
}
