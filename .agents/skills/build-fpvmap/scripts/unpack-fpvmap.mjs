#!/usr/bin/env node
/**
 * Unpacks a .fpvmap archive (STORE or DEFLATE) into a directory for inspection
 * or direct editing, then repack with pack-fpvmap.mjs --dir <dir> --out <file>.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAX_BYTES = 512 * 1024 * 1024;

function main() {
  const [input, outDir] = process.argv.slice(2);
  if (!input || !outDir) {
    console.error('Usage: node unpack-fpvmap.mjs <input.fpvmap> <out-dir>');
    process.exit(1);
  }
  const buf = fs.readFileSync(input);
  const minEocd = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Invalid .fpvmap ZIP archive.');
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  fs.mkdirSync(outDir, { recursive: true });
  const resolvedOut = path.resolve(outDir);

  let extracted = 0;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('Corrupt ZIP entry.');
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const lfhOff = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.includes('..') || name.startsWith('/') || path.isAbsolute(name)) {
      throw new Error(`Refusing unsafe path in archive: ${name}`);
    }
    if (uncompSize > MAX_BYTES) throw new Error(`Entry too large: ${name}`);
    const dest = path.resolve(resolvedOut, name);
    if (!dest.startsWith(resolvedOut + path.sep)) {
      throw new Error(`Path escape blocked: ${name}`);
    }
    if (name.endsWith('/')) continue;

    const lfhNameLen = buf.readUInt16LE(lfhOff + 26);
    const lfhExtraLen = buf.readUInt16LE(lfhOff + 28);
    const start = lfhOff + 30 + lfhNameLen + lfhExtraLen;
    const raw = buf.subarray(start, start + compSize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: MAX_BYTES }) : null;
    if (!data) throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);

    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    extracted++;
  }
  console.log(JSON.stringify({ extracted, outDir: resolvedOut }, null, 2));
}

main();
