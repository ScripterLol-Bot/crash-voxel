"""Generate the flight meshes and transparent roster artwork with Blender."""
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

ASSETS = Path(__file__).resolve().parent.parent / "dist" / "assets"
ROSTER = json.loads((ASSETS / "airframes.json").read_text(encoding="utf-8"))


def linear_color(hex_color):
    rgb = [int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in rgb)


def material(name, color, metallic, roughness, emission=0):
    mat = bpy.data.materials.new(name)
    rgba = (*linear_color(color), 1)
    mat.diffuse_color = rgba
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = rgba
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Emission Color"].default_value = rgba
    shader.inputs["Emission Strength"].default_value = emission
    return mat


def group(name, parent=None, position=(0, 0, 0)):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    obj.location = position
    return obj


def mesh(name, vertices, faces, materials, parent, material_indices=None):
    data = bpy.data.meshes.new(name)
    data.from_pydata(vertices, [], faces)
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    for mat in materials:
        data.materials.append(mat)
    for i, face in enumerate(data.polygons):
        face.use_smooth = len(face.vertices) <= 4
        if material_indices:
            face.material_index = material_indices[i]
    edit = bmesh.new()
    edit.from_mesh(data)
    bmesh.ops.recalc_face_normals(edit, faces=list(edit.faces))
    edit.to_mesh(data)
    edit.free()
    uv = data.uv_layers.new(name="Finish")
    for face in data.polygons:
        for loop in face.loop_indices:
            p = data.vertices[data.loops[loop].vertex_index].co
            u = math.atan2(p.z, p.x) / math.tau + .5 if "shell" in name else (p.x + p.z * .16) / 4
            uv.uv[loop].vector = (u, p.y / 4)
    obj["hull"] = "shell" in name or "skin" in name or "cowling" in name
    return obj


def oval(name, parent, position, size, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12)
    obj = bpy.context.object
    obj.name = name
    obj.parent = parent
    obj.location = position
    obj.scale = size
    obj.data.materials.append(mat)
    for face in obj.data.polygons:
        face.use_smooth = True
    if name in ("Bubble canopy", "Ejection seat back"):
        obj["hull"] = True
    return obj


def loft(name, rings, parent, mats, stripes=False, count=64, caps=True):
    vertices = []
    for y, rx, rz, z, *extra in rings:
        crown = extra[0] if extra else 0
        vertices.extend((rx * math.cos(a * math.tau / count), y,
                         z + rz * math.sin(a * math.tau / count)
                         + crown * max(0, math.sin(a * math.tau / count)) ** 2.4) for a in range(count))
    faces, indices = [], []
    for ring in range(len(rings) - 1):
        for a in range(count):
            b = (a + 1) % count
            faces.append((ring * count + a, (ring + 1) * count + a,
                          (ring + 1) * count + b, ring * count + b))
            shade = math.sin((a + .5) * math.tau / count)
            indices.append((1 if -.36 < shade < -.23 else 2 if shade <= -.36 else 0) if stripes else 0)
    if caps:
        faces += [tuple(range(count - 1, -1, -1)),
                  tuple(range((len(rings) - 1) * count, len(rings) * count))]
        indices += [0, 0]
    return mesh(name, vertices, faces, mats, parent, indices)


def wing(name, sections, parent, skin, vertical=False, thickness=.13):
    outline = 48
    vertices = []
    for offset, leading, chord, lift in sections:
        for i in range(outline):
            t = i * math.tau / outline
            x = (1 - math.cos(t)) / 2
            profile = (math.sin(t) * (1 - .52 * x) * thickness + .025 * math.sin(math.pi * x)) * chord
            p = (offset, leading - chord * x, lift + profile)
            vertices.append((p[2], p[1], p[0]) if vertical else p)
    faces = []
    for j in range(len(sections) - 1):
        for i in range(outline):
            k = (i + 1) % outline
            faces.append((j * outline + i, (j + 1) * outline + i,
                          (j + 1) * outline + k, j * outline + k))
    faces += [tuple(range(outline)), tuple(range(len(vertices) - outline, len(vertices)))]
    return mesh(name, vertices, faces, [skin], parent)


def tube_between(name, parent, start, end, radius, mat, sides=12):
    delta = Vector(end) - Vector(start)
    bpy.ops.mesh.primitive_cylinder_add(vertices=sides, radius=radius, depth=delta.length)
    obj = bpy.context.object
    obj.name = name
    obj.parent = parent
    obj.location = (Vector(start) + Vector(end)) / 2
    obj.rotation_euler = delta.to_track_quat("Z", "Y").to_euler()
    obj.data.materials.append(mat)
    for face in obj.data.polygons:
        face.use_smooth = len(face.vertices) == 4
    return obj


def deck_crown(spec, station):
    def smooth(a, b, value):
        u = max(0, min(1, (value - a) / (b - a)))
        return u * u * (3 - 2 * u)
    if spec.get("doubleDeck"):
        return spec["radius"] * .51 * smooth(-.45, -.30, station) * (1 - smooth(.36, .495, station))
    if not spec.get("deckHump"):
        return 0
    return spec["radius"] * .56 * smooth(-.035, .23, station) * (1 - smooth(.395, .49, station))


def shell_point(spec, knots, station, azimuth, lift=0):
    a, b = next((a, b) for a, b in zip(knots, knots[1:]) if a[0] <= station <= b[0])
    fraction = (station - a[0]) / (b[0] - a[0])
    radius = spec["radius"]
    r = (a[1] + (b[1] - a[1]) * fraction) * radius
    z = (a[2] + (b[2] - a[2]) * fraction) * radius
    crown = deck_crown(spec, a[0]) * (1 - fraction) + deck_crown(spec, b[0]) * fraction
    under = math.sin(azimuth)
    return ((r + lift) * math.cos(azimuth), station * spec["length"],
            z + (r + lift) * under + crown * max(0, under) ** 2.4)


def windshield(spec, parent, knots, glass, seals):
    # Longitudinal/azimuth coordinates follow the same loft as the nose skin.
    layouts = {
        "atlas": [(.411, .468, 1.50), (.400, .451, 1.02), (.378, .425, .74), (.352, .397, .68)],
        "meridian": [(.403, .463, 1.50), (.391, .448, 1.04), (.368, .421, .76), (.339, .387, .70)],
        "titan": [(.410, .470, 1.50), (.404, .459, 1.04), (.383, .435, .73), (.351, .407, .63)],
        "sovereign": [(.408, .460, 1.50), (.395, .448, 1.01), (.374, .421, .78), (.343, .393, .72)],
        "a380": [(.415, .461, 1.50), (.407, .452, 1.10), (.390, .433, .88), (.363, .402, .82)],
        "dash8": [(.411, .474, 1.50), (.403, .463, 1.08), (.391, .445, .75), (.358, .413, .64)],
        "md11": [(.409, .470, 1.50), (.396, .455, .98), (.374, .429, .74), (.35, .403, .64)],
    }
    stations = layouts.get(spec["id"], [(.409, .470, 1.50), (.399, .452, 1.01),
                                       (.372, .423, .73), (.339, .390, .67)])
    r = spec["radius"]
    def corner(left, right, u, v, side, lift):
        aft = left[0] + (right[0] - left[0]) * u
        forward = left[1] + (right[1] - left[1]) * u
        angle = left[2] + (right[2] - left[2]) * u
        angle += .14 * (1 - v) ** 1.1
        angle = min(1.538, angle)
        x, y, z = shell_point(spec, knots, aft + (forward - aft) * v, angle, lift)
        return (x * side, y - parent.location.y, z)
    for side in (1, -1):
        for index, (left, right) in enumerate(zip(stations, stations[1:])):
            for inset, lift, mat, name in [(0, r * .018, seals, "Flight deck gasket"),
                                            (.062, r * .035, glass, "Flight deck glass")]:
                grid = 8
                verts = []
                for row in range(grid + 1):
                    v = inset + (1 - inset * 2) * row / grid
                    for col in range(grid + 1):
                        u = inset + (1 - inset * 2) * col / grid
                        verts.append(corner(left, right, u, v, side, lift))
                faces = []
                for row in range(grid):
                    for col in range(grid):
                        i = row * (grid + 1) + col
                        face = (i, i + grid + 1, i + grid + 2, i + 1)
                        faces.append(face if side > 0 else tuple(reversed(face)))
                pane = mesh(f"{name} {index + 1}", verts, faces, [mat], parent)
                pane.data.materials[0].use_backface_culling = False


def detail_shell(spec, parts, profiles, paint, accent, glass, metal):
    radius, length = spec["radius"], spec["length"]
    for name, knots in profiles[:-1]:
        part = parts[name]
        for t in (-.245, -.155, .116, .276):
            if not knots[0][0] <= t < knots[-1][0]:
                continue
            a, b = next((a, b) for a, b in zip(knots, knots[1:]) if a[0] <= t < b[0])
            f = (t - a[0]) / (b[0] - a[0])
            ring = (a[1] + (b[1] - a[1]) * f) * radius
            y = t * length - part.location.y
            for side in (-1, 1):
                if spec["id"] == "vortex":
                    oval("Chine panel", part, (side * ring * .91, y, .10 * radius),
                         (.16 * radius, .61 * radius, .12 * radius), paint)
                    continue
                corners = [(side * ring * math.cos(angle) * 1.016, y + dy, ring * math.sin(angle))
                           for angle, dy in ((-.26, -.23 * radius), (-.26, .23 * radius),
                                            (.46, .23 * radius), (.46, -.23 * radius))]
                for p, q in zip(corners, corners[1:] + corners[:1]):
                    tube_between("Door outline", part, p, q, .009 * radius, metal, 8)
                oval("Door handle", part, (side * ring * 1.014, y - radius * .12, .075 * radius),
                     (.018 * radius, .068 * radius, .024 * radius), accent)
    if spec["id"] != "vortex" and spec["engines"] != 1:
        seals = material("Window seals", "#26363D", .14, .54)
        windshield(spec, parts["nose"], profiles[-1][1], glass, seals)
    forward = parts["forward"]
    tube_between("Dorsal aerial", forward, (0, -.55 * radius, .83 * radius),
                 (0, -.89 * radius, 1.19 * radius), .022 * radius, metal)


def wing_mount_point(spec, x):
    span, radius = spec["span"], spec["radius"]
    root, tip, sweep = spec["wingRoot"], spec["wingTip"], spec["sweep"]
    stations = [
        (.1625, .19, .79, .11),
        (.25, .45, .58, .21),
        (.422, .82, .37, .43),
        (.50, 1, tip / root, .59),
    ]
    fraction = abs(x) / span
    low, high = next((a, b) for a, b in zip(stations, stations[1:]) if a[0] <= fraction <= b[0])
    blend = (fraction - low[0]) / (high[0] - low[0])
    sweep_ratio, chord_ratio, rise = (a + (b - a) * blend for a, b in zip(low[1:], high[1:]))
    chord = root * chord_ratio
    wing_z = radius * (.63 if spec.get("highWing") else -.24)
    return Vector((x, root * .46 - sweep * sweep_ratio - chord * .30, wing_z + rise * radius + chord * .028))


def mount_engine(spec, engine, rear, skin):
    origin = engine.location
    radius, length = spec["radius"], spec["length"]
    er, el = spec["engineRadius"], spec["engineLength"]
    if spec["engines"] == 1:
        target = Vector((0, length * .451, -radius * .15))
        base = Vector((0, -el * .32, 0))
        target -= origin
        # The nose cowling and mount overlap inside the forward bulkhead.
        loft("Nose engine fairing", [(target.y - el * .10, er * .73, er * .77, 0),
             (base.y, er * .70, er * .72, 0), (.035 * el, er * .90, er * .89, 0)], engine, [skin], count=24)
    elif spec.get("tailEngine") and abs(origin.x) < .001:
        target = Vector((0, -.365 * length, .63 * radius)) - origin
        mesh("Tail engine mounting keel", [
            (-er*.47, -el*.3, -er*.18), (er*.47, -el*.3, -er*.18),
            (er*.47, el*.3, -er*.18), (-er*.47, el*.3, -er*.18),
            (target.x, target.y-el*.15, target.z), (target.x, target.y+el*.29, target.z)
        ], [(0,1,2,3),(0,4,1),(3,2,5),(0,3,5,4),(1,4,5,2)], [skin], engine)
    else:
        if rear:
            side = math.copysign(1, origin.x)
            target = Vector((side * radius * .57, origin.y - el * .12, origin.z + radius * .18)) - origin
            base = Vector((-side * er * .52, el * .12, er * .12))
        else:
            target = wing_mount_point(spec, origin.x) - origin
            base = Vector((0, el * .14, er * .61))
        mount_axis = (target - base).normalized()
        across = mount_axis.cross(Vector((0, 1, 0))).normalized()
        vertices = []
        for center, width, fore, aft in [
            (base, er * .34, el * .33, el * .37),
            (base.lerp(target, .58), er * .27, el * .25, el * .31),
            (target, er * .39, el * .18, el * .24),
        ]:
            for shift, lengthwise in [(-1, fore), (1, fore), (1, -aft), (-1, -aft)]:
                point = center + across * (width * shift)
                point.y += lengthwise
                vertices.append(point)
        faces = [(0, 1, 2, 3), (11, 10, 9, 8)]
        for start in (0, 4):
            for n in range(4):
                m = (n + 1) % 4
                faces.append((start + n, start + m, start + m + 4, start + n + 4))
        mesh("Engine mounting pylon", vertices, faces, [skin], engine)
    engine["mountAnchor"] = list(target)


def build_aircraft(spec):
    radius, length, span = (spec[k] for k in ("radius", "length", "span"))
    is_jet = spec["id"] == "vortex"
    high = spec.get("highWing", False)
    rear_engines = is_jet or spec.get("rearEngines", False)
    skin = material("Painted aluminum", spec["finish"], .46, .31)
    stripe = material("Livery pinstripe", spec["accent"], .36, .32)
    belly = material("Anodized underside", "#687586", .58, .42)
    glass = material("Flight deck glazing", "#203749", .38, .19)
    steel = material("Machined titanium", "#8E9BA6", .81, .28)
    inner = material("Compressor interior", "#202733", .57, .44)
    rubber = material("Tire", "#1D2229", .10, .67)
    white = material("Navigation white", "#E3EEFF", .14, .26, 3.0)
    red = material("Navigation red", "#FF3D30", .11, .29, 3.5)
    green = material("Navigation green", "#42FC89", .11, .29, 3.5)
    burner = material("Exhaust ceramic", "#FFD194", .14, .34, 1.4)
    main = group("Airframe")
    profiles = [
        ("aft", [(-.5, .085, .42), (-.468, .32, .29), (-.425, .54, .18), (-.368, .77, .08), (-.32, .94, .03), (-.28, 1, 0)]),
        ("center", [(-.28, 1, 0), (-.22, 1.01, 0), (-.14, 1.01, 0), (-.04, 1.02, 0), (.06, 1.01, 0), (.15, 1, 0)]),
        ("forward", [(.15, 1, 0), (.207, 1.01, 0), (.27, 1, 0), (.303, .99, 0), (.325, .975, 0)]),
        ("nose", [(.325, .975, 0), (.36, .94, 0), (.40, .82, -.045), (.435, .66, -.12), (.462, .50, -.18), (.485, .27, -.19), (.5, .015, -.17)])
    ]
    if is_jet:
        profiles[-1] = ("nose", [(.325, .975, 0), (.36, .78, -.03), (.4, .60, -.07), (.448, .35, -.10), (.49, .11, -.13), (.514, .015, -.14)])
    if spec["id"] in ("atlas", "sovereign", "meridian", "orin", "lumen", "md11"):
        profiles[-1] = ("nose", [(.325, .975, 0), (.352, .961, -.006), (.378, .923, -.022),
            (.403, .850, -.057), (.429, .741, -.098), (.451, .609, -.144), (.474, .412, -.178),
            (.488, .247, -.195), (.496, .112, -.196), (.50, .010, -.195)])
    if spec["id"] == "titan":
        profiles[0] = ("aft", [(-.50, .23, .57), (-.465, .47, .45), (-.422, .72, .31),
                               (-.376, .89, .15), (-.326, .98, .04), (-.28, 1, 0)])
        profiles[-1] = ("nose", [(.325, .975, 0), (.36, .958, -.012), (.397, .877, -.07),
                                  (.434, .716, -.15), (.462, .51, -.23), (.488, .25, -.25), (.50, .02, -.25)])
    if spec.get("doubleDeck"):
        profiles[0] = ("aft", [(-.5, .09, .31), (-.465, .31, .21), (-.425, .56, .10),
                               (-.372, .79, -.015), (-.326, .96, 0), (-.28, 1, 0)])
        profiles[-1] = ("nose", [(.325, .975, 0), (.36, .964, -.014), (.39, .911, -.045),
                                 (.417, .820, -.088), (.446, .695, -.159), (.473, .518, -.233),
                                 (.49, .292, -.27), (.50, .015, -.28)])
    if spec["id"] == "dash8":
        profiles[-1] = ("nose", [(.325, .975, 0), (.374, .955, -.018), (.414, .845, -.074),
                                 (.450, .64, -.21), (.478, .36, -.30), (.50, .016, -.32)])
    parts = {}
    for name, rings in profiles:
        origin = 0 if name == "center" else length * (rings[0][0] + rings[-1][0]) / 2
        part = group("P_" + name, main, (0, origin, 0))
        parts[name] = part
        loft(name + " pressure shell",
             [(y * length - origin, r * radius, r * radius * (.77 if is_jet else 1), z * radius, deck_crown(spec, y)) for y, r, z in rings],
             part, [skin, stripe, belly], stripes=True)
        if not is_jet and spec["id"] not in ("titan", "wren"):
            count = max(3, round((rings[-1][0] - rings[0][0]) * length / 1.1))
            for j in range(count):
                y = rings[0][0] + (j + .5) / count * (rings[-1][0] - rings[0][0])
                if not -.32 <= y <= .31:
                    continue
                for sign in (-1, 1):
                    oval("Cabin porthole", part, (sign * radius * .963, y * length - origin, radius * .30),
                         (.052 * radius, .093 * radius, .097 * radius), glass)
                    if (spec.get("deckHump") and .19 < y < .32) or spec.get("doubleDeck"):
                        x, pos, z = shell_point(spec, rings, y, .65 if spec.get("doubleDeck") else .76, radius * .015)
                        oval("Upper deck window", part, (sign * x, pos - origin, z),
                             (.052 * radius, .078 * radius, .080 * radius), glass)
    detail_shell(spec, parts, profiles, skin, stripe, glass, steel)
    if spec["engines"] == 1:
        oval("Trainer canopy", parts["forward"], (0, -.045 * length, radius * .85),
             (.82 * radius, .19 * length, .61 * radius), glass)
    if is_jet:
        canopy = group("P_canopy", main, (0, length * .174, radius * .64))
        oval("Bubble canopy", canopy, (0, 0, 0), (radius * .73, length * .105, radius * .58), glass)
        oval("Canopy spine", canopy, (0, -.19 * length / 5, -.05), (radius * .76, length * .065, radius * .37), steel)
        seat = group("P_seat", main, (0, length * .188, radius * .57))
        back = oval("Ejection seat back", seat, (0, -radius * .28, .12 * radius), (.26 * radius, .12 * radius, .46 * radius), rubber)
        back.rotation_euler.x = math.radians(-12)
        oval("Ejection seat pan", seat, (0, 0, -.24 * radius), (.25 * radius, .34 * radius, .095 * radius), inner)
        oval("Headrest", seat, (0, -.34 * radius, .47 * radius), (.18 * radius, .15 * radius, .13 * radius), inner)
    wing_y = radius * (.63 if high else -.24)
    root, tip, sweep = (spec[k] for k in ("wingRoot", "wingTip", "sweep"))
    wing_le = root * .46
    for side, label in [(-1, "left"), (1, "right")]:
        inner_span = span * .25
        inner_part = group("P_wing_inner_" + label, main, (side * inner_span * .58, 0, wing_y))
        inner_center = inner_part.location.x
        wing("Wing root skin", [(side * radius * .70 - inner_center, wing_le, root, 0),
             (side * inner_span * .65 - inner_center, wing_le - sweep * .19, root * .79, .11 * radius),
             (side * inner_span - inner_center, wing_le - sweep * .45, root * .58, .21 * radius)],
             inner_part, skin, thickness=.073)
        outer = group("P_wing_outer_" + label, main, (side * span * .37, -sweep * .56, wing_y + radius * .26))
        out_x, out_y, out_z = outer.location
        wing("Tapered wing skin",
             [(side * inner_span - out_x, wing_le - sweep * .45 - out_y, root * .58, wing_y + .21 * radius - out_z),
              (side * span * .422 - out_x, wing_le - sweep * .82 - out_y, root * .37, wing_y + .43 * radius - out_z),
              (side * span * .50 - out_x, wing_le - sweep - out_y, tip, wing_y + .59 * radius - out_z)],
             outer, skin, thickness=.067)
        if spec["id"] == "atlas" or spec.get("winglets"):
            wing("Raked winglet", [(wing_y + .57 * radius - out_z, wing_le - sweep - out_y, tip, side * span * .50 - out_x),
                 (wing_y + 1.22 * radius - out_z, wing_le - sweep - out_y - tip * .60, tip * .32,
                  side * span * .51 - out_x)], outer, stripe, True, .069)
        if spec["id"] == "kestrel":
            tube_between("Wing brace", inner_part, (side * radius * .84 - inner_center, -root * .4, -radius * 1.13),
                         (side * inner_span * .91 - inner_center, -root * .31, .02), radius * .056, steel)
        flap = group("A_flap_" + label, inner_part, (side * (radius * .9) - inner_center, wing_le - root * .79, -.036 * radius))
        wing("Slotted flap", [(0, 0, root * .22, 0), (side * (inner_span - radius * .98), root * .24, root * .12, .19 * radius)], flap, belly, thickness=.076)
        spoiler = group("A_spoiler_" + label, inner_part, (side * radius * 1.63 - inner_center, -root * .066, radius * .15))
        wing("Spoiler panels", [(0, 0, root * .19, 0), (side * inner_span * .51, -sweep * .16, root * .13, .10 * radius)], spoiler, skin, thickness=.045)
        aileron = group("A_aileron_" + label, outer, (side * span * .28 - out_x, wing_le - root * .52 - sweep * .50 - out_y, -.12 * radius))
        wing("Outboard aileron", [(0, 0, root * .12, 0), (side * span * .18, -sweep * .37 + root * .22, tip * .34, .27 * radius)], aileron, belly, thickness=.06)
        oval("Navigation lamp", outer, (side * span * .498 - out_x, wing_le - sweep - tip * .28 - out_y, wing_y + .58 * radius - out_z),
             (radius * .085, radius * .15, radius * .065), red if side < 0 else green)
        tail_y = -length * (.400 if spec.get("tTail") else .371)
        tail_z = length * .153 + radius * .61 if spec.get("tTail") else radius * (1.93 if spec["id"] == "titan" else .44)
        tail = group("P_stabilizer_" + label, main, (side * spec["tail"] * .40, tail_y, tail_z))
        wing("Horizontal stabilizer skin", [(-tail.location.x, length * .035, length * .15, 0),
             (side * spec["tail"] - tail.location.x, -length * .043, length * .051, radius * .23)], tail, skin, thickness=.07)
        elevator = group("A_elevator_" + label, tail, (0, -length * .088, .08 * radius))
        wing("Elevator", [(-tail.location.x, -.003 * length, .035 * length, 0),
            (side * spec["tail"] * .90 - tail.location.x, -.008 * length, .013 * length, .15 * radius)], elevator, stripe, thickness=.065)
    fin_positions = (-radius * .96, radius * .96) if is_jet else (0,)
    for index, x in enumerate(fin_positions):
        tailfin = group("P_fin" + (f"_{index + 1}" if is_jet else ""), main, (x, -length * .37, radius * .61))
        height = length * spec.get("finHeight", .14 if is_jet else .153)
        wing("Vertical stabilizer skin", [(0, .10 * length, .222 * length, 0), (.52 * height, .032 * length, .140 * length, 0),
             (height, -.037 * length, .052 * length, radius * (.54 if is_jet else 0))], tailfin, skin, True, .065)
        rudder = group("A_rudder" + (f"_{index + 1}" if is_jet else ""), tailfin, (0, -.097 * length, .16 * height))
        wing("Rudder", [(0, 0, .035 * length, 0), (.78 * height, .008 * length, .014 * length, 0)], rudder, stripe, True, .08)
        oval("Tail strobe", tailfin, (0, -.055 * length, height), (.11 * radius, .13 * radius, .09 * radius), white)
    er, el = spec["engineRadius"], spec["engineLength"]
    factors = (.21, .352) if spec["engines"] == 4 else ((.075,) if is_jet else (.084,) if rear_engines else (.214,))
    engine_positions = [
        (f"{label}_{index}", (side * span * factor,
         -length * .345 if rear_engines else wing_le - sweep * factor * 1.8,
         radius * (-.16 if is_jet else .24 if rear_engines else .02 if high else -.86) - (0 if rear_engines else er * .64)))
        for side, label in [(-1, "left"), (1, "right")]
        for index, factor in enumerate(factors, 1)
    ]
    if spec["engines"] == 1:
        engine_positions = [("front", (0, length * .482, -radius * .15))]
    if spec.get("tailEngine"):
        engine_positions.append(("tail", (0, -length * .414, radius * 1.15)))
    for label, position in engine_positions:
        engine = group(f"P_engine_{label}", main, position)
        loft("Nacelle cowling", [(el * -.55, er * .63, er * .62, 0), (el * -.30, er * .95, er * .93, 0),
             (el * .26, er * 1.01, er * .98, 0), (el * .46, er * .92, er * .92, 0),
             (el * .51, er * .80, er * .80, 0), (el * .42, er * .73, er * .73, 0),
             (el * .04, er * .68, er * .68, 0)], engine, [skin], count=56, caps=False)
        loft("Intake metallic rim", [(el * .469, er * .908, er * .908, 0),
             (el * .506, er * .837, er * .837, 0), (el * .504, er * .782, er * .782, 0),
             (el * .452, er * .739, er * .739, 0)], engine, [steel], count=72, caps=False)
        loft("Exhaust sleeve", [(el * -.56, er * .638, er * .626, 0), (el * -.51, er * .69, er * .68, 0),
             (el * -.565, er * .53, er * .52, 0)], engine, [inner], count=56, caps=False)
        oval("Dark inlet", engine, (0, el * .075, 0), (er * .74, el * .11, er * .74), inner)
        oval("Fan spinner", engine, (0, el * .31, 0), (er * .16, el * .20, er * .16), steel)
        mount_engine(spec, engine, rear_engines, skin)
        if spec.get("prop"):
            prop = group("A_prop_" + label, engine, (0, el * .54, 0))
            blades = spec.get("propBlades", 3)
            for b in range(blades):
                a = b * math.tau / blades
                blade = oval("Propeller blade", prop, (math.sin(a) * er * 1.47, 0, math.cos(a) * er * 1.47),
                             (er * .22, er * .078, er * 1.40), inner)
                blade.rotation_euler.y = a
                cap = oval("Propeller caution tip", prop, (math.sin(a) * er * 2.56, 0, math.cos(a) * er * 2.56),
                           (er * .13, er * .067, er * .31), stripe)
                cap.rotation_euler.y = a
        else:
            for b in range(25):
                a = b * math.tau / 25
                vane = oval("Fan blade", engine, (math.sin(a) * er * .46, el * .242, math.cos(a) * er * .46),
                            (er * .065, er * .065, er * .24), steel)
                vane.rotation_euler.y = a + .33
            oval("Exhaust throat", engine, (0, -el * .53, 0), (er * .53, el * .068, er * .53),
                 burner if is_jet else inner)
    for name, x, y in [("nose", 0, length * .293), ("left", -radius * 1.28, -length * .078),
                       ("right", radius * 1.28, -length * .078)]:
        gear = group(f"P_gear_{name}", main, (x, y, -.73 * radius))
        strut = group("A_strut_" + name, gear)
        oval("Oleopneumatic cylinder", strut, (0, 0, -.47 * radius), (radius * .095, radius * .092, radius * .56), steel)
        for side in (-1, 1):
            for axle in ((-.23, .20) if spec["engines"] == 4 and name != "nose" else (0,)):
                wheel = oval("Tire", strut, (side * radius * .17, axle * radius, -.99 * radius),
                            (radius * .125, radius * .24, radius * .24), rubber)
                oval("Wheel hub", strut, (wheel.location.x * 1.6, wheel.location.y, wheel.location.z),
                     (radius * .077, radius * .12, radius * .12), steel)
    if spec.get("special") == "ramp":
        ramp = group("A_ramp", parts["aft"], (0, -.045 * length, -radius * .55))
        wing("Cargo ramp panel", [(-radius * .65, 0, .062 * length, 0),
             (radius * .65, 0, .062 * length, 0)], ramp, belly, thickness=.068)
    return main


def merge_static_meshes():
    anchors = [obj for obj in bpy.data.objects if obj.type == "EMPTY"]
    for parent in anchors:
        batches = {}
        for child in parent.children:
            if child.type != "MESH" or child.get("hull") or len(child.data.materials) != 1:
                continue
            mat = child.data.materials[0]
            batches.setdefault(mat.name, []).append(child)
        for pieces in batches.values():
            if len(pieces) < 2:
                continue
            bpy.ops.object.select_all(action="DESELECT")
            for piece in pieces:
                piece.select_set(True)
            bpy.context.view_layer.objects.active = pieces[0]
            bpy.ops.object.join()


def render_thumbnail(spec):
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    display = scene.display.shading
    display.light = "STUDIO"
    display.color_type = "MATERIAL"
    display.show_shadows = True
    display.show_cavity = True
    display.cavity_type = "BOTH"
    display.show_specular_highlight = True
    scale = max(spec["span"], spec["length"])
    camera_data = bpy.data.cameras.new("Hangar preview")
    camera = bpy.data.objects.new("Hangar preview", camera_data)
    bpy.context.collection.objects.link(camera)
    camera.location = (scale * 1.25, scale * 1.58, scale * .86)
    camera.rotation_euler = (-camera.location).to_track_quat("-Z", "Y").to_euler()
    camera_data.type = "ORTHO"
    camera_data.ortho_scale = scale * (1.27 if spec.get("tTail") else 1.10)
    scene.camera = camera
    scene.render.film_transparent = True
    scene.render.resolution_x = 432
    scene.render.resolution_y = 264
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.filepath = str(ASSETS / (spec["id"] + ".png"))
    bpy.ops.render.render(write_still=True)


selected = set(sys.argv[sys.argv.index("--") + 1:]) if "--" in sys.argv else set()
for definition in ROSTER:
    if selected and definition["id"] not in selected:
        continue
    bpy.ops.wm.read_factory_settings(use_empty=True)
    build_aircraft(definition)
    merge_static_meshes()
    bpy.ops.export_scene.gltf(filepath=str(ASSETS / (definition["id"] + ".glb")), export_format="GLB",
                              export_cameras=False, export_lights=False, export_apply=True, export_extras=True)
    render_thumbnail(definition)
