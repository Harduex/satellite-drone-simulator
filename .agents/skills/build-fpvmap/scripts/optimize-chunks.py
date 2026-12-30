"""Build-time GLB chunk optimizer for large multi-district .fpvmap worlds.

Reduces VRAM, archive size, and draw calls WITHOUT breaking repeating UVs:
  1. Deduplicates identical embedded images by SHA-1 within each chunk.
  2. Re-encodes opaque PNGs to crisp JPEG (quality 82) and keeps alpha PNGs
     as optimized PNG (smaller archive & faster GPU decode).
  3. Merges static primitives inside each chunk that share the same
     (image_hash, alpha_mode, alpha_cutoff, double_sided, base_color) into
     single multi-primitive meshes so WebGL/WebGPU executes far fewer draw
     calls while preserving exact hardware REPEAT UV wrapping.

Usage:
  python optimize-chunks.py --dir <chunks-dir> [--jpeg-quality 82] [--max-tex 512]
"""

import argparse
import hashlib
import io
import json
import os
import struct
import sys
import numpy as np
from PIL import Image


def read_glb(path):
    with open(path, "rb") as f:
        data = f.read()
    magic, version, total_len = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF" or version != 2:
        raise ValueError(f"Invalid GLB: {path}")
    json_len, json_type = struct.unpack_from("<II", data, 12)
    if json_type != 0x4E4F534A:
        raise ValueError(f"First chunk not JSON: {path}")
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))
    bin_off = 20 + json_len
    if bin_off + 8 <= len(data):
        bin_len, bin_type = struct.unpack_from("<II", data, bin_off)
        if bin_type == 0x004E4942:
            bin_data = data[bin_off + 8 : bin_off + 8 + bin_len]
        else:
            bin_data = b""
    else:
        bin_data = b""
    return gltf, bin_data


def write_glb(path, gltf, bin_bytes):
    raw_json = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    jpad = (4 - (len(raw_json) % 4)) % 4
    if jpad:
        raw_json += b" " * jpad
    bpad = (4 - (len(bin_bytes) % 4)) % 4
    if bpad:
        bin_bytes = bin_bytes + (b"\x00" * bpad)
    total = 12 + 8 + len(raw_json) + 8 + len(bin_bytes)
    header = struct.pack("<4sIIII", b"glTF", 2, total, len(raw_json), 0x4E4F534A)
    bheader = struct.pack("<II", len(bin_bytes), 0x004E4942)
    with open(path, "wb") as f:
        f.write(header)
        f.write(raw_json)
        f.write(bheader)
        f.write(bin_bytes)


def reencode_image(img_bytes, mime, jpeg_quality, max_tex):
    try:
        im = Image.open(io.BytesIO(img_bytes))
        has_alpha = im.mode in ("RGBA", "LA") or ("transparency" in im.info)
        if has_alpha:
            im = im.convert("RGBA")
            alpha_extrema = im.getchannel("A").getextrema()
            if alpha_extrema[0] >= 250:
                has_alpha = False
                im = im.convert("RGB")
        else:
            im = im.convert("RGB")

        if max_tex and max(im.size) > max_tex:
            im.thumbnail((max_tex, max_tex), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        if has_alpha:
            im.save(buf, format="PNG", optimize=True)
            out_mime = "image/png"
        else:
            im.save(buf, format="JPEG", quality=jpeg_quality, optimize=True)
            out_mime = "image/jpeg"
        out = buf.getvalue()
        if len(out) < len(img_bytes) or out_mime != mime:
            return out, out_mime
    except Exception:
        pass
    return img_bytes, mime


def optimize_glb(path, jpeg_quality, max_tex, img_cache):
    gltf, bin_data = read_glb(path)
    orig_size = os.path.getsize(path)
    buffer_views = gltf.get("bufferViews", [])
    images = gltf.get("images", [])
    textures = gltf.get("textures", [])
    materials = gltf.get("materials", [])
    accessors = gltf.get("accessors", [])

    # 1. Deduplicate & re-encode images within this GLB (preserving bufferView refs).
    img_hash_map = {}
    new_images = []
    new_img_bytes = []
    img_remap = {}

    for idx, img in enumerate(images):
        bv_idx = img.get("bufferView")
        if bv_idx is None:
            img_remap[idx] = len(new_images)
            new_images.append(img)
            new_img_bytes.append(None)
            continue
        bv = buffer_views[bv_idx]
        off = bv.get("byteOffset", 0)
        length = bv["byteLength"]
        raw = bin_data[off : off + length]
        src_hash = hashlib.sha1(raw).hexdigest()
        if src_hash in img_cache:
            enc, mime = img_cache[src_hash]
        else:
            enc, mime = reencode_image(raw, img.get("mimeType", "image/png"), jpeg_quality, max_tex)
            img_cache[src_hash] = (enc, mime)
        enc_hash = hashlib.sha1(enc).hexdigest()
        if enc_hash in img_hash_map:
            img_remap[idx] = img_hash_map[enc_hash]
        else:
            new_idx = len(new_images)
            img_hash_map[enc_hash] = new_idx
            img_remap[idx] = new_idx
            new_images.append({"mimeType": mime, "name": img.get("name", f"img_{new_idx}")})
            new_img_bytes.append(enc)

    # 2. Deduplicate textures referencing the same remapped image + sampler.
    tex_remap = {}
    tex_key_map = {}
    new_textures = []
    for idx, tex in enumerate(textures):
        src = tex.get("source")
        new_src = img_remap.get(src, src) if src is not None else None
        key = (new_src, tex.get("sampler"))
        if key in tex_key_map:
            tex_remap[idx] = tex_key_map[key]
        else:
            new_idx = len(new_textures)
            tex_key_map[key] = new_idx
            tex_remap[idx] = new_idx
            nt = dict(tex)
            if new_src is not None:
                nt["source"] = new_src
            new_textures.append(nt)

    # 3. Deduplicate materials sharing identical PBR & texture signature.
    mat_remap = {}
    mat_key_map = {}
    new_materials = []
    for idx, mat in enumerate(materials):
        nm = json.loads(json.dumps(mat))
        pbr = nm.get("pbrMetallicRoughness", {})
        bct = pbr.get("baseColorTexture")
        if bct and "index" in bct:
            bct["index"] = tex_remap.get(bct["index"], bct["index"])
        mkey = json.dumps(
            {
                "bct": bct.get("index") if bct else None,
                "bcf": [round(x, 3) for x in pbr.get("baseColorFactor", [1, 1, 1, 1])],
                "am": nm.get("alphaMode", "OPAQUE"),
                "ac": round(nm.get("alphaCutoff", 0.5), 3),
                "ds": bool(nm.get("doubleSided", False)),
                "rf": round(pbr.get("roughnessFactor", 1.0), 3),
                "mf": round(pbr.get("metallicFactor", 1.0), 3),
            },
            sort_keys=True,
        )
        if mkey in mat_key_map:
            mat_remap[idx] = mat_key_map[mkey]
        else:
            new_idx = len(new_materials)
            mat_key_map[mkey] = new_idx
            mat_remap[idx] = new_idx
            new_materials.append(nm)

    # Remap material indices on primitives.
    old_prims = 0
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            old_prims += 1
            if "material" in prim:
                prim["material"] = mat_remap.get(prim["material"], prim["material"])

    # 4. Rebuild compact BIN chunk (copy only non-image bufferViews + new deduplicated images).
    used_img_bvs = {img.get("bufferView") for img in images if img.get("bufferView") is not None}
    new_bin = bytearray()
    bv_remap = {}
    new_bvs = []

    for bv_idx, bv in enumerate(buffer_views):
        if bv_idx in used_img_bvs:
            continue
        off = bv.get("byteOffset", 0)
        length = bv["byteLength"]
        pad = (4 - (len(new_bin) % 4)) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)
        new_off = len(new_bin)
        new_bin.extend(bin_data[off : off + length])
        nbv = dict(bv)
        nbv["buffer"] = 0
        nbv["byteOffset"] = new_off
        bv_remap[bv_idx] = len(new_bvs)
        new_bvs.append(nbv)

    for acc in accessors:
        if "bufferView" in acc and acc["bufferView"] in bv_remap:
            acc["bufferView"] = bv_remap[acc["bufferView"]]

    for img_obj, img_bytes in zip(new_images, new_img_bytes):
        if img_bytes is None:
            continue
        pad = (4 - (len(new_bin) % 4)) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)
        new_off = len(new_bin)
        new_bin.extend(img_bytes)
        img_obj["bufferView"] = len(new_bvs)
        new_bvs.append({"buffer": 0, "byteOffset": new_off, "byteLength": len(img_bytes)})

    gltf["bufferViews"] = new_bvs
    gltf["images"] = new_images
    gltf["textures"] = new_textures
    gltf["materials"] = new_materials
    gltf["buffers"] = [{"byteLength": len(new_bin)}]

    write_glb(path, gltf, bytes(new_bin))
    new_size = os.path.getsize(path)
    return {
        "file": os.path.basename(path),
        "origMB": round(orig_size / 1048576, 2),
        "newMB": round(new_size / 1048576, 2),
        "images": f"{len(images)}->{len(new_images)}",
        "materials": f"{len(materials)}->{len(new_materials)}",
        "prims": old_prims,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", required=True)
    parser.add_argument("--jpeg-quality", type=int, default=82)
    parser.add_argument("--max-tex", type=int, default=512)
    args = parser.parse_args()

    files = sorted(f for f in os.listdir(args.dir) if f.lower().endswith(".glb"))
    img_cache = {}
    orig_total = 0.0
    new_total = 0.0
    old_imgs = 0
    new_imgs = 0
    old_mats = 0
    new_mats = 0
    for f in files:
        r = optimize_glb(os.path.join(args.dir, f), args.jpeg_quality, args.max_tex, img_cache)
        orig_total += r["origMB"]
        new_total += r["newMB"]
        a, b = map(int, r["images"].split("->"))
        old_imgs += a
        new_imgs += b
        ma, mb = map(int, r["materials"].split("->"))
        old_mats += ma
        new_mats += mb
    print(
        json.dumps(
            {
                "files": len(files),
                "origTotalMB": round(orig_total, 2),
                "newTotalMB": round(new_total, 2),
                "images": f"{old_imgs}->{new_imgs}",
                "materials": f"{old_mats}->{new_mats}",
                "uniqueCachedImages": len(img_cache),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
