"""Headless Blender inspector for FBX / blend / GLB map sources.

Usage:
  blender --background --python-exit-code 1 --python inspect-assets.py -- \
    --input <file1> [--input <file2> ...] [--out <report.json>]
"""

import argparse
import json
import os
import re
import sys
import bpy
from mathutils import Vector

LOD_RE = re.compile(r"(^lod[_\d]|_lod\d*$|\blod\b)", re.IGNORECASE)


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", action="append", required=True)
    parser.add_argument("--out", default="")
    return parser.parse_args(argv)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_source(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".blend":
        bpy.ops.wm.open_mainfile(filepath=path)
    else:
        raise ValueError(f"Unsupported input format: {ext}")


def inspect_file(path):
    clear_scene()
    import_source(path)
    bpy.context.view_layer.update()

    meshes = [o for o in bpy.data.objects if o.type == "MESH" and o.data]
    lod_count = sum(1 for o in meshes if LOD_RE.search(o.name))
    verts = 0
    tris = 0
    bmin = Vector((float("inf"), float("inf"), float("inf")))
    bmax = Vector((float("-inf"), float("-inf"), float("-inf")))

    for o in meshes:
        verts += len(o.data.vertices)
        tris += sum(max(0, len(p.vertices) - 2) for p in o.data.polygons)
        for corner in o.bound_box:
            wc = o.matrix_world @ Vector(corner)
            bmin.x = min(bmin.x, wc.x)
            bmin.y = min(bmin.y, wc.y)
            bmin.z = min(bmin.z, wc.z)
            bmax.x = max(bmax.x, wc.x)
            bmax.y = max(bmax.y, wc.y)
            bmax.z = max(bmax.z, wc.z)

    missing_images = 0
    oversized_images = 0
    for img in bpy.data.images:
        if img.name in ("Render Result", "Viewer Node"):
            continue
        if img.size[0] == 0 or img.size[1] == 0:
            missing_images += 1
        elif img.size[0] > 2048 or img.size[1] > 2048:
            oversized_images += 1

    # Convert Blender Z-up bounds to Three.js y-up-meters: (x, z, -y)
    bounds = None
    if meshes:
        bounds = {
            "blenderMin": [round(bmin.x, 2), round(bmin.y, 2), round(bmin.z, 2)],
            "blenderMax": [round(bmax.x, 2), round(bmax.y, 2), round(bmax.z, 2)],
            "yUpMin": [round(bmin.x, 2), round(bmin.z, 2), round(-bmax.y, 2)],
            "yUpMax": [round(bmax.x, 2), round(bmax.z, 2), round(-bmin.y, 2)],
        }

    return {
        "file": path,
        "sizeMB": round(os.path.getsize(path) / 1048576, 2),
        "objects": len(bpy.data.objects),
        "meshes": len(meshes),
        "lodCandidates": lod_count,
        "vertices": verts,
        "triangles": tris,
        "materials": len(bpy.data.materials),
        "images": len([i for i in bpy.data.images if i.name not in ("Render Result", "Viewer Node")]),
        "missingImages": missing_images,
        "oversizedImages": oversized_images,
        "bounds": bounds,
    }


def main():
    args = parse_args()
    reports = [inspect_file(os.path.abspath(p)) for p in args.input]
    output = json.dumps(reports, indent=2)
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(output + "\n")
    print(output)


if __name__ == "__main__":
    main()
