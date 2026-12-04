"""Author the static prop library and the tropical map's original landmark."""
import math
from pathlib import Path

import bpy
from mathutils import Vector

ASSETS = Path(__file__).resolve().parent.parent / "dist" / "assets"


def paint(name, rgba, metal=0, rough=.73):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.diffuse_color = (*rgba, 1)
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*rgba, 1)
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Roughness"].default_value = rough
    return mat


def asset(name):
    group = bpy.data.objects.new("Asset_" + name, None)
    bpy.context.collection.objects.link(group)
    return group


def shape(name, parent, material, primitive, position, scale, rotation=(0, 0, 0), vertices=12):
    if primitive == "box":
        bpy.ops.mesh.primitive_cube_add(size=1)
    elif primitive == "cone":
        bpy.ops.mesh.primitive_cone_add(vertices=vertices, radius1=.5, radius2=.24, depth=1)
    elif primitive == "ring":
        bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=.5, depth=1)
    else:
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=.5)
    obj = bpy.context.object
    obj.name, obj.parent, obj.location, obj.scale = name, parent, position, scale
    obj.rotation_euler = rotation
    obj.data.materials.append(material)
    if primitive != "box":
        for face in obj.data.polygons:
            face.use_smooth = len(face.vertices) <= 4
    return obj


def palm(wood, leaves, lime):
    group = asset("Palm")
    shape("Trunk", group, wood, "cone", (0, 0, 3.55), (.55, .55, 7.1), (.09, -.09, 0), 11)
    for n in range(9):
        angle = n * math.tau / 9
        ux, uy = math.cos(angle), math.sin(angle)
        verts = []
        faces = []
        for i in range(8):
            t = i / 7
            extent = 3.35 * t
            width = .68 * math.sin(t * math.pi) ** .72 + .025
            level = 7.35 + .86 * math.sin(t * math.pi * .91) - .99 * t**2
            verts.extend([(extent * ux - width * uy, extent * uy + width * ux, level - .13),
                          (extent * ux, extent * uy, level + .15),
                          (extent * ux + width * uy, extent * uy - width * ux, level - .13)])
            if i:
                j = (i - 1) * 3
                faces += [(j,j+3,j+4,j+1), (j+1,j+4,j+5,j+2)]
        data = bpy.data.meshes.new("Palm frond")
        data.from_pydata(verts, [], faces)
        obj = bpy.data.objects.new("Leaf", data)
        bpy.context.collection.objects.link(obj)
        obj.parent = group
        data.materials.append(leaves if n % 3 else lime)
        for face in data.polygons:
            face.use_smooth = True
    return group


def pavilion(concrete, tile, glazing, metal):
    group = asset("Pavilion")
    shape("Slab", group, concrete, "box", (0,0,.18), (9.7,7.3,.36))
    shape("Main volume", group, glazing, "box", (0,0,1.88), (7.8,5.8,3.14))
    for x in (-3.98, 3.98):
        for y in (-3.05, 0, 3.05):
            shape("Pillar", group, metal, "box", (x,y,1.78), (.18,.18,3.07))
    shape("Roof overhang", group, tile, "box", (0,0,3.58), (9.6,7.2,.44))
    shape("Roof seam", group, concrete, "box", (0,0,3.84), (8.8,6.5,.10))
    return group


def ute(paintwork, glazing, rubber):
    group = asset("Utility")
    shape("Vehicle chassis", group, paintwork, "box", (0,0,.65), (1.86,4.65,.88))
    shape("Windshield", group, glazing, "box", (0,.64,1.31), (1.70,1.88,.67), (.12,0,0))
    shape("Roof", group, paintwork, "box", (0,.49,1.67), (1.74,1.81,.18))
    for x in (-.95,.95):
        for y in (-1.45,1.35):
            shape("Wheel", group, rubber, "ring", (x,y,.39), (.73,.73,.23), (0,math.pi/2,0))
    return group


def ridge_marker(steel, glass, ground):
    group = asset("Lookout")
    shape("Foundation", group, ground, "box", (0,0,.35), (6,6,.7))
    for x in (-1.9,1.9):
        for y in (-1.9,1.9):
            shape("Brace", group, steel, "box", (x,y,4.35), (.28,.28,8))
    shape("Platform", group, steel, "box", (0,0,8.2), (6.2,6.2,.46))
    shape("Glazed viewer", group, glass, "box", (0,0,9.38), (4.3,4.3,2.0))
    shape("Cap", group, ground, "box", (0,0,10.7), (5.9,5.9,.58))
    return group


def streetfront(stone, glass, dark, canopy):
    group = asset("Streetfront")
    shape("Recessed window ribbon", group, glass, "box", (0,0,.72), (.89,.12,.24))
    shape("Window sill", group, stone, "box", (0,-.14,.59), (.94,.34,.038))
    for bay in range(5):
        x = (bay - 2) * .181
        shape("Ventilated screen", group, dark, "box", (x,-.078,.72), (.021,.15,.257))
        shape("Shop glazing", group, glass, "box", (x,0,.19), (.148,.13,.29))
        shape("Canopy awning", group, canopy, "box", (x,-.40,.38), (.154,.82,.035), (.10,0,0))
    return group


def crescent(steel, glazing, ivory, warm):
    group = asset("Crescent")
    shape("Plinth", group, ivory, "ring", (0,0,7.5), (114,105,15), vertices=12)
    tiers = [(46, 69, 57, 62, 0), (106, 67, 51, 64, 1), (166, 62, 46, 59, 3),
             (219, 52, 40, 52, 5), (261, 43, 34, 34, 7), (289, 34, 28, 24, 9)]
    for level, (height, w, d, size, shift) in enumerate(tiers):
        pose = (0, 0, .13 + level * .13)
        shape("Glazed tier", group, glazing, "ring", (shift,0,height), (w,d,size), pose, 12)
        for band in range(3):
            band_y = height + (band - 1) * size / 3
            shape("Service floor trim", group, steel, "ring", (shift,0,band_y), (w*1.024,d*1.026,.89), pose, 12)
        for n in range(12):
            angle = pose[2] + n * math.tau / 12
            shape("Vertical mullion", group, ivory, "box", (shift + math.cos(angle)*w*.49, math.sin(angle)*d*.49, height),
                  (.48,.59,size), (0,0,angle))
    shape("Sky deck", group, warm, "ring", (8,0,301), (47,38,8), (0,0,.92), 16)
    shape("Crown blade west", group, ivory, "cone", (2,0,319), (14,13,34), (0,-.29,0), 8)
    shape("Crown blade east", group, steel, "cone", (18,0,310), (13,13,21), (0,.29,0), 8)
    return group


bpy.ops.wm.read_factory_settings(use_empty=True)
silver = paint("Galvanized steel", (.38,.48,.51), .48, .42)
glass = paint("Architectural glazing", (.078,.23,.27), .55, .22)
stone = paint("Pale concrete", (.56,.56,.44))
terracotta = paint("Terracotta", (.37,.106,.058), 0, .84)
wood = paint("Palm bark", (.28,.18,.102))
leaf = paint("Palm green", (.041,.16,.068), 0, .8)
lime = paint("Fresh fronds", (.14,.26,.08))
rubber = paint("Tire", (.025,.028,.027), 0, .92)
paintwork = paint("Service paint", (.63,.32,.106), .22, .39)
warm = paint("Brass fins", (.52,.31,.15), .42, .38)
landmark = crescent(silver, glass, stone, warm)
palms = palm(wood, leaf, lime)
hall = pavilion(stone, terracotta, glass, silver)
car = ute(paintwork, glass, rubber)
lookout = ridge_marker(silver, glass, stone)
shops = streetfront(stone, glass, silver, terracotta)
bpy.ops.export_scene.gltf(filepath=str(ASSETS / "scenery-kit.glb"), export_format="GLB", export_apply=True,
                         export_lights=False, export_cameras=False)

shape("Garden", landmark, leaf, "box", (0,0,-.9), (310,310,1.8))
for index in range(16):
    angle = index * math.tau / 16
    for child in tuple(palms.children):
        replica = child.copy()
        bpy.context.collection.objects.link(replica)
        replica.parent = landmark
        replica.location += Vector((121 * math.cos(angle),121 * math.sin(angle),0))
for group in (palms, hall, car, lookout, shops):
    group.hide_render = True
    for child in group.children:
        child.hide_render = True

scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"
scene.display.shading.color_type = "MATERIAL"
scene.display.shading.show_cavity = True
scene.display.shading.cavity_type = "BOTH"
scene.display.shading.background_type = "WORLD"
scene.world = bpy.data.worlds.new("Tropical sky")
scene.world.color = (.19,.29,.35)
camera = bpy.data.objects.new("Landmark view", bpy.data.cameras.new("Landmark view"))
bpy.context.collection.objects.link(camera)
camera.location = (416,-530,279)
camera.rotation_euler = (Vector((0,0,159))-camera.location).to_track_quat("-Z","Y").to_euler()
camera.data.type = "ORTHO"
camera.data.ortho_scale = 640
scene.camera = camera
scene.render.resolution_x = 740
scene.render.resolution_y = 460
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = str(ASSETS / "jaya-heights.png")
bpy.ops.render.render(write_still=True)
