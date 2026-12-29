import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const encoder = new TextEncoder();

// IEEE 802.3 CRC-32 for spec-compliant STORE ZIP
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function createStoreZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const cdOffset = offset;
  const cdSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const out = new Uint8Array(cdOffset + cdSize + eocd.length);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

/** Append an axis-aligned box [cx, cy, cz] with full extents [sx, sy, sz] in y-up-meters. */
function makeBoxGeometry(cx, cy, cz, sx, sy, sz) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const x0 = cx - hx, x1 = cx + hx;
  const y0 = cy - hy, y1 = cy + hy;
  const z0 = cz - hz, z1 = cz + hz;

  const faces = [
    // +Y top
    { n: [0, 1, 0], v: [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]] },
    // -Y bottom
    { n: [0, -1, 0], v: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]] },
    // +X east
    { n: [1, 0, 0], v: [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]] },
    // -X west
    { n: [-1, 0, 0], v: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]] },
    // +Z south
    { n: [0, 0, 1], v: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] },
    // -Z north
    { n: [0, 0, -1], v: [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]] },
  ];

  const positions = [];
  const normals = [];
  const indices = [];
  let base = 0;
  for (const f of faces) {
    for (const p of f.v) {
      positions.push(p[0], p[1], p[2]);
      normals.push(f.n[0], f.n[1], f.n[2]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    base += 4;
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
    min: [x0, y0, z0],
    max: [x1, y1, z1],
  };
}

function buildSampleGlb() {
  const materials = [
    { name: 'PlazaGround', pbrMetallicRoughness: { baseColorFactor: [0.34, 0.36, 0.39, 1], roughnessFactor: 0.92, metallicFactor: 0.0 } },
    { name: 'WarmConcrete', pbrMetallicRoughness: { baseColorFactor: [0.76, 0.72, 0.65, 1], roughnessFactor: 0.82, metallicFactor: 0.05 } },
    { name: 'SlateTower', pbrMetallicRoughness: { baseColorFactor: [0.32, 0.39, 0.47, 1], roughnessFactor: 0.55, metallicFactor: 0.2 } },
    { name: 'TerracottaBlock', pbrMetallicRoughness: { baseColorFactor: [0.72, 0.43, 0.32, 1], roughnessFactor: 0.78, metallicFactor: 0.0 } },
    { name: 'ArchAccent', pbrMetallicRoughness: { baseColorFactor: [0.92, 0.68, 0.36, 1], roughnessFactor: 0.48, metallicFactor: 0.15 } },
  ];

  // Boxes in y-up-meters (North = -Z, East = +X, Up = +Y)
  const parts = [
    // Ground plaza (200m x 200m, top at y = 0)
    { name: 'GroundPlaza', mat: 0, box: [0, -0.5, 0, 200, 1, 200] },
    // East building (rooftop spawn target at y = 14)
    { name: 'EastBuilding', mat: 1, box: [24, 7, 0, 16, 14, 24] },
    // West tower (tall landmark)
    { name: 'WestTower', mat: 2, box: [-26, 14, -4, 16, 28, 16] },
    // North-East block
    { name: 'NorthEastBlock', mat: 3, box: [22, 9, -34, 18, 18, 16] },
    // North-West block
    { name: 'NorthWestBlock', mat: 1, box: [-22, 6, -34, 18, 12, 16] },
    // Central fly-through archway ahead of courtyard spawn (y clearance = 6m)
    { name: 'ArchPillarLeft', mat: 4, box: [-7, 4, -8, 2.5, 8, 4] },
    { name: 'ArchPillarRight', mat: 4, box: [7, 4, -8, 2.5, 8, 4] },
    { name: 'ArchBridgeTop', mat: 4, box: [0, 7.25, -8, 16.5, 2.5, 4.4] },
  ];

  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  const meshes = [];
  const nodes = [];
  let byteOffset = 0;

  function appendBuffer(typedArray, target) {
    const raw = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    const pad = (4 - (raw.byteLength % 4)) % 4;
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: raw.byteLength,
      ...(target ? { target } : {}),
    });
    chunks.push(raw);
    if (pad > 0) chunks.push(new Uint8Array(pad));
    byteOffset += raw.byteLength + pad;
    return viewIndex;
  }

  for (const p of parts) {
    const g = makeBoxGeometry(...p.box);
    const posView = appendBuffer(g.positions, 34962);
    const nrmView = appendBuffer(g.normals, 34962);
    const idxView = appendBuffer(g.indices, 34963);

    const posAcc = accessors.length;
    accessors.push({
      bufferView: posView,
      componentType: 5126,
      count: g.positions.length / 3,
      type: 'VEC3',
      min: g.min,
      max: g.max,
    });
    const nrmAcc = accessors.length;
    accessors.push({
      bufferView: nrmView,
      componentType: 5126,
      count: g.normals.length / 3,
      type: 'VEC3',
    });
    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxView,
      componentType: 5123,
      count: g.indices.length,
      type: 'SCALAR',
    });

    const meshIdx = meshes.length;
    meshes.push({
      name: p.name,
      primitives: [{
        attributes: { POSITION: posAcc, NORMAL: nrmAcc },
        indices: idxAcc,
        material: p.mat,
      }],
    });
    nodes.push({ name: p.name, mesh: meshIdx });
  }

  const binBuffer = new Uint8Array(byteOffset);
  let cursor = 0;
  for (const c of chunks) {
    binBuffer.set(c, cursor);
    cursor += c.byteLength;
  }

  const gltf = {
    asset: { version: '2.0', generator: 'satellite-drone-simulator sample builder' },
    scene: 0,
    scenes: [{ name: 'SampleCourtyard', nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binBuffer.byteLength }],
  };

  const jsonBytes = encoder.encode(JSON.stringify(gltf));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonChunkLen = jsonBytes.byteLength + jsonPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binBuffer.byteLength;

  const glb = new Uint8Array(totalLen);
  const view = new DataView(glb.buffer);
  // Header
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  // JSON chunk
  view.setUint32(12, jsonChunkLen, true);
  view.setUint32(16, 0x4e4f534a, true); // 'JSON'
  glb.set(jsonBytes, 20);
  for (let i = 0; i < jsonPad; i++) glb[20 + jsonBytes.byteLength + i] = 0x20;
  // BIN chunk
  const binHeaderOffset = 20 + jsonChunkLen;
  view.setUint32(binHeaderOffset, binBuffer.byteLength, true);
  view.setUint32(binHeaderOffset + 4, 0x004e4942, true); // 'BIN\0'
  glb.set(binBuffer, binHeaderOffset + 8);
  return glb;
}

export function buildSampleFpvMap() {
  const manifest = {
    formatVersion: 1,
    id: 'sample-courtyard',
    name: 'Sample Courtyard',
    description: 'Compact procedural courtyard with multi-story buildings and a fly-through archway.',
    author: 'Satellite Drone Simulator',
    license: 'CC0-1.0',
    attribution: 'Procedural sample geometry (CC0-1.0).',
    coordinateSystem: 'y-up-meters',
    bounds: {
      min: [-100, 0, -100],
      max: [100, 80, 100],
    },
    spawns: [
      {
        id: 'courtyard',
        name: 'Central Courtyard',
        position: [0, 3, 22],
        headingDeg: 0,
      },
      {
        id: 'rooftop',
        name: 'East Rooftop',
        position: [24, 16, 0],
        headingDeg: 270,
      },
    ],
    environment: {
      skyColor: '#6f9fd6',
      horizonColor: '#d7e4f2',
      groundColor: '#3a3d42',
      sunDirection: [0.45, 0.78, 0.42],
      sunColor: '#fff5e4',
      sunIntensity: 2.6,
      ambientIntensity: 0.8,
      fogNear: 140,
      fogFar: 650,
    },
    assets: {
      world: 'world.glb',
    },
  };

  const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2));
  const worldGlb = buildSampleGlb();
  return createStoreZip([
    { name: 'manifest.json', data: manifestBytes },
    { name: 'world.glb', data: worldGlb },
  ]);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const outPath = process.argv[2] || path.resolve('tmp/sample-courtyard.fpvmap');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const bytes = buildSampleFpvMap();
  fs.writeFileSync(outPath, bytes);
  console.log(`Built ${outPath} (${bytes.byteLength} bytes)`);
}
