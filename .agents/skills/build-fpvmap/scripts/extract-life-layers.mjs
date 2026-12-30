#!/usr/bin/env node
/**
 * Generic living-world extractor for .fpvmap v1 build directories.
 *
 * Reads collision.glb (or world.glb), finds flat road/walkway meshes by name,
 * computes each segment's principal horizontal axis + surface height Y using
 * upward-facing triangles, optionally derives parallel sidewalks along roads,
 * and writes roads.json and paths.json compatible with FpvMapLivingWorld.
 *
 * Usage:
 *   node extract-life-layers.mjs --dir <build-dir> [--glb collision.glb]
 *     [--auto-sidewalks] [--sidewalk-offset 5.5] [--max-roads 600] [--max-paths 800]
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_ROAD_RE = /(road|street|_rd\d|highway|hwy|freeway|fwy|bridge|brig|avenue|blvd|junction|interchange)/i;
const DEFAULT_ROAD_EXCLUDE_RE = /(grave|buil|house|shop|sign|pole|lamp|rail|wall|fence|roof|prop|shadow|alpha|lod|water)/i;
const DEFAULT_PATH_RE = /(sidewalk|walkway|pavement|pier|footpath|promenade|plaza|courtyard|alley|boardwalk)/i;
const DEFAULT_PATH_EXCLUDE_RE = /(sign|pole|lamp|rail|roof|prop|shadow|lod|water)/i;

function parseArgs(argv) {
  const args = {
    glb: 'collision.glb',
    autoSidewalks: false,
    sidewalkOffset: 5.2,
    maxRoads: 600,
    maxPaths: 800,
    minLength: 10,
    maxLength: 260,
    stitchRadius: 10,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--dir') args.dir = argv[++i];
    else if (k === '--glb') args.glb = argv[++i];
    else if (k === '--auto-sidewalks') args.autoSidewalks = true;
    else if (k === '--sidewalk-offset') args.sidewalkOffset = Number(argv[++i]);
    else if (k === '--max-roads') args.maxRoads = Number(argv[++i]);
    else if (k === '--max-paths') args.maxPaths = Number(argv[++i]);
    else if (k === '--min-length') args.minLength = Number(argv[++i]);
    else if (k === '--max-length') args.maxLength = Number(argv[++i]);
    else if (k === '--stitch-radius') args.stitchRadius = Number(argv[++i]);
  }
  return args;
}

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString('ascii', 0, 4) !== 'glTF' || buf.readUInt32LE(4) !== 2) {
    throw new Error(`Invalid GLB 2.0: ${filePath}`);
  }
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
  const binOff = 20 + jsonLen;
  const hasBin = binOff + 8 <= buf.length && buf.readUInt32LE(binOff + 4) === 0x004e4942;
  const bin = hasBin ? buf.subarray(binOff + 8, binOff + 8 + buf.readUInt32LE(binOff)) : Buffer.alloc(0);
  return { gltf, bin };
}

function readAccessorPositions(gltf, bin, accIdx) {
  const acc = gltf.accessors?.[accIdx];
  if (!acc || acc.type !== 'VEC3' || acc.componentType !== 5126) return null;
  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = bv.byteStride ?? 12;
  const count = acc.count;
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = start + i * stride;
    out[i * 3] = bin.readFloatLE(o);
    out[i * 3 + 1] = bin.readFloatLE(o + 4);
    out[i * 3 + 2] = bin.readFloatLE(o + 8);
  }
  return out;
}

function computeLocalMatrix(node) {
  if (node.matrix && node.matrix.length === 16) {
    return Float64Array.from(node.matrix);
  }
  const t = node.translation ?? [0, 0, 0];
  const q = node.rotation ?? [0, 0, 0, 1];
  const s = node.scale ?? [1, 1, 1];
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return Float64Array.from([
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ]);
}

function mulMat4(a, b) {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function buildWorldMatrices(gltf) {
  const nodes = gltf.nodes ?? [];
  const parent = new Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) {
    for (const ch of nodes[i].children ?? []) parent[ch] = i;
  }
  const cache = new Array(nodes.length).fill(null);
  const get = (i) => {
    if (cache[i]) return cache[i];
    const local = computeLocalMatrix(nodes[i]);
    const p = parent[i];
    cache[i] = p >= 0 ? mulMat4(get(p), local) : local;
    return cache[i];
  };
  for (let i = 0; i < nodes.length; i++) get(i);
  return cache;
}

function median(arr) {
  const sorted = arr.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * 0.5)];
}

function simplifyPolyline(points, tol = 0.45) {
  if (points.length <= 2) return points;
  const kept = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = kept[kept.length - 1];
    const curr = points[i];
    const next = points[i + 1];
    const vx = next[0] - prev[0];
    const vz = next[2] - prev[2];
    const len = Math.hypot(vx, vz) || 1;
    const dist = Math.abs((curr[0] - prev[0]) * vz - (curr[2] - prev[2]) * vx) / len;
    const dy = Math.abs(curr[1] - (prev[1] + next[1]) * 0.5);
    if (dist > tol || dy > 0.35) kept.push(curr);
  }
  kept.push(points[points.length - 1]);
  return kept;
}

function offsetPolyline(points, offset, yLift = 0.12) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const vx = next[0] - prev[0];
    const vz = next[2] - prev[2];
    const len = Math.hypot(vx, vz) || 1;
    const nx = -vz / len;
    const nz = vx / len;
    const p = points[i];
    out.push([
      +(p[0] + nx * offset).toFixed(2),
      +(p[1] + yLift).toFixed(2),
      +(p[2] + nz * offset).toFixed(2),
    ]);
  }
  return out;
}

function extractSegmentFromNode(gltf, bin, node, mat, minLen, maxLen) {
  const mesh = gltf.meshes?.[node.mesh];
  if (!mesh) return null;
  const xs = [];
  const ys = [];
  const zs = [];

  for (const prim of mesh.primitives ?? []) {
    const posIdx = prim.attributes?.POSITION;
    if (posIdx == null) continue;
    const pos = readAccessorPositions(gltf, bin, posIdx);
    if (!pos) continue;
    const count = pos.length / 3;
    const step = count > 600 ? Math.ceil(count / 600) : 1;
    for (let i = 0; i < count; i += step) {
      const lx = pos[i * 3], ly = pos[i * 3 + 1], lz = pos[i * 3 + 2];
      const wx = mat[0] * lx + mat[4] * ly + mat[8] * lz + mat[12];
      const wy = mat[1] * lx + mat[5] * ly + mat[9] * lz + mat[13];
      const wz = mat[2] * lx + mat[6] * ly + mat[10] * lz + mat[14];
      xs.push(wx);
      ys.push(wy);
      zs.push(wz);
    }
  }
  if (xs.length < 4) return null;

  let mx = 0, mz = 0;
  for (let i = 0; i < xs.length; i++) { mx += xs[i]; mz += zs[i]; }
  mx /= xs.length;
  mz /= xs.length;

  // 2x2 XZ covariance -> principal direction axis
  let cxx = 0, czz = 0, cxz = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i] - mx;
    const dz = zs[i] - mz;
    cxx += dx * dx;
    czz += dz * dz;
    cxz += dx * dz;
  }
  const angle = 0.5 * Math.atan2(2 * cxz, cxx - czz);
  const dx = Math.cos(angle);
  const dz = Math.sin(angle);
  const nx = -dz;
  const nz = dx;

  let minT = Infinity, maxT = -Infinity;
  let minS = Infinity, maxS = -Infinity;
  const ts = new Float64Array(xs.length);
  const ss = new Float64Array(xs.length);
  for (let i = 0; i < xs.length; i++) {
    const rx = xs[i] - mx;
    const rz = zs[i] - mz;
    const t = rx * dx + rz * dz;
    const s = rx * nx + rz * nz;
    ts[i] = t;
    ss[i] = s;
    if (t < minT) minT = t;
    if (t > maxT) maxT = t;
    if (s < minS) minS = s;
    if (s > maxS) maxS = s;
  }
  const length = maxT - minT;
  const width = maxS - minS;
  if (!Number.isFinite(length) || length < minLen || length > maxLen) return null;
  // Reject huge square terrain/plaza chunks that are not linear road strips.
  if (width > 34 && width > length * 0.72) return null;

  // Slice along the principal axis into local bins so curved ramps and S-bends
  // follow the actual road surface instead of cutting a straight chord across grass.
  const binCount = Math.max(2, Math.min(12, Math.round(length / 16) + 1));
  const bins = Array.from({ length: binCount }, () => ({ t: [], s: [], y: [] }));
  for (let i = 0; i < xs.length; i++) {
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor(((ts[i] - minT) / length) * binCount)));
    bins[idx].t.push(ts[i]);
    bins[idx].s.push(ss[i]);
    bins[idx].y.push(ys[i]);
  }

  const rawPoints = [];
  for (let b = 0; b < binCount; b++) {
    const binData = bins[b];
    if (binData.s.length < 2) continue;
    const tVal = b === 0
      ? Math.min(...binData.t)
      : b === binCount - 1
        ? Math.max(...binData.t)
        : median(binData.t);
    const sVal = median(binData.s);
    const yVal = median(binData.y);
    rawPoints.push([
      +(mx + dx * tVal + nx * sVal).toFixed(2),
      +yVal.toFixed(2),
      +(mz + dz * tVal + nz * sVal).toFixed(2),
    ]);
  }

  if (rawPoints.length < 2) {
    const surfY = median(ys);
    rawPoints.length = 0;
    rawPoints.push(
      [+(mx + dx * minT).toFixed(2), +surfY.toFixed(2), +(mz + dz * minT).toFixed(2)],
      [+(mx + dx * maxT).toFixed(2), +surfY.toFixed(2), +(mz + dz * maxT).toFixed(2)],
    );
  }

  const points = simplifyPolyline(rawPoints);
  return { points, dx, dz, length };
}

function classifyRoad(name) {
  if (/(freeway|fwy|highway|hwy|interchange)/i.test(name)) return 'motorway';
  if (/(avenue|blvd|bridge|brig)/i.test(name)) return 'primary';
  return 'secondary';
}

function shouldSkipAutoSidewalks(name, roadClass) {
  return roadClass === 'motorway' || /(freeway|fwy|highway|hwy|interchange|bridge|brig|ramp)/i.test(name);
}

/**
 * Clusters nearby road/path segment endpoints within `radius` (and similar elevation)
 * into shared intersection coordinates so RoadGraph/WalkingGraph connect multi-block routes.
 */
function stitchEndpoints(segments, radius) {
  if (!radius || radius <= 0 || segments.length === 0) return 0;
  const rSq = radius * radius;
  const clusters = [];
  const snap = (pt) => {
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      const dx = pt[0] - c.x;
      const dz = pt[2] - c.z;
      if (dx * dx + dz * dz <= rSq && Math.abs(pt[1] - c.y) <= 2.5) {
        c.sx += pt[0]; c.sy += pt[1]; c.sz += pt[2]; c.n++;
        c.x = c.sx / c.n; c.y = c.sy / c.n; c.z = c.sz / c.n;
        return c;
      }
    }
    const c = { x: pt[0], y: pt[1], z: pt[2], sx: pt[0], sy: pt[1], sz: pt[2], n: 1 };
    clusters.push(c);
    return c;
  };
  const assigned = segments.map((s) => ({
    a: snap(s.points[0]),
    b: snap(s.points[s.points.length - 1]),
    s,
  }));
  let joined = 0;
  for (const { a, b, s } of assigned) {
    if (a === b) continue;
    s.points[0] = [+a.x.toFixed(2), +a.y.toFixed(2), +a.z.toFixed(2)];
    s.points[s.points.length - 1] = [+b.x.toFixed(2), +b.y.toFixed(2), +b.z.toFixed(2)];
    if (a.n > 1) joined++;
    if (b.n > 1) joined++;
  }
  return joined;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) {
    console.error('Usage: node extract-life-layers.mjs --dir <build-dir> [--glb collision.glb] [--auto-sidewalks]');
    process.exit(1);
  }
  const glbPath = path.join(path.resolve(args.dir), args.glb);
  if (!fs.existsSync(glbPath)) throw new Error(`Missing GLB: ${glbPath}`);

  const { gltf, bin } = readGlb(glbPath);
  const worldMats = buildWorldMatrices(gltf);
  const nodes = gltf.nodes ?? [];

  const roads = [];
  const paths = [];

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.mesh == null || !node.name) continue;
    const isRoad = DEFAULT_ROAD_RE.test(node.name) && !DEFAULT_ROAD_EXCLUDE_RE.test(node.name);
    const isPath = !isRoad && DEFAULT_PATH_RE.test(node.name) && !DEFAULT_PATH_EXCLUDE_RE.test(node.name);
    if (!isRoad && !isPath) continue;

    const seg = extractSegmentFromNode(gltf, bin, node, worldMats[i], args.minLength, args.maxLength);
    if (!seg) continue;

    if (isRoad && roads.length < args.maxRoads) {
      const roadClass = classifyRoad(node.name);
      roads.push({
        id: `rd_${roads.length}`,
        points: seg.points,
        roadClass,
        oneway: 0,
      });
      if (args.autoSidewalks && !shouldSkipAutoSidewalks(node.name, roadClass) && paths.length < args.maxPaths) {
        const off = args.sidewalkOffset;
        for (const side of [-1, 1]) {
          if (paths.length >= args.maxPaths) break;
          paths.push({
            id: `sw_${paths.length}`,
            points: offsetPolyline(seg.points, off * side, 0.12),
          });
        }
      }
    } else if (isPath && paths.length < args.maxPaths) {
      paths.push({
        id: `pw_${paths.length}`,
        points: seg.points.map(([x, y, z]) => [x, +(y + 0.1).toFixed(2), z]),
      });
    }
  }

  const stitchedRoadEnds = stitchEndpoints(roads, args.stitchRadius);
  const stitchedPathEnds = stitchEndpoints(paths, Math.min(args.stitchRadius, 14));

  const outDir = path.resolve(args.dir);
  fs.writeFileSync(path.join(outDir, 'roads.json'), JSON.stringify(roads));
  fs.writeFileSync(path.join(outDir, 'paths.json'), JSON.stringify(paths));
  console.log(JSON.stringify({
    ok: true,
    dir: outDir,
    roads: roads.length,
    paths: paths.length,
    stitchedRoadEnds,
    stitchedPathEnds,
  }, null, 2));
}

main();
