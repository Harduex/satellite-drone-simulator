#!/usr/bin/env node
/**
 * Packages a converted build directory (or unpacked .fpvmap directory) into a
 * validated, DEFLATE-compressed .fpvmap v1 ZIP archive.
 *
 * Patches GLB materials so WebGPU renders cutout alpha (foliage, fences, wires)
 * cleanly with alphaMode:"MASK" while keeping true glass/water as "BLEND".
 * Rejects external URIs and archives/entries exceeding 512 MiB.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { validateFpvMapFile } from './validate-fpvmap.mjs';

const MAX_BYTES = 512 * 1024 * 1024;
const TRANSLUCENT_NAME_RE = /\b(glass|water|window|windshield|mirror|acrylic|translucent|transp)\b/i;

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries, level = 6) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (raw.length > MAX_BYTES) {
      throw new Error(`Entry "${name}" exceeds 512 MiB cap (${(raw.length / 1048576).toFixed(1)} MiB).`);
    }
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(raw);
    const payload = zlib.deflateRawSync(raw, { level });
    const method = 8;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBytes.length, 26);
    localParts.push(lfh, nameBytes, payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBytes.length, 28);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBytes);

    offset += lfh.length + nameBytes.length + payload.length;
  }

  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

function patchGlb(glbBuffer, isCollision = false) {
  if (glbBuffer.toString('ascii', 0, 4) !== 'glTF' || glbBuffer.readUInt32LE(4) !== 2) {
    throw new Error('Invalid GLB 2.0 header');
  }
  const jsonLen = glbBuffer.readUInt32LE(12);
  const gltf = JSON.parse(glbBuffer.toString('utf8', 20, 20 + jsonLen));
  const tail = glbBuffer.subarray(20 + jsonLen);

  for (const b of gltf.buffers ?? []) {
    if (b.uri) throw new Error(`External buffer URI forbidden: ${b.uri}`);
  }
  for (const img of gltf.images ?? []) {
    if (img.uri) throw new Error(`External image URI forbidden: ${img.uri}`);
  }

  let maskedCount = 0;
  if (!isCollision) {
    for (const mat of gltf.materials ?? []) {
      const matName = String(mat.name ?? '');
      if (mat.alphaMode === 'BLEND' && !TRANSLUCENT_NAME_RE.test(matName)) {
        mat.alphaMode = 'MASK';
        mat.alphaCutoff = 0.45;
        maskedCount++;
      }
      if (mat.doubleSided === undefined && mat.alphaMode === 'MASK') {
        mat.doubleSided = true;
      }
    }
  }

  const rawJson = Buffer.from(JSON.stringify(gltf), 'utf8');
  const pad = (4 - (rawJson.length % 4)) % 4;
  const padded = pad ? Buffer.concat([rawJson, Buffer.alloc(pad, 0x20)]) : rawJson;

  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + padded.length + tail.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);

  return { glb: Buffer.concat([header, padded, tail]), maskedCount };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--recipe') args.recipe = argv[++i];
    else if (argv[i] === '--dir') args.dir = argv[++i];
    else if (argv[i] === '--out') args.out = argv[++i];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.out || (!args.recipe && !args.dir)) {
    console.error('Usage: node pack-fpvmap.mjs (--recipe <recipe.json> | --dir <unpacked-dir>) --out <out.fpvmap>');
    process.exit(1);
  }

  let baseDir;
  let manifest;
  let embedRecipeBuf = null;

  if (args.recipe) {
    const recipe = JSON.parse(fs.readFileSync(args.recipe, 'utf8'));
    baseDir = path.resolve(recipe.outputDir);
    const reportPath = path.join(baseDir, 'build-report.json');
    if (!fs.existsSync(reportPath)) throw new Error(`Missing build-report.json in ${baseDir}`);
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));

    const assets = { world: 'world.glb' };
    if (report.collisionFile && fs.existsSync(path.join(baseDir, report.collisionFile))) {
      assets.collision = report.collisionFile;
    }
    if (Array.isArray(report.chunks) && report.chunks.length > 0) {
      assets.chunks = report.chunks;
    }
    if (recipe.environmentFile && fs.existsSync(path.join(baseDir, recipe.environmentFile))) {
      assets.environment = recipe.environmentFile;
    }
    for (const optKey of ['roads', 'paths', 'trees']) {
      const fn = `${optKey}.json`;
      if (fs.existsSync(path.join(baseDir, fn))) assets[optKey] = fn;
    }

    manifest = {
      formatVersion: 1,
      id: recipe.id,
      name: recipe.name,
      description: recipe.description ?? '',
      author: recipe.author ?? '',
      license: recipe.license ?? '',
      attribution: recipe.attribution ?? '',
      coordinateSystem: 'y-up-meters',
      bounds: report.bounds ?? null,
      spawns: report.spawns,
      environment: {
        skyColor: '#7da6d8',
        horizonColor: '#d6e2ef',
        groundColor: '#3a3d42',
        sunDirection: [0.45, 0.78, 0.42],
        sunColor: '#fff5e4',
        sunIntensity: 2.6,
        ambientIntensity: 0.7,
        fogNear: 250,
        fogFar: 2200,
        ...(recipe.environment ?? {}),
      },
      life: { birds: false, ...(recipe.life ?? {}) },
      assets,
    };

    if (recipe.embedRecipe !== false) {
      embedRecipeBuf = fs.readFileSync(args.recipe);
    }
  } else {
    baseDir = path.resolve(args.dir);
    manifest = JSON.parse(fs.readFileSync(path.join(baseDir, 'manifest.json'), 'utf8'));
    const rp = path.join(baseDir, 'recipe.json');
    if (fs.existsSync(rp)) embedRecipeBuf = fs.readFileSync(rp);
  }

  const entries = [];
  let totalMasked = 0;
  entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8') });

  const worldPatch = patchGlb(fs.readFileSync(path.join(baseDir, manifest.assets.world)), false);
  totalMasked += worldPatch.maskedCount;
  entries.push({ name: manifest.assets.world, data: worldPatch.glb });

  if (manifest.assets.collision) {
    const colPatch = patchGlb(fs.readFileSync(path.join(baseDir, manifest.assets.collision)), true);
    entries.push({ name: manifest.assets.collision, data: colPatch.glb });
  }
  if (manifest.assets.environment) {
    entries.push({ name: manifest.assets.environment, data: fs.readFileSync(path.join(baseDir, manifest.assets.environment)) });
  }
  for (const ch of manifest.assets.chunks ?? []) {
    const chPatch = patchGlb(fs.readFileSync(path.join(baseDir, ch.file)), false);
    totalMasked += chPatch.maskedCount;
    entries.push({ name: ch.file, data: chPatch.glb });
  }
  for (const optKey of ['roads', 'paths', 'trees']) {
    if (manifest.assets[optKey]) {
      entries.push({ name: manifest.assets[optKey], data: fs.readFileSync(path.join(baseDir, manifest.assets[optKey])) });
    }
  }
  if (embedRecipeBuf) {
    entries.push({ name: 'recipe.json', data: embedRecipeBuf });
  }

  let zipBuf = buildZip(entries, 6);
  if (zipBuf.length > MAX_BYTES) {
    zipBuf = buildZip(entries, 9);
  }
  if (zipBuf.length > MAX_BYTES) {
    throw new Error(`Packed archive ${(zipBuf.length / 1048576).toFixed(1)} MiB exceeds 512 MiB cap.`);
  }
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, zipBuf);

  const report = validateFpvMapFile(args.out);
  console.log(JSON.stringify({ ...report, maskedMaterials: totalMasked }, null, 2));
  process.exit(report.ok ? 0 : 1);
}

main();
