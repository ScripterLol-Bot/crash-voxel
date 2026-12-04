import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DataTexture, IcosahedronGeometry,
  MathUtils, Mesh, MeshStandardMaterial,
  LinearMipmapLinearFilter, PlaneGeometry, Quaternion, RepeatWrapping, RGBAFormat,
  ShaderMaterial, SRGBColorSpace, Vector3,
} from 'three';
import { GRAVITY, RAPIER, orientation, vec } from './physics.js';
import { FIELD_LEVEL, buildHarborAirport, ribbon } from './airfield.js';
import { SceneryDamage } from './sceneryDamage.js';
import { buildHarborScenery } from './harborScenery.js';
import { GroundCrater } from './groundCrater.js';

import { basinHeight, buildCinderBasin } from './cinderBasin.js';
import { SceneryTiles, buildJayaHeights, cityCanal, populateScenery } from './sceneryDetails.js';
import { SkidMarks } from './groundImpact.js';

const { clamp, lerp } = MathUtils;
const HALF = 9200;
const CUTS = 470;
const SEA = 0;
const flotation = { body: 1.55, wing: 1.15, engine: .55, gear: .43 };
const waterResistance = { body: 1, wing: 1.25, engine: .76, gear: .69 };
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
  if (map === 'jaya') {
    const outer = smooth(2170, 4930, Math.hypot(x * .91, z + 280));
    const city = 18.5 + 77 * outer * fbm(x * .00069, z * .00083);
    return city - 3.4 * (1 - smooth(34, 79, Math.abs(x - cityCanal(z))));
  }
  if (map === 'basin') return basinHeight(x, z, fbm);
  if (map === 'coast') {
    const shore = coastLine(z) - x;
    const depth = lerp(-130, -10, smooth(-465, -24, shore));
    const inland = 5 + 106 * fbm(x * .0008, z * .0008);
    const elevation = lerp(depth, inland, smooth(-29, 245, shore));
    const graded = (1 - smooth(487, 672, Math.abs(x + 400))) * (1 - smooth(2090, 2370, Math.abs(z)));
    return lerp(elevation, FIELD_LEVEL, graded);
  }
  if (map === 'city') {
    const shoreline = Math.abs(x - river(z));
    const streets = lerp(12.25, 8 + 16 * fbm(x * .002, z * .002), smooth(2200, 4100, Math.hypot(x, z)));
    return lerp(-68, streets, smooth(194, 287, shoreline));
  }
  const distance = Math.abs(x - valley(z));
  const valleyFloor = 122 + z * .013 + 54 * fbm(x * .002, z * .002);
  const saddle = .60 + .40 * noise(x * .00068 + 17, z * .00123 + 27);
  const ridge = 1 - Math.abs(2 * fbm(x * .00132 + 2, z * .00106 - 4) - 1);
  const arête = Math.sin(z * .0026 + x * .0012) * .5 + .5;
  const sheer = smooth(145, 1250, distance);
  const peaks = 2180 * ridge ** 3.7 * saddle + 330 * arête * noise(x * .0031, z * .0021);
  const ravines = 97 * (1 - Math.abs(2 * noise(x * .007, z * .005) - 1));
  return valleyFloor + sheer * (peaks + ravines) - 23 * (1 - smooth(10, 106, distance));
}

function terrainTint(map, x, y, z, slope) {
  const mottled = fbm(x / 120, z / 120);
  if (map === 'jaya') {
    const outer = smooth(1400, 3480, Math.hypot(x, z));
    const grass = new Color('#587158').lerp(new Color('#395849'), mottled * .66);
    const ground = new Color('#777768').lerp(new Color('#8b8063'), mottled);
    return ground.lerp(grass, .27 + outer * .73);
  }
  if (map === 'basin') {
    const band = Math.sin(y * .135 + mottled * 2.4) * .5 + .5;
    return new Color('#d7b583').lerp(new Color('#8c5037'), smooth(54, 174, y) * (.6 + band * .36))
      .lerp(new Color('#6d4b3b'), smooth(.35, 1.08, slope) * .37);
  }
  if (map === 'alpine') {
    const stratum = .5 + .5 * Math.sin(y * .026 + x * .006 + z * .002 + mottled * 4);
    const rock = new Color('#504e4b').lerp(new Color('#8b8b88'), mottled * .53 + stratum * .27);
    const alpine = new Color('#394e35').lerp(rock, smooth(430, 980, y));
    const snow = smooth(720 + mottled * 220, 1410, y) * (1 - smooth(.35, 1.31, slope));
    const gravel = smooth(.41, .68, mottled) * (1 - smooth(218, 390, y));
    return alpine.lerp(new Color('#858373'), gravel * .36).lerp(new Color('#e8edf5'), snow);
  }
  if (y < 4) return new Color('#a69973').lerp(new Color('#46534b'), smooth(-30, 3, y));
  const colors = map === 'city' ? ['#333a41', '#596366'] : ['#384735', '#697d50'];
  const tint = new Color(colors[0]).lerp(new Color(colors[1]), mottled);
  const patchwork = fbm(x * .00145, z * .00197);
  if (map === 'coast') tint.lerp(new Color('#88815d'), smooth(.40, .66, patchwork) * .65);
  if (map === 'city') tint.lerp(new Color('#536044'), smooth(1300, 2600, Math.hypot(x, z)) * (.64 + mottled * .35));
  return tint;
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
    tint: { value: new Color('#236082') }, haze: { value: new Color('#b7c8cf') } },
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
    uniform float time; uniform vec3 sun; uniform vec3 tint; uniform vec3 haze;
    uniform vec4 craterCut; uniform vec4 craterDirection;
    varying vec3 surfacePoint;
    float waveHash(vec2 p){return fract(sin(dot(p,vec2(41.5,207.3)))*32421.751);}
    float noise(vec2 p){
      vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
      return mix(mix(waveHash(i),waveHash(i+vec2(1.,0.)),f.x),mix(waveHash(i+vec2(0.,1.)),waveHash(i+1.),f.x),f.y);
    }
    void main(){
      vec3 p=surfacePoint;
      if (craterCut.z > 0. && craterCut.w > 2.) {
        vec2 d = (p.xz - craterCut.xy) / craterCut.z;
        vec2 axis = craterDirection.xy;
        vec2 local = vec2(dot(d, axis) / craterDirection.z, dot(d, vec2(-axis.y, axis.x)));
        if (dot(local, local) < 1.) discard;
      }
      #ifdef LOW_QUALITY
      vec3 eye=normalize(cameraPosition-p);
      float fresnel=1.-max(0.,eye.y);
      float ripple=cos(p.x*.16+p.z*.12+time*1.8)*sin(p.z*.28-time*1.4);
      vec3 water=mix(tint*.8,vec3(.17,.32,.44),fresnel*fresnel*.66)+ripple*.018;
      #else
      float bands=noise(p.xz*.018+vec2(time*.06,0.));
      float a=p.x*.073+p.z*.047+time*1.6+bands*4.2;
      float b=p.z*.156-p.x*.069-time*2.1+bands*3.;
      float c=p.x*.72+p.z*.37+time*3.2+noise(p.zx*.090)*3.;
      float d=p.x*.35-p.z*.84-time*2.8;
      vec3 n=normalize(vec3(-.051*cos(a)-.029*cos(c)-.013*cos(d),1.,-.038*cos(b)-.018*cos(c)+.043*cos(d)));
      vec3 eye=normalize(cameraPosition-p);
      float fresnel=pow(1.-max(0.,dot(n,eye)),4.0);
      float highlight=pow(max(0.,dot(reflect(-sun,n),eye)),84.);
      float wrinkles=.014*(bands-.5)+.012*sin(b)*sin(a*.88)+.011*(noise(p.xz*.16)-.5);
      vec3 water=mix(tint*.80,vec3(.17,.32,.44),fresnel*.66)+wrinkles+highlight*vec3(1.34,.88,.53);
      #endif
      float distance=length(cameraPosition-p)*.000155;
      water=mix(water,haze,1.-exp(-distance*distance));
      gl_FragColor=vec4(water,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};

export const spawnFor = (map) => ({
  coast: new Vector3(-103, 228, 1830),
  city: new Vector3(-810, 365, 1800),
  alpine: new Vector3(70, 1045, 2540),
  basin: new Vector3(-330, 305, 1710),
  jaya: new Vector3(38, 345, 1790),
})[map].clone();

export class Environment {
  constructor({ map, scene, physics, prepareMaterial, effects, sun, kit, lowQuality = false }) {
    Object.assign(this, { map, scene, physics, prepareMaterial, effects, sun, lowQuality, kit });
    this.time = 0;
    this.sections = [];
    this.fragments = [];
    this.waterContact = new Map();
    this.tiles = new SceneryTiles(scene, lowQuality);
    this.materials = new Map();
    this.crater = new GroundCrater(this);
    this.skidMarks = new SkidMarks(this);
    this.damage = new SceneryDamage(this);
    this.makeTerrain();
    if (map === 'city' || map === 'coast') this.makeWater();
    if (map === 'coast') this.makeAirport();
    if (map === 'city') this.makeCity();
    if (map === 'alpine') this.makeAlpine();
    if (map === 'basin') buildCinderBasin(this, hash);
    if (map === 'jaya') buildJayaHeights(this, hash);
    else populateScenery(this, hash, coastLine, river, valley);
    this.damage.towers?.commit();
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
      this.crater.mask(material);
      this.materials.set(key, material);
    }
    return this.materials.get(key);
  }

  makeTerrain() {
    const count = CUTS + 1;
    const detail = this.lowQuality ? 2 : 1;
    const renderTriangles = detail === 2 ? new Uint32Array((CUTS / 2) ** 2 * 6) : null;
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
        const a = i + j * count;
        vertices.set([x, y, z], a * 3);
        if (i % detail === 0 && j % detail === 0) {
          const slope = Math.hypot(terrainHeight(this.map, x + 18, z) - y, terrainHeight(this.map, x, z + 18) - y) / 18;
          const color = terrainTint(this.map, x, y, z, slope);
          color.toArray(colors, a * 3);
          uv.set([x / 178, z / 178], a * 2);
          if (renderTriangles && i < CUTS && j < CUTS) {
            const nextRow = a + count * 2;
            renderTriangles.set([a, nextRow, a + 2, a + 2, nextRow, nextRow + 2], (i / 2 + j * CUTS / 4) * 6);
          }
        }
        if (i === CUTS || j === CUTS) continue;
        triangles.set([a, a + count, a + 1, a + 1, a + count, a + count + 1], (i + j * CUTS) * 6);
      }
    }
    const terrain = new BufferGeometry();
    terrain.setAttribute('position', new BufferAttribute(vertices, 3));
    terrain.setAttribute('color', new BufferAttribute(colors, 3));
    terrain.setAttribute('uv', new BufferAttribute(uv, 2));
    terrain.setIndex(new BufferAttribute(renderTriangles ?? triangles, 1));
    terrain.computeVertexNormals();
    const material = new MeshStandardMaterial({ vertexColors: true, roughness: .96,
      ...(this.lowQuality ? {} : terrainMaps()) });
    this.prepareMaterial(material);
    const csm = material.onBeforeCompile;
    if (!this.lowQuality) material.onBeforeCompile = function (shader, renderer) {
      csm.call(this, shader, renderer);
      shader.vertexShader = 'varying vec3 terrainPos;\n' + shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n terrainPos = position;');
      shader.fragmentShader = 'varying vec3 terrainPos;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec3 slopes=pow(abs(normalize(cross(dFdx(terrainPos),dFdy(terrainPos)))),vec3(5.));
          slopes /= max(.001, slopes.x+slopes.y+slopes.z);
          vec3 t=terrainPos/152.;
          vec4 surfaceTexel = texture2D(map,t.zy)*slopes.x + texture2D(map,t.xz)*slopes.y + texture2D(map,t.xy)*slopes.z;
          diffuseColor *= surfaceTexel;
        #endif
      `);
    };
    if (!this.lowQuality) material.customProgramCacheKey = () => 'terrain-triplanar';
    this.crater.mask(material, true);
    material.bumpScale = this.map === 'alpine' ? .12 : .32;
    const ground = new Mesh(terrain, material);
    ground.receiveShadow = ground.castShadow = true;
    this.scene.add(ground);
    this.physics.addFixed(RAPIER.ColliderDesc.trimesh(vertices, triangles), [0, 0, 0], { type: 'terrain' });
    this.surface = ground;
    this.terrainGrid = { vertices, count, step };
  }

  makeWater() {
    const segments = this.lowQuality ? 36 : 185;
    const geometry = new PlaneGeometry(2 * HALF, 2 * HALF, segments, segments);
    geometry.rotateX(-Math.PI * .5);
    const material = new ShaderMaterial(waterShader);
    if (this.lowQuality) material.defines = { LOW_QUALITY: 1 };
    material.uniforms = { time: { value: 0 }, sun: { value: this.sun.clone() },
      craterCut: this.crater.cut, craterDirection: this.crater.direction,
      tint: { value: new Color(this.map === 'city' ? '#2f5466' : '#2f7186') },
      haze: { value: this.scene.fog?.color.clone() ?? new Color('#b7c8cf') } };
    const water = new Mesh(geometry, material);
    water.position.y = SEA;
    this.scene.add(water);
    this.water = water;
  }

  height(x, z) {
    return this.sampleTerrain(x, z, 1);
  }

  surfaceHeight(x, z) {
    return this.sampleTerrain(x, z, this.lowQuality ? 2 : 1);
  }

  foundation(x, z, width, depth, material) {
    const ground = [this.surfaceHeight(x, z), this.height(x, z)];
    for (const dx of [-width / 2, width / 2]) {
      for (const dz of [-depth / 2, depth / 2]) ground.push(this.surfaceHeight(x + dx, z + dz), this.height(x + dx, z + dz));
    }
    const bottom = Math.min(...ground) - .32;
    const floor = Math.max(...ground) + .10;
    if (floor - bottom <= .6) return floor - .16;
    this.box([x, (bottom + floor) / 2, z], [width, floor - bottom, depth], material, 'concrete');
    return floor;
  }

  sampleTerrain(x, z, detail) {
    const { vertices, count, step } = this.terrainGrid;
    const gridX = clamp((x + HALF) / (step * detail), 0, CUTS / detail - .00001);
    const gridZ = clamp((z + HALF) / (step * detail), 0, CUTS / detail - .00001);
    const i = Math.floor(gridX), j = Math.floor(gridZ);
    const u = gridX - i, v = gridZ - j;
    const a = (i + j * count) * detail * 3 + 1;
    const aa = vertices[a], ab = vertices[a + detail * 3], ba = vertices[a + count * detail * 3], bb = vertices[a + (count + 1) * detail * 3];
    return u + v <= 1 ? aa + (ab - aa) * u + (ba - aa) * v : bb + (ba - bb) * (1 - u) + (ab - bb) * (1 - v);
  }

  waterLevel(x, z) {
    return Math.sin(x * .055 + z * .025 + this.time * 1.65) * .54
      + Math.sin(z * .13 - x * .021 - this.time * 2.6) * .18;
  }

  isSubmerged(point) { return !!this.water && this.height(point.x, point.z) < -.32 && point.y < this.waterLevel(point.x, point.z); }

  buoyancy(object) {
    if (!this.water) return;
    const body = object.body;
    const center = vec(body.worldCom());
    if (center.y > 17 || this.height(center.x, center.z) > -.55) {
      this.waterContact.delete(body.handle);
      return;
    }
    const velocity = vec(body.linvel());
    const q = orientation(body);
    const part = object.part;
    const reach = part ? clamp(part.size.y * .42, .22, 3.5) : clamp(Math.cbrt(object.mass) * .08, .20, 3.8);
    const axial = part ? Math.min(part.size.z * .37, 7.6) : 0;
    const waterline = this.waterLevel(center.x, center.z);
    const rotation = vec(body.angvel());
    const stations = part ? [-axial, 0, axial] : [0];
    const float = flotation[part?.role] ?? .91;
    const resistance = waterResistance[part?.role] ?? 1;
    let wet = 0, leading = null, entryVelocity, fastest = 0;
    for (const station of stations) {
      const arm = new Vector3(0, 0, station).applyQuaternion(q);
      const point = center.clone().add(arm);
      const level = this.waterLevel(point.x, point.z);
      const immersion = clamp((level - point.y + reach) / (reach * 2), 0, 1);
      wet = Math.max(wet, immersion);
      if (!immersion) continue;
      const localVelocity = velocity.clone().add(new Vector3().crossVectors(rotation, arm));
      const entrySpeed = Math.max(0, -localVelocity.y);
      const mass = object.mass / stations.length;
      const normal = mass * immersion * (GRAVITY * float
        - localVelocity.y * (.36 + Math.min(5.3, entrySpeed * .16 + immersion * 1.5)));
      const planing = part?.role === 'body'
        ? Math.min(GRAVITY * .56, Math.hypot(localVelocity.x, localVelocity.z) ** 2 * .0024) * (1 - immersion) : 0;
      const drag = (.23 + Math.min(2.6, Math.hypot(localVelocity.x, localVelocity.z) * .043)) * immersion * resistance;
      body.addForceAtPoint(new Vector3(-localVelocity.x * mass * drag, normal + mass * planing * immersion,
        -localVelocity.z * mass * drag), point, true);
      if (entrySpeed >= fastest) {
        fastest = entrySpeed;
        leading = point;
        entryVelocity = localVelocity;
      }
    }
    const previous = this.waterContact.get(body.handle) ?? { wet: 0, splashAt: -10 };
    if (!wet) {
      this.waterContact.delete(body.handle);
      return;
    }
    if (leading && wet > .08 && previous.wet <= .08 && this.time - previous.splashAt > .23) {
      const surface = leading.clone();
      surface.y = waterline;
      const spray = clamp(.12 + fastest * .031 + velocity.length() * .005, .15, 2.1);
      this.effects.waterEntry(surface, entryVelocity, spray);
      previous.splashAt = this.time;
      if (part && fastest > 6.4) {
        const entry = (fastest - 5.6) * object.mass * .61;
        part.waterImpact = { impulse: entry, splash: surface, velocity: entryVelocity };
      }
    } else if (part?.role === 'body' && wet < .86 && velocity.length() > 6 && this.time - previous.splashAt > .16) {
      const wake = center.clone();
      wake.y = waterline;
      this.effects.waterWake(wake, velocity, Math.min(1, velocity.length() / 31));
      previous.splashAt = this.time;
    }
    previous.wet = wet;
    this.waterContact.set(body.handle, previous);
  }

  batch(key, geometry, material, position, size, rotation = UNIT_ROTATION) {
    this.tiles.add(key, geometry, material, position, size, rotation);
  }

  box(position, size, color, kind) {
    this.unitBox ??= new BoxGeometry(1, 1, 1);
    this.batch('box' + color + kind, this.unitBox, this.material(color, kind), position, size);
  }

  commitBatches() {
    this.tiles.commit();
  }

  section(position, size, color, kind = 'concrete', load = 1) {
    const geometry = new BoxGeometry(...size);
    const mesh = new Mesh(geometry, this.material(color, kind));
    mesh.position.set(...position);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = mesh.receiveShadow = true;
    this.scene.add(mesh);
    const section = { mesh, size, color, kind, load };
    const shape = RAPIER.ColliderDesc.cuboid(...size.map((value) => value / 2));
    section.physics = this.physics.addFixed(shape, position, { type: 'section', section });
    this.sections.push(section);
    return section;
  }

  makeCity() {
    const facades = ['#435d70', '#717d82', '#335065', '#34404c', '#655950', '#527280', '#9b8c74', '#778891'];
    const shrubs = new CylinderGeometry(1.6, 3.8, 6, 12);
    const foliage = this.material('#586347');
    for (let i = -12; i <= 12; i++) {
      for (let j = -16; j <= 11; j++) {
        const x = i * 142;
        const z = j * 144;
        const bank = Math.abs(x - river(z));
        if (bank < 322) continue;
        const hunt = Math.hypot(x - 210, (z + 460) * .86);
        const core = 1 - smooth(340, 2050, hunt);
        const ground = 12.35;
        const plaza = hash(i + 19, j + 22) < .112;
        this.box([x, ground, z], [117, .26, 116], plaza ? '#596b48' : '#7b7f77', 'concrete');
        if (plaza) {
          this.box([x, 12.7, z], [102, .20, 5.5], '#a6a394', 'concrete');
          for (const side of [-1, 1]) this.box([x, 12.7, z + side * 25.375], [5.5, .20, 45.25], '#a6a394', 'concrete');
          for (let k = 0; k < 12; k++) {
            this.batch('city gardens', shrubs, foliage, [x + (hash(i, k + j) - .5) * 94, 15.4,
              z + (hash(j, k + i) - .5) * 92], [1.5, 1.22, 1.5]);
          }
        } else {
          const width = 33 + 42 * hash(i + 3, j + 5);
          const depth = 31 + 36 * hash(i - 2, j + 13);
          const tall = (18 + 151 * core) * Math.pow(hash(i + 2, j + 8), 1.33);
          const landmark = (i === 1 && j === -5) || (i === 3 && j === -1) || (i === -3 && j === -6);
          const height = 22 + tall + (landmark ? 114 : 0);
          const cx = x + (hash(i, j) - .5) * 28;
          const cz = z + (hash(i + 3, j) - .5) * 29;
          const color = facades[Math.floor(hash(i - 2, j + 1) * facades.length)];
          const levels = Math.ceil(height / 32);
          const floor = height / levels;
          let previous;
          for (let k = 0; k < levels; k++) {
            const taper = 1 - Math.pow(k / levels, 2.3) * (landmark ? .27 : .12);
            const section = this.section([cx, ground + (k + .5) * floor, cz],
              [width * taper, floor - .055, depth * taper], color, 'glass', 1.20);
            section.breachable = true;
            this.damage.facade(section, Math.abs(i * 43 + j * 19 + k));
            if (previous) previous.above = section;
            previous = section;
          }
          const roof = this.section([cx, ground + height + 1.45, cz], [width * .51, 2.9, depth * .53],
            '#535956', 'concrete', .83);
          previous.above = roof;
          if (landmark) {
            this.box([cx, ground + height + 10.1, cz], [width * .15, 18.5, depth * .13], '#789198', 'glass');
            this.box([cx, ground + height + 25.5, cz], [.78, 17, .78], '#495260', 'concrete');
            this.box([cx, ground + height + 34.3, cz], [.89, .90, .89], '#ff6c52', 'light');
          }
          if (core > .30 && hash(i + 3, j + 35) > .42
              && (Math.abs(cx - x + 34) > width * .5 + 16 || Math.abs(cz - z - 36) > depth * .5 + 13)) {
            this.section([x - 34, 21, z + 36], [28, 17.2, 23], '#a69886', 'concrete', .82);
          }
        }

        const roadX = x + 71, roadZ = z + 72;
        this.box([roadX, 12.46, z], [21, .22, 144], '#383f44', 'concrete');
        this.box([x, 12.46, roadZ], [121, .22, 21], '#383f44', 'concrete');
        for (const n of [-47, -24, 0, 24, 47]) {
          this.box([roadX, 12.58, z + n], [.27, .03, 11], '#bfaa72', 'concrete');
          this.box([x + n, 12.58, roadZ], [11, .03, .27], '#bfaa72', 'concrete');
        }
        if (core > .32 && j % 2 === 0) {
          this.box([roadX - 12, 17, roadZ - 14], [.40, 8.5, .40], '#68747b', 'concrete');
          this.box([roadX - 9, 20.98, roadZ - 14], [5.6, .37, .47], '#f2cc92', 'light');
        }
      }
    }
    for (const z0 of [605, -1150]) {
      const middle = river(z0);
      for (let i = -7; i <= 7; i++) {
        const x = middle + i * 59;
        this.section([x, 26, z0], [58.6, 4.8, 25], '#57606a', 'concrete', 1.25);
        this.box([x, 28.54, z0], [58, .14, .36], '#d8bf80', 'concrete');
        for (const side of [-1, 1]) this.box([x, 29, z0 + side * 12.2], [59, 1, .42], '#9e9d92', 'concrete');
        if (i % 3 === 0) this.section([x, 3.2, z0], [8.3, 42, 7.7], '#6d7f85', 'concrete', 1.08);
      }
      for (const side of [-1, 1]) {
        const x = middle + side * 143;
        const column = this.section([x, 37, z0], [9.5, 69, 33], '#9eacae', 'concrete', 1.10);
        column.above = this.section([x, 73.5, z0], [13, 3.6, 38], '#d3d6c9', 'concrete', .86);
        for (const rail of [-12.8, 12.8]) {
          for (let i = 1; i <= 4; i++) {
            const low = x - side * 32 * i;
            const midpoint = (low + x) / 2;
            const rise = 41 - i * 5;
            const length = Math.hypot(low - x, rise);
            const angle = -Math.atan2(x - low, rise);
            this.batch('stays', this.sceneryBox ??= new BoxGeometry(1, 1, 1), this.material('#b8c4c4'),
              [midpoint, 29 + rise / 2, z0 + rail], [.37, length, .35],
              new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), angle));
          }
        }
      }
    }
    for (let z = -2350; z <= 1720; z += 53) {
      for (const side of [-1, 1]) {
        const x = river(z) + side * 303;
        this.box([x, 11.99, z], [15, 1.6, 54], '#8f958c', 'concrete');
        if (z % 5 < 2) this.box([x, 16.1, z], [.22, 7, .22], '#485b67', 'concrete');
      }
    }
  }

  makeAirport() {
    buildHarborAirport(this, hash);
    buildHarborScenery(this, coastLine);
    const tree = new CylinderGeometry(1.1, 3.7, 1, 12);
    const scrub = this.material('#455b3e');
    for (let i = 0; i < 2100; i += this.lowQuality ? 2 : 1) {
      const x = -3600 + hash(i + 1, 39) * 4400;
      const z = (hash(i, 104) - .5) * 7800;
      const y = this.height(x, z);
      if (y < 14 || x > coastLine(z) - 78 || (x > -900 && x < 140 && Math.abs(z) < 2210)) continue;
      const wide = .6 + hash(i, 47) * 1.2;
      const high = 5 + hash(i, 83) * 13;
      this.batch('shore woods', tree, scrub, [x, y + high * .39, z], [wide, high, wide]);
    }
  }

  makeAlpine() {
    const pole = new CylinderGeometry(.21, .33, 1, 9);
    const crown = new CylinderGeometry(.025, .5, 1, 14);
    const stone = new IcosahedronGeometry(1, 1);
    const foliage = ['#213f36', '#2a483b', '#385240'].map((color) => this.material(color));
    const rock = ['#777872', '#686f71', '#8d8e82'].map((color) => this.material(color));
    const trunk = this.material('#515045');
    for (let i = 0; i < 5200; i += this.lowQuality ? 3 : 1) {
      const z = (hash(i, 88) - .5) * 9700;
      const slopeDistance = 150 + hash(i, 21) ** 1.52 * 3170;
      const x = valley(z) + (i % 2 ? -1 : 1) * slopeDistance;
      const y = this.height(x, z);
      if (y < 740 && hash(i, 67) > .21 + .38 * fbm(x / 480, z / 420)) {
        const tall = 7 + hash(i, 2) * 19;
        const color = i % foliage.length;
        this.batch('spruce-trunk', pole, trunk, [x, y + tall * .39, z], [tall * .08, tall * .8, tall * .08]);
        for (let k = 0; k < 3; k++) {
          const width = tall * (.55 - k * .12);
          this.batch('spruce-' + color, crown, foliage[color], [x, y + tall * (.34 + k * .21), z], [width, tall * .54, width]);
        }
      } else if (y > 515 && hash(i, 19) > .51) {
        const size = 4 + hash(i, 91) * 22;
        const color = i % rock.length;
        this.batch('moraine-' + color, stone, rock[color], [x, y - size * .43, z], [size * 1.46, size * .82, size]);
      }
    }
    const riverPoints = [];
    const road = [];
    for (let z = -4450; z < 4450; z += 23) {
      const x = valley(z);
      riverPoints.push(new Vector3(x, this.height(x, z) + 1.35, z));
      const roadX = x - 108 - 15 * Math.sin(z * .0015);
      road.push(new Vector3(roadX, this.height(roadX, z) + 1.56, z));
    }
    ribbon(this, riverPoints, 63, this.material('#3e7781', 'glass'), { surfaceLift: 1.41 });
    ribbon(this, road, 8, this.material('#7d7867'), { surfaceLift: 1.32 });
    for (let i = 0; i < 17; i++) {
      const z = -685 + i * 38;
      const x = valley(z) - 154 - hash(i, 10) * 42;
      const base = this.section([x, this.height(x, z) + 4.2, z], [14, 8.4, 20], i % 2 ? '#a3987c' : '#665347', 'concrete', .56);
      this.box([x, base.mesh.position.y + 5.3, z], [15, 2.25, 21], '#495252', 'concrete');
      this.box([x + 7.14, base.mesh.position.y + .45, z], [.18, 1.9, 5.2], '#eadabb', 'light');
    }
  }

  update(dt) {
    this.time += dt;
    if (this.water) this.water.material.uniforms.time.value = this.time;
    this.damage.update(this.time);
  }

  sync(cameraPosition, elapsed) {
    this.tiles.update(cameraPosition);
    if (elapsed) this.damage.stageFractures();
    this.damage.shards.sync(this.time, cameraPosition);
    let retained = 0;
    for (const fragment of this.fragments) {
      const { mesh, object, born } = fragment;
      const age = this.time - born;
      const position = object.body.translation();
      mesh.position.set(position.x, position.y, position.z);
      if (age > 28 || (age > 4 && mesh.position.distanceToSquared(cameraPosition) > 550 ** 2)) {
        this.waterContact.delete(object.body.handle);
        this.physics.remove(object);
        this.scene.remove(mesh);
        mesh.geometry.dispose();
        continue;
      }
      this.fragments[retained++] = fragment;
      const q = object.body.rotation();
      mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
    this.fragments.length = retained;
  }
}
