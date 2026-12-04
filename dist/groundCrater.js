import { BufferAttribute, BufferGeometry, Color, MathUtils, Mesh, MeshStandardMaterial, Raycaster, Vector4 } from 'three';
import { RAPIER } from './physics.js';

const { clamp, smoothstep } = MathUtils;

export class GroundCrater {
  constructor(world) {
    this.world = world;
    this.cut = { value: new Vector4() };
    this.direction = { value: new Vector4(1, 0, 1, 0) };
    this.surfaces = new WeakSet();
    this.probe = new Raycaster();
    this.probe.ray.direction.set(0, -1, 0);
  }

  mask(material, terrain = false) {
    if (this.surfaces.has(material)) return;
    this.surfaces.add(material);
    const compile = material.onBeforeCompile;
    const cacheKey = material.customProgramCacheKey();
    material.customProgramCacheKey = () => cacheKey + (terrain ? '-terrain-crater' : '-pavement-crater');
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer);
      shader.uniforms.craterCut = this.cut;
      shader.uniforms.craterDirection = this.direction;
      shader.vertexShader = 'varying vec3 craterWorldPoint;\n' + shader.vertexShader.replace('#include <project_vertex>', `
        #include <project_vertex>
        vec4 craterPoint = vec4(transformed, 1.);
        #ifdef USE_INSTANCING
          craterPoint = instanceMatrix * craterPoint;
        #endif
        craterWorldPoint = (modelMatrix * craterPoint).xyz;`);
      shader.fragmentShader = `uniform vec4 craterCut; uniform vec4 craterDirection; varying vec3 craterWorldPoint;\n`
        + shader.fragmentShader.replace('#include <clipping_planes_fragment>', `
          #include <clipping_planes_fragment>
          if (craterCut.z > 0. ${terrain ? '' : '&& abs(craterWorldPoint.y - craterCut.w) < 2.4'}) {
            vec2 p = (craterWorldPoint.xz - craterCut.xy) / craterCut.z;
            vec2 axis = craterDirection.xy;
            vec2 local = vec2(dot(p, axis) / craterDirection.z, dot(p, vec2(-axis.y, axis.x)));
            if (dot(local, local) < 1.) discard;
          }`);
    };
  }

  excavate(point, velocity, airframeLength, strength, paved) {
    if (this.mesh) return;
    const world = this.world;
    const radius = clamp(airframeLength * .27 + strength * 8, 10, 32);
    const depth = radius * (paved ? .25 : .33) * clamp(.84 + strength * .16, .91, 1.10);
    const stretch = 1 + Math.min(.67, Math.hypot(velocity.x, velocity.z) / Math.max(1, -velocity.y) * .62);
    const heading = Math.atan2(velocity.z, velocity.x);
    const dx = Math.cos(heading), dz = Math.sin(heading);
    const lift = paved ? Math.max(0, point.y - world.surfaceHeight(point.x, point.z)) : 0;
    const rings = [0, .16, .31, .48, .62, .73, .82, .91, 1, 1.08, 1.17];
    const sides = world.lowQuality ? 40 : 60;
    const positions = [], colors = [], indices = [];
    const soil = new Color(world.map === 'basin' ? '#a2764d' : '#71604c');
    const rock = new Color(paved ? '#555458' : '#534235');
    const char = new Color('#251e1a');
    const color = new Color();
    for (const [row, ring] of rings.entries()) {
      for (let side = 0; side < sides; side++) {
        const angle = side / sides * Math.PI * 2;
        const along = Math.cos(angle) * ring * radius * stretch, across = Math.sin(angle) * ring * radius;
        const x = point.x + dx * along - dz * across;
        const z = point.z + dz * along + dx * across;
        const roughness = Math.sin(angle * 11 + ring * 14) * .21 + Math.sin(angle * 17 - ring * 9) * .13;
        // Feather the excavation into the existing ground. A raised wall here
        // acts like a launch ramp when a still-moving section reaches the edge.
        const bowl = -depth * (1 - smoothstep(ring, .14 + roughness * .13, 1.03));
        const y = world.surfaceHeight(x, z) + lift * (1 - smoothstep(ring, .87, 1.12)) + bowl;
        positions.push(x, y + (row === rings.length - 1 ? -.065 : .09), z);
        color.copy(rock).lerp(soil, clamp(smoothstep(ring, .27, .97) + roughness, 0, 1));
        color.lerp(char, (1 - smoothstep(ring, .17, .70)) * (.88 + roughness * .25));
        color.toArray(colors, colors.length);
        if (!row) continue;
        const a = (row - 1) * sides + side, b = (row - 1) * sides + (side + 1) % sides;
        if (row > 1) indices.push(a, b, a + sides);
        indices.push(b, b + sides, a + sides);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const material = new MeshStandardMaterial({ vertexColors: true, roughness: 1 });
    world.prepareMaterial(material);
    const mesh = this.mesh = new Mesh(geometry, material);
    mesh.name = 'Impact crater';
    mesh.receiveShadow = true;
    this.radius = radius;
    this.depth = depth;
    this.center = point.clone();
    this.cut.value.set(point.x, point.z, radius, point.y);
    this.direction.value.set(dx, dz, stretch, 0);
    if (world.physics) {
      const collider = RAPIER.ColliderDesc.trimesh(geometry.attributes.position.array, new Uint32Array(indices));
      world.physics.addFixed(collider, [0, 0, 0], { type: 'crater', surface: 'Impact crater' });
    }
    world.scene.add(mesh);
  }

  contains(position, margin = 1) {
    if (!this.center) return false;
    const x = position.x - this.center.x, z = position.z - this.center.z;
    const { x: dx, y: dz, z: stretch } = this.direction.value;
    const reach = this.radius * margin;
    return ((x * dx + z * dz) / stretch) ** 2 + (z * dx - x * dz) ** 2 < reach ** 2;
  }

  placeOnSurface(position, clearance, minimum = false) {
    if (!this.mesh) return;
    const base = this.world.surfaceHeight(position.x, position.z);
    if (position.y > base + 2.4) return;
    this.probe.ray.origin.set(position.x, base + 4, position.z);
    const hit = this.probe.intersectObject(this.mesh, false)[0];
    if (hit) position.y = minimum ? Math.max(position.y, hit.point.y + clearance) : hit.point.y + clearance;
  }
}
