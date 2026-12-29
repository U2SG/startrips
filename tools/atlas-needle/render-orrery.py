# /// script
# requires-python = "==3.11.*"
# dependencies = ["bpy==4.5.3", "numpy<2"]
# ///
"""Run `uv run tools/atlas-needle/render-orrery.py` after a local production build.

Requires Sculta 0.5.1, cwebp and FFmpeg with libx264. Set SCULTA_BIN,
CWEBP_BIN or FFMPEG_BIN to use binaries outside PATH. LAND may point to a
specific particles-high.*.bin. Set METAL=0 to render the film on the CPU.
"""
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

import bpy
from mathutils import Matrix, Vector
import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUTPUT = ROOT / "src/scene"
EARTH_RADIUS = 87.0  # All scene dimensions are millimetres.
CAMERA_Z = 390.0
SPAN = 236.0
NEEDLE = 169.0
FRAMES = 72


def land_buffer():
    if os.getenv("LAND"):
        path = Path(os.environ["LAND"])
    else:
        files = list((ROOT / "dist/earth/generated").glob("particles-high.*.bin"))
        if len(files) != 1:
            raise SystemExit("Expected one dist/earth/generated/particles-high.*.bin. Set LAND explicitly.")
        path = files[0]
    points = np.fromfile(path, dtype="<f4").reshape((-1, 3))
    lengths = np.linalg.norm(points, axis=1)
    if not len(points) or not np.isfinite(lengths).all() or (lengths == 0).any():
        raise SystemExit(f"Invalid land position buffer: {path}")
    return points / lengths[:, None] * (EARTH_RADIUS + 0.37)


def use_metal(scene):
    if sys.platform != "darwin" or os.getenv("METAL") == "0":
        return
    prefs = bpy.context.preferences.addons["cycles"].preferences
    try:
        prefs.compute_device_type = "METAL"
        prefs.refresh_devices()
    except (TypeError, RuntimeError):
        return
    if any(device.type == "METAL" for device in prefs.devices):
        for device in prefs.devices:
            device.use = device.type == "METAL"
        scene.cycles.device = "GPU"


def create(name, data=None):
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def satin(name, color, metal, rough, coat=0.0, glow=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    shader = nt.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*color, 1.0)
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Roughness"].default_value = rough
    shader.inputs["Coat Weight"].default_value = coat
    shader.inputs["Coat Roughness"].default_value = .12
    if glow:
        shader.inputs["Emission Color"].default_value = (*color, 1.0)
        shader.inputs["Emission Strength"].default_value = glow
    if metal > .5:
        # Fine turning lines and irregularities in bead-blasted anodising.
        coord = nt.nodes.new("ShaderNodeTexCoord")
        radius = nt.nodes.new("ShaderNodeVectorMath")
        radius.operation = "LENGTH"
        nt.links.new(coord.outputs["Object"], radius.inputs[0])
        grain = nt.nodes.new("ShaderNodeTexNoise")
        grain.noise_dimensions = "1D"
        grain.inputs["Scale"].default_value = 16
        grain.inputs["Detail"].default_value = 1.8
        nt.links.new(radius.outputs["Value"], grain.inputs["W"])
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = .24
        bump.inputs["Distance"].default_value = .014
        nt.links.new(grain.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    return mat


def model(path, parent, materials):
    previous = set(bpy.data.objects)
    bpy.ops.wm.obj_import(filepath=str(path), forward_axis="Y", up_axis="Z",
                          use_split_objects=True, validate_meshes=True)
    parts = set(bpy.data.objects) - previous
    if not parts:
        raise ValueError(f"Empty Sculta model: {path}")
    for part in parts:
        key = part.name.split("_")[0]
        part.data.materials.clear()
        part.data.materials.append(materials[key])
        part.parent = parent


def graduations(rack, materials):
    verts, faces, kind = [], [], []
    # Taper each half-degree mark and reserve a cutout for the alidade.
    for k in range(720):
        if abs((k * .5 - NEEDLE + 180) % 360 - 180) < 2.0:
            continue
        major = k % 60 == 0
        mid = k % 10 == 0
        length = 3.27 if major else 2.32 if mid else 1.42 if k % 2 == 0 else .72
        line = .34 if major else .218 if mid else .12
        a = k * math.tau / 720
        m = len(verts)
        for inset, z in [(0, 1.465), (.021, 1.491)]:
            for r, w in [(103.72, -1), (103.72, 1), (103.72 - length, 1), (103.72 - length, -1)]:
                v = w * (line * .5 - inset)
                verts.append((r * math.cos(a) - v * math.sin(a), r * math.sin(a) + v * math.cos(a), z))
        faces.append(tuple(range(m + 4, m + 8)))
        kind.append(0 if major else 1 if mid else 2)
        for j in range(4):
            other = (j + 1) % 4
            faces.append((m + j, m + other, m + 4 + other, m + 4 + j))
            kind.append(1)
    mesh = bpy.data.meshes.new("Graduations")
    mesh.from_pydata(verts, [], faces)
    for key in ("gold", "silver", "line"):
        mesh.materials.append(materials[key])
    mesh.polygons.foreach_set("material_index", kind)
    create("Graduations", mesh).parent = rack


def softbox(name, eye, aim, area, power, color):
    light = create(name, bpy.data.lights.new(name, "AREA"))
    light.location = eye
    light.rotation_euler = (Vector(aim) - Vector(eye)).to_track_quat("-Z", "Y").to_euler()
    light.data.shape = "RECTANGLE"
    light.data.energy = power
    light.data.size, light.data.size_y = area
    light.data.color = color


def studio(work):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.threads_mode = "FIXED"
    scene.render.threads = 7
    scene.cycles.device = "CPU"
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 5
    scene.cycles.transparent_max_bounces = 4
    scene.cycles.sample_clamp_indirect = 4
    scene.cycles.seed = 31
    scene.world = bpy.data.worlds.new("Deep space")
    scene.world.color = (.002, .007, .009)
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = -.52

    materials = {
        "titanium": satin("Graphite titanium", (.043, .054, .058), .90, .36),
        "ink": satin("Anodised recess", (.008, .012, .014), .52, .45),
        "polish": satin("Polished rim", (.41, .45, .44), .97, .21),
        "gold": satin("Pale rose gold", (.88, .54, .236), .93, .26, .17),
        "silver": satin("Platinum", (.69, .72, .7), .94, .23, .11),
        "sapphire": satin("Optical stack", (.01, .19, .22), .68, .16, .86),
        "glass": satin("Turquoise lens", (.02, .69, .64), .2, .09, .94, .46),
        "line": satin("Enamel", (.74, .57, .34), .5, .33, .16, .26),
    }
    rack = create("Limb")
    rack.rotation_euler = (math.radians(-31), 0.0, math.radians(-31))
    sight = create("Alidade")
    sight.parent = rack
    a = math.radians(NEEDLE)
    sight.location = (102 * math.cos(a), 102 * math.sin(a), 1.465)
    sight.rotation_euler.z = a
    model(work / "orrery.obj", rack, materials)
    model(work / "alidade.obj", sight, materials)
    graduations(rack, materials)

    camera = create("Camera", bpy.data.cameras.new("Prime"))
    camera.data.lens = camera.data.sensor_width * CAMERA_Z / SPAN
    camera.location.z = CAMERA_Z
    scene.camera = camera
    softbox("Polar sun", (-140, 110, 102), (-63, 75, 0), (118, 31), 212000, (1, .79, .54))
    softbox("Window", (-70, 169, 156), (-45, 38, 4), (126, 26), 365000, (.92, .99, 1))
    softbox("Graze", (185, -64, 12), (103, -25, 0), (88, 6), 127000, (.46, .77, 1))
    softbox("Kick", (60, -112, 39), (50, -88, 6), (72, 5), 42000, (1, .66, .36))
    softbox("Return", (-192, -44, -56), (-100, -12, 0), (124, 42), 196000, (.27, .68, .78))
    softbox("Top edge", (102, 113, -105), (91, 82, 0), (45, 60), 192000, (.45, .74, .88))

    # The transparent plate leaves the centre free for the live WebGL globe.
    bpy.ops.mesh.primitive_uv_sphere_add(segments=160, ring_count=96, radius=EARTH_RADIUS)
    earth = bpy.context.object
    earth.name = "Geographic holdout"
    earth.is_holdout = True
    earth.visible_glossy = False
    for phi in range(0, 360, 45):
        a = math.radians(phi)
        softbox("Earthlight", (91 * math.cos(a), 91 * math.sin(a), 4),
                (104 * math.cos(a), 104 * math.sin(a), 0), (44, 12), 870, (.032, .82, .74))
    return scene, rack, sight, earth


def light_globe(earth, points):
    # Faceted emitters use the same Float32 coordinates as the particle Earth.
    vertices, triangles = [], []
    axes = np.array(((1, 0, 0), (0, 1, 0), (-1, 0, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)))
    for i, point in enumerate(points):
        index = len(vertices)
        radius = .173 + .113 * (math.sin(i * 135.03) * .5 + .5)
        vertices.extend(map(tuple, point + axes * radius))
        for j in range(4):
            k = (j + 1) % 4
            triangles.append((index + j, index + k, index + 4))
            triangles.append((index + k, index + j, index + 5))
    particles = bpy.data.meshes.new("Projected land")
    particles.from_pydata(vertices, [], triangles)
    sea = bpy.data.materials.new("Turquoise")
    sea.use_nodes = True
    nt = sea.node_tree
    lamp = nt.nodes.new("ShaderNodeEmission")
    lamp.inputs["Color"].default_value = (.019, .86, .78, 1)
    nt.links.new(lamp.outputs[0], nt.nodes["Material Output"].inputs[0])
    particles.materials.append(sea)
    land = create("Land", particles)
    land.visible_shadow = False
    land.visible_diffuse = False
    land.visible_glossy = False
    sea.cycles.emission_sampling = "NONE"

    # A grazing reflection along the untextured particle shell.
    earth.is_holdout = False
    shade = bpy.data.materials.new("Atmospheric scattering")
    shade.use_nodes = True
    nt = shade.node_tree
    geometry = nt.nodes.new("ShaderNodeNewGeometry")
    dot = nt.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    for i, key in enumerate(("Incoming", "Normal")):
        nt.links.new(geometry.outputs[key], dot.inputs[i])
    falloff = nt.nodes.new("ShaderNodeValToRGB")
    ramp = falloff.color_ramp
    ramp.elements[0].color = (.005, .35, .36, 1.)
    ramp.elements[1].color = (.0006, .002, .0024, 1.)
    ramp.elements.new(.058).color = (.003, .122, .135, 1.)
    ramp.elements.new(.15).color = (.001, .026, .03, 1.)
    ramp.elements.new(.38).color = (.0006, .006, .008, 1.)
    nt.links.new(dot.outputs["Value"], falloff.inputs[0])
    atmosphere = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(falloff.outputs[0], atmosphere.inputs[0])
    nt.links.new(atmosphere.outputs[0], nt.nodes["Material Output"].inputs[0])
    earth.data.materials.append(shade)
    earth.visible_diffuse = False
    shade.cycles.emission_sampling = "NONE"
    for polygon in earth.data.polygons:
        polygon.use_smooth = True
    return land, lamp


def photograph(u, camera, rack, sight, land, lamp):
    v = min(1., max(0., (u - .12) / .88))
    phase = v * v * (3 - 2 * v)
    aim = rack.matrix_basis @ (sight.location + Vector((0., 0., 1.95)))
    arm = rack.matrix_basis @ Vector((-10.0 + 11 * u, -21.0 + 19 * u, 9.5 + 7 * u))
    eye = aim + arm
    look = eye.normalized().slerp(Vector((0, 0, 1)), phase)
    location = look * (eye.length * (CAMERA_Z / eye.length) ** (phase ** 1.34))
    aim *= 1 - phase ** 1.35
    forward = (location - aim).normalized()
    right = Vector((0, 1, 0)).cross(forward).normalized()
    up = forward.cross(right)
    camera.matrix_world = Matrix((right, up, forward)).transposed().to_4x4()
    camera.location = location
    camera.data.lens = 48 + 12 * phase
    camera.data.dof.focus_distance = (aim - camera.location).length - .35
    camera.data.dof.aperture_fstop = .024 + .58 * phase ** 2
    lamp.inputs["Strength"].default_value = 3.8 - 3.46 * phase ** 1.4
    land.rotation_mode = "ZYX"
    land.rotation_euler = (.08, -.34 * (1 - u), -.03)


def render(work, points):
    scene, rack, sight, earth = studio(work)
    scene.render.resolution_x = scene.render.resolution_y = 2048
    scene.cycles.samples = 22
    scene.render.filepath = str(work / "face.png")
    bpy.ops.render.render(write_still=True)

    use_metal(scene)
    land, lamp = light_globe(earth, points)
    scene.render.resolution_x = scene.render.resolution_y = 1440
    scene.cycles.samples = 14
    scene.cycles.use_animated_seed = False
    scene.render.use_persistent_data = True
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.compression = 25
    scene.render.dither_intensity = .25
    scene.view_settings.exposure -= .12
    scene.camera.data.dof.use_dof = True
    for i in range(FRAMES):
        photograph(i / (FRAMES - 1), scene.camera, rack, sight, land, lamp)
        scene.render.filepath = str(work / f"{i:04d}.png")
        bpy.ops.render.render(write_still=True)


def main():
    sculta = os.getenv("SCULTA_BIN", "sculta")
    cwebp = os.getenv("CWEBP_BIN", "cwebp")
    ffmpeg = os.getenv("FFMPEG_BIN", "ffmpeg")
    for command in (sculta, cwebp, ffmpeg):
        if not shutil.which(command):
            raise SystemExit(f"Executable not found: {command}")
    points = land_buffer()
    with TemporaryDirectory(prefix="startrips-orrery-") as temp:
        work = Path(temp)
        for name, flags in [("orrery", ["--chord-tol", "0.0005"]), ("alidade", [])]:
            subprocess.run([sculta, "eval", "--strict", "--scene", *flags,
                            HERE / f"{name}.sculta", "-o", work / f"{name}.obj"], check=True)
        render(work, points)
        subprocess.run([cwebp, "-quiet", "-q", "88", "-m", "6", "-alpha_q", "80",
                        work / "face.png", "-o", work / "instrument.webp"], check=True)
        subprocess.run([
            ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-framerate", "30",
            "-i", work / "%04d.png", "-vf", "scale=864:864:flags=lanczos,format=yuv420p",
            "-an", "-c:v", "libx264", "-preset", "slow", "-crf", "25", "-threads", "4",
            "-movflags", "+faststart", work / "approach.mp4",
        ], check=True)
        subprocess.run([cwebp, "-quiet", "-q", "85", "-m", "6", "-resize", "864", "864",
                        work / "0000.png", "-o", work / "approach-first.webp"], check=True)
        for filename in ("instrument.webp", "approach-first.webp", "approach.mp4"):
            shutil.copyfile(work / filename, OUTPUT / filename)


if __name__ == "__main__":
    main()
