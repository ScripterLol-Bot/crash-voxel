"""Author the static prop library and the Jaya Heights map card."""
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


def twin_towers(steel, glazing, stone):
    group = asset("Twin Towers")
    shape("Podium", group, stone, "box", (0, 0, 4.5), (180, 102, 9))
    heights = (9, 30, 59, 87, 114, 141, 166, 190, 220, 250, 279, 306, 329, 348, 366, 381, 394, 412, 436, 452)
    radii = (24, 24, 24, 24, 24, 24, 23, 23, 23, 22, 21, 19.5, 18, 16, 13.5, 11, 7.8, 2.4, 1.75, .22)
    sides = 32
    for offset in (-48, 48):
        vertices, faces, bands = [], [], []
        for level, (base, top) in enumerate(zip(heights, heights[1:])):
            count = max(2, round((top - base) / 4.1))
            for floor in range(count):
                height = base + (top - base) * floor / count
                radius = radii[level] + (radii[level + 1] - radii[level]) * floor / count
                bands.extend(((height, radius), (height + .88, radius)))
        bands.append((heights[-1], radii[-1]))
        for height, radius in bands:
            for rib in range(sides):
                angle = rib * math.tau / sides
                r = radius * (1, .89, .84, .89)[rib % 4]
                vertices.append((offset + r * math.cos(angle), r * math.sin(angle), height))
        for row in range(len(bands) - 1):
            for rib in range(sides):
                a = row * sides + rib
                b = row * sides + (rib + 1) % sides
                faces.append((a, b, b + sides, a + sides))
        mesh = bpy.data.meshes.new("Ribbed tower facade")
        mesh.from_pydata(vertices, [], faces)
        mesh.materials.append(steel)
        mesh.materials.append(glazing)
        for face in mesh.polygons:
            row = face.index // sides
            face.material_index = int(row % 2 != 0 and bands[row][0] < 393 and face.index % 4 != 0)
        tower = bpy.data.objects.new("Tower", mesh)
        tower.parent = group
        bpy.context.collection.objects.link(tower)
    for height in (167, 171.5):
        shape("Skybridge deck", group, steel, "box", (0, 0, height), (59, 10.6, 1.2))
        shape("Skybridge glazing", group, glazing, "box", (0, 0, height + 2), (58, 9.8, 3))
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
palms = palm(wood, leaf, lime)
hall = pavilion(stone, terracotta, glass, silver)
car = ute(paintwork, glass, rubber)
lookout = ridge_marker(silver, glass, stone)
shops = streetfront(stone, glass, silver, terracotta)
bpy.ops.export_scene.gltf(filepath=str(ASSETS / "scenery-kit.glb"), export_format="GLB", export_apply=True,
                         export_lights=False, export_cameras=False)

landmark = twin_towers(silver, glass, stone)
shape("City ground", landmark, leaf, "box", (0, 55, -.9), (680, 490, 1.8))
shape("Garden plaza", landmark, stone, "box", (0, 0, .12), (278, 190, .24))
for x, y, width, depth, height in ((-244, 32, 56, 52, 81), (-181, 119, 63, 55, 125),
                                    (-89, 201, 72, 58, 96), (51, 218, 64, 57, 112),
                                    (135, 170, 53, 53, 151), (225, 71, 66, 58, 108),
                                    (277, -23, 65, 48, 60)):
    shape("Street block", landmark, stone, "box", (x, y, 4), (width + 9, depth + 9, 8))
    for level in range(1, 5):
        fraction = 1 - level * .045
        scale = (width * fraction, depth * fraction, height / 4)
        shape("Glass setback", landmark, glass, "box", (x, y, (level - .5) * height / 4), scale)
        shape("Roof trim", landmark, silver, "box", (x, y, level * height / 4),
              (scale[0] + .75, scale[1] + .75, 1.4))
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
camera.location = (290, -650, 340)
camera.rotation_euler = (Vector((0, 0, 215)) - camera.location).to_track_quat("-Z", "Y").to_euler()
camera.data.type = "ORTHO"
camera.data.ortho_scale = 818
scene.camera = camera
scene.render.resolution_x = 740
scene.render.resolution_y = 460
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = str(ASSETS / "jaya-heights.png")
bpy.ops.render.render(write_still=True)
