#!/usr/bin/env node
/**
 * Standalone validator for .fpvmap v1 archives.
 * Checks ZIP integrity, 512 MiB archive & per-entry caps, manifest schema,
 * path traversal / external URIs, GLB headers, external GLB URIs, PNG/JPEG
 * texture dimensions (<= 4096px), and collision.glb presence for chunked maps.
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

const MAX_BYTES = 512 * 1024 * 1024;
const MAX_TEX_DIM = 4096;

function readZipEntries(buf) {
  if (buf.length < 22) throw new Error('Archive too small to be a ZIP.');
  const minEocd = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd < 0) throw new Error('Missing ZIP End-of-Central-Directory record.');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (cdOff + cdSize > buf.length) throw new Error('Corrupt ZIP central directory.');

  const entries = new Map();
  let pos = cdOff;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('Corrupt ZIP entry header.');
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const lfhOff = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    entries.set(name, { name, method, compSize, uncompSize, lfhOff });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readEntry(buf, entry) {
  if (entry.uncompSize > MAX_BYTES) {
    throw new Error(`Entry "${entry.name}" exceeds 512 MiB inflated cap (${entry.uncompSize} bytes).`);
  }
  const off = entry.lfhOff;
  if (buf.readUInt32LE(off) !== 0x04034b50) throw new Error(`Bad local header for "${entry.name}".`);
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const start = off + 30 + nameLen + extraLen;
  const raw = buf.subarray(start, start + entry.compSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) {
    return zlib.inflateRawSync(raw, { maxOutputLength: MAX_BYTES });
  }
  throw new Error(`Unsupported ZIP method ${entry.method} in "${entry.name}".`);
}

function isSafePath(p) {
  if (typeof p !== 'string' || !p.trim()) return false;
  if (p.startsWith('/') || p.includes('\\') || p.includes('..')) return false;
  if (/^(https?:|data:|file:|blob:)/i.test(p)) return false;
  return true;
}

function sniffImageSize(bytes, mime) {
  if (mime === 'image/png' && bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47) {
    return { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) };
  }
  if (mime === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) break;
      const marker = bytes[i + 1];
      const len = bytes.readUInt16BE(i + 2);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)) {
        return { h: bytes.readUInt16BE(i + 5), w: bytes.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

function inspectGlb(name, glbBytes, warnings, errors) {
  if (glbBytes.length < 20 || glbBytes.toString('ascii', 0, 4) !== 'glTF' || glbBytes.readUInt32LE(4) !== 2) {
    errors.push(`${name}: invalid GLB 2.0 header.`);
    return { triangles: 0, images: 0, oversized: 0, blendMats: 0 };
  }
  const jsonLen = glbBytes.readUInt32LE(12);
  const jsonType = glbBytes.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a) {
    errors.push(`${name}: first chunk is not JSON.`);
    return { triangles: 0, images: 0, oversized: 0, blendMats: 0 };
  }
  const gltf = JSON.parse(glbBytes.toString('utf8', 20, 20 + jsonLen));
  for (const b of gltf.buffers ?? []) {
    if (b.uri) errors.push(`${name}: external buffer URI forbidden (${b.uri}).`);
  }
  for (const img of gltf.images ?? []) {
    if (img.uri) errors.push(`${name}: external image URI forbidden (${img.uri}).`);
  }

  let triangles = 0;
  for (const mesh of gltf.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const idx = prim.indices != null ? gltf.accessors?.[prim.indices] : null;
      const pos = prim.attributes?.POSITION != null ? gltf.accessors?.[prim.attributes.POSITION] : null;
      const count = idx?.count ?? pos?.count ?? 0;
      if (prim.mode == null || prim.mode === 4) triangles += Math.floor(count / 3);
    }
  }

  let blendMats = 0;
  for (const m of gltf.materials ?? []) {
    if (m.alphaMode === 'BLEND') blendMats++;
  }

  let oversized = 0;
  const binStart = 20 + jsonLen;
  const hasBin = binStart + 8 <= glbBytes.length && glbBytes.readUInt32LE(binStart + 4) === 0x004e4942;
  const bin = hasBin ? glbBytes.subarray(binStart + 8, binStart + 8 + glbBytes.readUInt32LE(binStart)) : null;
  if (bin) {
    for (const img of gltf.images ?? []) {
      if (img.bufferView == null) continue;
      const bv = gltf.bufferViews?.[img.bufferView];
      if (!bv) continue;
      const slice = bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
      const dim = sniffImageSize(slice, img.mimeType);
      if (dim && (dim.w > MAX_TEX_DIM || dim.h > MAX_TEX_DIM)) {
        oversized++;
        warnings.push(`${name}: image "${img.name ?? '?'}" is ${dim.w}x${dim.h} (> ${MAX_TEX_DIM}px WebGPU limit).`);
      }
    }
  }

  return { triangles, images: (gltf.images ?? []).length, oversized, blendMats };
}

export function validateFpvMapFile(filePath) {
  const stat = fs.statSync(filePath);
  const errors = [];
  const warnings = [];
  if (stat.size > MAX_BYTES) {
    errors.push(`Archive size ${(stat.size / 1048576).toFixed(1)} MiB exceeds 512 MiB cap.`);
  }
  const buf = fs.readFileSync(filePath);
  const entries = readZipEntries(buf);
  const manifestEntry = entries.get('manifest.json');
  if (!manifestEntry) {
    errors.push('Missing manifest.json.');
    return { ok: false, errors, warnings };
  }
  const manifest = JSON.parse(readEntry(buf, manifestEntry).toString('utf8'));
  if (manifest.formatVersion !== 1) errors.push(`Unsupported formatVersion: ${manifest.formatVersion}`);
  if (!manifest.id || !manifest.name) errors.push('Missing manifest id or name.');
  if (manifest.coordinateSystem !== 'y-up-meters') errors.push(`Invalid coordinateSystem: ${manifest.coordinateSystem}`);
  if (!Array.isArray(manifest.spawns) || manifest.spawns.length === 0) errors.push('manifest.spawns must be non-empty.');
  for (const s of manifest.spawns ?? []) {
    if (!s.id || !s.name || !Array.isArray(s.position) || s.position.length !== 3 || !s.position.every(Number.isFinite)) {
      errors.push(`Invalid spawn entry: ${JSON.stringify(s)}`);
    }
  }

  const assets = manifest.assets ?? {};
  if (!isSafePath(assets.world) || !entries.has(assets.world)) {
    errors.push(`Invalid or missing assets.world: ${assets.world}`);
  }
  if (assets.collision && (!isSafePath(assets.collision) || !entries.has(assets.collision))) {
    errors.push(`Invalid or missing assets.collision: ${assets.collision}`);
  }
  if (assets.chunks?.length && !assets.collision) {
    warnings.push('Map uses assets.chunks[] without assets.collision — chunk geometry will have NO collision.');
  }

  let totalTriangles = 0;
  let totalImages = 0;
  let totalBlendMats = 0;
  let totalOversized = 0;

  if (entries.has(assets.world)) {
    const r = inspectGlb(assets.world, readEntry(buf, entries.get(assets.world)), warnings, errors);
    totalTriangles += r.triangles;
    totalImages += r.images;
    totalBlendMats += r.blendMats;
    totalOversized += r.oversized;
  }
  let collisionTriangles = 0;
  if (assets.collision && entries.has(assets.collision)) {
    const r = inspectGlb(assets.collision, readEntry(buf, entries.get(assets.collision)), warnings, errors);
    collisionTriangles = r.triangles;
  }
  for (const ch of assets.chunks ?? []) {
    if (!isSafePath(ch.file) || !entries.has(ch.file)) {
      errors.push(`Invalid or missing chunk: ${ch.file}`);
      continue;
    }
    const r = inspectGlb(ch.file, readEntry(buf, entries.get(ch.file)), warnings, errors);
    totalTriangles += r.triangles;
    totalImages += r.images;
    totalBlendMats += r.blendMats;
    totalOversized += r.oversized;
  }

  return {
    ok: errors.length === 0,
    file: filePath,
    sizeMB: +(stat.size / 1048576).toFixed(2),
    entries: entries.size,
    id: manifest.id,
    name: manifest.name,
    spawns: manifest.spawns?.length ?? 0,
    chunks: assets.chunks?.length ?? 0,
    totalTriangles,
    collisionTriangles,
    totalImages,
    oversizedTextures: totalOversized,
    blendMaterials: totalBlendMats,
    warnings,
    errors,
  };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('validate-fpvmap.mjs')) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node validate-fpvmap.mjs <file.fpvmap>');
    process.exit(1);
  }
  const result = validateFpvMapFile(target);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
