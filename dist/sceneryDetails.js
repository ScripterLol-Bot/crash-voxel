import { BoxGeometry, Color, CylinderGeometry, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cityCanal } from './terrainData.js';
import { buildTwinTowers } from './jayaLandmark.js';
import { ribbon } from './airfield.js';

const CELL = 820;
const UP = new Vector3(0, 1, 0);
const UNIT = new Quaternion();
const ONE = new Vector3(1, 1, 1);

export async function loadSceneryKit(prepareMaterial) {
  const { scene } = await new GLTFLoader().loadAsync(new URL('./assets/scenery-kit.glb', import.meta.url).href);
  scene.updateMatrixWorld(true);
  const assets = new Map();
  for (const root of scene.children) {
    if (!root.name.startsWith('Asset_')) continue;
    const inverse = root.matrixWorld.clone().invert();
    const groups = new Map();
    root.traverse((node) => {
      if (!node.isMesh || Array.isArray(node.material)) return;
      const geometry = node.geometry.clone().applyMatrix4(inverse.clone().multiply(node.matrixWorld));
      if (!groups.has(node.material)) groups.set(node.material, []);
      groups.get(node.material).push(geometry);
    });
    const parts = [];
    for (const [material, geometries] of groups) {
      prepareMaterial(material);
      const group = geometries.length > 1 ? mergeGeometries(geometries) : geometries[0];
      if (group) parts.push({ geometry: group, material });
      else for (const geometry of geometries) parts.push({ geometry, material });
      if (group && geometries.length > 1) for (const geometry of geometries) geometry.dispose();
    }
    assets.set(root.name.slice(6), parts);
  }
  for (const name of ['Palm', 'Pavilion', 'Utility', 'Lookout', 'Streetfront']) {
    if (!assets.get(name)?.length) throw new Error('Missing scenery mesh ' + name);
  }
  return assets;
}

export class SceneryTiles {
  constructor(scene, lowQuality) {
    this.scene = scene;
    this.lowQuality = lowQuality;
    this.pending = new Map();
    this.distanceCulled = [];
  }

  add(key, geometry, material, position, size, rotation = UNIT, range = Infinity, color, track = false) {
    const [x, y, z] = position;
    const scale = range === Infinity ? CELL * 1.65 : CELL;
    const tile = [key, geometry.id, material.id, Math.floor(x / scale), Math.floor(z / scale), range].join(':');
    if (!this.pending.has(tile)) this.pending.set(tile, { geometry, material, range, matrices: [],
      colors: color ? [] : null, instances: track ? [] : null });
    const cell = this.pending.get(tile);
    cell.matrices.push(new Matrix4().compose(new Vector3(x, y, z), rotation, new Vector3(...size)));
    cell.colors?.push(color);
    if (cell.instances) {
      const instance = { index: cell.matrices.length - 1 };
      cell.instances.push(instance);
      return instance;
    }
  }

  commit() {
    for (const { geometry, material, range, matrices, colors, instances } of this.pending.values()) {
      const mesh = new InstancedMesh(geometry, material, matrices.length);
      mesh.name = range < Infinity ? 'Scenery detail cell' : 'Scenery cell';
      const batch = instances && { mesh, instances, colors: Boolean(colors) };
      for (let i = 0; i < matrices.length; i++) {
        mesh.setMatrixAt(i, matrices[i]);
        if (colors) mesh.setColorAt(i, colors[i]);
        if (batch) instances[i].batch = batch;
      }
      mesh.computeBoundingSphere();
      mesh.castShadow = !this.lowQuality && range > 650;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      if (range < Infinity) {
        const reach = range * (this.lowQuality ? .72 : 1) + mesh.boundingSphere.radius;
        this.distanceCulled.push({ mesh, limit: reach ** 2 });
      }
    }
    this.pending.clear();
  }

  update(cameraPosition) {
    if (this.lastCull && cameraPosition.distanceToSquared(this.lastCull) < 4 ** 2) return;
    (this.lastCull ??= new Vector3()).copy(cameraPosition);
    for (const { mesh, limit } of this.distanceCulled) {
      // Three.js separately culls each cell against the camera and shadow frustums.
      mesh.visible = cameraPosition.distanceToSquared(mesh.boundingSphere.center) <= limit;
    }
  }

  remove(instance) {
    const { batch, index } = instance;
    if (!batch) return;
    const { mesh, instances, colors } = batch;
    const last = instances.pop();
    if (last !== instance) {
      const matrix = new Matrix4();
      mesh.getMatrixAt(instances.length, matrix);
      mesh.setMatrixAt(index, matrix);
      mesh.instanceMatrix.needsUpdate = true;
      if (colors) {
        const color = new Color();
        mesh.getColorAt(instances.length, color);
        mesh.setColorAt(index, color);
        mesh.instanceColor.needsUpdate = true;
      }
      instances[index] = last;
      last.index = index;
    }
    mesh.count = instances.length;
    instance.batch = undefined;
  }
}

function prop(env, model, x, z, { size = 1, yaw = 0, range = 1800, elevation } = {}) {
  if (elevation === undefined) {
    if (model === 'Pavilion' || model === 'Lookout') {
      const [width, depth] = model === 'Pavilion' ? [9.7, 7.3] : [6.2, 6.2];
      const w = size * (Math.abs(Math.cos(yaw)) * width + Math.abs(Math.sin(yaw)) * depth);
      const d = size * (Math.abs(Math.sin(yaw)) * width + Math.abs(Math.cos(yaw)) * depth);
      if (env.sections.some(({ mesh, size }) => Math.abs(x - mesh.position.x) < (size[0] + w) / 2 + 1
          && Math.abs(z - mesh.position.z) < (size[2] + d) / 2 + 1)) return;
      elevation = env.foundation(x, z, w, d, '#8c8876');
    } else elevation = env.surfaceHeight(x, z);
  }
  const rotation = yaw ? new Quaternion().setFromAxisAngle(UP, yaw) : UNIT;
  const instances = [];
  for (const { geometry, material } of env.kit.get(model)) {
    instances.push(env.tiles.add(model, geometry, material, [x, elevation, z], [size, size, size], rotation, range, undefined, true));
  }
  const dimensions = { Palm: [1.1, 6.7, 1.1], Pavilion: [9.7, 4.1, 7.3],
    Utility: [2.15, 1.9, 4.65], Lookout: [6.2, 11, 6.2] }[model];
  if (!dimensions) return;
  const [w, h, d] = dimensions;
  const cosine = Math.abs(Math.cos(yaw)), sine = Math.abs(Math.sin(yaw));
  const dimensionsWorld = [(w * cosine + d * sine) * size, h * size, (d * cosine + w * sine) * size];
  const palette = { Palm: '#5f6245', Pavilion: '#89908b', Utility: '#728889', Lookout: '#92998d' };
  const section = env.section([x, elevation + dimensionsWorld[1] / 2, z], dimensionsWorld, palette[model],
    'concrete', model === 'Palm' || model === 'Utility' ? .24 : .68);
  section.physics.surface = model === 'Palm' ? 'Palm tree' : model;
  section.propInstances = instances;
  section.mesh.visible = false;
  env.scene.remove(section.mesh);
}

function route(env, points, width, material, lift = .8) {
  const path = [];
  for (let i = 1; i < points.length; i++) {
    const [x, z] = points[i - 1];
    const [ex, ez] = points[i];
    const samples = Math.ceil(Math.hypot(ex - x, ez - z) / 12);
    for (let j = 0; j < samples; j++) {
      const u = j / samples;
      path.push(new Vector3(x + (ex - x) * u, 0, z + (ez - z) * u));
    }
  }
  const end = points.at(-1);
  path.push(new Vector3(end[0], 0, end[1]));
  ribbon(env, path, width, material, { surfaceLift: lift });
}

function openBlock(env, seed, x, z, color, radius, count) {
  for (let i = 0; i < count; i++) {
    const px = x + (seed(i + x, z) - .5) * radius;
    const pz = z + (seed(i + z, x) - .5) * radius * .79;
    const width = 9 + seed(i * 3, z) * 14;
    const depth = 8 + seed(i - x, x + z) * 15;
    if (env.surfaceHeight(px, pz) < 2 || env.sections.some(({ mesh, size }) => Math.abs(px - mesh.position.x) < (size[0] + width) / 2 + 2
        && Math.abs(pz - mesh.position.z) < (size[2] + depth) / 2 + 2)) continue;
    env.occupiedLots ??= new Map();
    const col = Math.floor(px / 40), row = Math.floor(pz / 40);
    let occupied = false;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const neighbors = env.occupiedLots.get(`${col + dx}:${row + dz}`);
      if (neighbors?.some((lot) => Math.abs(lot.x - px) < (lot.width + width) / 2 + 2
        && Math.abs(lot.z - pz) < (lot.depth + depth) / 2 + 2)) occupied = true;
    }
    if (occupied) continue;
    const cell = `${col}:${row}`;
    if (!env.occupiedLots.has(cell)) env.occupiedLots.set(cell, []);
    env.occupiedLots.get(cell).push({ x: px, z: pz, width, depth });
    const y = env.foundation(px, pz, width, depth, color);
    const height = 3.6 + seed(i + 25, x) * 8;
    const building = env.section([px, y + height * .5, pz], [width, height, depth], color, 'concrete', .72);
    building.physics.surface = 'Neighborhood building';
    building.above = env.section([px, y + height + .225, pz], [width + .52, .45, depth + .51], '#605e55', 'concrete', .62);
  }
}

function front(env, position, width, height, rotation = UNIT) {
  for (const { geometry, material } of env.kit.get('Streetfront')) {
    env.tiles.add('streetfront', geometry, material, position, [width, height, 1], rotation, 1500);
  }
}


// Authored sites sit clear of existing roads, runways, and city blocks.
const sites = {
  city: { name: 'Intermodal warehouse', entries: [[764,-2635], [892,-2635], [1030,-2635], [1182,-2635]],
    size:[67,15,49], walls:'#9c8d79', roof:'#61727a' },
  coast: { name: 'Airport service hangar', entries: [[-788,1340], [-645,1350], [-610,1485], [-450,1370]],
    size:[67,17,52], walls:'#8c9b9a', roof:'#526b78' },
  alpine: { name: 'Mountain rescue lodge', entries: [[304,-920], [367,-926], [431,-929], [350,-1004]],
    size:[22,8,20], walls:'#a08a70', roof:'#554746' },
  basin: { name: 'Desert survey workshop', entries: [[-791,84], [-803,164], [-894,120], [-891,219]],
    size:[36,10,24], walls:'#af8b63', roof:'#79604e' },
  jaya: { name: 'Transit depot', entries: [[1400,1515], [1505,1515], [1607,1523], [1705,1525], [1540,1655]],
    size:[57,15,40], walls:'#a6a48c', roof:'#507470' },
};

export function addScenerySites(env) {
  const { name, entries, size: [width, height, depth], walls, roof } = sites[env.map];
  for (const [x, z] of entries) {
    const y = env.foundation(x, z, width + 3, depth + 3, walls);
    const position = [x, y + height / 2, z];
    const size = [width, height, depth];
    const section = env.section(position, size, walls);
    section.physics.surface = name;
    section.above = env.section([x, y + height + .6, z], [width + 2, 1.2, depth + 2], roof, 'concrete', .74);
    front(env, [x, y, z + depth / 2], width, height);
    for (const side of [-1, 1]) {
      env.box([x + side * width * .29, y + height + 1.6, z - depth * .18],
        [width * .14, 1.8, depth * .18], '#75827f', 'concrete');
    }
  }
}

export function populateScenery(env, seed, coastLine, river, valley) {
  if (env.map === 'city') {
    for (let i = 0; i < 28; i++) {
      const x = (i % 2 ? 1 : -1) * (1530 + seed(i, 83) * 2070);
      const z = -3190 + seed(i, 121) * 6550;
      if (Math.abs(x - river(z)) < 360) continue;
      openBlock(env, seed, x, z, i % 3 ? '#9f9787' : '#ab9b84', 260, 18);
    }
    for (let i = -9; i <= 10; i++) {
      for (let j = -13; j <= 9; j++) {
        const x = i * 142 + 66;
        const z = j * 144 + 27 + seed(i, j + 69) * 38;
        if (Math.abs(x - river(z)) < 335) continue;
        if (seed(i + 4, j + 9) > .23) prop(env, 'Utility', x, z, { range: 1060, yaw: Math.PI * (j & 1) });
        if (seed(i - 73, j + 9) > .76) prop(env, 'Pavilion', x - 14, z - 31, { size: 1.15, range: 1700 });
      }
    }
    return;
  }
  if (env.map === 'coast') {
    for (let i = 0; i < 13; i++) {
      const x = -1270 - 1580 * seed(i, 26), z = -2550 + i * 461;
      openBlock(env, seed, x, z, '#ada58b', 193, 13);
      prop(env, 'Pavilion', x - 31, z + 93, { size: 1.4 });
    }
    route(env, [[-970, 2180], [-1126, 1595], [-1195, 780], [-1306, -530], [-1531, -1640], [-1890, -2550]],
      12.9, env.material('#514f49'), .24);
    for (let i = 0; i < 160; i++) {
      const z = -2380 + seed(i, 93) * 5280;
      const x = coastLine(z) - 120 - seed(i, 91) * 360;
      if (x < 131 || env.height(x, z) < 8) continue;
      prop(env, 'Palm', x, z, { size: .71 + seed(i, 23) * .54, yaw: seed(i, 18) * 6.28 });
    }
    for (let i = 0; i < 9; i++) {
      const z = -682 + i * 166;
      for (const x of [-612, -598]) {
        prop(env, 'Utility', x, z + 38, { yaw: Math.PI * .5, range: 1010, elevation: 7.05 });
      }
    }
    return;
  }
  if (env.map === 'basin') {
    for (let i = 0; i < 13; i++) {
      const x = -1580 + 252 * i;
      const z = (i % 2 ? -1 : 1) * (795 + seed(i, 66) * 1630);
      if (Math.abs(x + 330) < 231 && Math.abs(z) < 1250) continue;
      openBlock(env, seed, x, z, '#ac8765', 125, 8);
      prop(env, 'Pavilion', x - 43, z - 45, { size: 1.2 });
      prop(env, 'Lookout', x + 46, z - 53, { size: 1.25 });
      prop(env, 'Utility', x - 30, z + 32, { range: 1200, yaw: i * .72 });
    }
    const rock = new CylinderGeometry(.21, .49, 1, 6);
    const materials = ['#986640', '#957455', '#af815a'].map((color) => env.material(color));
    for (let i = 0; i < 360; i++) {
      const z = -3200 + 6400 * seed(i, -77);
      const x = 670 + (seed(i, 608) - .5) * 5300;
      if (Math.abs(x + 330) < 330 && Math.abs(z) < 1230) continue;
      const width = 2 + seed(i, 54) ** 4 * 33;
      const y = env.height(x, z);
      env.tiles.add('sandstone outcrops', rock, materials[i % 3], [x, y + width * .18, z],
        [width * 1.14, width * .82, width], UNIT, 2550);
    }
    return;
  }
  for (let i = 0; i < 24; i++) {
    const z = -3500 + 7200 * seed(i, 662);
    const x = valley(z) + (i % 2 ? -1 : 1) * (198 + seed(i, 53) * 112);
    openBlock(env, seed, x, z, '#a29a81', 78, 5);
    if (i % 3 === 0) prop(env, 'Lookout', x, z, { size: .89, range: 2200 });
    else prop(env, 'Pavilion', x, z, { yaw: i * .17, range: 1600, size: .84 });
  }
}

export function buildJayaHeights(env, seed) {
  const dist = (x, z) => Math.hypot(x - 140, z + 500);
  const road = '#3f4949';
  const park = '#527b4a';
  const path = env.material('#b7a794');
  const glass = ['#819aa8', '#758d9e', '#91a7a9', '#a39f90', '#658294', '#899094'];
  const footprint = [-95, -565];
  const sidewalk = '#9d9787';
  const lawn = '#687f5c';
  const parkSize = 690;
  const parkTop = env.foundation(...footprint, parkSize, 472, '#718b58');
  const plazaTop = parkTop + .27;
  env.box([footprint[0], parkTop + .135, footprint[1]], [250, .27, 135], '#b4aca1', 'concrete');
  buildTwinTowers(env, footprint[0], plazaTop, footprint[1]);
  for (const side of [-1, 1]) {
    for (let i = 0; i < 30; i++) {
      const x = footprint[0] + (i - 14.5) * 21;
      const z = footprint[1] + side * (116 + seed(i, side * 84) * 80);
      prop(env, 'Palm', x, z, { size: .93 + seed(i, 18) * .81, yaw: seed(i, -71) * Math.PI, elevation: parkTop });
    }
    for (const x of [footprint[0] - 220, footprint[0] + 221]) {
      env.box([x, parkTop + .19, footprint[1] + side * 88], [123, .38, 54], '#517f81', 'glass');
      prop(env, 'Pavilion', x, footprint[1] + side * 168, { size: 1.6, yaw: side * Math.PI / 2, elevation: parkTop });
    }
  }
  const canal = [], walks = [[], []];
  for (let z = -2730; z <= 2080; z += 24) {
    const x = cityCanal(z);
    canal.push(new Vector3(x, 0, z));
    walks[0].push(new Vector3(x - 64, 0, z));
    walks[1].push(new Vector3(x + 64, 0, z));
  }
  ribbon(env, canal, 81, env.material('#537c76', 'glass'), { surfaceLift: .86 });
  for (const walk of walks) ribbon(env, walk, 6.2, path, { surfaceLift: .45 });

  for (let i = -10; i <= 10; i++) {
    for (let j = -15; j <= 9; j++) {
      const x = i * 153, z = j * 148;
      const canalClearance = Math.min(...[-84, 0, 84].map((offset) => Math.abs(x - cityCanal(z + offset))));
      if (canalClearance < 145 || (Math.abs(x - footprint[0]) < parkSize / 2 + 88
        && Math.abs(z - footprint[1]) < 236 + 85)) continue;
      const core = Math.max(0, 1 - dist(x, z) / 1890);
      const variation = seed(i + 91, j);
      const plaza = variation > .82;
      const lot = plaza ? park : variation < .25 ? lawn : sidewalk;
      const y = env.foundation(x, z, 128, 123, lot);
      const roadTop = env.foundation(x + 76.5, z, 20, 148, road);
      env.foundation(x, z + 74, 133, 20, road);
      if (plaza) {
        prop(env, 'Pavilion', x, z, { size: 1.75, yaw: Math.PI / 2, elevation: y });
        for (let a = 0; a < 7; a++) {
          prop(env, 'Palm', x + (seed(i, a + 2) - .5) * 92, z + (seed(j, a + 77) - .5) * 91,
            { size: .83 + seed(a, j) * .24, yaw: a, range: 2400, elevation: y });
        }
        continue;
      }
      const w = 42 + seed(i, j + 35) * 33, d = 37 + seed(i - 3, j + 1) * 26;
      const ht = 17 + seed(i + 5, j) ** 1.6 * (28 + 175 * core);
      const color = glass[Math.floor(seed(i, j) * glass.length) % glass.length];
      const highRise = core > .36;
      const bx = x + (highRise ? 0 : 7), bz = z - (highRise ? 0 : 8);
      const podium = Math.min(9, ht * .26);
      let last = env.section([bx, y + podium / 2, bz], [w * 1.09, podium, d * 1.12],
        variation > .44 ? '#b1a68f' : '#879896', 'glass', .84);
      last.physics.surface = 'Jaya storefront podium';
      env.damage.facade(last, Math.abs(i + j));
      const floors = Math.ceil((ht - podium) / (highRise ? 27 : 35));
      const floorHeight = (ht - podium) / floors;
      const profile = Math.floor(variation * 4);
      for (let f = 0; f < floors; f++) {
        const trim = 1 - (f / Math.max(1, floors - 1)) ** 2 * [.04, .14, .23, .11][profile];
        const setback = f === floors - 1 && highRise ? 1 - trim : 0;
        const section = env.section([bx + w * setback * .22, y + podium + (f + .5) * floorHeight, bz],
          [w * trim, floorHeight - .045, d * (1 - (1 - trim) * .6)], color, 'glass', .97);
        section.breachable = highRise;
        section.physics.surface = highRise ? 'Jaya office tower' : 'Jaya mid-rise';
        env.damage.facade(section, Math.abs(i * 11 + j * 4 + f));
        last.above = section;
        last = section;
      }
      const roofHeight = profile === 2 ? 5.4 : 2.6;
      last.above = env.section([bx, y + ht + roofHeight / 2, bz], [w * .46, roofHeight, d * .50], '#697d7e', 'concrete', .76);
      last.above.physics.surface = 'Jaya roof services';
      if (variation > .23) {
        const height = 4.8 + 6.8 * seed(i - 19, j + 3);
        const position = [x - 34, y + height * .5, z + 45], size = [33, height, 17];
        const market = env.section(position, size, '#c5b49b', 'glass', .64);
        market.physics.surface = 'Jaya market';
        env.damage.facade(market, profile);
      }
      if (variation < .54) {
        for (const side of [-1, 1]) prop(env, 'Palm', x + side * 47, z - 51, { range: 1900, yaw: (i + j) * .77, elevation: y });
      }
      if ((i + j) % 3 === 0) prop(env, 'Utility', x + 76, z + 34, { range: 1120, elevation: roadTop });
    }
  }
  for (let n = 0; n < 29; n++) {
    const x = -1780 + n * 129, z = -1140;
    const y = Math.min(env.height(x, z), env.surfaceHeight(x, z)) - .25;
    const deck = env.section([x, 28.54, z], [128.98, 2.56, 13.1], '#8c8c82');
    deck.physics.surface = 'Jaya viaduct deck';
    if (y < 28) {
      const pier = env.section([x, y + (28 - y) / 2, z], [3.8, 28 - y, 4.2], '#b2a592');
      pier.above = deck;
      pier.physics.surface = 'Jaya viaduct pier';
    }
  }
}
