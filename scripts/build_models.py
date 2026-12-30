import os
import math
import shutil
import bpy
import bmesh
from mathutils import Vector, Euler

os.makedirs("assets/models", exist_ok=True)
for tex_name in [
    "kite_art.png",
    "kite_delta.png",
    "kite_parafoil.png",
    "school_wall.png",
    "school_wall_normal.data.png",
    "school_wall_roughness.data.png",
    "school_window.png",
]:
    src = os.path.join("assets/textures", tex_name)
    if os.path.exists(src):
        shutil.copyfile(src, os.path.join("/tmp", tex_name))


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, color, roughness=0.65, metallic=0.0, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission is not None and emission_strength > 0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def make_textured_mat(
    name,
    albedo_path,
    roughness=0.55,
    metallic=0.0,
    normal_path=None,
    normal_strength=0.65,
    roughness_path=None,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic

    img = bpy.data.images.load(albedo_path)
    img.pack()
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    if normal_path and os.path.exists(normal_path):
        n_img = bpy.data.images.load(normal_path)
        n_img.colorspace_settings.name = "Non-Color"
        n_img.pack()
        n_tex = nt.nodes.new("ShaderNodeTexImage")
        n_tex.image = n_img
        n_map = nt.nodes.new("ShaderNodeNormalMap")
        n_map.inputs["Strength"].default_value = normal_strength
        nt.links.new(n_tex.outputs["Color"], n_map.inputs["Color"])
        nt.links.new(n_map.outputs["Normal"], bsdf.inputs["Normal"])

    if roughness_path and os.path.exists(roughness_path):
        r_img = bpy.data.images.load(roughness_path)
        r_img.colorspace_settings.name = "Non-Color"
        r_img.pack()
        r_tex = nt.nodes.new("ShaderNodeTexImage")
        r_tex.image = r_img
        nt.links.new(r_tex.outputs["Color"], bsdf.inputs["Roughness"])

    return mat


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


def paint_vertex_ao(obj, base_rgb, top_boost=1.08, bottom_shade=0.78):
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


def ensure_uv(obj, uv_scale=0.5, uv_fit_box=False):
    mesh = obj.data
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    bm = bmesh.new()
    bm.from_mesh(mesh)
    uv_layer = bm.loops.layers.uv.verify()

    if uv_fit_box and len(bm.verts) > 0:
        xs = [v.co.x for v in bm.verts]
        ys = [v.co.y for v in bm.verts]
        zs = [v.co.z for v in bm.verts]
        xmin, xmax = min(xs), max(xs)
        ymin, ymax = min(ys), max(ys)
        zmin, zmax = min(zs), max(zs)
        dx = max(xmax - xmin, 1e-4)
        dy = max(ymax - ymin, 1e-4)
        dz = max(zmax - zmin, 1e-4)
        for face in bm.faces:
            n = face.normal
            ax = max(abs(n.x), abs(n.y), abs(n.z))
            for loop in face.loops:
                co = loop.vert.co
                if abs(n.z) == ax:
                    u = (co.x - xmin) / dx
                    v = (co.y - ymin) / dy
                elif abs(n.x) == ax:
                    u = (co.y - ymin) / dy
                    v = (co.z - zmin) / dz
                else:
                    u = (co.x - xmin) / dx
                    v = (co.z - zmin) / dz
                loop[uv_layer].uv = (u, v)
    else:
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


def add_rounded_box(
    name,
    size,
    location=(0, 0, 0),
    bevel=0.04,
    mat=None,
    vcol_rgb=None,
    uv_scale=0.5,
    uv_fit_box=False,
):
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
    for p in mesh.polygons:
        p.use_smooth = True
    ensure_uv(obj, uv_scale=uv_scale, uv_fit_box=uv_fit_box)
    if vcol_rgb is not None:
        paint_vertex_ao(obj, vcol_rgb)
    if mat is not None:
        mesh.materials.append(mat)
    return obj


def add_capsule(name, radius, length, location=(0, 0, 0), segments=14, mat=None, vcol_rgb=None, pivot_top=False):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=10, radius=radius)
    half = max(0.0, length * 0.5)
    for v in bm.verts:
        if v.co.z > 0:
            v.co.z += half
        else:
            v.co.z -= half
        if pivot_top:
            v.co.z -= (half + radius)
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
# 1 & 2. Stylized Characters: Player & Helper
# ---------------------------------------------------------
def build_character(filepath, jacket_rgb, shorts_rgb, cap_rgb, hair_rgb, has_spool=False):
    reset_scene()
    vmat = make_vcol_mat("CharVCol", roughness=0.62)
    wood_mat = make_vcol_mat("WoodVCol", roughness=0.55)
    skin_rgb = (0.97, 0.80, 0.67)
    shoe_rgb = (0.94, 0.95, 0.98)
    eye_rgb = (0.09, 0.11, 0.16)

    root = bpy.data.objects.new("CharRoot", None)
    bpy.context.collection.objects.link(root)

    # Torso (y-forward in Blender is -Y or +Y; let's face +Y so after Y-up export it faces -Z, or face -Y -> +Z)
    # In Blender export_yup=True: Blender +X -> GLTF +X, Blender +Y -> GLTF -Z, Blender +Z -> GLTF +Y.
    # Let's build character facing -Y in Blender so it faces +Z in Three.js!
    torso = add_rounded_box("Torso", (0.36, 0.24, 0.44), location=(0, 0, 0.86), bevel=0.07, mat=vmat, vcol_rgb=jacket_rgb)
    torso.parent = root

    # Collar / stripe detail
    collar = add_rounded_box("Collar", (0.28, 0.25, 0.08), location=(0, 0, 1.07), bevel=0.03, mat=vmat, vcol_rgb=(0.97, 0.98, 1.0))
    collar.parent = root

    # Shorts / hips
    hips = add_rounded_box("Hips", (0.35, 0.24, 0.20), location=(0, 0, 0.58), bevel=0.06, mat=vmat, vcol_rgb=shorts_rgb)
    hips.parent = root

    # Head pivot
    head_piv = bpy.data.objects.new("HeadPivot", None)
    head_piv.location = (0, 0, 1.12)
    bpy.context.collection.objects.link(head_piv)
    head_piv.parent = root

    head = add_capsule("Head", 0.175, 0.04, location=(0, 0, 0.18), segments=18, mat=vmat, vcol_rgb=skin_rgb)
    head.parent = head_piv

    # Hair cap
    hair = add_capsule("Hair", 0.184, 0.03, location=(0, 0.025, 0.22), segments=16, mat=vmat, vcol_rgb=hair_rgb)
    hair.parent = head_piv

    # Cap / Hat
    cap_dome = add_cylinder("CapDome", 0.185, 0.16, 0.09, location=(0, 0.01, 0.30), segments=16, mat=vmat, vcol_rgb=cap_rgb)
    cap_dome.parent = head_piv
    cap_brim = add_rounded_box("CapBrim", (0.24, 0.16, 0.028), location=(0, -0.14, 0.265), bevel=0.012, mat=vmat, vcol_rgb=cap_rgb)
    cap_brim.parent = head_piv

    # Eyes (facing -Y -> +Z in Three.js)
    for side, sx in [("L", -0.062), ("R", 0.062)]:
        eye = add_capsule(f"Eye{side}", 0.021, 0.01, location=(sx, -0.162, 0.185), segments=10, mat=vmat, vcol_rgb=eye_rgb)
        eye.parent = head_piv

    # Legs (pivoted at hip)
    for side, sx in [("L", -0.10), ("R", 0.10)]:
        leg_piv = bpy.data.objects.new(f"Leg{side}Pivot", None)
        leg_piv.location = (sx, 0, 0.52)
        bpy.context.collection.objects.link(leg_piv)
        leg_piv.parent = root

        leg = add_capsule(f"Leg{side}", 0.065, 0.30, location=(0, 0, 0), segments=12, mat=vmat, vcol_rgb=skin_rgb, pivot_top=True)
        leg.parent = leg_piv

        sock = add_cylinder(f"Sock{side}", 0.068, 0.066, 0.12, location=(0, 0, -0.37), segments=12, mat=vmat, vcol_rgb=(0.98, 0.98, 0.99))
        sock.parent = leg_piv

        shoe = add_rounded_box(f"Shoe{side}", (0.13, 0.22, 0.10), location=(0, -0.03, -0.46), bevel=0.035, mat=vmat, vcol_rgb=shoe_rgb)
        shoe.parent = leg_piv

    # Arms (pivoted at shoulders)
    for side, sx in [("L", -0.24), ("R", 0.24)]:
        arm_piv = bpy.data.objects.new(f"Arm{side}Pivot", None)
        arm_piv.location = (sx, 0, 1.02)
        bpy.context.collection.objects.link(arm_piv)
        arm_piv.parent = root

        sleeve = add_capsule(f"Arm{side}", 0.056, 0.24, location=(0, 0, 0), segments=12, mat=vmat, vcol_rgb=jacket_rgb, pivot_top=True)
        sleeve.parent = arm_piv

        hand = add_capsule(f"Hand{side}", 0.052, 0.02, location=(0, 0, -0.36), segments=10, mat=vmat, vcol_rgb=skin_rgb)
        hand.parent = arm_piv

        if has_spool and side == "R":
            # Wooden kite spool (糸巻き) held in right hand
            spool_core = add_cylinder("SpoolCore", 0.045, 0.045, 0.15, location=(0, -0.08, -0.38), segments=14, mat=wood_mat, vcol_rgb=(0.96, 0.94, 0.85), rot=(0, math.pi * 0.5, 0))
            spool_core.parent = arm_piv
            for fs, fx in [("A", -0.075), ("B", 0.075)]:
                flange = add_cylinder(f"SpoolFlange{fs}", 0.085, 0.085, 0.018, location=(fx, -0.08, -0.38), segments=16, mat=wood_mat, vcol_rgb=(0.74, 0.48, 0.24), rot=(0, math.pi * 0.5, 0))
                flange.parent = arm_piv

    export_glb(filepath)


# ---------------------------------------------------------
# 3. Stylized Japanese Kite (with UV-mapped kite_art.png)
# ---------------------------------------------------------
def build_kite(filepath):
    reset_scene()
    img = bpy.data.images.load("/tmp/kite_art.png")
    img.pack()

    sail_mat = bpy.data.materials.new("KiteSailMat")
    sail_mat.use_nodes = True
    nt = sail_mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.55
    bsdf.inputs["Metallic"].default_value = 0.0

    bamboo_mat = make_vcol_mat("BambooMat", roughness=0.58)
    bamboo_rgb = (0.76, 0.58, 0.30)

    # Rokkaku (hexagonal Japanese fighting/sky kite) in X-Z plane, slight bow bend in Y
    mesh = bpy.data.meshes.new("KiteSail")
    obj = bpy.data.objects.new("KiteSail", mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()

    # 6 outer verts + 1 center vert, slight windward camber
    w = 0.72
    h = 0.92
    pts = [
        (0.0, 0.06, 0.0),      # 0 center
        (0.0, 0.00, h),        # 1 top
        (w, -0.05, h * 0.42),  # 2 top-right
        (w, -0.05, -h * 0.42), # 3 bottom-right
        (0.0, 0.00, -h),       # 4 bottom
        (-w, -0.05, -h * 0.42),# 5 bottom-left
        (-w, -0.05, h * 0.42), # 6 top-left
    ]
    verts_f = [bm.verts.new(p) for p in pts]
    verts_b = [bm.verts.new((p[0], p[1] - 0.018, p[2])) for p in pts]

    ring = [1, 2, 3, 4, 5, 6]
    uv_layer = bm.loops.layers.uv.verify()

    def uv_of(p):
        return ((p[0] / (2 * w)) + 0.5, (p[2] / (2 * h)) + 0.5)

    for i in range(6):
        a = ring[i]
        b = ring[(i + 1) % 6]
        f1 = bm.faces.new((verts_f[0], verts_f[b], verts_f[a]))
        for lp in f1.loops:
            lp[uv_layer].uv = uv_of(lp.vert.co)
        f2 = bm.faces.new((verts_b[0], verts_b[a], verts_b[b]))
        for lp in f2.loops:
            lp[uv_layer].uv = uv_of(lp.vert.co)
        # rim quad
        f3 = bm.faces.new((verts_f[a], verts_f[b], verts_b[b], verts_b[a]))
        for lp in f3.loops:
            lp[uv_layer].uv = uv_of(lp.vert.co)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(sail_mat)

    # Bamboo spine & 2 cross spars
    add_cylinder("SpineSpar", 0.016, 0.016, h * 2.02, location=(0, -0.025, 0), segments=8, mat=bamboo_mat, vcol_rgb=bamboo_rgb)
    add_cylinder("TopSpar", 0.014, 0.014, w * 2.02, location=(0, -0.035, h * 0.42), segments=8, mat=bamboo_mat, vcol_rgb=bamboo_rgb, rot=(0, math.pi * 0.5, 0))
    add_cylinder("BotSpar", 0.014, 0.014, w * 2.02, location=(0, -0.035, -h * 0.42), segments=8, mat=bamboo_mat, vcol_rgb=bamboo_rgb, rot=(0, math.pi * 0.5, 0))

    # Shift so min_z = 0 (export_glb also grounds it)
    export_glb(filepath)


# ---------------------------------------------------------
# 4. Japanese School Building (校舎) — PBR textured facade & reflective windows
# ---------------------------------------------------------
def build_school_building(filepath):
    reset_scene()
    wall_mat = make_textured_mat(
        "SchoolWallMat",
        "/tmp/school_wall.png",
        roughness=0.72,
        metallic=0.0,
        normal_path="/tmp/school_wall_normal.data.png",
        normal_strength=0.45,
        roughness_path="/tmp/school_wall_roughness.data.png",
    )
    window_mat = make_textured_mat(
        "WindowGlassMat",
        "/tmp/school_window.png",
        roughness=0.14,
        metallic=0.22,
    )
    vmat = make_vcol_mat("SchoolVCol", roughness=0.66)
    metal_mat = make_vcol_mat("SchoolMetal", roughness=0.30, metallic=0.65)

    trim = (0.86, 0.82, 0.74)
    roof_col = (0.68, 0.36, 0.28)
    dark_frame = (0.20, 0.25, 0.32)
    rail_col = (0.78, 0.83, 0.88)
    clock_face = (0.99, 0.99, 0.97)
    gold_trim = (0.88, 0.72, 0.34)

    # Main 3-story block: 46m wide (X), 11m deep (Y), 12m tall (Z)
    add_rounded_box("MainBlock", (46.0, 11.0, 12.0), location=(0, 0, 6.0), bevel=0.12, mat=wall_mat, uv_scale=0.24)

    # Horizontal concrete floor bands & crisp cornice
    for z in [0.45, 4.1, 8.0, 12.15]:
        add_rounded_box(f"Band_{z:.1f}", (46.45, 11.45, 0.42), location=(0, 0, z), bevel=0.05, mat=vmat, vcol_rgb=trim)

    # Rooftop parapet, terracotta roof cap & stairwell penthouse
    add_rounded_box("RoofCap", (46.6, 11.6, 0.55), location=(0, 0, 12.55), bevel=0.08, mat=vmat, vcol_rgb=roof_col)
    add_rounded_box("Penthouse", (7.6, 5.2, 3.0), location=(0, 0.6, 14.1), bevel=0.10, mat=wall_mat, uv_scale=0.24)
    add_rounded_box("PenthouseRoof", (8.1, 5.7, 0.38), location=(0, 0.6, 15.72), bevel=0.06, mat=vmat, vcol_rgb=roof_col)

    # Rooftop safety fence rail along front edge (adds crisp architectural silhouette against the sky)
    add_rounded_box("RoofRailTop", (45.2, 0.12, 0.10), location=(0, -5.55, 13.75), bevel=0.02, mat=metal_mat, vcol_rgb=rail_col)
    add_rounded_box("RoofRailMid", (45.2, 0.10, 0.08), location=(0, -5.55, 13.30), bevel=0.02, mat=metal_mat, vcol_rgb=rail_col)
    for rx in range(-22, 23, 4):
        add_rounded_box(f"RoofPost_{rx}", (0.10, 0.10, 1.0), location=(float(rx), -5.55, 13.3), bevel=0.01, mat=metal_mat, vcol_rgb=rail_col)

    # Central entrance awning (昇降口) facing -Y (toward schoolyard)
    add_rounded_box("EntranceBlock", (8.4, 2.9, 3.6), location=(0, -6.45, 1.8), bevel=0.08, mat=wall_mat, uv_scale=0.24)
    add_rounded_box("EntranceRoof", (9.1, 3.6, 0.38), location=(0, -6.65, 3.78), bevel=0.06, mat=vmat, vcol_rgb=roof_col)
    add_rounded_box("EntranceDoor", (5.0, 0.30, 2.65), location=(0, -7.82, 1.35), bevel=0.03, mat=window_mat, uv_fit_box=True)

    # Classic round school clock on the upper facade with metallic bezel
    add_cylinder("ClockRim", 1.22, 1.22, 0.28, location=(0, -5.58, 10.2), segments=28, mat=metal_mat, vcol_rgb=gold_trim, rot=(math.pi * 0.5, 0, 0))
    add_cylinder("ClockFace", 1.02, 1.02, 0.31, location=(0, -5.63, 10.2), segments=28, mat=vmat, vcol_rgb=clock_face, rot=(math.pi * 0.5, 0, 0))
    add_rounded_box("ClockHandH", (0.10, 0.12, 0.55), location=(0.0, -5.80, 10.42), bevel=0.02, mat=vmat, vcol_rgb=dark_frame)
    add_rounded_box("ClockHandM", (0.48, 0.12, 0.09), location=(0.20, -5.81, 10.22), bevel=0.02, mat=vmat, vcol_rgb=dark_frame)

    # Classroom windows across 3 floors with UV-fitted sliding window texture & concrete sills
    window_xs = [-19.5, -15.0, -10.5, -6.0, 6.0, 10.5, 15.0, 19.5]
    for floor_i, fz in enumerate([2.2, 6.0, 9.9]):
        for wx in window_xs:
            add_rounded_box(
                f"Win_{floor_i}_{wx:.0f}",
                (3.45, 0.26, 2.15),
                location=(wx, -5.52, fz),
                bevel=0.02,
                mat=window_mat,
                uv_fit_box=True,
            )
            add_rounded_box(f"Sill_{floor_i}_{wx:.0f}", (3.70, 0.46, 0.19), location=(wx, -5.58, fz - 1.14), bevel=0.02, mat=vmat, vcol_rgb=trim)

    export_glb(filepath)


# ---------------------------------------------------------
# 5. Stylized Tree
# ---------------------------------------------------------
def build_tree(filepath):
    reset_scene()
    vmat = make_vcol_mat("TreeVCol", roughness=0.78)
    trunk_rgb = (0.44, 0.29, 0.18)
    leaf_a = (0.24, 0.58, 0.28)
    leaf_b = (0.34, 0.68, 0.32)

    add_cylinder("Trunk", 0.38, 0.24, 3.2, location=(0, 0, 1.6), segments=10, mat=vmat, vcol_rgb=trunk_rgb)
    # Multi-lobe stylized foliage crown
    blobs = [
        ((0.0, 0.0, 4.3), 1.85, leaf_a),
        ((1.1, 0.5, 3.7), 1.35, leaf_b),
        ((-1.05, 0.4, 3.8), 1.40, leaf_a),
        ((0.2, -1.0, 3.65), 1.30, leaf_b),
        ((-0.3, 0.9, 4.8), 1.25, leaf_b),
    ]
    for idx, (loc, rad, rgb) in enumerate(blobs):
        add_capsule(f"Crown_{idx}", rad, 0.25, location=loc, segments=12, mat=vmat, vcol_rgb=rgb)

    export_glb(filepath)


# ---------------------------------------------------------
# 6. Windsock Pole (吹き流し)
# ---------------------------------------------------------
def build_windsock(filepath):
    reset_scene()
    vmat = make_vcol_mat("SockVCol", roughness=0.55)
    pole_rgb = (0.86, 0.89, 0.92)
    base_rgb = (0.55, 0.58, 0.62)
    red_rgb = (0.92, 0.24, 0.22)
    white_rgb = (0.98, 0.98, 0.99)

    add_cylinder("Base", 0.42, 0.34, 0.45, location=(0, 0, 0.225), segments=12, mat=vmat, vcol_rgb=base_rgb)
    add_cylinder("Pole", 0.08, 0.055, 7.2, location=(0, 0, 3.8), segments=12, mat=vmat, vcol_rgb=pole_rgb)
    add_capsule("Finial", 0.11, 0.02, location=(0, 0, 7.45), segments=10, mat=vmat, vcol_rgb=(0.95, 0.78, 0.22))

    # SockPivot at top of pole; sock points along +X in local space
    piv = bpy.data.objects.new("SockPivot", None)
    piv.location = (0, 0, 7.15)
    bpy.context.collection.objects.link(piv)

    # 5 alternating red/white tapering segments along +X
    seg_len = 0.42
    for i in range(5):
        r1 = 0.32 - i * 0.038
        r2 = 0.32 - (i + 1) * 0.038
        cx = 0.25 + i * seg_len + seg_len * 0.5
        col = red_rgb if i % 2 == 0 else white_rgb
        seg = add_cylinder(f"SockSeg_{i}", r1, r2, seg_len * 1.02, location=(cx, 0, 0), segments=14, mat=vmat, vcol_rgb=col, rot=(0, math.pi * 0.5, 0))
        seg.parent = piv

    export_glb(filepath)


# ---------------------------------------------------------
# 7. Delta Sport Kite (デルタカイト - 上昇・スピード型)
# ---------------------------------------------------------
def build_delta_kite(filepath):
    reset_scene()
    sail_mat = make_textured_mat("DeltaSailMat", "/tmp/kite_delta.png", roughness=0.40, metallic=0.05)
    vmat = make_vcol_mat("DeltaVCol", roughness=0.45, metallic=0.05)
    carbon_mat = make_vcol_mat("CarbonMat", roughness=0.34, metallic=0.22)

    # Sharp swept aerodynamic delta sail with UV-mapped ripstop chevron fabric
    wing_w = 1.04
    nose_z = 0.90
    tail_z = -0.84
    camber_y = 0.09
    thick = 0.020

    # Symmetrical outline (CCW in X-Z plane) with center spine vertices for smooth aerodynamic camber
    mesh = bpy.data.meshes.new("DeltaSail")
    obj = bpy.data.objects.new("DeltaSail", mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()

    pts = [
        (0.0, camber_y, nose_z),              # 0 nose
        (0.0, camber_y + 0.02, 0.08),         # 1 mid spine
        (0.0, camber_y * 0.7, tail_z + 0.16), # 2 tail notch
        (wing_w * 0.52, camber_y * 0.45, 0.02),  # 3 right mid leading edge
        (wing_w, -0.02, tail_z),                 # 4 right wingtip
        (wing_w * 0.52, camber_y * 0.35, -0.58), # 5 right trailing edge
        (-wing_w * 0.52, camber_y * 0.45, 0.02), # 6 left mid leading edge
        (-wing_w, -0.02, tail_z),                # 7 left wingtip
        (-wing_w * 0.52, camber_y * 0.35, -0.58),# 8 left trailing edge
    ]
    vf = [bm.verts.new(p) for p in pts]
    vb = [bm.verts.new((p[0], p[1] - thick, p[2])) for p in pts]

    uv_layer = bm.loops.layers.uv.verify()

    def uv_of(co):
        u = (co.x / (2.0 * wing_w)) + 0.5
        v = (co.z - tail_z) / (nose_z - tail_z)
        return (max(0.0, min(1.0, u)), max(0.0, min(1.0, v)))

    tris = [
        # Right wing
        (0, 3, 1),
        (1, 3, 5),
        (3, 4, 5),
        (1, 5, 2),
        # Left wing
        (0, 1, 6),
        (1, 8, 6),
        (6, 8, 7),
        (1, 2, 8),
    ]
    for a, b, c in tris:
        f_front = bm.faces.new((vf[a], vf[b], vf[c]))
        for lp in f_front.loops:
            lp[uv_layer].uv = uv_of(lp.vert.co)
        f_back = bm.faces.new((vb[a], vb[c], vb[b]))
        for lp in f_back.loops:
            lp[uv_layer].uv = uv_of(lp.vert.co)

    # Perimeter rim quads
    perimeter = [0, 3, 4, 5, 2, 8, 7, 6]
    for i in range(len(perimeter)):
        a = perimeter[i]
        b = perimeter[(i + 1) % len(perimeter)]
        f_rim = bm.faces.new((vf[a], vf[b], vb[b], vb[a]))
        for lp in f_rim.loops:
            lp[uv_layer].uv = uv_of(lp.vert.co)

    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    mesh.materials.append(sail_mat)

    # Triangular vertical stabilizer keel underneath (+Y side faces wind/string)
    keel_mesh = bpy.data.meshes.new("DeltaKeel")
    keel_obj = bpy.data.objects.new("DeltaKeel", keel_mesh)
    bpy.context.collection.objects.link(keel_obj)
    bm = bmesh.new()
    kv_l = [
        bm.verts.new((-0.012, camber_y, 0.32)),
        bm.verts.new((-0.012, camber_y + 0.34, -0.18)),
        bm.verts.new((-0.012, camber_y, -0.62)),
    ]
    kv_r = [
        bm.verts.new((0.012, camber_y, 0.32)),
        bm.verts.new((0.012, camber_y + 0.34, -0.18)),
        bm.verts.new((0.012, camber_y, -0.62)),
    ]
    bm.faces.new(kv_l)
    bm.faces.new(list(reversed(kv_r)))
    for i in range(3):
        j = (i + 1) % 3
        bm.faces.new((kv_l[i], kv_l[j], kv_r[j], kv_r[i]))
    bm.normal_update()
    bm.to_mesh(keel_mesh)
    bm.free()
    ensure_uv(keel_obj)
    paint_vertex_ao(keel_obj, (0.14, 0.56, 0.96), top_boost=1.06, bottom_shade=0.82)
    keel_mesh.materials.append(vmat)

    # Carbon-fiber spars: spine, spreader, and two swept leading-edge rods
    carbon_rgb = (0.14, 0.17, 0.22)
    add_cylinder("DeltaSpine", 0.014, 0.014, 1.62, location=(0, 0.05, 0.06), segments=8, mat=carbon_mat, vcol_rgb=carbon_rgb)
    add_cylinder("DeltaSpreader", 0.013, 0.013, 1.24, location=(0, 0.01, -0.22), segments=8, mat=carbon_mat, vcol_rgb=carbon_rgb, rot=(0, math.pi * 0.5, 0))

    edge_len = math.hypot(wing_w, nose_z - tail_z)
    edge_ang = math.atan2(wing_w, nose_z - tail_z)
    for side, sx in [("R", 1.0), ("L", -1.0)]:
        add_cylinder(
            f"DeltaEdge_{side}",
            0.015,
            0.015,
            edge_len,
            location=(sx * wing_w * 0.5, 0.035, (nose_z + tail_z) * 0.5),
            segments=8,
            mat=carbon_mat,
            vcol_rgb=carbon_rgb,
            rot=(0, -sx * edge_ang, 0),
        )

    export_glb(filepath)


# ---------------------------------------------------------
# 8. Parafoil Soft Kite (ふわっとカイト - 安定・微風型)
# ---------------------------------------------------------
def build_parafoil_kite(filepath):
    reset_scene()
    sail_mat = make_textured_mat("ParafoilSailMat", "/tmp/kite_parafoil.png", roughness=0.50, metallic=0.02)
    vmat = make_vcol_mat("ParafoilVCol", roughness=0.58, metallic=0.0)
    vent_mat = make_vcol_mat("ParafoilVentMat", roughness=0.82, metallic=0.0)

    # 5 plump, inflated ram-air airfoil cells arranged in a gentle friendly arch
    # UV-mapped continuously across the whole canopy from kite_parafoil.png
    cell_xs = [-0.66, -0.33, 0.0, 0.33, 0.66]
    cell_heights = [1.22, 1.38, 1.48, 1.38, 1.22]
    cell_widths = [0.33, 0.34, 0.36, 0.34, 0.33]
    total_half_w = 0.84
    total_half_h = 0.74

    for idx, (cx, ch, cw) in enumerate(zip(cell_xs, cell_heights, cell_widths)):
        arch_y = 0.09 * ((abs(cx) / 0.66) ** 1.6)
        mesh = bpy.data.meshes.new(f"Cell_{idx}")
        obj = bpy.data.objects.new(f"Cell_{idx}", mesh)
        bpy.context.collection.objects.link(obj)
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=12, radius=1.0)
        uv_layer = bm.loops.layers.uv.verify()
        for v in bm.verts:
            z_norm = v.co.z
            taper_y = 0.55 + 0.45 * ((z_norm + 1.0) * 0.5)
            taper_x = 0.88 + 0.12 * math.cos(z_norm * math.pi * 0.45)
            v.co.x *= cw * 0.54 * taper_x
            v.co.y *= 0.17 * taper_y
            v.co.z *= ch * 0.5
        for face in bm.faces:
            for loop in face.loops:
                wx = cx + loop.vert.co.x
                wz = loop.vert.co.z
                u = max(0.0, min(1.0, (wx / (2.0 * total_half_w)) + 0.5))
                v = max(0.0, min(1.0, (wz / (2.0 * total_half_h)) + 0.5))
                loop[uv_layer].uv = (u, v)
        bm.normal_update()
        bm.to_mesh(mesh)
        bm.free()
        obj.location = (cx, arch_y, 0.0)
        for p in mesh.polygons:
            p.use_smooth = True
        mesh.materials.append(sail_mat)

        # Dark recessed air-intake mouth at the leading edge (+Z)
        vent = add_rounded_box(
            f"Vent_{idx}",
            (cw * 0.62, 0.14, 0.09),
            location=(cx, arch_y + 0.03, ch * 0.46),
            bevel=0.025,
            mat=vent_mat,
            vcol_rgb=(0.14, 0.22, 0.30),
        )
        vent.rotation_euler = Euler((0.25, 0, 0), "XYZ")

    # Twin soft stabilizing keel fins underneath (on +Y bridle side)
    for side, kx in [("L", -0.34), ("R", 0.34)]:
        keel_mesh = bpy.data.meshes.new(f"ParaKeel_{side}")
        keel_obj = bpy.data.objects.new(f"ParaKeel_{side}", keel_mesh)
        bpy.context.collection.objects.link(keel_obj)
        bm = bmesh.new()
        kl = [
            bm.verts.new((kx - 0.014, 0.14, 0.45)),
            bm.verts.new((kx - 0.014, 0.46, 0.02)),
            bm.verts.new((kx - 0.014, 0.14, -0.52)),
        ]
        kr = [
            bm.verts.new((kx + 0.014, 0.14, 0.45)),
            bm.verts.new((kx + 0.014, 0.46, 0.02)),
            bm.verts.new((kx + 0.014, 0.14, -0.52)),
        ]
        bm.faces.new(kl)
        bm.faces.new(list(reversed(kr)))
        for i in range(3):
            j = (i + 1) % 3
            bm.faces.new((kl[i], kl[j], kr[j], kr[i]))
        bm.normal_update()
        bm.to_mesh(keel_mesh)
        bm.free()
        ensure_uv(keel_obj)
        paint_vertex_ao(keel_obj, (0.96, 0.98, 1.0), top_boost=1.05, bottom_shade=0.85)
        keel_mesh.materials.append(vmat)

    export_glb(filepath)


if __name__ == "__main__":
    import sys

    kites_only = "--kites-only" in sys.argv
    if not kites_only:
        build_character(
            "assets/models/player.glb",
            jacket_rgb=(0.18, 0.55, 0.92),
            shorts_rgb=(0.16, 0.22, 0.36),
            cap_rgb=(0.94, 0.28, 0.24),
            hair_rgb=(0.16, 0.12, 0.10),
            has_spool=True,
        )
        build_character(
            "assets/models/helper.glb",
            jacket_rgb=(0.98, 0.54, 0.22),
            shorts_rgb=(0.24, 0.34, 0.28),
            cap_rgb=(0.98, 0.82, 0.22),
            hair_rgb=(0.22, 0.14, 0.10),
            has_spool=False,
        )
        build_kite("assets/models/kite.glb")
        build_school_building("assets/models/school_building.glb")
        build_tree("assets/models/tree.glb")
        build_windsock("assets/models/windsock.glb")

    build_delta_kite("assets/models/kite_delta.glb")
    build_parafoil_kite("assets/models/kite_parafoil.glb")
    print("All GLB models built successfully!")
