import os
import math
import bpy
import bmesh
from mathutils import Vector, Euler

os.makedirs("assets/models", exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_vcol_mat(name, roughness=0.68, metallic=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    vcol = nt.nodes.new("ShaderNodeVertexColor")
    vcol.layer_name = "Col"
    nt.links.new(vcol.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    return mat


def paint_vertex_ao(obj, base_rgb, top_boost=1.08, bottom_shade=0.76):
    mesh = obj.data
    if not mesh.color_attributes:
        mesh.color_attributes.new(name="Col", type="BYTE_COLOR", domain="CORNER")
    col_attr = mesh.color_attributes["Col"]
    verts = mesh.vertices
    zs = [v.co.z for v in verts]
    zmin, zmax = (min(zs), max(zs)) if zs else (0.0, 1.0)
    span = max(zmax - zmin, 1e-4)
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            v = verts[mesh.loops[li].vertex_index]
            t = (v.co.z - zmin) / span
            shade = bottom_shade + (top_boost - bottom_shade) * (t ** 0.7)
            r = min(1.0, base_rgb[0] * shade)
            g = min(1.0, base_rgb[1] * shade)
            b = min(1.0, base_rgb[2] * shade)
            col_attr.data[li].color = (r, g, b, 1.0)


def ensure_uv(obj, uv_scale=0.5):
    mesh = obj.data
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    bm = bmesh.new()
    bm.from_mesh(mesh)
    uv_layer = bm.loops.layers.uv.verify()
    for face in bm.faces:
        n = face.normal
        ax = max(abs(n.x), abs(n.y), abs(n.z))
        for loop in face.loops:
            co = loop.vert.co
            if abs(n.z) == ax:
                u, v = co.x, co.y
            elif abs(n.x) == ax:
                u, v = co.y, co.z
            else:
                u, v = co.x, co.z
            loop[uv_layer].uv = (u * uv_scale + 0.5, v * uv_scale + 0.5)
    bm.to_mesh(mesh)
    bm.free()


def add_cylinder(name, r1, r2, depth, location=(0, 0, 0), segments=14, mat=None, vcol_rgb=None, rot=(0, 0, 0)):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments, radius1=r1, radius2=r2, depth=depth)
    bm.to_mesh(mesh)
    bm.free()
    obj.location = location
    obj.rotation_euler = Euler(rot, "XYZ")
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    obj.select_set(False)
    for p in mesh.polygons:
        p.use_smooth = True
    ensure_uv(obj)
    if vcol_rgb is not None:
        paint_vertex_ao(obj, vcol_rgb)
    if mat is not None:
        mesh.materials.append(mat)
    return obj


def add_slanted_bamboo(name, radius, height, slant_drop, location=(0, 0, 0), segments=14, mat=None, outer_rgb=(0.24, 0.58, 0.22), inner_rgb=(0.88, 0.84, 0.58)):
    """Create a bamboo stalk with an authentic diagonal 'sogigiri' cut facing -Y (front in Three.js +Z)."""
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()

    ring_bot = []
    ring_mid = []
    ring_top = []
    for i in range(segments):
        ang = (i / segments) * math.pi * 2.0
        cx = math.cos(ang) * radius
        cy = math.sin(ang) * radius
        # -Y is front (lower cut edge), +Y is back (higher peak)
        top_z = height + (math.sin(ang) * 0.5 + 0.5) * slant_drop - slant_drop * 0.5
        mid_z = height * 0.52
        ring_bot.append(bm.verts.new((cx, cy, 0.0)))
        ring_mid.append(bm.verts.new((cx * 1.03, cy * 1.03, mid_z)))
        ring_top.append(bm.verts.new((cx, cy, top_z)))

    for i in range(segments):
        j = (i + 1) % segments
        bm.faces.new((ring_bot[i], ring_bot[j], ring_mid[j], ring_mid[i]))
        bm.faces.new((ring_mid[i], ring_mid[j], ring_top[j], ring_top[i]))

    # Bottom cap and slanted top cut face
    bm.faces.new(list(reversed(ring_bot)))
    top_face = bm.faces.new(ring_top)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()

    obj.location = location
    for p in mesh.polygons:
        p.use_smooth = True
    # Keep top slanted cut crisp
    if len(mesh.polygons) > 0:
        mesh.polygons[-1].use_smooth = False

    ensure_uv(obj)
    if not mesh.color_attributes:
        mesh.color_attributes.new(name="Col", type="BYTE_COLOR", domain="CORNER")
    col_attr = mesh.color_attributes["Col"]
    verts = mesh.vertices
    for idx, poly in enumerate(mesh.polygons):
        is_cut_face = idx == len(mesh.polygons) - 1
        rgb = inner_rgb if is_cut_face else outer_rgb
        for li in poly.loop_indices:
            v = verts[mesh.loops[li].vertex_index]
            t = max(0.0, min(1.0, v.co.z / max(height, 1e-4)))
            shade = 0.96 if is_cut_face else (0.78 + 0.28 * t)
            col_attr.data[li].color = (min(1.0, rgb[0] * shade), min(1.0, rgb[1] * shade), min(1.0, rgb[2] * shade), 1.0)
    if mat is not None:
        mesh.materials.append(mat)
    return obj


def add_sphere_blob(name, radius, scale_xyz=(1.0, 1.0, 1.0), location=(0, 0, 0), segments=12, mat=None, vcol_rgb=None):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=8, radius=radius)
    for v in bm.verts:
        v.co.x *= scale_xyz[0]
        v.co.y *= scale_xyz[1]
        v.co.z *= scale_xyz[2]
    bm.to_mesh(mesh)
    bm.free()
    obj.location = location
    for p in mesh.polygons:
        p.use_smooth = True
    ensure_uv(obj)
    if vcol_rgb is not None:
        paint_vertex_ao(obj, vcol_rgb)
    if mat is not None:
        mesh.materials.append(mat)
    return obj


def join_all_meshes(name):
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        return None
    bpy.ops.object.select_all(action="DESELECT")
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.join()
    joined = bpy.context.view_layer.objects.active
    joined.name = name
    return joined


def ground_scene_min_z():
    bpy.context.view_layer.update()
    min_z = 1e9
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            for corner in obj.bound_box:
                w = obj.matrix_world @ Vector(corner)
                if w.z < min_z:
                    min_z = w.z
    if abs(min_z) > 1e-4 and min_z < 1e8:
        roots = [o for o in bpy.context.scene.objects if o.parent is None]
        for r in roots:
            r.location.z -= min_z
        bpy.context.view_layer.update()


def export_glb(filepath):
    ground_scene_min_z()
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format="GLB",
        export_lights=False,
        export_image_format="WEBP",
        export_image_quality=85,
        export_vertex_color="ACTIVE",
        export_yup=True,
    )
    print(f"Exported {filepath}")


# ---------------------------------------------------------
# 1. Kadomatsu (門松) — single merged mesh for 1-draw-call instancing!
# ---------------------------------------------------------
def build_kadomatsu(filepath):
    reset_scene()
    vmat = make_vcol_mat("KadomatsuVCol", roughness=0.62)

    straw_rgb = (0.82, 0.69, 0.42)
    straw_dark = (0.68, 0.54, 0.30)
    rope_red = (0.88, 0.16, 0.16)
    rope_white = (0.97, 0.96, 0.93)
    rope_gold = (0.90, 0.72, 0.24)
    pine_dark = (0.12, 0.34, 0.16)
    pine_mid = (0.18, 0.46, 0.20)
    plum_red = (0.92, 0.22, 0.34)
    plum_white = (0.98, 0.95, 0.96)
    bamboo_green = (0.24, 0.58, 0.22)
    bamboo_cut = (0.90, 0.85, 0.58)

    # Woven straw base (菰)
    add_cylinder("StrawBase", 0.52, 0.58, 1.05, location=(0, 0, 0.525), segments=16, mat=vmat, vcol_rgb=straw_rgb)
    # Dark wood foot plinth
    add_cylinder("FootPlinth", 0.56, 0.54, 0.14, location=(0, 0, 0.07), segments=16, mat=vmat, vcol_rgb=straw_dark)

    # Festive rope bands (荒縄 & 紅白水引)
    for idx, (rz, col) in enumerate([
        (0.24, rope_gold),
        (0.54, rope_red),
        (0.62, rope_white),
        (0.90, rope_gold),
    ]):
        r_band = 0.555 + (rz / 1.05) * 0.045
        add_cylinder(f"RopeBand_{idx}", r_band, r_band, 0.065, location=(0, 0, rz), segments=16, mat=vmat, vcol_rgb=col)

    # Decorative front bow knot (紅白結び) facing -Y (front in Three.js +Z)
    add_sphere_blob("KnotCenter", 0.085, (1.1, 0.7, 1.0), location=(0, -0.58, 0.58), segments=10, mat=vmat, vcol_rgb=rope_gold)
    add_sphere_blob("KnotL", 0.095, (1.3, 0.55, 0.75), location=(-0.14, -0.57, 0.58), segments=10, mat=vmat, vcol_rgb=rope_red)
    add_sphere_blob("KnotR", 0.095, (1.3, 0.55, 0.75), location=(0.14, -0.57, 0.58), segments=10, mat=vmat, vcol_rgb=rope_white)

    # 3 staggered diagonal-cut bamboo stalks (center tallest, left mid, right slightly lower)
    add_slanted_bamboo("BambooCenter", 0.135, 2.35, 0.36, location=(0.0, 0.09, 0.75), segments=14, mat=vmat, outer_rgb=bamboo_green, inner_rgb=bamboo_cut)
    add_slanted_bamboo("BambooLeft", 0.125, 1.98, 0.32, location=(-0.21, -0.04, 0.75), segments=14, mat=vmat, outer_rgb=bamboo_green, inner_rgb=bamboo_cut)
    add_slanted_bamboo("BambooRight", 0.125, 1.72, 0.30, location=(0.21, -0.04, 0.75), segments=14, mat=vmat, outer_rgb=bamboo_green, inner_rgb=bamboo_cut)

    # Lush pine boughs (松) surrounding the bamboo
    pine_clusters = [
        ((0.0, -0.34, 1.24), 0.36, (1.2, 0.9, 0.85), pine_dark),
        ((-0.34, -0.18, 1.28), 0.34, (1.1, 1.0, 0.9), pine_mid),
        ((0.34, -0.18, 1.26), 0.34, (1.1, 1.0, 0.9), pine_mid),
        ((-0.26, 0.24, 1.32), 0.35, (1.0, 1.0, 0.95), pine_dark),
        ((0.26, 0.24, 1.30), 0.35, (1.0, 1.0, 0.95), pine_dark),
        ((0.0, 0.32, 1.40), 0.34, (1.1, 0.95, 0.9), pine_mid),
        ((-0.14, -0.28, 1.48), 0.26, (1.0, 0.9, 0.85), pine_mid),
        ((0.16, -0.26, 1.46), 0.26, (1.0, 0.9, 0.85), pine_dark),
    ]
    for i, (loc, rad, sc, col) in enumerate(pine_clusters):
        add_sphere_blob(f"Pine_{i}", rad, sc, location=loc, segments=10, mat=vmat, vcol_rgb=col)

    # Red & white plum blossoms (紅白梅) on the front
    blossoms = [
        ((-0.26, -0.44, 1.34), 0.085, plum_red),
        ((-0.14, -0.48, 1.20), 0.075, plum_white),
        ((0.04, -0.50, 1.38), 0.090, plum_red),
        ((0.22, -0.46, 1.26), 0.080, plum_white),
        ((0.30, -0.36, 1.42), 0.075, plum_red),
        ((-0.08, -0.42, 1.56), 0.070, plum_white),
    ]
    for i, (loc, rad, col) in enumerate(blossoms):
        add_sphere_blob(f"Plum_{i}", rad, (1.0, 0.65, 1.0), location=loc, segments=8, mat=vmat, vcol_rgb=col)

    # Join all parts into 1 mesh so InstancedMesh uses just 1 draw call!
    join_all_meshes("Kadomatsu")
    export_glb(filepath)


# ---------------------------------------------------------
# 2. Shimenawa (しめ縄) for School Entrance Awning
# ---------------------------------------------------------
def build_shimenawa(filepath):
    reset_scene()
    vmat = make_vcol_mat("ShimenawaVCol", roughness=0.66)

    straw_gold = (0.86, 0.72, 0.36)
    straw_deep = (0.76, 0.60, 0.26)
    white_paper = (0.98, 0.98, 0.99)
    daidai_orange = (0.96, 0.50, 0.08)
    leaf_green = (0.16, 0.48, 0.20)
    red_accent = (0.88, 0.16, 0.16)

    # Thick arched twisted straw rope spanning X = -3.1 .. +3.1
    segs = 20
    half_w = 3.1
    for i in range(segs):
        t0 = -1.0 + (2.0 * i) / segs
        t1 = -1.0 + (2.0 * (i + 1)) / segs
        tm = 0.5 * (t0 + t1)
        x0, x1 = t0 * half_w, t1 * half_w
        # Gentle festive arch: thicker in center, tapering at ends
        z0 = 1.35 + (1.0 - t0 * t0) * 0.28
        z1 = 1.35 + (1.0 - t1 * t1) * 0.28
        r0 = 0.10 + (1.0 - abs(t0)) * 0.15
        r1 = 0.10 + (1.0 - abs(t1)) * 0.15
        dx = x1 - x0
        dz = z1 - z0
        seg_len = math.hypot(dx, dz) * 1.12
        pitch = math.atan2(dz, dx)
        col = straw_gold if i % 2 == 0 else straw_deep
        add_cylinder(
            f"RopeSeg_{i}",
            r0,
            r1,
            seg_len,
            location=((x0 + x1) * 0.5, 0.0, (z0 + z1) * 0.5),
            segments=10,
            mat=vmat,
            vcol_rgb=col,
            rot=(0.0, math.pi * 0.5 - pitch, 0.0),
        )

    # 4 white zigzag Shide (紙垂) paper streamers hanging down
    for idx, sx in enumerate([-2.1, -0.95, 0.95, 2.1]):
        t = sx / half_w
        top_z = 1.35 + (1.0 - t * t) * 0.28 - 0.12
        # Build a 3-step zigzag paper strip
        for step, (ox, oz, w, h, rot_y) in enumerate([
            (0.0, -0.14, 0.16, 0.26, 0.18),
            (0.09, -0.34, 0.18, 0.26, -0.22),
            (-0.02, -0.54, 0.20, 0.28, 0.16),
        ]):
            mesh = bpy.data.meshes.new(f"Shide_{idx}_{step}")
            obj = bpy.data.objects.new(f"Shide_{idx}_{step}", mesh)
            bpy.context.collection.objects.link(obj)
            bm = bmesh.new()
            bmesh.ops.create_cube(bm, size=1.0)
            bmesh.ops.scale(bm, vec=(w, 0.025, h), verts=bm.verts)
            bm.to_mesh(mesh)
            bm.free()
            obj.location = (sx + ox, -0.12, top_z + oz)
            obj.rotation_euler = Euler((0.0, rot_y, 0.0), "XYZ")
            bpy.context.view_layer.objects.active = obj
            obj.select_set(True)
            bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
            obj.select_set(False)
            ensure_uv(obj)
            paint_vertex_ao(obj, white_paper, top_boost=1.02, bottom_shade=0.92)
            mesh.materials.append(vmat)

    # Central ornament: fern leaves (裏白), red-white fan/mizuhiki, and bright orange Daidai (橙)
    add_sphere_blob("FernL", 0.24, (1.45, 0.25, 0.65), location=(-0.26, -0.14, 1.38), segments=10, mat=vmat, vcol_rgb=leaf_green)
    add_sphere_blob("FernR", 0.24, (1.45, 0.25, 0.65), location=(0.26, -0.14, 1.38), segments=10, mat=vmat, vcol_rgb=leaf_green)
    add_sphere_blob("RedRibbon", 0.22, (1.15, 0.35, 1.05), location=(0.0, -0.18, 1.56), segments=10, mat=vmat, vcol_rgb=red_accent)
    add_sphere_blob("Daidai", 0.20, (1.05, 0.95, 0.92), location=(0.0, -0.25, 1.48), segments=12, mat=vmat, vcol_rgb=daidai_orange)

    join_all_meshes("Shimenawa")
    export_glb(filepath)


if __name__ == "__main__":
    build_kadomatsu("assets/models/kadomatsu.glb")
    build_shimenawa("assets/models/shimenawa.glb")
    print("New Year models exported successfully.")
