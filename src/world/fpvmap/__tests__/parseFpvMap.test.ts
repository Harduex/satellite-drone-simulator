import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { createStoreZip, parseFpvMap } from '../parseFpvMap';

const encoder = new TextEncoder();

function makeValidManifest(overrides: Record<string, unknown> = {}) {
  return {
    formatVersion: 1,
    id: 'test-arena',
    name: 'Test Arena',
    coordinateSystem: 'y-up-meters',
    spawns: [
      { id: 'main', name: 'Main Plaza', position: [0, 3, 10] },
    ],
    assets: {
      world: 'world.glb',
    },
    ...overrides,
  };
}

function makeFakeGlb(): Uint8Array {
  const bytes = new Uint8Array(20);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true);
  view.setUint32(8, 20, true);
  return bytes;
}

function makeDeflatedZip(manifestJson: string, worldGlb: Uint8Array): Uint8Array {
  const rawManifest = encoder.encode(manifestJson);
  const compressedManifest = new Uint8Array(deflateRawSync(rawManifest));
  const entries = [
    { name: encoder.encode('manifest.json'), data: compressedManifest, uncompLen: rawManifest.length, method: 8 },
    { name: encoder.encode('world.glb'), data: worldGlb, uncompLen: worldGlb.length, method: 0 },
  ];

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const local = new Uint8Array(30 + e.name.length + e.data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, e.method, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.uncompLen, true);
    lv.setUint16(26, e.name.length, true);
    local.set(e.name, 30);
    local.set(e.data, 30 + e.name.length);
    localParts.push(local);

    const central = new Uint8Array(46 + e.name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, e.method, true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, e.uncompLen, true);
    cv.setUint16(28, e.name.length, true);
    cv.setUint32(42, offset, true);
    central.set(e.name, 46);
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

  const total = new Uint8Array(cdOffset + cdSize + eocd.length);
  let pos = 0;
  for (const p of [...localParts, ...centralParts, eocd]) {
    total.set(p, pos);
    pos += p.length;
  }
  return total;
}

describe('parseFpvMap', () => {
  it('parses a valid STORE .fpvmap archive and applies defaults for optional fields', async () => {
    const glb = makeFakeGlb();
    const zip = createStoreZip([
      { name: 'manifest.json', data: encoder.encode(JSON.stringify(makeValidManifest())) },
      { name: 'world.glb', data: glb },
    ]);

    const parsed = await parseFpvMap(zip.buffer as ArrayBuffer, 'test.fpvmap');
    expect(parsed.manifest.formatVersion).toBe(1);
    expect(parsed.manifest.id).toBe('test-arena');
    expect(parsed.manifest.name).toBe('Test Arena');
    expect(parsed.manifest.spawns[0]!.headingDeg).toBe(0);
    expect(parsed.manifest.description).toBe('');
    expect(parsed.manifest.environment.skyColor).toMatch(/^#/);
    expect(parsed.worldGlb.byteLength).toBe(glb.byteLength);
    expect(parsed.collisionGlb).toBeNull();
    expect(parsed.environmentHdr).toBeNull();
  });

  it('parses a ZIP with DEFLATE-compressed manifest.json', async () => {
    const glb = makeFakeGlb();
    const zip = makeDeflatedZip(JSON.stringify(makeValidManifest()), glb);
    const parsed = await parseFpvMap(zip.buffer as ArrayBuffer);
    expect(parsed.manifest.id).toBe('test-arena');
    expect(parsed.worldGlb.byteLength).toBe(glb.byteLength);
  });

  it('rejects truncated or non-ZIP buffers', async () => {
    await expect(parseFpvMap(new Uint8Array([1, 2, 3, 4]).buffer)).rejects.toThrow(/valid .fpvmap/i);
  });

  it('rejects missing manifest.json or unsupported formatVersion', async () => {
    const noManifest = createStoreZip([{ name: 'world.glb', data: makeFakeGlb() }]);
    await expect(parseFpvMap(noManifest.buffer as ArrayBuffer)).rejects.toThrow(/manifest\.json/i);

    const badVer = createStoreZip([
      { name: 'manifest.json', data: encoder.encode(JSON.stringify(makeValidManifest({ formatVersion: 2 }))) },
      { name: 'world.glb', data: makeFakeGlb() },
    ]);
    await expect(parseFpvMap(badVer.buffer as ArrayBuffer)).rejects.toThrow(/formatVersion/i);
  });

  it('rejects path traversal and remote URLs in asset paths', async () => {
    for (const badPath of ['../secret.glb', '/abs/world.glb', 'https://evil.test/world.glb', 'data:application/octet-stream,abc']) {
      const zip = createStoreZip([
        { name: 'manifest.json', data: encoder.encode(JSON.stringify(makeValidManifest({ assets: { world: badPath } }))) },
        { name: 'world.glb', data: makeFakeGlb() },
      ]);
      await expect(parseFpvMap(zip.buffer as ArrayBuffer)).rejects.toThrow(/invalid asset path/i);
    }
  });

  it('rejects empty spawns and archives exceeding maxBytes', async () => {
    const emptySpawns = createStoreZip([
      { name: 'manifest.json', data: encoder.encode(JSON.stringify(makeValidManifest({ spawns: [] }))) },
      { name: 'world.glb', data: makeFakeGlb() },
    ]);
    await expect(parseFpvMap(emptySpawns.buffer as ArrayBuffer)).rejects.toThrow(/spawn/i);

    const zip = createStoreZip([
      { name: 'manifest.json', data: encoder.encode(JSON.stringify(makeValidManifest())) },
      { name: 'world.glb', data: makeFakeGlb() },
    ]);
    await expect(parseFpvMap(zip.buffer as ArrayBuffer, 'big.fpvmap', { maxBytes: 10 })).rejects.toThrow(/exceeds maximum size/i);
  });

  it('round-trips the procedural sample .fpvmap generated by build-sample-fpvmap.mjs', async () => {
    const mod = await import('../../../../scripts/build-sample-fpvmap.mjs');
    const bytes: Uint8Array = mod.buildSampleFpvMap();
    const parsed = await parseFpvMap(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, 'sample-courtyard.fpvmap');
    expect(parsed.manifest.formatVersion).toBe(1);
    expect(parsed.manifest.spawns.length).toBeGreaterThanOrEqual(2);
    const view = new DataView(parsed.worldGlb.buffer, parsed.worldGlb.byteOffset, parsed.worldGlb.byteLength);
    expect(view.getUint32(0, true)).toBe(0x46546c67); // 'glTF'
    expect(parsed.worldGlb.byteLength).toBeGreaterThan(256);
  });

  it('rejects GLB assets containing external URIs in images or buffers', async () => {
    const gltfJson = JSON.stringify({
      asset: { version: '2.0' },
      images: [{ uri: 'https://evil.test/texture.png' }],
    });
    const jsonBytes = encoder.encode(gltfJson);
    const pad = (4 - (jsonBytes.byteLength % 4)) % 4;
    const chunkLen = jsonBytes.byteLength + pad;
    const glb = new Uint8Array(12 + 8 + chunkLen);
    const view = new DataView(glb.buffer);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, glb.byteLength, true);
    view.setUint32(12, chunkLen, true);
    view.setUint32(16, 0x4e4f534a, true);
    glb.set(jsonBytes, 20);
    for (let i = 0; i < pad; i++) glb[20 + jsonBytes.byteLength + i] = 0x20;

    const zip = createStoreZip([
      { name: 'manifest.json', data: encoder.encode(JSON.stringify(makeValidManifest())) },
      { name: 'world.glb', data: glb },
    ]);
    await expect(parseFpvMap(zip.buffer as ArrayBuffer)).rejects.toThrow(/external URI/i);
  });

  it('preserves default environment numbers when manifest supplies null or empty string', async () => {
    const zip = createStoreZip([
      {
        name: 'manifest.json',
        data: encoder.encode(JSON.stringify(makeValidManifest({
          environment: { sunIntensity: null, fogFar: '', ambientIntensity: false },
        }))),
      },
      { name: 'world.glb', data: makeFakeGlb() },
    ]);
    const parsed = await parseFpvMap(zip.buffer as ArrayBuffer);
    expect(parsed.manifest.environment.sunIntensity).toBeGreaterThan(0);
    expect(parsed.manifest.environment.fogFar).toBeGreaterThan(0);
    expect(parsed.manifest.environment.ambientIntensity).toBeGreaterThan(0);
  });

  it('rejects inflated DEFLATE payloads exceeding maxBytes', async () => {
    // 50 KB of zeroes compresses to < 100 bytes
    const bigJson = JSON.stringify(makeValidManifest({ description: 'a'.repeat(50_000) }));
    const zip = makeDeflatedZip(bigJson, makeFakeGlb());
    await expect(parseFpvMap(zip.buffer as ArrayBuffer, 'bomb.fpvmap', { maxBytes: 4096 })).rejects.toThrow(/exceeds maximum size/i);
  });

  it('parses optional chunks, roads, paths, trees, and life.birds cleanly and rejects bad chunk paths', async () => {
    const manifest = makeValidManifest({
      life: { birds: true },
      assets: {
        world: 'world.glb',
        chunks: [
          { file: 'chunks/city-0.glb', min: [-200, 0, -200], max: [200, 40, 200], maxDistance: 900 },
        ],
        roads: 'life/roads.json',
        paths: 'life/paths.json',
        trees: 'life/trees.json',
      },
    });
    const zip = createStoreZip([
      { name: 'manifest.json', data: encoder.encode(JSON.stringify(manifest)) },
      { name: 'world.glb', data: makeFakeGlb() },
      { name: 'chunks/city-0.glb', data: makeFakeGlb() },
      { name: 'life/roads.json', data: encoder.encode(JSON.stringify([{ id: 'r1', points: [[0, 0, 0], [50, 0, 0]], roadClass: 'primary', oneway: 0 }])) },
      { name: 'life/paths.json', data: encoder.encode(JSON.stringify([{ id: 'p1', points: [[5, 0, 5], [25, 0, 5]] }])) },
      { name: 'life/trees.json', data: encoder.encode(JSON.stringify([{ x: 10, y: 0, z: -12, height: 9, radius: 3.5, kind: 1 }])) },
    ]);

    const parsed = await parseFpvMap(zip.buffer as ArrayBuffer);
    expect(parsed.chunks.length).toBe(1);
    expect(parsed.chunks[0]!.meta.maxDistance).toBe(900);
    expect(parsed.roads.length).toBe(1);
    expect(parsed.paths.length).toBe(1);
    expect(parsed.trees.length).toBe(1);
    expect(parsed.manifest.life.birds).toBe(true);

    const badChunk = createStoreZip([
      {
        name: 'manifest.json',
        data: encoder.encode(JSON.stringify(makeValidManifest({
          assets: {
            world: 'world.glb',
            chunks: [{ file: '../evil.glb', min: [0, 0, 0], max: [1, 1, 1] }],
          },
        }))),
      },
      { name: 'world.glb', data: makeFakeGlb() },
    ]);
    await expect(parseFpvMap(badChunk.buffer as ArrayBuffer)).rejects.toThrow(/invalid asset path/i);
  });
});
