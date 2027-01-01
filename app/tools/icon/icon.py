"""The app icon: an R that is also a rider seen from the side. Hands, arms, curved back, hips, knee and foot are one stroke; the head, a ball.

    blender -b -P app/tools/icon/icon.py -- <light|dark|tinted> <out.png> [samples]

Everything is made here: no textures and no other files. Drawn in pixels of a 1024 icon and turned into units of 100.
"""

import math
import sys

import bpy
from mathutils import Vector

mode, out, *rest = sys.argv[sys.argv.index("--") + 1 :]
SAMPLES = int(rest[0]) if rest else 384
R = 0.69  # of the stroke
HEAD, HEAD_R = (226, 246), 0.84
# Cubic pieces, each from the end of the one before.
START = (172, 716)
PIECES = [
    ((204, 752), (266, 744), (288, 668)),  # hands on the bar
    ((312, 580), (334, 492), (368, 400)),  # arms
    ((408, 290), (482, 238), (588, 234)),  # shoulders and back
    ((730, 229), (822, 294), (822, 402)),  # hips
    ((822, 510), (728, 554), (620, 564)),
    ((514, 573), (478, 640), (548, 692)),  # knee
    ((616, 742), (680, 788), (762, 838)),  # leg and foot
]
COLORS = {  # sky from top to bottom, stroke and head, in sRGB
    "light": (["#3479bd", "#62a3da", "#aed8f2"], "#fbfcfe", "#84bd0e"),
    "dark": (["#06162b", "#0c2c50", "#1a5286"], "#f4f7fb", "#84bd0e"),
    "tinted": (["#050505", "#0d0d0d", "#1c1c1c"], "#f2f2f2", "#b4b4b4"),
}[mode]


def linear(h):
    c = [int(h[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return (*((v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4) for v in c), 1)


def place(p, z=0.0):
    return Vector(((p[0] - 512) / 100, (512 - p[1]) / 100, z))


def stroke_points(n=48):
    a, points = START, [START]
    for b, c, d in PIECES:
        for i in range(1, n + 1):
            t, u = i / n, 1 - i / n
            points.append(tuple(u**3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t**3 * d[k] for k in (0, 1)))
        a = d
    return points


def material(name, color, roughness, coat=0.0, subsurface=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = linear(color)
    b.inputs["Roughness"].default_value = roughness
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = 0.12
    b.inputs["Subsurface Weight"].default_value = subsurface
    b.inputs["Subsurface Scale"].default_value = 0.4
    return m


def ball(p, r, z):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=128, ring_count=64, radius=r, location=place(p, z))
    bpy.ops.object.shade_smooth()
    return bpy.context.object


def light(name, at, size, watts, color="#ffffff"):
    d = bpy.data.lights.new(name, "AREA")
    d.shape, d.size, d.energy, d.color = "DISK", size, watts, linear(color)[:3]
    o = bpy.data.objects.new(name, d)
    o.location = at
    o.rotation_euler = (-Vector(at)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(o)


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
Z = 1.0  # height over the backdrop: how far and how soft the shadow falls

# The stroke: a tube with round ends, melted into a single skin so that the fold of the knee is soft.
points = stroke_points()
head = place(HEAD)
gap = min((place(p) - head).length for p in points) - R - HEAD_R
print(f"GAP between head and back: {gap * 100:.0f} px of 1024")
curve = bpy.data.curves.new("stroke", "CURVE")
curve.dimensions, curve.bevel_depth, curve.bevel_resolution = "3D", R, 24
s = curve.splines.new("POLY")
s.points.add(len(points) - 1)
for q, p in zip(s.points, points):
    q.co = (*place(p, Z), 1)
tube = bpy.data.objects.new("stroke", curve)
scene.collection.objects.link(tube)
bpy.context.view_layer.objects.active = tube
tube.select_set(True)
bpy.ops.object.convert(target="MESH")
for end in (points[0], points[-1]):
    ball(end, R, Z).select_set(True)
tube.select_set(True)
bpy.context.view_layer.objects.active = tube
for o in scene.objects:
    o.select_set(True)
bpy.ops.object.join()
remesh = tube.modifiers.new("skin", "REMESH")
remesh.mode, remesh.voxel_size, remesh.use_smooth_shade = "VOXEL", 0.03, True
smooth = tube.modifiers.new("soft", "CORRECTIVE_SMOOTH")
smooth.factor, smooth.iterations, smooth.use_only_smooth = 0.5, 30, True
tube.data.materials.clear()
tube.data.materials.append(material("stroke", COLORS[1], 0.38, coat=0.5, subsurface=0.12))
b = ball(HEAD, HEAD_R, Z)
b.data.materials.append(material("head", COLORS[2], 0.36, coat=0.4, subsurface=0.08))

# Backdrop with the color of the sky, painted so that the lights only add the shadow.
bpy.ops.mesh.primitive_plane_add(size=40)
back = bpy.context.object
m = bpy.data.materials.new("sky")
m.use_nodes = True
n, l = m.node_tree.nodes, m.node_tree.links
n.clear()
xyz, ramp, diffuse, sent = (n.new(t) for t in ("ShaderNodeNewGeometry", "ShaderNodeValToRGB", "ShaderNodeBsdfDiffuse", "ShaderNodeOutputMaterial"))
split, span = n.new("ShaderNodeSeparateXYZ"), n.new("ShaderNodeMapRange")
span.inputs["From Min"].default_value, span.inputs["From Max"].default_value = 5.12, -5.12
l.new(xyz.outputs["Position"], split.inputs[0])
l.new(split.outputs["Y"], span.inputs["Value"])
l.new(span.outputs[0], ramp.inputs[0])
ramp.color_ramp.interpolation = "EASE"
ramp.color_ramp.elements.new(0.5)
for e, c in zip(ramp.color_ramp.elements, COLORS[0]):
    e.color = linear(c)
l.new(ramp.outputs[0], diffuse.inputs[0])
l.new(diffuse.outputs[0], sent.inputs[0])
back.data.materials.append(m)

# One large soft light from the upper left, a weak one from the right that keeps the shaded side alive and the glow of the sky.
k = {"light": 1.0, "dark": 0.94, "tinted": 0.94}[mode]
light("key", (-6.5, 8, 14), 9, 1800 * k, "#fffaf2")
light("fill", (7, -8, 11), 9, 330 * k, "#cfe4ff")
light("shine", (-4.5, 7, 7), 2.2, 130 * k)
world = bpy.data.worlds.new("world")
scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = linear("#cfe3f7" if mode != "tinted" else "#dddddd")
world.node_tree.nodes["Background"].inputs[1].default_value = 0.5

cam = bpy.data.cameras.new("camera")
cam.type, cam.ortho_scale = "ORTHO", 10.24
c = bpy.data.objects.new("camera", cam)
c.location = (-0.08, -0.12, 20)
scene.collection.objects.link(c)
scene.camera = c

scene.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "METAL"
prefs.get_devices()
for d in prefs.devices:
    d.use = True
scene.cycles.device, scene.cycles.samples, scene.cycles.use_denoising = "GPU", SAMPLES, True
scene.render.resolution_x = scene.render.resolution_y = 1024
scene.view_settings.view_transform = "Standard"
scene.render.image_settings.file_format, scene.render.image_settings.color_mode = "PNG", "RGB"
scene.render.filepath = out
bpy.ops.render.render(write_still=True)
