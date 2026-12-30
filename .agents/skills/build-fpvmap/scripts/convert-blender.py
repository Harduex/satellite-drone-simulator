"""Headless Blender converter for recipe.json -> .fpvmap build directory.

Uses isolated per-source scenes when chunkSize > 0 to avoid Blender's O(N^2)
object/material slowdown on huge multi-FBX worlds (30k+ objects). Exports:
  - world.glb (full scene when chunkSize == 0, or tiny anchor when chunked)
  - chunks/<src>_<gx>_<gy>.glb (when chunkSize > 0)
  - collision.glb (merged, texture-free collision mesh when emitCollision)
  - build-report.json (bounds, chunk AABBs, raycast-verified spawns)

Usage:
  blender --background --python-exit-code 1 --python convert-blender.py -- \
    --recipe <path/to/recipe.json>
"""

import argparse
import json
import math
import os
import re
import sys
import bpy
from mathutils import Vector


def log(msg):
    print(f"[convert-blender] {msg}", flush=True)


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--recipe", required=True)
    return parser.parse_args(argv)


def yup_to_blender(x, y, z):
    return Vector((float(x), float(-z), float(y)))


def compile_patterns(patterns):
    return [re.compile(p, re.IGNORECASE) for p in (patterns or [])]


def matches_any(text, regexes):
    return any(r.search(text) for r in regexes)


def build_texture_index(search_dirs):
    index = {}
    for root_dir in search_dirs or []:
        if not os.path.isdir(root_dir):
            continue
        for dirpath, _, filenames in os.walk(root_dir):
            for fn in filenames:
                low = fn.lower()
                if low not in index:
                    index[low] = os.path.join(dirpath, fn)
    return index


def relink_and_resize_images(tex_index, max_dim):
    relinked = 0
    resized = 0
    for img in list(bpy.data.images):
        if img.name in ("Render Result", "Viewer Node"):
            continue
        if img.packed_file is None:
            fp = bpy.path.abspath(img.filepath) if img.filepath else ""
            if not fp or not os.path.isfile(fp):
                base = os.path.basename(fp or img.name).lower()
                found = tex_index.get(base)
                if not found:
                    stem = os.path.splitext(base)[0]
                    for ext in (".png", ".jpg", ".jpeg", ".tga", ".bmp"):
                        if stem + ext in tex_index:
                            found = tex_index[stem + ext]
                            break
                if found:
                    img.filepath = found
                    try:
                        img.reload()
                        relinked += 1
                    except Exception:
                        pass
        w, h = img.size[0], img.size[1]
        if max_dim and (w > max_dim or h > max_dim):
            scale = min(max_dim / w, max_dim / h)
            nw = max(1, int(round(w * scale)))
            nh = max(1, int(round(h * scale)))
            try:
                img.scale(nw, nh)
                resized += 1
            except Exception:
                pass
    return relinked, resized


def fix_zero_opacity_materials():
    fixed = 0
    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        for node in mat.node_tree.nodes:
            if node.type == "BSDF_PRINCIPLED":
                alpha_sock = node.inputs.get("Alpha")
                if alpha_sock and not alpha_sock.is_linked and alpha_sock.default_value <= 0.001:
                    alpha_sock.default_value = 1.0
                    fixed += 1
    return fixed


def compute_object_world_aabb(obj):
    bmin = Vector((float("inf"), float("inf"), float("inf")))
    bmax = Vector((float("-inf"), float("-inf"), float("-inf")))
    for corner in obj.bound_box:
        wc = obj.matrix_world @ Vector(corner)
        bmin.x = min(bmin.x, wc.x)
        bmin.y = min(bmin.y, wc.y)
        bmin.z = min(bmin.z, wc.z)
        bmax.x = max(bmax.x, wc.x)
        bmax.y = max(bmax.y, wc.y)
        bmax.z = max(bmax.z, wc.z)
    return bmin, bmax


def select_only(objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    if objs:
        bpy.context.view_layer.objects.active = objs[0]


def export_selected_glb(filepath, export_materials="EXPORT"):
    os.makedirs(os.path.dirname(os.path.abspath(filepath)), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_materials=export_materials,
        export_image_format="AUTO",
        export_texcoords=(export_materials != "NONE"),
        export_normals=True,
    )


def create_anchor_plane(name, origin_z=0.0):
    mesh = bpy.data.meshes.new(name + "_mesh")
    s = 0.05
    z = origin_z - 5.0
    mesh.from_pydata([(-s, -s, z), (s, -s, z), (0.0, s, z)], [], [(0, 1, 2)])
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def import_source_into_empty(src, lod_regexes, scale, origin_offset):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    src_path = os.path.abspath(src["path"])
    if not os.path.isfile(src_path):
        raise FileNotFoundError(f"Missing source file: {src_path}")
    ext = os.path.splitext(src_path)[1].lower()
    log(f"Importing {src_path}...")
    if ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=src_path)
    elif ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=src_path)
    elif ext == ".blend":
        bpy.ops.wm.open_mainfile(filepath=src_path)
    else:
        raise ValueError(f"Unsupported source extension: {ext}")

    excl = compile_patterns(src.get("excludePatterns"))
    offset = src.get("offset") or [0, 0, 0]
    off_vec = Vector((float(offset[0]), float(offset[1]), float(offset[2]))) - origin_offset

    to_remove = []
    kept = []
    for o in list(bpy.data.objects):
        if o.type == "MESH" and (matches_any(o.name, lod_regexes) or matches_any(o.name, excl)):
            to_remove.append(o)
        elif o.type == "MESH" and o.data and len(o.data.polygons) > 0:
            kept.append(o)
    for o in to_remove:
        bpy.data.objects.remove(o, do_unlink=True)

    # Apply offset and uniform scale only to top-level objects.
    for o in list(bpy.data.objects):
        if o.parent is None:
            if off_vec.length > 0:
                o.location += off_vec
            if scale != 1.0:
                o.scale *= scale
    bpy.context.view_layer.update()
    log(f"  kept {len(kept)} meshes, dropped {len(to_remove)} LOD/excluded meshes")
    return kept, len(to_remove)


def process_chunked_sources(recipe, tex_index, lod_regexes, col_excl):
    out_dir = os.path.abspath(recipe["outputDir"])
    max_tex_dim = int(recipe.get("maxTextureDim", 1024))
    chunk_size = float(recipe.get("chunkSize", 1500))
    chunk_max_dist = float(recipe.get("chunkMaxDistance", 3200))
    emit_collision = bool(recipe.get("emitCollision", True))
    scale = float(recipe.get("scale", 1.0))
    origin_cfg = recipe.get("origin", [0, 0, 0])
    origin_offset = Vector((0.0, 0.0, 0.0)) if origin_cfg == "auto" else Vector((float(origin_cfg[0]), float(origin_cfg[1]), float(origin_cfg[2])))

    spawns_cfg = recipe.get("spawns") or [{"id": "origin", "name": "Origin", "x": 0, "z": 0, "clearance": 5, "headingDeg": 0}]
    spawn_best = {sp["id"]: None for sp in spawns_cfg}

    global_min = Vector((float("inf"), float("inf"), float("inf")))
    global_max = Vector((float("-inf"), float("-inf"), float("-inf")))
    chunks_meta = []
    temp_col_files = []
    total_meshes = 0
    total_removed_lod = 0

    for idx, src in enumerate(recipe["sources"]):
        stem = re.sub(r"[^a-zA-Z0-9_-]+", "_", os.path.splitext(os.path.basename(src["path"]))[0]).lower()
        meshes, removed_lod = import_source_into_empty(src, lod_regexes, scale, origin_offset)
        total_meshes += len(meshes)
        total_removed_lod += removed_lod

        relinked, resized = relink_and_resize_images(tex_index, max_tex_dim)
        fixed_alpha = fix_zero_opacity_materials()
        log(f"  relinked={relinked} resized={resized} fixed_alpha={fixed_alpha}")

        obj_aabbs = {}
        smin = Vector((float("inf"), float("inf"), float("inf")))
        smax = Vector((float("-inf"), float("-inf"), float("-inf")))
        for o in meshes:
            mn, mx = compute_object_world_aabb(o)
            obj_aabbs[o] = (mn, mx)
            smin.x, smin.y, smin.z = min(smin.x, mn.x), min(smin.y, mn.y), min(smin.z, mn.z)
            smax.x, smax.y, smax.z = max(smax.x, mx.x), max(smax.y, mx.y), max(smax.z, mx.z)
        global_min.x, global_min.y, global_min.z = min(global_min.x, smin.x), min(global_min.y, smin.y), min(global_min.z, smin.z)
        global_max.x, global_max.y, global_max.z = max(global_max.x, smax.x), max(global_max.y, smax.y), max(global_max.z, smax.z)

        # Raycast spawns that fall inside this source's footprint.
        depsgraph = bpy.context.evaluated_depsgraph_get()
        for sp in spawns_cfg:
            bx = float(sp["x"])
            by = -float(sp["z"])
            if bx < smin.x - 5 or bx > smax.x + 5 or by < smin.y - 5 or by > smax.y + 5:
                continue
            ray_origin = Vector((bx, by, smax.z + 50.0))
            hit, loc, _, _, hit_obj, _ = bpy.context.scene.ray_cast(depsgraph, ray_origin, Vector((0.0, 0.0, -1.0)))
            if hit:
                prev = spawn_best[sp["id"]]
                if prev is None or loc.z > prev["z"]:
                    spawn_best[sp["id"]] = {"z": float(loc.z), "hit": f"{stem}:{hit_obj.name if hit_obj else '?'}"}

        # Export spatial chunks for this source.
        grid = {}
        for o in meshes:
            mn, mx = obj_aabbs[o]
            gx = int(math.floor(((mn.x + mx.x) * 0.5) / chunk_size))
            gy = int(math.floor(((mn.y + mx.y) * 0.5) / chunk_size))
            grid.setdefault((gx, gy), []).append(o)

        for (gx, gy), group in sorted(grid.items()):
            cmin = Vector((float("inf"), float("inf"), float("inf")))
            cmax = Vector((float("-inf"), float("-inf"), float("-inf")))
            for o in group:
                mn, mx = obj_aabbs[o]
                cmin.x, cmin.y, cmin.z = min(cmin.x, mn.x), min(cmin.y, mn.y), min(cmin.z, mn.z)
                cmax.x, cmax.y, cmax.z = max(cmax.x, mx.x), max(cmax.y, mx.y), max(cmax.z, mx.z)
            rel_file = f"chunks/{stem}_{gx}_{gy}.glb"
            abs_file = os.path.join(out_dir, rel_file)
            select_only(group)
            export_selected_glb(abs_file, export_materials="EXPORT")
            chunks_meta.append({
                "file": rel_file,
                "min": [round(cmin.x, 2), round(cmin.z, 2), round(-cmax.y, 2)],
                "max": [round(cmax.x, 2), round(cmax.z, 2), round(-cmin.y, 2)],
                "maxDistance": chunk_max_dist,
            })
        log(f"  exported {len(grid)} chunks for {stem}")

        if emit_collision:
            col_meshes = [o for o in meshes if not matches_any(o.name, col_excl)]
            col_tmp = os.path.join(out_dir, f"_col_{idx}_{stem}.glb")
            select_only(col_meshes)
            export_selected_glb(col_tmp, export_materials="NONE")
            temp_col_files.append(col_tmp)
            log(f"  exported temp collision {os.path.basename(col_tmp)} ({len(col_meshes)} meshes)")

    # Write minimal world.glb anchor.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    anchor = create_anchor_plane("fpvmap_anchor", global_min.z if math.isfinite(global_min.z) else 0.0)
    select_only([anchor])
    export_selected_glb(os.path.join(out_dir, "world.glb"), export_materials="NONE")

    # Merge temporary texture-free collision GLBs into one collision.glb.
    collision_file = None
    if emit_collision and temp_col_files:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        for col_tmp in temp_col_files:
            log(f"Merging collision {os.path.basename(col_tmp)}...")
            bpy.ops.import_scene.gltf(filepath=col_tmp)
        all_col = [o for o in bpy.data.objects if o.type == "MESH" and o.data]
        collision_file = "collision.glb"
        select_only(all_col)
        export_selected_glb(os.path.join(out_dir, collision_file), export_materials="NONE")
        log(f"Merged {collision_file} ({len(all_col)} meshes)")
        for col_tmp in temp_col_files:
            try:
                os.remove(col_tmp)
            except OSError:
                pass

    verified_spawns = []
    for sp in spawns_cfg:
        sx = float(sp["x"])
        sz = float(sp["z"])
        clearance = float(sp.get("clearance", 4.0))
        best = spawn_best[sp["id"]]
        if best is not None:
            sy = best["z"] + clearance
            hit_name = best["hit"]
        else:
            sy = float(sp.get("fallbackY", 25.0))
            hit_name = None
        verified_spawns.append({
            "id": sp["id"],
            "name": sp["name"],
            "position": [round(sx, 2), round(sy, 2), round(sz, 2)],
            "headingDeg": float(sp.get("headingDeg", 0)),
            "raycastHit": hit_name,
        })
        log(f"spawn {sp['id']}: pos=[{sx:.1f}, {sy:.1f}, {sz:.1f}] hit={hit_name}")

    yup_bounds = {
        "min": [round(global_min.x, 2), round(global_min.z, 2), round(-global_max.y, 2)],
        "max": [round(global_max.x, 2), round(global_max.z, 2), round(-global_min.y, 2)],
    }

    return {
        "meshes": total_meshes,
        "removedLodMeshes": total_removed_lod,
        "bounds": yup_bounds,
        "spawns": verified_spawns,
        "chunks": chunks_meta,
        "collisionFile": collision_file,
    }


def main():
    args = parse_args()
    with open(args.recipe, "r", encoding="utf-8") as f:
        recipe = json.load(f)

    out_dir = os.path.abspath(recipe["outputDir"])
    os.makedirs(out_dir, exist_ok=True)
    lod_regexes = compile_patterns(recipe.get("excludeLodPatterns") or [r"^lod[_\d]", r"_lod\d*$", r"\blod\b"])
    col_excl = compile_patterns(recipe.get("collisionExcludePatterns") or [])
    tex_index = build_texture_index(recipe.get("textureSearchDirs") or [])

    report = process_chunked_sources(recipe, tex_index, lod_regexes, col_excl)
    report_path = os.path.join(out_dir, "build-report.json")
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    log(f"Wrote {report_path}")


if __name__ == "__main__":
    main()
