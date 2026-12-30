import os
import math
import bpy
import bmesh
from mathutils import Vector, Euler

os.makedirs("assets/models", exist_ok=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_vcol_mat(name, roughness=0.58, metallic=0.0):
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
            col_attr.data[li].color = (
                min(1.0, base_rgb[0] * shade),
                min(1.0, base_rgb[1] * shade),
                min(1.0, base_rgb[2] * shade),
                1.0,
            )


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


def add_rounded_box(name, size, location=(0, 0, 0), bevel=0.03, mat=None, vcol_rgb=None, rot=(0, 0, 0)):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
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


def add_cylinder(name, r1, r2, depth, location=(0, 0, 0), segments=16, mat=None, vcol_rgb=None, rot=(0, 0, 0)):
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


def add_sphere(name, radius, location=(0, 0, 0), segments=16, mat=None, vcol_rgb=None):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=12, radius=radius)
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
# 1. Morning Assembly Podium (朝礼台)
#    Facing -Y in Blender -> +Z in Three.js (toward schoolyard)
# ---------------------------------------------------------
def build_choureidai(filepath):
    reset_scene()
    steel_mat = make_vcol_mat("PodiumSteel", roughness=0.34, metallic=0.62)
    wood_mat = make_vcol_mat("PodiumDeck", roughness=0.68, metallic=0.0)
    concrete_mat = make_vcol_mat("PodiumBase", roughness=0.84, metallic=0.0)

    steel_rgb = (0.78, 0.82, 0.86)
    dark_steel_rgb = (0.28, 0.34, 0.40)
    deck_rgb = (0.72, 0.56, 0.38)
    deck_alt_rgb = (0.68, 0.52, 0.35)
    trim_rgb = (0.86, 0.88, 0.90)

    W = 4.6
    D = 2.4
    H = 1.05

    # Concrete footing pads under legs
    for sx in [-W * 0.46, 0.0, W * 0.46]:
        for sy in [-D * 0.44, D * 0.44]:
            add_rounded_box(f"Pad_{sx:.1f}_{sy:.1f}", (0.36, 0.36, 0.12), location=(sx, sy, 0.06), bevel=0.02, mat=concrete_mat, vcol_rgb=(0.72, 0.73, 0.74))
            add_cylinder(f"Leg_{sx:.1f}_{sy:.1f}", 0.055, 0.055, H - 0.10, location=(sx, sy, 0.10 + (H - 0.10) * 0.5), segments=12, mat=steel_mat, vcol_rgb=dark_steel_rgb)

    # Under-deck perimeter steel frame
    add_rounded_box("FrameFront", (W, 0.12, 0.14), location=(0, -D * 0.46, H - 0.10), bevel=0.015, mat=steel_mat, vcol_rgb=dark_steel_rgb)
    add_rounded_box("FrameBack", (W, 0.12, 0.14), location=(0, D * 0.46, H - 0.10), bevel=0.015, mat=steel_mat, vcol_rgb=dark_steel_rgb)
    add_rounded_box("FrameLeft", (0.12, D, 0.14), location=(-W * 0.48, 0, H - 0.10), bevel=0.015, mat=steel_mat, vcol_rgb=dark_steel_rgb)
    add_rounded_box("FrameRight", (0.12, D, 0.14), location=(W * 0.48, 0, H - 0.10), bevel=0.015, mat=steel_mat, vcol_rgb=dark_steel_rgb)

    # Lower horizontal tie bars
    add_rounded_box("TieFront", (W * 0.92, 0.06, 0.06), location=(0, -D * 0.44, 0.34), bevel=0.01, mat=steel_mat, vcol_rgb=steel_rgb)
    add_rounded_box("TieBack", (W * 0.92, 0.06, 0.06), location=(0, D * 0.44, 0.34), bevel=0.01, mat=steel_mat, vcol_rgb=steel_rgb)

    # Wooden/composite deck planks across top
    num_planks = 8
    plank_d = (D - 0.14) / num_planks
    for i in range(num_planks):
        py = -D * 0.5 + 0.07 + plank_d * (i + 0.5)
        col = deck_rgb if i % 2 == 0 else deck_alt_rgb
        add_rounded_box(f"Plank_{i}", (W - 0.08, plank_d * 0.92, 0.08), location=(0, py, H + 0.02), bevel=0.012, mat=wood_mat, vcol_rgb=col)

    # Front modesty panel / school-style white skirt board on the schoolyard-facing (-Y) side
    add_rounded_box("FrontSkirt", (W - 0.24, 0.05, H * 0.62), location=(0, -D * 0.46, H * 0.52), bevel=0.01, mat=wood_mat, vcol_rgb=trim_rgb)

    # Back & Side tubular steel safety guardrails (open at right-rear stairs)
    rail_h = 0.92
    rail_top_z = H + 0.06 + rail_h
    rail_mid_z = H + 0.06 + rail_h * 0.5

    # Back rail posts & horizontal bars (+Y side)
    for rx in [-W * 0.46, -W * 0.16, W * 0.16, W * 0.46]:
        add_cylinder(f"BackPost_{rx:.1f}", 0.032, 0.032, rail_h, location=(rx, D * 0.46, H + 0.06 + rail_h * 0.5), segments=10, mat=steel_mat, vcol_rgb=steel_rgb)
    add_cylinder("BackRailTop", 0.034, 0.034, W * 0.94, location=(0, D * 0.46, rail_top_z), segments=10, mat=steel_mat, vcol_rgb=steel_rgb, rot=(0, math.pi * 0.5, 0))
    add_cylinder("BackRailMid", 0.026, 0.026, W * 0.94, location=(0, D * 0.46, rail_mid_z), segments=10, mat=steel_mat, vcol_rgb=steel_rgb, rot=(0, math.pi * 0.5, 0))

    # Left side rail (-X side)
    add_cylinder("LeftPostF", 0.032, 0.032, rail_h, location=(-W * 0.46, -D * 0.44, H + 0.06 + rail_h * 0.5), segments=10, mat=steel_mat, vcol_rgb=steel_rgb)
    add_cylinder("LeftRailTop", 0.034, 0.034, D * 0.92, location=(-W * 0.46, 0.01, rail_top_z), segments=10, mat=steel_mat, vcol_rgb=steel_rgb, rot=(math.pi * 0.5, 0, 0))
    add_cylinder("LeftRailMid", 0.026, 0.026, D * 0.92, location=(-W * 0.46, 0.01, rail_mid_z), segments=10, mat=steel_mat, vcol_rgb=steel_rgb, rot=(math.pi * 0.5, 0, 0))

    # Front-center speaker's lectern / podium stand facing schoolyard (-Y)
    add_rounded_box("LecternStand", (0.72, 0.44, 0.95), location=(0, -D * 0.30, H + 0.52), bevel=0.02, mat=wood_mat, vcol_rgb=(0.56, 0.38, 0.22))
    add_rounded_box("LecternTop", (0.86, 0.56, 0.07), location=(0, -D * 0.30, H + 1.02), bevel=0.015, mat=wood_mat, vcol_rgb=(0.64, 0.44, 0.26), rot=(-0.18, 0, 0))

    # 3-step access stairs on the right side (+X)
    stair_w = 1.25
    for s in range(3):
        step_z = (s + 1) * (H / 3.8)
        step_x = W * 0.5 + 0.32 * (3 - s)
        add_rounded_box(f"Step_{s}", (0.34, stair_w, 0.08), location=(step_x, 0.0, step_z), bevel=0.012, mat=wood_mat, vcol_rgb=deck_rgb)
    # Stair side stringers
    for sy in [-stair_w * 0.48, stair_w * 0.48]:
        add_rounded_box(f"Stringer_{sy:.1f}", (1.35, 0.06, 0.14), location=(W * 0.5 + 0.58, sy, H * 0.46), bevel=0.01, mat=steel_mat, vcol_rgb=dark_steel_rgb, rot=(0, 0.62, 0))

    export_glb(filepath)


# ---------------------------------------------------------
# 2. School Flagpole (国旗掲揚ポール) — 10.2m tall metallic mast
# ---------------------------------------------------------
def build_flagpole(filepath):
    reset_scene()
    concrete_mat = make_vcol_mat("PoleConcrete", roughness=0.84, metallic=0.0)
    steel_mat = make_vcol_mat("PoleSteel", roughness=0.22, metallic=0.78)
    gold_mat = make_vcol_mat("PoleGold", roughness=0.20, metallic=0.88)

    # Stepped concrete plinth base
    add_cylinder("PlinthBot", 0.58, 0.54, 0.38, location=(0, 0, 0.19), segments=8, mat=concrete_mat, vcol_rgb=(0.76, 0.78, 0.80))
    add_cylinder("PlinthTop", 0.42, 0.34, 0.36, location=(0, 0, 0.54), segments=8, mat=concrete_mat, vcol_rgb=(0.82, 0.84, 0.86))

    # Tapered stainless-steel mast (reaches z = 10.2m, so a 3.0m tall flag hoisted near top centers at ~8.5m = half school height)
    add_cylinder("Collar", 0.14, 0.12, 0.24, location=(0, 0, 0.82), segments=14, mat=steel_mat, vcol_rgb=(0.84, 0.87, 0.90))
    add_cylinder("Mast", 0.105, 0.058, 9.45, location=(0, 0, 0.75 + 9.45 * 0.5), segments=16, mat=steel_mat, vcol_rgb=(0.90, 0.92, 0.95))

    # Halyard cleat near bottom of mast
    add_rounded_box("Cleat", (0.05, 0.16, 0.22), location=(0.11, 0, 1.85), bevel=0.01, mat=steel_mat, vcol_rgb=(0.65, 0.68, 0.72))

    # Top pulley truck & golden finial orb (金球)
    add_cylinder("Truck", 0.09, 0.075, 0.14, location=(0, 0, 10.22), segments=14, mat=steel_mat, vcol_rgb=(0.85, 0.88, 0.92))
    add_sphere("Finial", 0.16, location=(0, 0, 10.42), segments=16, mat=gold_mat, vcol_rgb=(0.96, 0.78, 0.22))

    export_glb(filepath)


if __name__ == "__main__":
    build_choureidai("assets/models/choureidai.glb")
    build_flagpole("assets/models/flagpole.glb")
