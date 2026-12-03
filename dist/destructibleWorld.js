import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DataTexture,
  InstancedMesh, MathUtils, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  LinearMipmapLinearFilter, PlaneGeometry, Quaternion, RepeatWrapping, RGBAFormat,
  ShaderMaterial, SRGBColorSpace, Vector3,
} from 'three';
import { GRAVITY, RAPIER, orientation, vec } from './physics.js';

const { clamp, lerp } = MathUtils;
const HALF = 9200;
const CUTS = 470;
const SEA = 0;
const UNIT_ROTATION = new Quaternion();
const smooth = (a, b, value) => {
  const u = clamp((value - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};
const hash = (x, z) => {
  const n = Math.imul(x, 374761393) + Math.imul(z, 668265263) | 0;
  return ((Math.imul(n ^ n >>> 13, 1274126177) ^ n >>> 16) >>> 0) / 4294967295;
};
function noise(x, z) {
  const i = Math.floor(x);
  const j = Math.floor(z);
  return lerp(lerp(hash(i, j), hash(i + 1, j), smooth(0, 1, x - i)),
    lerp(hash(i, j + 1), hash(i + 1, j + 1), smooth(0, 1, x - i)), smooth(0, 1, z - j));
}
const fbm = (x, z) => {
  let result = 0;
  let amplitude = .54;
  for (let i = 0; i < 6; i++) {
    result += amplitude * noise(x, z);
    x = x * 2.04 + 31;
    z = z * 2.12 - 70;
    amplitude *= .48;
  }
  return result;
};
const coastLine = (z) => 825 + Math.sin(z * .00081) * 160 + Math.cos(z * .00146) * 85;
const river = (z) => -1130 + 180 * Math.sin(z * .00116);
const valley = (z) => 276 * Math.sin(z * .0011) + 135 * Math.sin(z * .00232);

function terrainHeight(map, x, z) {
  if (map === 'coast') {
    const shore = coastLine(z) - x;
    const elevation = lerp(-33, 8 + 82 * fbm(x * .001, z * .001), smooth(-100, 290, shore));
    const runway = (1 - smooth(205, 444, Math.abs(x + 98))) * (1 - smooth(1830, 2210, Math.abs(z)));
    const facilities = (1 - smooth(280, 440, Math.abs(x + 565))) * (1 - smooth(1040, 1600, Math.abs(z)));
    return lerp(lerp(elevation, 9 + 2 * fbm(x * .013, z * .011), facilities), 6, runway);
  }
  if (map === 'city') {
    const shoreline = Math.abs(x - river(z));
    return lerp(-26, 8 + 9 * fbm(x * .003, z * .003), smooth(185, 311, shoreline));
  }
  const distance = Math.abs(x - valley(z));
  const valleyFloor = 122 + z * .013 + 54 * fbm(x * .002, z * .002);
  const ridge = 1 - Math.abs(2 * fbm(x * .00105, z * .00089) - 1);
  const steepness = smooth(255, 1790, distance);
  const peaks = (1450 * ridge ** 2.4 + 280 * noise(x * .0033, z * .0026)) * (1 + .42 * Math.sin(z * .00070 + x * .001));
  return valleyFloor + steepness * (peaks + 220 * (1 - Math.abs(2 * noise(x * .014, z * .014) - 1)));
}

function terrainTint(map, x, y, z, slope) {
  const mottled = fbm(x / 120, z / 120);
  if (map === 'alpine') {
    const rock = new Color('#55545d').lerp(new Color('#788898'), mottled);
    const alpine = new Color('#34463e').lerp(rock, smooth(360, 970, y));
    const snow = smooth(630, 1310, y) * (1 - smooth(.24, .86, slope));
    return alpine.lerp(new Color('#e7edf3'), snow);
  }
  if (y < 4) return new Color('#a69973').lerp(new Color('#46534b'), smooth(-30, 3, y));
  const colors = map === 'city' ? ['#333a41', '#596366'] : ['#384735', '#697d50'];
  return new Color(colors[0]).lerp(new Color(colors[1]), mottled);
}

function terrainMaps() {
  const size = 512;
  const color = new Uint8Array(size * size * 4);
  const relief = new Uint8Array(color.length);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const grain = hash(x + 72, y - 2);
      const stone = fbm(x * .08, y * .08);
      const swath = fbm(x * .018, y * .021);
      const value = 178 + 35 * swath + 24 * stone + 13 * grain;
      const height = 119 + 65 * stone + 31 * grain;
      const i = (x + y * size) * 4;
      color.set([value, value, value, 255], i);
      relief.set([height, height, height, 255], i);
    }
  }
  const make = (data) => {
    const texture = new DataTexture(data, size, size, RGBAFormat);
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 8;
    texture.needsUpdate = true;
    return texture;
  };
  const map = make(color);
  map.colorSpace = SRGBColorSpace;
  return { map, bumpMap: make(relief) };
}

const waterShader = {
  uniforms: { time: { value: 0 }, sun: { value: new Vector3(.6, .4, -.4).normalize() },
    tint: { value: new Color('#236082') } },
  vertexShader: `
    uniform float time;
    varying vec3 surfacePoint;
    void main(){
      vec4 p=modelMatrix*vec4(position,1.);
      p.y += sin(p.x*.055+p.z*.025+time*1.65)*.54;
      p.y += sin(p.z*.13-p.x*.021-time*2.6)*.18;
      surfacePoint=p.xyz;
      gl_Position=projectionMatrix*viewMatrix*p;
    }`,
  fragmentShader: `
    uniform float time; uniform vec3 sun; uniform vec3 tint;
    varying vec3 surfacePoint;
    void main(){
      vec3 p=surfacePoint;
      float a=p.x*.055+p.z*.025+time*1.65, b=p.z*.13-p.x*.021-time*2.6;
      vec3 n=normalize(vec3(-.11*cos(a)-.045*sin(p.x*.71+time*3.),1.,-.10*cos(b)-.033*sin(p.z*.92-time*3.8)));
      vec3 eye=normalize(cameraPosition-p);
      float fresnel=pow(1.-max(0.,dot(n,eye)),4.0);
      float highlight=pow(max(0.,dot(reflect(-sun,n),eye)),76.);
      float ripples=.025*sin(p.x*.62+p.z*.94+time*5.8)+.04*sin(b)*sin(a*.88);
      vec3 water=mix(tint*.48,vec3(.34,.55,.71),fresnel*.84)+ripples+highlight*vec3(1.5,1.0,.61);
      gl_FragColor=vec4(water,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};

export const spawnFor = (map) => ({
  coast: new Vector3(-103, 300, 1980),
  city: new Vector3(-730, 385, 1790),
  alpine: new Vector3(0, 1010, 2550),
})[map].clone();

export class Environment {
  constructor({ map, scene, physics, prepareMaterial, effects, sun }) {
    Object.assign(this, { map, scene, physics, prepareMaterial, effects, sun });
    this.time = 0;
    this.sections = [];
    this.fragments = [];
    this.waterContact = new Map();
    this.batches = new Map();
    this.materials = new Map();
    this.makeTerrain();
    if (map !== 'alpine') this.makeWater();
    if (map === 'coast') this.makeAirport();
    if (map === 'city') this.makeCity();
    if (map === 'alpine') this.makeAlpine();
    this.commitBatches();
  }

  material(color, kind = 'concrete') {
    const key = kind + color;
    if (!this.materials.has(key)) {
      const material = new MeshStandardMaterial({ color, roughness: .86 });
      if (kind === 'glass') {
        material.metalness = .56;
        material.roughness = .29;
        material.emissive = new Color(color).multiplyScalar(.037);
      }
      if (kind === 'light') {
        material.emissive = new Color(color);
        material.emissiveIntensity = 2.5;
      }
      this.prepareMaterial(material);
      this.materials.set(key, material);
    }
    return this.materials.get(key);
  }

  makeTerrain() {
    const count = CUTS + 1;
    const vertices = new Float32Array(count * count * 3);
    const colors = new Float32Array(vertices.length);
    const uv = new Float32Array(count * count * 2);
    const triangles = new Uint32Array(CUTS * CUTS * 6);
    const step = HALF * 2 / CUTS;
    for (let j = 0; j < count; j++) {
      for (let i = 0; i < count; i++) {
        const x = i * step - HALF;
        const z = j * step - HALF;
        const y = terrainHeight(this.map, x, z);
        const slope = Math.hypot(terrainHeight(this.map, x + 18, z) - y, terrainHeight(this.map, x, z + 18) - y) / 18;
        const color = terrainTint(this.map, x, y, z, slope);
        vertices.set([x, y, z], (i + j * count) * 3);
        colors.set([color.r, color.g, color.b], (i + j * count) * 3);
        uv.set([x / 178, z / 178], (i + j * count) * 2);
        if (i === CUTS || j === CUTS) continue;
        const a = i + j * count;
        triangles.set([a, a + count, a + 1, a + 1, a + count, a + count + 1], (i + j * CUTS) * 6);
      }
    }
    const terrain = new BufferGeometry();
    terrain.setAttribute('position', new BufferAttribute(vertices, 3));
    terrain.setAttribute('color', new BufferAttribute(colors, 3));
    terrain.setAttribute('uv', new BufferAttribute(uv, 2));
    terrain.setIndex(new BufferAttribute(triangles, 1));
    terrain.computeVertexNormals();
    const material = new MeshStandardMaterial({ vertexColors: true, roughness: .96, bumpScale: .72, ...terrainMaps() });
    this.prepareMaterial(material);
    const ground = new Mesh(terrain, material);
    ground.receiveShadow = ground.castShadow = true;
    this.scene.add(ground);
    this.physics.addFixed(RAPIER.ColliderDesc.trimesh(vertices, triangles), [0, 0, 0], { type: 'terrain' });
    this.surface = ground;
  }

  makeWater() {
    const geometry = new PlaneGeometry(2 * HALF, 2 * HALF, 185, 185);
    geometry.rotateX(-Math.PI * .5);
    const material = new ShaderMaterial(waterShader);
    material.uniforms = { time: { value: 0 }, sun: { value: this.sun.clone() }, tint: { value: new Color(this.map === 'city' ? '#1f4258' : '#22617b') } };
    const water = new Mesh(geometry, material);
    water.position.y = SEA;
    this.scene.add(water);
    this.water = water;
  }

  height(x, z) { return terrainHeight(this.map, x, z); }

  waterLevel(x, z) {
    return Math.sin(x * .055 + z * .025 + this.time * 1.65) * .54
      + Math.sin(z * .13 - x * .021 - this.time * 2.6) * .18;
  }

  isSubmerged(point) { return !!this.water && this.height(point.x, point.z) < -.32 && point.y < this.waterLevel(point.x, point.z); }

  buoyancy(objects, dt) {
    if (!this.water) return;
    for (const object of objects) {
      const point = vec(object.body.translation());
      if (point.y > 11 || this.height(point.x, point.z) > -.3) continue;
      const level = this.waterLevel(point.x, point.z);
      const velocity = vec(object.body.linvel());
      const reach = clamp(object.mass ** (1 / 3) * .10, .5, 4.9);
      const fraction = clamp((level - point.y + reach) / (reach * 2), 0, 1);
      if (!fraction) {
        this.waterContact.delete(object.body.handle);
        continue;
      }
      const force = velocity.clone().multiplyScalar(-object.mass * fraction * (.52 + velocity.length() * .054));
      force.y += object.mass * GRAVITY * fraction * (object.type === 'aircraft' ? 1.13 : .65);
      object.body.addForce(force, true);
      object.body.addTorque(vec(object.body.angvel()).multiplyScalar(-object.mass * .87 * fraction), true);
      const previous = this.waterContact.get(object.body.handle) ?? -10;
      if (this.time - previous > .61 && velocity.y < -1) {
        this.waterContact.set(object.body.handle, this.time);
        const splash = point.clone();
        splash.y = level;
        const strength = clamp(velocity.length() / 30, .11, 1.2);
        if (object.part) object.part.waterImpact = { impulse: -velocity.y * object.mass * Math.min(1, 24 * dt), splash };
        this.effects.impact(splash, strength, 'water');
      }
    }
  }

  batch(key, geometry, material, position, size, rotation = UNIT_ROTATION) {
    if (!this.batches.has(key)) this.batches.set(key, { geometry, material, matrices: [] });
    this.batches.get(key).matrices.push(new Matrix4().compose(new Vector3(...position), rotation, new Vector3(...size)));
  }

  box(position, size, color, kind) {
    this.unitBox ??= new BoxGeometry(1, 1, 1);
    this.batch('box' + color + kind, this.unitBox, this.material(color, kind), position, size);
  }

  commitBatches() {
    for (const { geometry, material, matrices } of this.batches.values()) {
      const mesh = new InstancedMesh(geometry, material, matrices.length);
      for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
      mesh.castShadow = mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
  }

  section(position, size, color, kind = 'concrete', load = 1) {
    const geometry = new BoxGeometry(...size);
    const mesh = new Mesh(geometry, this.material(color, kind));
    mesh.position.set(...position);
    mesh.castShadow = mesh.receiveShadow = true;
    this.scene.add(mesh);
    const section = { mesh, size, color, kind, load, broken: false, above: null };
    const shape = RAPIER.ColliderDesc.cuboid(...size.map((value) => value / 2));
    section.physics = this.physics.addFixed(shape, position, { type: 'section', section });
    this.sections.push(section);
    return section;
  }

  fracture(section, impulse, normal, incoming) {
    if (section.broken || impulse / Math.max(11000, section.size[0] * section.size[1] * 19) < section.load) return;
    this.breakSection(section, incoming, normal);
    if (section.above && !section.above.broken) {
      section.above.collapseAt = this.time + .24 + section.size[1] * .014;
    }
  }

  breakSection(section, incoming = new Vector3(), normal = new Vector3(0, 1, 0)) {
    if (section.broken) return;
    section.broken = true;
    this.physics.remove(section.physics);
    const position = section.mesh.position;
    section.mesh.visible = false;
    if (section.facade) section.facade.visible = false;
    const [width, height, depth] = section.size;
    const fragments = width > 38 ? 3 : 2;
    const size = [width / fragments, height / 2, depth / 2];
    const material = this.material(section.kind === 'glass' ? '#53606a' : section.color, 'concrete');
    const geometry = new BoxGeometry(...size.map((value) => value * .91));
    for (let i = 0; i < fragments; i++) {
      for (let j = 0; j < 2; j++) {
        for (let k = 0; k < 2; k++) {
          const offset = new Vector3((i + .5) * size[0] - width / 2, (j - .5) * size[1], (k - .5) * size[2]);
          const center = position.clone().add(offset);
          const mesh = new Mesh(geometry, material);
          mesh.position.copy(center);
          mesh.castShadow = mesh.receiveShadow = true;
          this.scene.add(mesh);
          const velocity = incoming.clone().multiplyScalar(.12).addScaledVector(normal, 1.5)
            .addScaledVector(offset.clone().normalize(), 1.5 + hash(i, k + j) * 4);
          const object = this.physics.addDynamic({
            position: center, velocity, mass: Math.max(24, size[0] * size[1] * size[2] * 15),
            shape: RAPIER.ColliderDesc.cuboid(...size.map((v) => v * .45)), metadata: { type: 'fragment' },
          });
          object.body.setAngvel({ x: (hash(i, 2 + j) - .5) * 1.2, y: (hash(j, k) - .5) * 1.4, z: (hash(k, i) - .5) }, true);
          this.fragments.push({ object, mesh, born: this.time });
        }
      }
    }
    this.effects.impact(position, Math.min(1.45, .46 + width / 60), 'dust');
    if (section.kind === 'tank') this.effects.blast(position, .89);
  }

  decorateBuilding(section, seed) {
    const { mesh, size } = section;
    const shape = new BoxGeometry(1, 1, 1);
    const material = new MeshBasicMaterial({ color: '#d6be90', transparent: true, opacity: .57 });
    const rows = Math.max(2, Math.floor(size[1] / 4));
    const columns = Math.floor(size[0] / 4.5);
    const lights = new InstancedMesh(shape, material, rows * columns * 2);
    let n = 0;
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        if (hash(seed + row, column + 3) < .35) continue;
        for (const side of [-1, 1]) {
          lights.setMatrixAt(n++, new Matrix4().compose(
            new Vector3((column + .5) * size[0] / columns - size[0] / 2,
              (row + .5) * size[1] / rows - size[1] / 2, side * (size[2] / 2 + .06)),
            UNIT_ROTATION, new Vector3(2.35, 1.09, .12)));
        }
      }
    }
    lights.count = n;
    mesh.add(lights);
    section.facade = lights;
  }

  makeCity() {
    const facades = ['#536778', '#708497', '#46556b', '#304353', '#525d70', '#637079'];
    for (let i = -10; i <= 10; i++) {
      for (let j = -13; j <= 8; j++) {
        const x = i * 171 + (hash(i, j) - .5) * 32;
        const z = j * 165 + (hash(i + 3, j) - .5) * 36;
        if (Math.abs(x - river(z)) < 343 || hash(i + 9, j + 79) < .14) continue;
        const urban = 1 - smooth(550, 2110, Math.hypot(x, z + 470));
        const width = 37 + 50 * hash(i + 3, j + 5);
        const depth = 31 + 43 * hash(i - 2, j + 13);
        const height = 19 + (23 + 175 * urban) * Math.pow(hash(i + 2, j + 8), 1.65);
        const ground = this.height(x, z) - .75;
        const color = facades[Math.floor(hash(i - 2, j + 1) * facades.length)];
        const allFloors = Math.ceil(height / 37);
        const sectionHeight = height / allFloors;
        let last;
        for (let k = 0; k < allFloors; k++) {
          const factor = 1 - Math.pow(k / allFloors, 3) * .13;
          const section = this.section([x, ground + (k + .5) * sectionHeight, z],
            [width * factor, sectionHeight - .15, depth * factor], color, 'glass', 1.32);
          if ((Math.abs(x) < 690 || Math.abs(x + 1200) < 290) && Math.abs(z) < 1250) this.decorateBuilding(section, i * 85 + j + k);
          if (last) last.above = section;
          last = section;
        }
        this.box([x, ground + height + 1.35, z], [width * .48, 2.6, depth * .5], '#4b535b', 'concrete');
      }
    }
    for (let i = -10; i <= 12; i++) {
      const x = i * 171 + 83;
      this.box([x, 12.1, -310], [13, .4, 3790], '#282e34', 'concrete');
    }
    for (const z of [580, -990]) {
      const middle = river(z);
      for (let i = -7; i <= 7; i++) {
        const x = middle + i * 58;
        this.section([x, 25, z], [57, 5, 25], '#545968', 'concrete', 1.55);
        if (i % 3 === 0) this.section([x, 5, z], [9, 36, 9], '#71767c', 'concrete', 1.4);
        this.box([x, 28.2, z], [25, .13, .45], '#e2c275', 'concrete');
      }
    }
  }

  makeAirport() {
    const x = -103;
    const runway = 3100;
    this.box([x, 6.8, 0], [77, 1.4, runway], '#323740', 'concrete');
    this.physics.addFixed(RAPIER.ColliderDesc.cuboid(38.5, .70, runway / 2), [x, 6.8, 0], { type: 'terrain' });
    for (const side of [-1, 1]) {
      this.box([x + side * 34, 7.56, 0], [.62, .035, runway - 35], '#d1dce1', 'concrete');
      for (let i = 0; i < 65; i++) {
        this.box([x + side * 40, 7.78, 1530 - i * 47.5], [.72, .40, .72], i < 4 || i > 61 ? '#ff696c' : '#e1ecff', 'light');
      }
      for (let i = 0; i < 10; i++) {
        this.box([x, 7.56, side * (437 + i * 102)], [1.9, .04, 27], '#e5e5de', 'concrete');
        this.box([x + (i - 4.5) * 5.4, 7.57, side * 1504], [2.3, .04, 31], '#e8e8dd', 'concrete');
        this.box([x, 7.57, side * (1585 + i * 26)], [4.8, .7, .74], i > 3 ? '#ffb86f' : '#b8dbfd', 'light');
      }
    }
    for (let z = -410; z < 423; z += 103) this.box([x, 7.56, z], [1.4, .03, 27], '#dadfdc', 'concrete');
    this.box([-309, 7, -200], [26, .66, 1680], '#323841', 'concrete');
    const apron = [-584, 11.4, -247];
    this.box(apron, [475, 1.2, 1030], '#646d75', 'concrete');
    this.physics.addFixed(RAPIER.ColliderDesc.cuboid(237.5, .60, 515), apron, { type: 'terrain' });
    for (let i = 0; i < 7; i++) {
      const z = -670 + i * 117;
      this.section([-650, 26, z], [112, 30, 78], i % 2 ? '#8796a2' : '#5c6c79', 'concrete', 1.2);
      this.section([-584, 19, z], [22, 16, 53], '#738699', 'glass', .9);
      this.box([-388, 12.05, z], [65, .035, 1.1], '#e3b960', 'concrete');
      this.box([-435, 12.05, z], [1.1, .035, 27], '#e3b960', 'concrete');
      this.box([-582, 41.7, z], [24, 1.4, 44], '#7d8891', 'concrete');
      this.box([-650, 41.5, z], [92, 1.6, 58], '#9ea7a8', 'concrete');
    }
    const towerBase = this.section([-273, 28, -286], [18, 44, 18], '#929696', 'concrete', 1.25);
    const towerHead = this.section([-273, 54.5, -286], [32, 9, 31], '#4d697d', 'glass', 1.05);
    towerBase.above = towerHead;
    towerHead.above = this.section([-273, 61, -286], [36, 3, 35], '#9da2a9', 'concrete', 1.2);
    for (let i = 0; i < 5; i++) {
      const p = [-624 + i * 48, 30, 597];
      const tank = this.section(p, [29, 18, 29], '#76808a', 'tank', .61);
      tank.mesh.geometry.dispose();
      tank.mesh.geometry = new CylinderGeometry(14.5, 14.5, 18, 48);
    }
    for (let i = 0; i < 24; i++) {
      const z = 1430 - i * 124;
      const light = i % 4 ? '#b6d5ff' : '#e6db9e';
      this.box([-225, 8, z], [36, .40, 71], '#4b5154', 'concrete');
      this.box([-225, 8.24, z], [1.0, .075, 58], '#a28e4a', 'concrete');
      this.box([-243, 8.36, z - 24], [.52, .53, .52], light, 'light');
      this.box([-207, 8.36, z + 24], [.52, .53, .52], light, 'light');
    }
    for (const z of [917, 505, -72, -460, -815, -1290]) {
      this.box([-217, 7.56, z], [185, .33, 24], '#444c50', 'concrete');
      this.box([-216, 7.76, z], [180, .04, .77], '#bb9a52', 'concrete');
    }
    const trees = new CylinderGeometry(1.2, 3.8, 1, 12);
    const shrub = this.material('#213b32');
    for (let i = 0; i < 890; i++) {
      const x = -3100 + 4100 * hash(i + 1, 39);
      const z = (hash(i, 104) - .5) * 7700;
      const y = this.height(x, z);
      if (y < 14 || x > coastLine(z) - 90 || (Math.abs(x + 340) < 600 && Math.abs(z) < 1880)) continue;
      const wide = .62 + hash(i, 47) * 1.22;
      const high = 4 + hash(i, 83) * 9.5;
      this.batch('shore trees', trees, shrub, [x, y + high * .37, z], [wide, high, wide]);
    }
  }

  makeAlpine() {
    const tree = new CylinderGeometry(.12, .5, 1, 9);
    const green = this.material('#34473f');
    const diamond = new CylinderGeometry(.12, .5, 1, 6);
    const stone = this.material('#737982');
    for (let i = 0; i < 1120; i++) {
      const z = (hash(i, 88) - .5) * 7500;
      const x = (hash(i, 21) - .5) * 6900;
      const y = this.height(x, z);
      if (y < 580 && y > 130 && Math.abs(x - valley(z)) > 240) {
        const tall = 9 + hash(i, 2) * 18;
        this.batch('fir', tree, green, [x, y + tall * .34, z], [tall * .47, tall, tall * .47]);
      } else if (y > 740 && hash(i, 19) > .48) {
        const size = 4 + hash(i, 91) * 25;
        this.batch('rock', diamond, stone, [x, y, z], [size * 1.2, size * 1.3, size]);
      }
    }
    for (let i = 0; i < 7; i++) {
      const z = -502 + i * 48, x = valley(z) - 151;
      this.section([x, this.height(x, z) + 5.5, z], [15, 11, 21], '#6d5850', 'concrete', .6);
    }
  }

  update(dt) {
    this.time += dt;
    if (this.water) this.water.material.uniforms.time.value = this.time;
    for (const section of this.sections) {
      if (!section.broken && section.collapseAt && this.time >= section.collapseAt) {
        this.breakSection(section);
        if (section.above && !section.above.broken) section.above.collapseAt = this.time + .39;
      }
    }
    for (const { mesh, object } of this.fragments) {
      if (object.body.isSleeping()) continue;
      mesh.position.copy(vec(object.body.translation()));
      mesh.quaternion.copy(orientation(object.body));
    }
  }
}
