import type {
  FpvMapBounds,
  FpvMapChunkMeta,
  FpvMapEnvironment,
  FpvMapManifest,
  FpvMapPathSegment,
  FpvMapRoadSegment,
  FpvMapSpawn,
  FpvMapTree,
  ParsedFpvMap,
  ParsedFpvMapChunk,
} from './types';
import type { RoadClass } from '../../traffic/TrafficTypes';

export const MAX_FPVMAP_BYTES = 512 * 1024 * 1024;

const DEFAULT_ENVIRONMENT: FpvMapEnvironment = {
  skyColor: '#7da6d8',
  horizonColor: '#d6e2ef',
  groundColor: '#3a3d42',
  sunDirection: [0.45, 0.78, 0.42],
  sunColor: '#fff5e4',
  sunIntensity: 2.6,
  ambientIntensity: 0.7,
  fogNear: 220,
  fogFar: 1400,
};

interface ZipEntryRecord {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

// Precomputed IEEE 802.3 CRC-32 table for STORE ZIP creation.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function createStoreZip(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true); // STORE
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
  const cdSize = centralParts.reduce((sum, p) => sum + p.length, 0);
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

function readZipDirectory(bytes: Uint8Array): Map<string, ZipEntryRecord> {
  if (bytes.byteLength < 22) {
    throw new Error('File is not a valid .fpvmap archive (too small).');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocd = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let pos = bytes.byteLength - 22; pos >= minEocd; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.byteLength) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new Error('File is not a valid .fpvmap archive (missing ZIP directory).');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new Error('File is not a valid .fpvmap archive (corrupt ZIP directory).');
  }

  const entries = new Map<string, ZipEntryRecord>();
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('File is not a valid .fpvmap archive (corrupt entry header).');
    }
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    if (pos + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error('File is not a valid .fpvmap archive (entry exceeds directory bounds).');
    }
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen)).replace(/\\/g, '/');
    entries.set(name, { name, method, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    const stream = new DecompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    const writePromise = writer.write(copy).then(() => writer.close()).catch(() => {});

    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(`Archive exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MiB).`);
          }
          chunks.push(value);
        }
      }
    } finally {
      await writePromise;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }
  throw new Error('Compressed ZIP entries require DecompressionStream support.');
}

async function extractEntry(bytes: Uint8Array, record: ZipEntryRecord, maxBytes: number): Promise<Uint8Array> {
  if (record.uncompressedSize > maxBytes) {
    throw new Error(`Archive exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MiB).`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pos = record.localHeaderOffset;
  if (pos + 30 > bytes.byteLength || view.getUint32(pos, true) !== 0x04034b50) {
    throw new Error(`Corrupt local header for "${record.name}" in .fpvmap archive.`);
  }
  const nameLen = view.getUint16(pos + 26, true);
  const extraLen = view.getUint16(pos + 28, true);
  const dataStart = pos + 30 + nameLen + extraLen;
  const dataEnd = dataStart + record.compressedSize;
  if (dataEnd > bytes.byteLength) {
    throw new Error(`Truncated data for "${record.name}" in .fpvmap archive.`);
  }
  const slice = bytes.subarray(dataStart, dataEnd);
  if (record.method === 0) {
    return slice;
  }
  if (record.method === 8) {
    return inflateRaw(slice, maxBytes);
  }
  throw new Error(`Unsupported ZIP compression method ${record.method} for "${record.name}".`);
}

function assertGlbNoExternalUris(glb: Uint8Array, label: string): void {
  if (glb.byteLength < 20) return;
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) return;
  const chunkLen = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== 0x4e4f534a || 20 + chunkLen > glb.byteLength) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(glb.subarray(20, 20 + chunkLen)));
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== 'object') return;
  const doc = parsed as { buffers?: Array<{ uri?: unknown }>; images?: Array<{ uri?: unknown }> };
  for (const list of [doc.buffers, doc.images]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item.uri === 'string' && item.uri.trim().length > 0) {
        if (!item.uri.startsWith('data:')) {
          throw new Error(`GLB asset "${label}" contains forbidden external URI "${item.uri}".`);
        }
      }
    }
  }
}

function assertSafeAssetPath(path: unknown, fieldName: string): string {
  if (typeof path !== 'string' || !path.trim()) {
    throw new Error(`Invalid asset path for "${fieldName}".`);
  }
  const normalized = path.trim();
  if (
    normalized.startsWith('/') ||
    normalized.startsWith('\\') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalized) ||
    normalized.split(/[\\/]/).some((seg) => seg === '..' || seg === '.')
  ) {
    throw new Error(`Invalid asset path "${normalized}" for "${fieldName}".`);
  }
  return normalized.replace(/\\/g, '/');
}

function parseTuple3(raw: unknown): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const a = Number(raw[0]);
  const b = Number(raw[1]);
  const c = Number(raw[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return null;
  return [a, b, c];
}

function validateManifest(raw: unknown): FpvMapManifest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('manifest.json must be a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.formatVersion !== 1) {
    throw new Error(`Unsupported .fpvmap formatVersion: ${String(obj.formatVersion)} (expected 1).`);
  }
  if (typeof obj.id !== 'string' || !obj.id.trim()) {
    throw new Error('manifest.json is missing a valid "id".');
  }
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    throw new Error('manifest.json is missing a valid "name".');
  }
  if (obj.coordinateSystem !== 'y-up-meters') {
    throw new Error(`Unsupported coordinateSystem "${String(obj.coordinateSystem)}" (expected "y-up-meters").`);
  }

  if (!Array.isArray(obj.spawns) || obj.spawns.length === 0) {
    throw new Error('manifest.json must define at least one valid spawn point.');
  }
  const seenSpawnIds = new Set<string>();
  const spawns: FpvMapSpawn[] = obj.spawns.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`Invalid spawn entry at index ${idx}.`);
    }
    const s = item as Record<string, unknown>;
    const pos = parseTuple3(s.position);
    if (!pos) {
      throw new Error(`Spawn "${String(s.id ?? idx)}" has invalid position coordinates.`);
    }
    const heading = s.headingDeg === undefined ? 0 : (typeof s.headingDeg === 'number' ? s.headingDeg : NaN);
    if (!Number.isFinite(heading)) {
      throw new Error(`Spawn "${String(s.id ?? idx)}" has invalid headingDeg.`);
    }
    let id = typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `spawn-${idx + 1}`;
    if (seenSpawnIds.has(id)) {
      id = `${id}-${idx + 1}`;
    }
    seenSpawnIds.add(id);
    return {
      id,
      name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : `Spawn ${idx + 1}`,
      position: pos,
      headingDeg: heading,
    };
  });

  if (!obj.assets || typeof obj.assets !== 'object') {
    throw new Error('manifest.json is missing "assets".');
  }
  const rawAssets = obj.assets as Record<string, unknown>;
  const world = assertSafeAssetPath(rawAssets.world, 'assets.world');
  const collision = rawAssets.collision !== undefined && rawAssets.collision !== null
    ? assertSafeAssetPath(rawAssets.collision, 'assets.collision')
    : undefined;
  const environmentAsset = rawAssets.environment !== undefined && rawAssets.environment !== null
    ? assertSafeAssetPath(rawAssets.environment, 'assets.environment')
    : undefined;
  const roads = rawAssets.roads !== undefined && rawAssets.roads !== null
    ? assertSafeAssetPath(rawAssets.roads, 'assets.roads')
    : undefined;
  const paths = rawAssets.paths !== undefined && rawAssets.paths !== null
    ? assertSafeAssetPath(rawAssets.paths, 'assets.paths')
    : undefined;
  const trees = rawAssets.trees !== undefined && rawAssets.trees !== null
    ? assertSafeAssetPath(rawAssets.trees, 'assets.trees')
    : undefined;

  let chunks: FpvMapChunkMeta[] | undefined;
  if (Array.isArray(rawAssets.chunks)) {
    chunks = rawAssets.chunks.map((c, idx) => {
      if (!c || typeof c !== 'object') {
        throw new Error(`Invalid chunk entry at index ${idx}.`);
      }
      const ch = c as Record<string, unknown>;
      const file = assertSafeAssetPath(ch.file, `assets.chunks[${idx}].file`);
      const min = parseTuple3(ch.min);
      const max = parseTuple3(ch.max);
      if (!min || !max) {
        throw new Error(`Chunk "${file}" has invalid min/max bounds.`);
      }
      const maxDistance = typeof ch.maxDistance === 'number' && Number.isFinite(ch.maxDistance) && ch.maxDistance > 0
        ? ch.maxDistance
        : undefined;
      return { file, min, max, maxDistance };
    });
  }

  const rawLife = (obj.life && typeof obj.life === 'object' ? obj.life : {}) as Record<string, unknown>;
  const life = {
    birds: typeof rawLife.birds === 'boolean' ? rawLife.birds : true,
  };

  let bounds: FpvMapBounds | null = null;
  if (obj.bounds && typeof obj.bounds === 'object') {
    const b = obj.bounds as Record<string, unknown>;
    const min = parseTuple3(b.min);
    const max = parseTuple3(b.max);
    if (min && max) bounds = { min, max };
  }

  const rawEnv = (obj.environment && typeof obj.environment === 'object'
    ? obj.environment
    : {}) as Record<string, unknown>;
  const sunDir = parseTuple3(rawEnv.sunDirection) ?? DEFAULT_ENVIRONMENT.sunDirection;
  const finiteNum = (val: unknown, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  const environment: FpvMapEnvironment = {
    skyColor: typeof rawEnv.skyColor === 'string' ? rawEnv.skyColor : DEFAULT_ENVIRONMENT.skyColor,
    horizonColor: typeof rawEnv.horizonColor === 'string' ? rawEnv.horizonColor : DEFAULT_ENVIRONMENT.horizonColor,
    groundColor: typeof rawEnv.groundColor === 'string' ? rawEnv.groundColor : DEFAULT_ENVIRONMENT.groundColor,
    sunDirection: sunDir,
    sunColor: typeof rawEnv.sunColor === 'string' ? rawEnv.sunColor : DEFAULT_ENVIRONMENT.sunColor,
    sunIntensity: finiteNum(rawEnv.sunIntensity, DEFAULT_ENVIRONMENT.sunIntensity),
    ambientIntensity: finiteNum(rawEnv.ambientIntensity, DEFAULT_ENVIRONMENT.ambientIntensity),
    fogNear: finiteNum(rawEnv.fogNear, DEFAULT_ENVIRONMENT.fogNear),
    fogFar: finiteNum(rawEnv.fogFar, DEFAULT_ENVIRONMENT.fogFar),
  };

  return {
    formatVersion: 1,
    id: obj.id.trim(),
    name: obj.name.trim(),
    description: typeof obj.description === 'string' ? obj.description : '',
    author: typeof obj.author === 'string' ? obj.author : '',
    license: typeof obj.license === 'string' ? obj.license : '',
    attribution: typeof obj.attribution === 'string' ? obj.attribution : '',
    coordinateSystem: 'y-up-meters',
    bounds,
    spawns,
    environment,
    life,
    assets: { world, collision, environment: environmentAsset, chunks, roads, paths, trees },
  };
}

const VALID_ROAD_CLASSES = new Set<RoadClass>([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor',
]);

function parseRoadSegments(raw: unknown): FpvMapRoadSegment[] {
  if (!Array.isArray(raw)) return [];
  const out: FpvMapRoadSegment[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (!Array.isArray(r.points) || r.points.length < 2) continue;
    const pts: [number, number, number][] = [];
    for (const p of r.points) {
      const t = parseTuple3(p);
      if (t) pts.push(t);
    }
    if (pts.length < 2) continue;
    const rc = typeof r.roadClass === 'string' && VALID_ROAD_CLASSES.has(r.roadClass as RoadClass)
      ? (r.roadClass as RoadClass)
      : 'secondary';
    const oneway: -1 | 0 | 1 = r.oneway === 1 ? 1 : r.oneway === -1 ? -1 : 0;
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : `road-${i}`,
      points: pts,
      roadClass: rc,
      oneway,
    });
  }
  return out;
}

function parsePathSegments(raw: unknown): FpvMapPathSegment[] {
  if (!Array.isArray(raw)) return [];
  const out: FpvMapPathSegment[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (!Array.isArray(r.points) || r.points.length < 2) continue;
    const pts: [number, number, number][] = [];
    for (const p of r.points) {
      const t = parseTuple3(p);
      if (t) pts.push(t);
    }
    if (pts.length < 2) continue;
    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : `path-${i}`,
      points: pts,
    });
  }
  return out;
}

function parseTrees(raw: unknown): FpvMapTree[] {
  if (!Array.isArray(raw)) return [];
  const out: FpvMapTree[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    const x = Number(t.x), y = Number(t.y), z = Number(t.z);
    const height = Number(t.height), radius = Number(t.radius);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (!Number.isFinite(height) || height <= 0 || !Number.isFinite(radius) || radius <= 0) continue;
    out.push({
      x, y, z, height, radius,
      kind: typeof t.kind === 'number' && Number.isFinite(t.kind) ? t.kind : 0,
    });
  }
  return out;
}

export async function parseFpvMap(
  buffer: ArrayBuffer,
  fileName?: string,
  options?: { maxBytes?: number },
): Promise<ParsedFpvMap> {
  const maxBytes = options?.maxBytes ?? MAX_FPVMAP_BYTES;
  if (buffer.byteLength > maxBytes) {
    throw new Error(`Archive exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MiB).`);
  }

  const bytes = new Uint8Array(buffer);
  const directory = readZipDirectory(bytes);

  const manifestEntry = directory.get('manifest.json');
  if (!manifestEntry) {
    throw new Error('Archive is missing required manifest.json.');
  }
  const manifestBytes = await extractEntry(bytes, manifestEntry, maxBytes);
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(decoder.decode(manifestBytes));
  } catch {
    throw new Error('manifest.json is not valid JSON.');
  }
  const manifest = validateManifest(manifestJson);

  const worldEntry = directory.get(manifest.assets.world);
  if (!worldEntry || worldEntry.uncompressedSize === 0) {
    throw new Error(`Archive is missing required world asset "${manifest.assets.world}".`);
  }
  const worldGlb = await extractEntry(bytes, worldEntry, maxBytes);
  assertGlbNoExternalUris(worldGlb, manifest.assets.world);

  let collisionGlb: Uint8Array | null = null;
  if (manifest.assets.collision) {
    const colEntry = directory.get(manifest.assets.collision);
    if (!colEntry) {
      throw new Error(`Archive is missing declared collision asset "${manifest.assets.collision}".`);
    }
    collisionGlb = await extractEntry(bytes, colEntry, maxBytes);
    assertGlbNoExternalUris(collisionGlb, manifest.assets.collision);
  }

  let environmentHdr: Uint8Array | null = null;
  if (manifest.assets.environment) {
    const envEntry = directory.get(manifest.assets.environment);
    if (!envEntry) {
      throw new Error(`Archive is missing declared environment asset "${manifest.assets.environment}".`);
    }
    environmentHdr = await extractEntry(bytes, envEntry, maxBytes);
  }

  const chunks: ParsedFpvMapChunk[] = [];
  if (manifest.assets.chunks) {
    for (const meta of manifest.assets.chunks) {
      const entry = directory.get(meta.file);
      if (!entry) {
        throw new Error(`Archive is missing declared chunk asset "${meta.file}".`);
      }
      const glb = await extractEntry(bytes, entry, maxBytes);
      assertGlbNoExternalUris(glb, meta.file);
      chunks.push({ meta, glb });
    }
  }

  let roads: FpvMapRoadSegment[] = [];
  if (manifest.assets.roads) {
    const entry = directory.get(manifest.assets.roads);
    if (entry) {
      const data = await extractEntry(bytes, entry, maxBytes);
      roads = parseRoadSegments(JSON.parse(decoder.decode(data)));
    }
  }

  let paths: FpvMapPathSegment[] = [];
  if (manifest.assets.paths) {
    const entry = directory.get(manifest.assets.paths);
    if (entry) {
      const data = await extractEntry(bytes, entry, maxBytes);
      paths = parsePathSegments(JSON.parse(decoder.decode(data)));
    }
  }

  let trees: FpvMapTree[] = [];
  if (manifest.assets.trees) {
    const entry = directory.get(manifest.assets.trees);
    if (entry) {
      const data = await extractEntry(bytes, entry, maxBytes);
      trees = parseTrees(JSON.parse(decoder.decode(data)));
    }
  }

  return {
    manifest,
    worldGlb,
    collisionGlb,
    environmentHdr,
    chunks,
    roads,
    paths,
    trees,
    byteLength: buffer.byteLength,
    fileName,
  };
}
