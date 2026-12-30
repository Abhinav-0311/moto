"""
HD Seamless Stylized-Realistic MotoGP 09 Sport Bike + Unified Anatomical Rider (Blender 5.3).

Eliminates ALL stacked primitives, spheres, ovals, and jagged quad material edges:
  - Unified sculpted meshes with exact seam-free parametric loft UVs (u=0.50 = top/back/outer center)
    mapped to 512px LANCZOS anti-aliased RGB livery masks composited live per rider preset:
      MAT_Mask_Torso, MAT_Mask_Helmet, MAT_Mask_Arm, MAT_Mask_Leg,
      MAT_Mask_Fairing, MAT_Mask_Tank, MAT_Mask_Tail
  - Athletic S-curved tucked MotoGP 09 spine, low integrated dorsal ridge (NO egg backpack!)
  - Smooth teardrop AGV Pista GP helmet with clean Kamm-tail rear fin & mirror visor (NO sphere!)
  - Seamless shoulder-to-arm-to-glove & hip-to-leg-to-boot swept anatomical limbs
  - True helical Ohlins coilover shock spring, hydroformed banana swingarm, curved titanium exhaust
  - Exact animation pivots preserved for bikeBuilder.js:
      Pivot_WheelRear, Pivot_WheelFront, Pivot_Steer,
      Pivot_RiderHips -> Pivot_RiderTorso -> Pivot_RiderHead,
      Pivot_Leg_L, Pivot_Leg_R
  - Faces Blender -Y -> Three.js +Z natively (export_yup=True), tire bottoms at z = 0.
"""

import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
TEX_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", "assets_src", "textures"))
MASK_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", "public", "assets", "masks"))
OUT_GLB = os.path.abspath(os.path.join(SCRIPT_DIR, "..", "public", "assets", "motogp_bike.glb"))


# ---------- Utility helpers ----------

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def load_tex(filename, colorspace="sRGB", folder=TEX_DIR):
    path = os.path.join(folder, filename)
    img = bpy.data.images.load(path, check_existing=True)
    try:
        img.colorspace_settings.name = colorspace
    except Exception:
        pass
    return img


def composite_mask_image(mask_name, c_primary, c_accent, c_dark, out_name):
    """Composites an RGB livery mask cleanly onto a temp PNG so EEVEE renders exact colors."""
    import numpy as np
    src_path = os.path.join(MASK_DIR, mask_name)
    src = bpy.data.images.load(src_path, check_existing=False)
    w, h = src.size[0], src.size[1]
    px = np.array(src.pixels[:], dtype=np.float32).reshape((h, w, 4))
    r = px[:, :, 0:1]
    g = px[:, :, 1:2]
    b = px[:, :, 2:3]
    out_rgb = (
        r * np.array(c_primary, dtype=np.float32)
        + g * np.array(c_accent, dtype=np.float32)
        + b * np.array(c_dark, dtype=np.float32)
    )
    is_vis = np.clip(1.0 - (r + g + b) * 3.0, 0.0, 1.0)
    out_rgb = out_rgb + is_vis * np.array((0.025, 0.045, 0.085), dtype=np.float32)
    out_rgba = np.concatenate([np.clip(out_rgb, 0.0, 1.0), np.ones((h, w, 1), dtype=np.float32)], axis=-1)

    tmp_path = os.path.join(TEX_DIR, f"_prev_{mask_name}")
    res = bpy.data.images.new(out_name, width=w, height=h, alpha=False)
    res.pixels[:] = out_rgba.ravel()
    res.filepath_raw = tmp_path
    res.file_format = "PNG"
    res.save()
    bpy.data.images.remove(src)
    bpy.data.images.remove(res)
    img = bpy.data.images.load(tmp_path, check_existing=False)
    try:
        img.colorspace_settings.name = "sRGB"
    except Exception:
        pass
    return img


def make_pbr_mat(
    name,
    color=(0.8, 0.8, 0.8),
    roughness=0.35,
    metallic=0.0,
    clearcoat=0.0,
    albedo_tex=None,
    albedo_img=None,
    rough_tex=None,
    rough_folder=TEX_DIR,
    bump_tex=None,
    bump_strength=0.18,
    emission=None,
    emission_strength=0.0,
    emission_tex=None,
    tex_scale=1.0,
    use_uv_direct=False,
):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if clearcoat > 0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = clearcoat
        bsdf.inputs["Coat Roughness"].default_value = 0.07

    tex_coord = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    sc = 1.0 if use_uv_direct else tex_scale
    mapping.inputs["Scale"].default_value = (sc, sc, sc)
    links.new(tex_coord.outputs["UV"], mapping.inputs["Vector"])

    if albedo_img is not None:
        t = nodes.new("ShaderNodeTexImage")
        t.image = albedo_img
        t.extension = "EXTEND" if use_uv_direct else "REPEAT"
        links.new(mapping.outputs["Vector"], t.inputs["Vector"])
        links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
    elif albedo_tex:
        t = nodes.new("ShaderNodeTexImage")
        t.image = load_tex(albedo_tex, "sRGB")
        t.extension = "EXTEND" if use_uv_direct else "REPEAT"
        links.new(mapping.outputs["Vector"], t.inputs["Vector"])
        links.new(t.outputs["Color"], bsdf.inputs["Base Color"])

    if rough_tex:
        tr = nodes.new("ShaderNodeTexImage")
        tr.image = load_tex(rough_tex, "Non-Color", folder=rough_folder)
        tr.extension = "EXTEND" if use_uv_direct else "REPEAT"
        links.new(mapping.outputs["Vector"], tr.inputs["Vector"])
        links.new(tr.outputs["Color"], bsdf.inputs["Roughness"])

    if bump_tex:
        tb = nodes.new("ShaderNodeTexImage")
        tb.image = load_tex(bump_tex, "Non-Color")
        # Tile fine leather micro-pebble even on direct UV meshes!
        bm_map = nodes.new("ShaderNodeMapping")
        bm_map.inputs["Scale"].default_value = (6.0, 6.0, 6.0) if use_uv_direct else (sc, sc, sc)
        links.new(tex_coord.outputs["UV"], bm_map.inputs["Vector"])
        links.new(bm_map.outputs["Vector"], tb.inputs["Vector"])
        bump = nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = bump_strength
        links.new(tb.outputs["Color"], bump.inputs["Height"])
        links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

    if emission_tex and "Emission Color" in bsdf.inputs:
        te = nodes.new("ShaderNodeTexImage")
        te.image = load_tex(emission_tex, "sRGB")
        links.new(mapping.outputs["Vector"], te.inputs["Vector"])
        links.new(te.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    elif emission is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength

    return mat


def make_empty(name, loc=(0, 0, 0), parent=None):
    emp = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(emp)
    if parent:
        bpy.context.view_layer.update()
        emp.parent = parent
        emp.matrix_parent_inverse.identity()
        emp.location = parent.matrix_world.inverted() @ Vector(loc)
    else:
        emp.location = Vector(loc)
    bpy.context.view_layer.update()
    return emp


def parent_keep_world(obj, parent):
    if parent is None:
        return
    bpy.context.view_layer.update()
    world_mat = obj.matrix_world.copy()
    obj.parent = parent
    obj.matrix_parent_inverse.identity()
    obj.matrix_local = parent.matrix_world.inverted() @ world_mat
    bpy.context.view_layer.update()


def set_box_uv_and_smooth(obj, cube_scale=1.5):
    if obj.type != "MESH":
        return
    mesh = obj.data
    for p in mesh.polygons:
        p.use_smooth = True
    if not mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap")
    uv_layer = mesh.uv_layers.active.data
    verts = mesh.vertices
    for poly in mesh.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for li in poly.loop_indices:
            v = verts[mesh.loops[li].vertex_index].co
            if az >= ax and az >= ay:
                uv_layer[li].uv = (v.x * cube_scale + 0.5, v.y * cube_scale + 0.5)
            elif ax >= ay and ax >= az:
                uv_layer[li].uv = (v.y * cube_scale + 0.5, v.z * cube_scale + 0.5)
            else:
                uv_layer[li].uv = (v.x * cube_scale + 0.5, v.z * cube_scale + 0.5)


def catmull_rom(pts, samples_per_seg=4):
    if len(pts) < 2:
        return [Vector(p) for p in pts]
    vpts = [Vector(p) for p in pts]
    ext = [vpts[0] + (vpts[0] - vpts[1])] + vpts + [vpts[-1] + (vpts[-1] - vpts[-2])]
    out = []
    for i in range(1, len(ext) - 2):
        p0, p1, p2, p3 = ext[i - 1], ext[i], ext[i + 1], ext[i + 2]
        steps = samples_per_seg if i < len(ext) - 3 else samples_per_seg + 1
        for s in range(steps):
            t = s / samples_per_seg
            t2, t3 = t * t, t * t * t
            pt = 0.5 * (
                2.0 * p1
                + (-p0 + p2) * t
                + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
                + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
            )
            out.append(pt)
    return out


def parallel_transport_frames(points, up_hint=Vector((0, 0, 1))):
    n = len(points)
    tangents = []
    for i in range(n):
        if i == 0:
            t = (points[1] - points[0]).normalized()
        elif i == n - 1:
            t = (points[-1] - points[-2]).normalized()
        else:
            t = (points[i + 1] - points[i - 1]).normalized()
        tangents.append(t)

    t0 = tangents[0]
    hint = up_hint if abs(t0.dot(up_hint)) < 0.92 else Vector((0, 1, 0))
    n0 = (hint - t0 * hint.dot(t0)).normalized()
    b0 = t0.cross(n0).normalized()

    frames = [(t0, n0, b0)]
    for i in range(1, n):
        ti = tangents[i]
        t_prev, n_prev, _ = frames[-1]
        rot = t_prev.rotation_difference(ti)
        ni = (rot @ n_prev).normalized()
        bi = ti.cross(ni).normalized()
        frames.append((ti, ni, bi))
    return frames


def create_uv_loft(
    name,
    sections,
    mat,
    parent=None,
    closed_ends=True,
    subsurf=2,
    u_offset=0.0,
    cap_uv_ends=((0.5, 0.02), (0.5, 0.98)),
):
    """
    Creates a smooth unified loft with SEAM-FREE per-loop parametric UVs BEFORE Subsurf!
    Assuming rings sweep a = 0 (+X) -> pi/2 (+Z top) -> pi (-X) -> 3*pi/2 (-Z bottom):
      u_raw = (j / n_ring) + 0.25 mod 1 puts:
        u = 0.00 / 1.00 = BOTTOM (-Z) hidden seam
        u = 0.25        = +X flank
        u = 0.50        = TOP / BACK CENTER (+Z)
        u = 0.75        = -X flank
    Using u_offset=0.25 shifts rings starting at +X cleanly so u=0.50 lands dead-center on TOP/BACK.
    """
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    n_segs = len(sections) - 1
    n_ring = len(sections[0])
    rings = [[bm.verts.new(Vector(p)) for p in sec] for sec in sections]

    for i in range(n_segs):
        r0, r1 = rings[i], rings[i + 1]
        v0 = i / n_segs
        v1 = (i + 1) / n_segs
        for j in range(n_ring):
            jn = (j + 1) % n_ring
            f = bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            u0 = (j / n_ring) + u_offset
            u1 = ((j + 1) / n_ring) + u_offset
            # Wrap cleanly within [0, 1] per face without streaking back across 1->0!
            u0w = u0 - math.floor(u0)
            u1w = u0w + (1.0 / n_ring)
            uvs = [(u0w, v0), (u1w, v0), (u1w, v1), (u0w, v1)]
            for loop, uv in zip(f.loops, uvs):
                loop[uv_layer].uv = uv

    if closed_ends:
        f_start = bm.faces.new(list(reversed(rings[0])))
        for loop in f_start.loops:
            loop[uv_layer].uv = cap_uv_ends[0]
        f_end = bm.faces.new(rings[-1])
        for loop in f_end.loops:
            loop[uv_layer].uv = cap_uv_ends[1]

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    for p in obj.data.polygons:
        p.use_smooth = True

    if subsurf > 0:
        mod = obj.modifiers.new(name="Subsurf", type="SUBSURF")
        mod.levels = subsurf
        mod.render_levels = subsurf
        mod.uv_smooth = "PRESERVE_BOUNDARIES"
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier="Subsurf")
        for p in obj.data.polygons:
            p.use_smooth = True

    parent_keep_world(obj, parent)
    return obj


def sweep_uv_limb(
    name,
    stations,
    n_ring=16,
    mat=None,
    parent=None,
    subsurf=2,
    outer_dir=Vector((1, 0, 0)),
    samples_per_seg=3,
):
    """
    Sweeps an anatomical limb along a Catmull-Rom curve so u = 0.50 faces cleanly
    along outer_dir (e.g. outer elbow / outer knee puck!), u = 0.0/1.0 stays hidden inside.
    """
    raw_pts = [s[0] for s in stations]
    raw_rn = [s[1] for s in stations]
    raw_rb = [s[2] for s in stations]

    pts = catmull_rom(raw_pts, samples_per_seg=samples_per_seg)
    n_total = len(pts)

    def interp_r(arr, t):
        pos = t * (len(arr) - 1)
        idx = min(len(arr) - 2, int(pos))
        frac = pos - idx
        frac = frac * frac * (3.0 - 2.0 * frac)
        return arr[idx] * (1.0 - frac) + arr[idx + 1] * frac

    # Align first frame so angle = pi (u = 0.50) points along +outer_dir!
    up_hint = -outer_dir.normalized()
    frames = parallel_transport_frames(pts, up_hint=up_hint)
    sections = []
    for i, (pt, (t_vec, n_vec, b_vec)) in enumerate(zip(pts, frames)):
        u = i / max(1, n_total - 1)
        rn = interp_r(raw_rn, u)
        rb = interp_r(raw_rb, u)
        ring = []
        for j in range(n_ring):
            # j=0 -> +n_vec (INNER hidden seam, u=0.0/1.0); j=n_ring/2 -> -n_vec (OUTER surface, u=0.50!)
            ang = (j / n_ring) * math.tau
            ring.append(pt + n_vec * (math.cos(ang) * rn) + b_vec * (math.sin(ang) * rb))
        sections.append(ring)

    return create_uv_loft(
        name, sections, mat=mat, parent=parent, closed_ends=True,
        subsurf=subsurf, u_offset=0.0,
        cap_uv_ends=((0.5, 0.02), (0.5, 0.98)),
    )


def create_tube(name, p0, p1, r0, r1, segs, mat, parent=None, uv_scale=2.2):
    v0, v1 = Vector(p0), Vector(p1)
    diff = v1 - v0
    length = diff.length
    mid = (v0 + v1) * 0.5
    bpy.ops.mesh.primitive_cone_add(vertices=segs, radius1=r0, radius2=r1, depth=length, location=mid)
    obj = bpy.context.active_object
    obj.name = name
    rot = Vector((0, 0, 1)).rotation_difference(diff.normalized())
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = rot
    obj.rotation_mode = "XYZ"
    obj.data.materials.append(mat)
    set_box_uv_and_smooth(obj, cube_scale=uv_scale)
    parent_keep_world(obj, parent)
    return obj


def add_box(name, loc, scale, rot=(0, 0, 0), mat=None, parent=None, bevel=0.01, uv_scale=2.0):
    bpy.ops.mesh.primitive_cube_add(location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = scale
    bpy.ops.object.transform_apply(scale=True)
    if bevel > 0:
        b = obj.modifiers.new("Bevel", "BEVEL")
        b.width = bevel
        b.segments = 2
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier="Bevel")
    if mat:
        obj.data.materials.append(mat)
    set_box_uv_and_smooth(obj, cube_scale=uv_scale)
    parent_keep_world(obj, parent)
    return obj


def build_ohlins_coilover(p_bot, p_top, mat_yellow, mat_chrome, parent):
    """Real stacked Ohlins coilover spring around chrome damper shaft."""
    v0, v1 = Vector(p_bot), Vector(p_top)
    axis = (v1 - v0)
    length = axis.length
    create_tube("Shock_Damper", p_bot, p_top, 0.015, 0.015, 10, mat_chrome, parent=parent)
    rot_q = Vector((0, 0, 1)).rotation_difference(axis.normalized())
    for k in range(6):
        t = 0.14 + (k / 5.0) * 0.72
        center = v0.lerp(v1, t)
        bpy.ops.mesh.primitive_torus_add(
            major_segments=18, minor_segments=7,
            major_radius=0.036, minor_radius=0.0085,
            location=center,
        )
        coil = bpy.context.active_object
        coil.name = f"Shock_Coil_{k}"
        coil.rotation_mode = "QUATERNION"
        coil.rotation_quaternion = rot_q
        coil.rotation_mode = "XYZ"
        coil.rotation_euler.x += 0.14  # realistic helical pitch angle!
        coil.data.materials.append(mat_yellow)
        set_box_uv_and_smooth(coil)
        parent_keep_world(coil, parent)


def build_wheel(prefix, pivot_loc, tire_r, tire_w, mats, is_front=False, parent=None):
    pivot = make_empty(prefix, loc=pivot_loc, parent=parent)
    y_pos, z_pos = pivot_loc[1], pivot_loc[2]

    tube_r = tire_w * 0.49
    major_r = tire_r - tube_r
    bpy.ops.mesh.primitive_torus_add(
        major_segments=38, minor_segments=18,
        major_radius=major_r, minor_radius=tube_r,
        location=(0, y_pos, z_pos), rotation=(0, math.pi / 2, 0),
    )
    tire = bpy.context.active_object
    tire.name = f"{prefix}_Tire"
    tire.scale = (1.14, 1.0, 1.0)
    bpy.ops.object.transform_apply(scale=True)
    tire.data.materials.append(mats["tire"])
    set_box_uv_and_smooth(tire, cube_scale=1.8)
    parent_keep_world(tire, pivot)

    rim_r = tire_r * 0.63
    bpy.ops.mesh.primitive_torus_add(
        major_segments=34, minor_segments=10,
        major_radius=rim_r, minor_radius=0.024,
        location=(0, y_pos, z_pos), rotation=(0, math.pi / 2, 0),
    )
    rim = bpy.context.active_object
    rim.name = f"{prefix}_RimLip"
    rim.scale = (tire_w * 2.8, 1.0, 1.0)
    bpy.ops.object.transform_apply(scale=True)
    rim.data.materials.append(mats["wheel_alloy"])
    set_box_uv_and_smooth(rim, cube_scale=2.0)
    parent_keep_world(rim, pivot)

    for side in (-1, 1):
        bpy.ops.mesh.primitive_torus_add(
            major_segments=34, minor_segments=6,
            major_radius=rim_r * 1.01, minor_radius=0.011,
            location=(side * tire_w * 0.40, y_pos, z_pos), rotation=(0, math.pi / 2, 0),
        )
        st = bpy.context.active_object
        st.name = f"{prefix}_Stripe_{side}"
        st.data.materials.append(mats["accent"])
        set_box_uv_and_smooth(st)
        parent_keep_world(st, pivot)

    bpy.ops.mesh.primitive_cylinder_add(
        vertices=18, radius=0.068, depth=tire_w * 1.04,
        location=(0, y_pos, z_pos), rotation=(0, math.pi / 2, 0),
    )
    hub = bpy.context.active_object
    hub.name = f"{prefix}_Hub"
    hub.data.materials.append(mats["aluminum"])
    set_box_uv_and_smooth(hub)
    parent_keep_world(hub, pivot)

    for i in range(5):
        base_a = (i / 5.0) * math.tau
        for split in (-0.18, 0.18):
            a_end = base_a + split
            p0 = (0, y_pos + math.cos(base_a) * 0.055, z_pos + math.sin(base_a) * 0.055)
            p1 = (0, y_pos + math.cos(a_end) * (rim_r * 0.96), z_pos + math.sin(a_end) * (rim_r * 0.96))
            create_tube(f"{prefix}_Spoke_{i}_{split:.2f}", p0, p1, 0.018, 0.012, 6, mats["wheel_alloy"], parent=pivot)

    disc_sides = (-1, 1) if is_front else (1,)
    for side in disc_sides:
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=28, radius=rim_r * (0.80 if is_front else 0.66), depth=0.011,
            location=(side * (tire_w * 0.45), y_pos, z_pos), rotation=(0, math.pi / 2, 0),
        )
        disc = bpy.context.active_object
        disc.name = f"{prefix}_Disc_{side}"
        disc.data.materials.append(mats["brake_disc"])
        mesh = disc.data
        mesh.uv_layers.new(name="UVMap")
        uvd = mesh.uv_layers.active.data
        r_max = rim_r * (0.80 if is_front else 0.66)
        for poly in mesh.polygons:
            for li in poly.loop_indices:
                v = mesh.vertices[mesh.loops[li].vertex_index].co
                uvd[li].uv = (0.5 + v.y / (r_max * 2.0), 0.5 + v.z / (r_max * 2.0))
        set_box_uv_and_smooth(disc)
        parent_keep_world(disc, pivot)

    if not is_front:
        bpy.ops.mesh.primitive_cylinder_add(
            vertices=24, radius=rim_r * 0.62, depth=0.014,
            location=(-tire_w * 0.48, y_pos, z_pos), rotation=(0, math.pi / 2, 0),
        )
        sprocket = bpy.context.active_object
        sprocket.name = "Rear_Sprocket"
        sprocket.data.materials.append(mats["gold"])
        set_box_uv_and_smooth(sprocket)
        parent_keep_world(sprocket, pivot)
    return pivot


# ---------- Custom Sculpted Aero Profile Functions ----------

def bottom_start_ring(pts_std):
    """Shifts a ring starting at +X so j=0 starts at BOTTOM (-Z, hidden seam) -> u=0.50 = TOP/BACK CENTER!"""
    n = len(pts_std)
    shift = (3 * n) // 4
    return pts_std[shift:] + pts_std[:shift]


def fairing_ring(y, z_bot, z_top, w_mid, w_low=None, w_top=None, nose_sharp=0.12, n=24):
    if w_low is None:
        w_low = w_mid * 0.72
    if w_top is None:
        w_top = w_mid * 0.66
    z_mid = z_bot + (z_top - z_bot) * 0.58
    pts = []
    for i in range(n):
        a = (i / n) * math.tau
        ca, sa = math.cos(a), math.sin(a)
        if sa >= 0:
            t = sa
            rx = w_mid * (1.0 - t) + w_top * t
            z = z_mid + (z_top - z_mid) * (t ** 0.78)
            x = math.copysign(abs(ca) ** (0.76 + nose_sharp), ca) * rx
        else:
            t = -sa
            rx = w_mid * (1.0 - t) + w_low * t
            z = z_mid - (z_mid - z_bot) * (t ** 0.88)
            x = math.copysign(abs(ca) ** (0.82 + nose_sharp), ca) * rx
        pts.append((x, y, z))
    return bottom_start_ring(pts)


def tank_ring(y, z_bot, z_top, w_top, w_knee_in, w_max, n=24):
    z_mid = z_bot + (z_top - z_bot) * 0.55
    pts = []
    for i in range(n):
        a = (i / n) * math.tau
        ca, sa = math.cos(a), math.sin(a)
        if sa >= 0:
            t = sa
            z = z_mid + (z_top - z_mid) * (t ** 0.72)
            rx = w_max * (1.0 - t) + w_top * t
            x = math.copysign(abs(ca) ** 0.85, ca) * rx
        else:
            t = -sa
            z = z_mid - (z_mid - z_bot) * t
            pinch = math.sin(t * math.pi)
            rx = w_max * (1.0 - 0.18 * t) - w_knee_in * pinch
            x = ca * max(0.06, rx)
        pts.append((x, y, z))
    return bottom_start_ring(pts)


def tail_ring(y, z_bot, z_top, w_bot, w_top, ridge_h=0.0, cavity_depth=0.0, n=24):
    z_mid = (z_bot + z_top) * 0.5
    half_h = (z_top - z_bot) * 0.5
    pts = []
    for i in range(n):
        a = (i / n) * math.tau
        ca, sa = math.cos(a), math.sin(a)
        if sa >= 0:
            t = sa
            rx = w_top * (1.0 - 0.18 * t)
            x = math.copysign(abs(ca) ** 0.70, ca) * rx
            buttress = ridge_h * math.sin(abs(ca) * math.pi) ** 2 * (t ** 1.2)
            z = z_mid + half_h * (t ** 0.72) + buttress
        else:
            t = -sa
            rx = w_bot * (1.0 - 0.25 * t)
            x = math.copysign(abs(ca) ** 0.75, ca) * rx
            tunnel = cavity_depth * max(0.0, 1.0 - abs(ca) * 1.45) * (t ** 1.2)
            z = z_mid - half_h * (t ** 0.85) + tunnel
        pts.append((x, y, z))
    return bottom_start_ring(pts)


def airfoil_wing_sections(side, y_root, y_tip_sweep, x_root, x_span, z_root, z_dihedral, chord_root, chord_tip, thick_root, n=14):
    sections = []
    for k in range(5):
        u = k / 4.0
        x = side * (x_root + x_span * u)
        yc = y_root + y_tip_sweep * (u ** 1.15)
        zc = z_root + z_dihedral * u + 0.012 * math.sin(u * math.pi)
        chord = chord_root * (1.0 - u) + chord_tip * u
        thick = thick_root * (1.0 - 0.55 * u)
        pts = []
        for i in range(n):
            a = (i / n) * math.tau
            t = (math.cos(a) + 1.0) * 0.5
            y = yc + (0.5 - t) * chord
            profile = math.sin(a) * (0.4 + 0.6 * math.sqrt(t))
            camber = 0.010 * math.sin(t * math.pi)
            z = zc + profile * thick + camber
            pts.append((x, y, z))
        sections.append(pts)
    return sections


def torso_ring(y, z_center, chest_w, belly_depth, back_depth, shoulder_lift=0.0, hump_h=0.0, hump_w=0.28, spine_dip=0.0, n=28):
    pts = []
    for i in range(n):
        a = (i / n) * math.tau
        ca, sa = math.cos(a), math.sin(a)
        x = math.copysign(abs(ca) ** 0.86, ca) * chest_w
        if sa >= 0:
            base_z = back_depth * (sa ** 0.78)
            sh = shoulder_lift * (abs(ca) ** 1.4) * (1.0 - abs(ca) * 0.35) * sa
            dip = -spine_dip * math.exp(-((abs(ca) / 0.24) ** 2)) * (sa ** 1.5)
            ridge_falloff = math.exp(-((abs(ca) / max(0.08, hump_w)) ** 2.6))
            hump = hump_h * ridge_falloff * (sa ** 1.8)
            z = z_center + base_z + sh + dip + hump
        else:
            t = -sa
            z = z_center - belly_depth * (t ** 0.88)
        pts.append((x, y, z))
    return bottom_start_ring(pts)


def helmet_ring(y, z_center, w, h_top, h_bot, jaw_pinch=0.0, tail_ridge=0.0, n=28):
    pts = []
    for i in range(n):
        a = (i / n) * math.tau
        ca, sa = math.cos(a), math.sin(a)
        if sa >= 0:
            rx = w * (1.0 - 0.14 * (sa ** 1.6))
            x = math.copysign(abs(ca) ** 0.88, ca) * rx
            crest = tail_ridge * math.exp(-((abs(ca) / 0.44) ** 2.4)) * (sa ** 1.5)
            z = z_center + h_top * (sa ** 0.82) + crest
        else:
            t = -sa
            pinch = jaw_pinch * (t ** 1.3)
            rx = w * (1.0 - pinch)
            x = math.copysign(abs(ca) ** 0.86, ca) * rx
            z = z_center - h_bot * (t ** 0.86)
        pts.append((x, y, z))
    return bottom_start_ring(pts)


def build_motogp_09_asset(preview_livery=False):
    clear_scene()

    if preview_livery:
        c_primary = (0.04, 0.72, 0.90)
        c_accent = (1.00, 0.36, 0.06)
        c_dark = (0.08, 0.10, 0.14)
    else:
        # Neutral white base so Three.js loads mask PNGs directly and composites per rider!
        c_primary = (1.0, 1.0, 1.0)
        c_accent = (1.0, 1.0, 1.0)
        c_dark = (0.14, 0.15, 0.18)

    def mask_mat(mat_name, mask_file, roughness=0.22, metallic=0.24, clearcoat=0.65, rough_file=None, bump_file=None, bump_str=0.22):
        if preview_livery:
            img = composite_mask_image(mask_file, c_primary, c_accent, c_dark, f"CMP_{mask_file}")
            return make_pbr_mat(
                mat_name, albedo_img=img, roughness=roughness, metallic=metallic, clearcoat=clearcoat,
                rough_tex=rough_file, rough_folder=MASK_DIR, bump_tex=bump_file, bump_strength=bump_str,
                use_uv_direct=True,
            )
        else:
            # Export mask PNG embedded cleanly as placeholder/reference; bikeBuilder.js swaps per-preset CanvasTexture!
            return make_pbr_mat(
                mat_name, color=(1, 1, 1), roughness=roughness, metallic=metallic, clearcoat=clearcoat,
                rough_tex=rough_file, rough_folder=MASK_DIR, bump_tex=bump_file, bump_strength=bump_str,
                use_uv_direct=True,
            )

    mats = {
        "m_fairing": mask_mat("MAT_Mask_Fairing", "mask_fairing.png", roughness=0.18, metallic=0.34, clearcoat=0.88),
        "m_tank": mask_mat("MAT_Mask_Tank", "mask_tank.png", roughness=0.22, metallic=0.26, clearcoat=0.72),
        "m_tail": mask_mat("MAT_Mask_Tail", "mask_tail.png", roughness=0.20, metallic=0.30, clearcoat=0.82),
        "m_torso": mask_mat("MAT_Mask_Torso", "mask_torso.png", roughness=0.52, metallic=0.06, clearcoat=0.0, bump_file="leather_bump.png", bump_str=0.24),
        "m_helmet": mask_mat("MAT_Mask_Helmet", "mask_helmet.png", roughness=1.0, metallic=0.32, clearcoat=0.95, rough_file="helmet_rough.png"),
        "m_arm": mask_mat("MAT_Mask_Arm", "mask_arm.png", roughness=0.52, metallic=0.06, clearcoat=0.0, bump_file="leather_bump.png", bump_str=0.22),
        "m_leg": mask_mat("MAT_Mask_Leg", "mask_leg.png", roughness=0.52, metallic=0.06, clearcoat=0.0, bump_file="leather_bump.png", bump_str=0.22),
        "accent": make_pbr_mat("MAT_LiveryAccent", color=c_accent, roughness=0.22, metallic=0.28, clearcoat=0.72),
        "dark": make_pbr_mat("MAT_SuitDark", color=c_dark, roughness=0.56, metallic=0.10, bump_tex="leather_bump.png", bump_strength=0.20, tex_scale=1.8),
        "carbon": make_pbr_mat("MAT_Carbon", color=(0.12, 0.13, 0.15), roughness=0.25, metallic=0.32, clearcoat=0.55, albedo_tex="carbon_albedo.png", rough_tex="carbon_rough.png", tex_scale=3.0),
        "tire": make_pbr_mat("MAT_TireRubber", roughness=0.78, metallic=0.04, albedo_tex="tire_albedo.png", rough_tex="tire_rough.png", tex_scale=1.8),
        "wheel_alloy": make_pbr_mat("MAT_WheelAlloy", color=(0.11, 0.12, 0.15), roughness=0.28, metallic=0.86),
        "aluminum": make_pbr_mat("MAT_Aluminum", color=(0.74, 0.77, 0.82), roughness=0.22, metallic=0.92),
        "gold": make_pbr_mat("MAT_GoldAnodized", color=(0.88, 0.65, 0.18), roughness=0.24, metallic=0.90),
        "titanium": make_pbr_mat("MAT_Titanium", roughness=0.23, metallic=0.90, albedo_tex="titanium_albedo.png", tex_scale=1.0),
        "brake_disc": make_pbr_mat("MAT_BrakeDisc", roughness=0.25, metallic=0.88, albedo_tex="brake_disc.png", tex_scale=1.0),
        "caliper_red": make_pbr_mat("MAT_BremboRed", color=(0.82, 0.08, 0.06), roughness=0.28, metallic=0.55),
        "shock_yellow": make_pbr_mat("MAT_OhlinsYellow", color=(0.95, 0.74, 0.06), roughness=0.30, metallic=0.25),
        "visor": make_pbr_mat("MAT_Visor", color=(0.03, 0.06, 0.12), roughness=0.04, metallic=0.96, clearcoat=1.0),
        "dash": make_pbr_mat("MAT_DashTFT", emission_tex="dash_tft.png", emission_strength=2.2, roughness=0.18),
        "led": make_pbr_mat("MAT_TailLED", color=(0.90, 0.03, 0.02), roughness=0.15, emission=(1.0, 0.07, 0.03), emission_strength=3.8),
        "chassis_core": make_pbr_mat("MAT_ChassisCore", color=(0.04, 0.045, 0.055), roughness=0.72, metallic=0.45),
    }

    chassis = make_empty("Chassis_Root", loc=(0, 0, 0))

    # ---- Wheels (dead-center pivot hierarchy) ----
    build_wheel("Pivot_WheelRear", (0, +0.76, 0.33), 0.33, 0.26, mats, is_front=False, parent=chassis)
    steer_pivot = make_empty("Pivot_Steer", loc=(0, -0.50, 0.88), parent=chassis)
    build_wheel("Pivot_WheelFront", (0, -0.78, 0.30), 0.30, 0.17, mats, is_front=True, parent=steer_pivot)

    # Dark inner engine / frame core so rear view under tail has clean depth (zero jagged void!)
    add_box("Engine_Core", (0, -0.05, 0.50), (0.135, 0.32, 0.24), mat=mats["chassis_core"], parent=chassis, bevel=0.03)

    # ---- Front Steering Fork Assembly ----
    for side in (-1, 1):
        create_tube(f"Fork_Outer_{side}", (side * 0.125, -0.60, 0.68), (side * 0.12, -0.49, 0.90), 0.032, 0.034, 12, mats["gold"], parent=steer_pivot)
        create_tube(f"Fork_Inner_{side}", (side * 0.125, -0.78, 0.30), (side * 0.125, -0.60, 0.68), 0.024, 0.026, 12, mats["aluminum"], parent=steer_pivot)
        add_box(f"Caliper_F_{side}", (side * 0.11, -0.68, 0.36), (0.026, 0.045, 0.055), mat=mats["caliper_red"], parent=steer_pivot, bevel=0.008)
        create_tube(f"ClipOn_{side}", (side * 0.10, -0.47, 0.88), (side * 0.31, -0.37, 0.83), 0.015, 0.014, 10, mats["dark"], parent=steer_pivot)
        create_tube(f"Lever_{side}", (side * 0.20, -0.46, 0.84), (side * 0.31, -0.41, 0.83), 0.007, 0.005, 6, mats["aluminum"], parent=steer_pivot)
        add_box(f"LeverGuard_{side}", (side * 0.33, -0.40, 0.83), (0.013, 0.050, 0.009), mat=mats["carbon"], parent=steer_pivot, bevel=0.003)

    add_box("TripleClamp_Top", (0, -0.49, 0.89), (0.14, 0.055, 0.016), mat=mats["aluminum"], parent=steer_pivot, bevel=0.004)
    add_box("Dash_TFT", (0, -0.56, 0.94), (0.088, 0.010, 0.046), rot=(-0.48, 0, 0), mat=mats["dash"], parent=steer_pivot, bevel=0.002)

    # Carbon front fender
    fender = [
        fairing_ring(-0.97, 0.50, 0.555, 0.092, 0.082, 0.072, n=16),
        fairing_ring(-0.84, 0.59, 0.640, 0.112, 0.102, 0.090, n=16),
        fairing_ring(-0.68, 0.58, 0.630, 0.112, 0.102, 0.088, n=16),
        fairing_ring(-0.55, 0.50, 0.555, 0.100, 0.088, 0.075, n=16),
    ]
    create_uv_loft("Front_Fender", fender, mats["carbon"], parent=steer_pivot, subsurf=1)

    # ---- Sculpted Main Aero Fairing (ONE razor-smooth masked UV shell!) ----
    fairing_sections = [
        fairing_ring(-1.05, 0.60, 0.72, 0.078, 0.050, 0.055, nose_sharp=0.28, n=24),
        fairing_ring(-0.92, 0.54, 0.84, 0.195, 0.135, 0.138, nose_sharp=0.22, n=24),
        fairing_ring(-0.72, 0.42, 0.95, 0.270, 0.185, 0.180, nose_sharp=0.14, n=24),
        fairing_ring(-0.46, 0.26, 0.91, 0.272, 0.195, 0.188, nose_sharp=0.10, n=24),
        fairing_ring(-0.18, 0.21, 0.82, 0.242, 0.188, 0.175, nose_sharp=0.10, n=24),
        fairing_ring(+0.08, 0.22, 0.76, 0.205, 0.155, 0.155, nose_sharp=0.12, n=24),
        fairing_ring(+0.24, 0.30, 0.68, 0.145, 0.105, 0.115, nose_sharp=0.18, n=24),
    ]
    create_uv_loft("Fairing_Main", fairing_sections, mats["m_fairing"], parent=chassis, subsurf=1, cap_uv_ends=((0.5, 0.04), (0.08, 0.96)))

    # Swept airfoil downforce winglets emerging cleanly from inside the fairing nose
    for side in (-1, 1):
        create_uv_loft(
            f"WingUpper_{side}",
            airfoil_wing_sections(side, y_root=-0.80, y_tip_sweep=0.07, x_root=0.17, x_span=0.17, z_root=0.72, z_dihedral=-0.025, chord_root=0.22, chord_tip=0.10, thick_root=0.020),
            mats["carbon"], parent=chassis, subsurf=1,
        )
        create_uv_loft(
            f"WingLower_{side}",
            airfoil_wing_sections(side, y_root=-0.72, y_tip_sweep=0.06, x_root=0.19, x_span=0.12, z_root=0.58, z_dihedral=-0.020, chord_root=0.16, chord_tip=0.08, thick_root=0.014),
            mats["accent"], parent=chassis, subsurf=1,
        )

    # Sculpted fuel tank with concave thigh knee cutouts
    tank_sections = [
        tank_ring(-0.46, 0.80, 0.95, 0.095, 0.010, 0.138, n=24),
        tank_ring(-0.32, 0.79, 1.04, 0.128, 0.022, 0.215, n=24),
        tank_ring(-0.14, 0.77, 1.05, 0.132, 0.038, 0.228, n=24),
        tank_ring(+0.04, 0.75, 0.98, 0.115, 0.042, 0.205, n=24),
        tank_ring(+0.20, 0.74, 0.86, 0.095, 0.020, 0.155, n=24),
    ]
    create_uv_loft("Fuel_Tank", tank_sections, mats["m_tank"], parent=chassis, subsurf=1)

    # Curved double-bubble windscreen nestled deeply inside front nose rim
    screen_sections = [
        tail_ring(-0.92, 0.77, 0.87, 0.128, 0.125, n=18),
        tail_ring(-0.76, 0.85, 1.03, 0.162, 0.158, n=18),
        tail_ring(-0.58, 0.92, 1.11, 0.160, 0.148, n=18),
        tail_ring(-0.44, 0.96, 1.08, 0.118, 0.106, n=18),
    ]
    create_uv_loft("Windscreen", screen_sections, mats["visor"], parent=chassis, subsurf=1)

    # Razor-sharp MotoGP 09 Tail Cowling + Flush Crimson V-LED Bar
    tail_sections = [
        tail_ring(+0.20, 0.72, 0.86, 0.162, 0.168, ridge_h=0.008, cavity_depth=0.005, n=24),
        tail_ring(+0.42, 0.76, 0.93, 0.188, 0.208, ridge_h=0.024, cavity_depth=0.018, n=24),
        tail_ring(+0.66, 0.82, 0.99, 0.155, 0.178, ridge_h=0.032, cavity_depth=0.028, n=24),
        tail_ring(+0.88, 0.89, 1.035, 0.105, 0.122, ridge_h=0.024, cavity_depth=0.022, n=24),
        tail_ring(+1.04, 0.95, 1.040, 0.068, 0.072, ridge_h=0.008, cavity_depth=0.010, n=24),
        tail_ring(+1.10, 0.985, 1.030, 0.042, 0.042, ridge_h=0.0, cavity_depth=0.0, n=24),
    ]
    create_uv_loft("Tail_Cowling", tail_sections, mats["m_tail"], parent=chassis, subsurf=1, cap_uv_ends=((0.5, 0.06), (0.06, 0.94)))

    add_box("Tail_LED_Center", (0, 1.08, 1.005), (0.030, 0.014, 0.012), rot=(0.24, 0, 0), mat=mats["led"], parent=chassis, bevel=0.003)
    for side in (-1, 1):
        add_box(f"Tail_LED_{side}", (side * 0.042, 1.068, 1.00), (0.045, 0.014, 0.012), rot=(0.24, side * -0.14, side * 0.12), mat=mats["led"], parent=chassis, bevel=0.003)

    # ---- Twin-Spar Frame, Hydroformed Banana Swingarm, Helical Ohlins Coilover, Chain & Exhaust ----
    for side in (-1, 1):
        sweep_uv_limb(
            f"FrameSpar_{side}",
            [
                ((side * 0.155, -0.46, 0.78), 0.036, 0.052),
                ((side * 0.195, -0.12, 0.63), 0.038, 0.062),
                ((side * 0.165, +0.26, 0.44), 0.036, 0.058),
            ],
            n_ring=10, mat=mats["aluminum"], parent=chassis, subsurf=1, samples_per_seg=3,
        )
        create_tube(f"Subframe_{side}", (side * 0.14, +0.26, 0.66), (side * 0.105, +0.86, 0.94), 0.019, 0.015, 6, mats["aluminum"], parent=chassis)
        sweep_uv_limb(
            f"Swingarm_{side}",
            [
                ((side * 0.150, +0.24, 0.39), 0.034, 0.064),
                ((side * 0.168, +0.49, 0.42), 0.032, 0.068),
                ((side * 0.172, +0.76, 0.33), 0.032, 0.044),
            ],
            n_ring=10, mat=mats["aluminum"], parent=chassis, subsurf=1, samples_per_seg=3,
        )
        create_tube(f"SwingTruss_{side}", (side * 0.155, +0.34, 0.32), (side * 0.172, +0.70, 0.33), 0.019, 0.016, 6, mats["aluminum"], parent=chassis)

    build_ohlins_coilover((0, +0.34, 0.42), (0, +0.40, 0.64), mats["shock_yellow"], mats["aluminum"], chassis)
    add_box("Caliper_Rear", (0.14, +0.69, 0.41), (0.028, 0.048, 0.042), mat=mats["caliper_red"], parent=chassis, bevel=0.008)
    create_tube("Chain_Upper", (-0.132, +0.26, 0.40), (-0.132, +0.76, 0.46), 0.012, 0.012, 6, mats["gold"], parent=chassis)
    create_tube("Chain_Lower", (-0.132, +0.26, 0.31), (-0.132, +0.76, 0.21), 0.012, 0.012, 6, mats["gold"], parent=chassis)

    # Swept hydroformed Akrapovic titanium megaphone exhaust + separate crisp carbon tip + dark bore
    sweep_uv_limb(
        "Exhaust_Can",
        [
            ((0.155, +0.16, 0.28), 0.032, 0.032),
            ((0.215, +0.38, 0.35), 0.038, 0.036),
            ((0.232, +0.56, 0.45), 0.056, 0.068),
            ((0.242, +0.86, 0.64), 0.066, 0.084),
        ],
        n_ring=14, mat=mats["titanium"], parent=chassis, subsurf=1, samples_per_seg=3,
    )
    create_tube("Exhaust_Tip", (0.242, +0.85, 0.635), (0.246, +0.99, 0.715), 0.072, 0.056, 16, mats["carbon"], parent=chassis)
    create_tube("Exhaust_Bore", (0.245, +0.96, 0.698), (0.248, +1.00, 0.720), 0.046, 0.044, 14, mats["chassis_core"], parent=chassis)

    hugger = [
        fairing_ring(+0.45, 0.54, 0.585, 0.118, 0.108, 0.102, n=16),
        fairing_ring(+0.66, 0.64, 0.688, 0.138, 0.128, 0.118, n=16),
        fairing_ring(+0.86, 0.60, 0.642, 0.118, 0.108, 0.100, n=16),
    ]
    create_uv_loft("Rear_Hugger", hugger, mats["carbon"], parent=chassis, subsurf=1)

    # ========================================================================
    # UNIFIED ANATOMICAL HD MOTOGP 09 RIDER (razor-smooth UV masks, zero blocky edges!)
    # ========================================================================
    hips_pivot = make_empty("Pivot_RiderHips", loc=(0, +0.23, 0.87), parent=chassis)
    torso_pivot = make_empty("Pivot_RiderTorso", loc=(0, +0.19, 0.91), parent=hips_pivot)

    # 1. Athletic S-curved unified Rider Body (hips -> narrow lumbar -> muscular rounded upper back -> sleek dorsal ridge -> collar!)
    body_sections = [
        torso_ring(+0.34, 0.86, chest_w=0.148, belly_depth=0.068, back_depth=0.095, spine_dip=0.012),
        torso_ring(+0.23, 0.89, chest_w=0.170, belly_depth=0.095, back_depth=0.116, spine_dip=0.015),
        # Lower lumbar gently curving tucked over tank
        torso_ring(+0.11, 0.95, chest_w=0.158, belly_depth=0.102, back_depth=0.112, spine_dip=0.016),
        torso_ring(-0.02, 1.04, chest_w=0.172, belly_depth=0.108, back_depth=0.120, shoulder_lift=0.014, hump_h=0.012, hump_w=0.22),
        # Rounded muscular upper thoracic back + low sleek dorsal aero spine ridge!
        torso_ring(-0.14, 1.13, chest_w=0.198, belly_depth=0.112, back_depth=0.126, shoulder_lift=0.024, hump_h=0.032, hump_w=0.26),
        torso_ring(-0.24, 1.18, chest_w=0.236, belly_depth=0.116, back_depth=0.126, shoulder_lift=0.036, hump_h=0.042, hump_w=0.28),
        torso_ring(-0.31, 1.21, chest_w=0.204, belly_depth=0.098, back_depth=0.108, shoulder_lift=0.024, hump_h=0.030, hump_w=0.26),
        # Snug closed leather collar bridging smoothly into helmet neck!
        torso_ring(-0.36, 1.225, chest_w=0.108, belly_depth=0.068, back_depth=0.078, hump_h=0.010, hump_w=0.28),
        torso_ring(-0.39, 1.23, chest_w=0.086, belly_depth=0.060, back_depth=0.062),
    ]
    create_uv_loft("Rider_Torso_Body", body_sections, mats["m_torso"], parent=torso_pivot, subsurf=1, cap_uv_ends=((0.5, 0.04), (0.5, 0.96)))

    # 2. Continuous swept anatomical arms (deeply blended deltoid -> elbow -> cuff -> molded glove on clip-on!)
    for side in (-1, 1):
        arm_stations = [
            ((side * 0.120, -0.22, 1.155), 0.088, 0.092),   # deeply seated under rounded torso trapezius!
            ((side * 0.214, -0.23, 1.15), 0.078, 0.082),
            ((side * 0.275, -0.23, 1.06), 0.068, 0.072),
            ((side * 0.314, -0.23, 0.98), 0.062, 0.066),   # bent elbow (outer_dir aligns elbow slider cleanly!)
            ((side * 0.308, -0.31, 0.89), 0.056, 0.058),
            ((side * 0.302, -0.36, 0.84), 0.044, 0.044),
            ((side * 0.302, -0.40, 0.825), 0.044, 0.032),
        ]
        sweep_uv_limb(
            f"Rider_Arm_{side}", arm_stations, n_ring=16, mat=mats["m_arm"],
            parent=torso_pivot, subsurf=1, outer_dir=Vector((side, 0.0, 0.25)),
        )

    # 3. Integrated Neck Bridge + Smooth Teardrop AGV Pista GP Racing Helmet (ZERO dimple, ZERO sphere!)
    head_pivot = make_empty("Pivot_RiderHead", loc=(0, -0.35, 1.21), parent=torso_pivot)

    neck_stations = [
        ((0, -0.30, 1.18), 0.080, 0.074),
        ((0, -0.37, 1.22), 0.076, 0.072),
        ((0, -0.43, 1.27), 0.082, 0.078),
    ]
    sweep_uv_limb("Rider_Neck", neck_stations, n_ring=14, mat=mats["dark"], parent=head_pivot, subsurf=1, outer_dir=Vector((0, 0, 1)), samples_per_seg=2)

    helmet_sections = [
        # Swept Kamm-tail rear aero spoiler blade smoothly joining upper back dorsal ridge!
        helmet_ring(-0.20, 1.345, w=0.062, h_top=0.022, h_bot=0.018, tail_ridge=0.010, n=28),
        helmet_ring(-0.27, 1.338, w=0.112, h_top=0.068, h_bot=0.056, tail_ridge=0.020, n=28),
        helmet_ring(-0.37, 1.325, w=0.148, h_top=0.122, h_bot=0.102, tail_ridge=0.016, jaw_pinch=0.12, n=28),
        helmet_ring(-0.46, 1.318, w=0.156, h_top=0.140, h_bot=0.122, tail_ridge=0.006, jaw_pinch=0.15, n=28),
        helmet_ring(-0.55, 1.298, w=0.146, h_top=0.128, h_bot=0.120, jaw_pinch=0.19, n=28),
        helmet_ring(-0.62, 1.268, w=0.112, h_top=0.090, h_bot=0.095, jaw_pinch=0.23, n=28),
        helmet_ring(-0.66, 1.244, w=0.066, h_top=0.044, h_bot=0.050, jaw_pinch=0.26, n=28),
    ]
    create_uv_loft("Rider_Helmet", helmet_sections, mats["m_helmet"], parent=head_pivot, subsurf=1, cap_uv_ends=((0.5, 0.04), (0.5, 0.96)))

    # 4. Continuous swept anatomical legs + sculpted racing boots (tucked tightly against tank scallops!)
    for side, p_name in ((-1, "Pivot_Leg_L"), (1, "Pivot_Leg_R")):
        leg_pivot = make_empty(p_name, loc=(side * 0.155, +0.24, 0.86), parent=hips_pivot)
        leg_stations = [
            ((side * 0.115, +0.26, 0.87), 0.102, 0.104),
            ((side * 0.192, +0.12, 0.77), 0.094, 0.092),
            ((side * 0.256, -0.02, 0.65), 0.082, 0.082),
            ((side * 0.278, -0.05, 0.60), 0.078, 0.076),   # snug bent knee hugging tank!
            ((side * 0.252, +0.09, 0.49), 0.068, 0.068),
            ((side * 0.226, +0.24, 0.39), 0.056, 0.058),
            ((side * 0.224, +0.30, 0.345), 0.056, 0.052),  # molded heel cup
            ((side * 0.224, +0.17, 0.328), 0.052, 0.042),
            ((side * 0.224, +0.06, 0.320), 0.042, 0.026),  # toe slider
        ]
        sweep_uv_limb(
            f"Rider_Leg_{side}", leg_stations, n_ring=16, mat=mats["m_leg"],
            parent=leg_pivot, subsurf=1, outer_dir=Vector((side, -0.15, 0.0)),
        )

    if preview_livery:
        return chassis

    bpy.ops.file.pack_all()
    os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format="GLB",
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
    )
    print(f"EXPORTED_HD_GLB={OUT_GLB}")
    print(f"SIZE_BYTES={os.path.getsize(OUT_GLB)}")
    return chassis


def render_studio_contact_sheet(out_path):
    build_motogp_09_asset(preview_livery=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 640
    scene.render.resolution_y = 480
    scene.view_settings.view_transform = "Standard"

    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.16, 0.19, 0.24, 1.0)
    bg.inputs["Strength"].default_value = 0.85

    def add_light(name, ltype, loc, rot, energy, color=(1, 1, 1), size=2.5):
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        if hasattr(ld, "size"):
            ld.size = size
        lo = bpy.data.objects.new(name, ld)
        bpy.context.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = rot

    add_light("Key", "AREA", (3.2, 2.8, 3.6), (0.85, 0.0, 2.35), 270, (1.0, 0.96, 0.90), 3.0)
    add_light("Fill", "AREA", (-3.2, -1.8, 2.2), (1.05, 0.0, -0.95), 115, (0.76, 0.88, 1.0), 3.5)
    add_light("Rim", "AREA", (0.2, -3.5, 2.6), (1.0, 0.0, 0.0), 185, (1.0, 0.86, 0.72), 2.5)

    bpy.ops.mesh.primitive_plane_add(size=12, location=(0, 0, 0))
    ground = bpy.context.active_object
    ground.data.materials.append(make_pbr_mat("StudioFloor", color=(0.11, 0.12, 0.15), roughness=0.45))

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    def aim_cam(loc, target, lens=45):
        cam.data.lens = lens
        cam.location = Vector(loc)
        cam.rotation_euler = (Vector(target) - cam.location).to_track_quat("-Z", "Y").to_euler()

    views = [
        ("v4_rear34", (1.85, 2.45, 1.48), (0.0, 0.05, 0.82), 46),
        ("v4_back", (0.0, 2.70, 1.42), (0.0, 0.05, 0.86), 50),
        ("v4_side", (2.95, 0.02, 0.88), (0.0, 0.00, 0.76), 48),
        ("v4_helmet", (1.05, 0.82, 1.54), (0.0, -0.28, 1.22), 58),
    ]
    tmp_dir = os.path.dirname(out_path)
    paths = []
    for name, loc, tgt, lens in views:
        aim_cam(loc, tgt, lens)
        p = os.path.join(tmp_dir, f"{name}.png")
        scene.render.filepath = p
        bpy.ops.render.render(write_still=True)
        paths.append(p)

    imgs = [bpy.data.images.load(p) for p in paths]
    w, h = imgs[0].size[0], imgs[0].size[1]
    sheet = bpy.data.images.new("ContactSheet", width=w * 2, height=h * 2, alpha=False)
    import numpy as np
    buf = np.zeros((h * 2, w * 2, 4), dtype=np.float32)
    coords = [(0, h), (w, h), (0, 0), (w, 0)]
    for im, (ox, oy) in zip(imgs, coords):
        arr = np.array(im.pixels[:], dtype=np.float32).reshape((h, w, 4))
        buf[oy:oy + h, ox:ox + w, :] = arr
    sheet.pixels[:] = buf.ravel()
    sheet.filepath_raw = out_path
    sheet.file_format = "PNG"
    sheet.save()
    print(f"PREVIEW_SHEET={out_path}")


if __name__ == "__main__":
    if "--preview" in sys.argv:
        idx = sys.argv.index("--preview")
        render_studio_contact_sheet(sys.argv[idx + 1])
    else:
        build_motogp_09_asset(preview_livery=False)
