import {
  BufferAttribute, BufferGeometry, CanvasTexture, CatmullRomCurve3, CylinderGeometry,
  Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial, PlaneGeometry, SRGBColorSpace, Vector3,
} from 'three';
export const FIELD_LEVEL = 7;
const PAVE = FIELD_LEVEL + .07;
const RUNWAY_X = -103;
const TAXI_X = -274;
const RUNWAY_END = 1540;
const STRIPE = '#f2eee3';
const YELLOW = '#e0af42';
const toVectors = (points, height) => points.map(([x, z]) => new Vector3(x, height, z));

function samplePath(points, y, turn = true) {
  const input = toVectors(points, y);
  if (input.length === 2) {
    const segments = Math.max(1, Math.ceil(input[0].distanceTo(input[1]) / 8));
    return Array.from({ length: segments + 1 }, (_, i) => input[0].clone().lerp(input[1], i / segments));
  }
  return turn ? new CatmullRomCurve3(input).getSpacedPoints(Math.max(22, points.length * 13)) : input;
}

function stripEdges(path, width) {
  return path.map((point, i) => {
    const delta = path[Math.min(path.length - 1, i + 1)].clone().sub(path[Math.max(0, i - 1)]);
    const right = new Vector3(delta.z, 0, -delta.x).normalize();
    return [point.clone().addScaledVector(right, -width / 2), point.clone().addScaledVector(right, width / 2)];
  });
}

export function ribbon(env, path, width, material, { surfaceLift } = {}) {
  if (path.length < 2) return;
  const vertices = [], uv = [], triangles = [];
  const edge = stripEdges(path, width);
  const rows = [];
  for (let i = 1; i < edge.length; i++) {
    const [a, b] = edge[i - 1], [c, d] = edge[i];
    const steps = surfaceLift === undefined ? 1 : Math.max(1, Math.ceil(Math.max(a.distanceTo(c), b.distanceTo(d)) / 5));
    for (let j = 0; j < steps; j++) rows.push([a.clone().lerp(c, j / steps), b.clone().lerp(d, j / steps)]);
  }
  rows.push(edge.at(-1));
  const columns = surfaceLift === undefined ? 1 : Math.max(1, Math.ceil(width / 5));
  const corner = new Vector3();
  for (let i = 0; i < rows.length; i++) {
    for (let column = 0; column <= columns; column++) {
      corner.copy(rows[i][0]).lerp(rows[i][1], column / columns);
      if (surfaceLift !== undefined) corner.y = env.surfaceHeight(corner.x, corner.z) + surfaceLift;
      vertices.push(corner.x, corner.y, corner.z);
      uv.push(corner.x / 14, corner.z / 14);
      if (i && column) {
        const k = (i - 1) * (columns + 1) + column - 1;
        const next = k + columns + 1;
        triangles.push(k, next, k + 1, k + 1, next, next + 1);
      }
    }
  }
  const geometry = new BufferGeometry();
  const positions = new Float32Array(vertices);
  const indices = new Uint32Array(triangles);
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  env.crater.mask(material);
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  env.scene.add(mesh);
  return mesh;
}

function airportPavement(env, seed, links, markings) {
  const left = -738, near = -1570, width = 695, length = 3140;
  const atlas = document.createElement('canvas');
  atlas.width = env.lowQuality ? 1024 : 2048;
  atlas.height = env.lowQuality ? 2048 : 4096;
  const ink = atlas.getContext('2d');
  const toX = (x) => (x - left) * atlas.width / width;
  const toY = (z) => (z - near) * atlas.height / length;
  const paved = [];
  function lane(path, breadth, color, surface, rounded = false) {
    if (path.length < 2) return;
    const edges = stripEdges(path, breadth);
    const outline = [...edges.map(([a]) => a), ...edges.slice().reverse().map(([, b]) => b)];
    const shape = new Path2D();
    shape.moveTo(toX(outline[0].x), toY(outline[0].z));
    for (const point of outline.slice(1)) shape.lineTo(toX(point.x), toY(point.z));
    shape.closePath();
    if (rounded) {
      const rx = breadth * atlas.width / (width * 2), ry = breadth * atlas.height / (length * 2);
      for (const point of [path[0], path.at(-1)]) {
        shape.moveTo(toX(point.x) + rx, toY(point.z));
        shape.ellipse(toX(point.x), toY(point.z), rx, ry, 0, 0, 2 * Math.PI, true);
        shape.closePath();
      }
    }
    ink.fillStyle = color;
    ink.fill(shape);
    if (surface) paved.push({ shape, surface });
  }
  const runway = samplePath([[RUNWAY_X, -RUNWAY_END], [RUNWAY_X, RUNWAY_END]], FIELD_LEVEL);
  const ramp = samplePath([[-570, -795], [-570, 840]], FIELD_LEVEL);
  for (const link of links) lane(link.path, link.width + 6, '#282d2e', undefined, true);
  lane(runway, 85, '#262d32');
  for (const link of links) lane(link.path, link.width, '#505252', 'Taxiway', true);
  lane(ramp, 300, '#8d8c83', 'Apron');
  lane(runway, 68, '#383b3e', 'Runway');
  const grain = document.createElement('canvas');
  grain.width = grain.height = 128;
  const flecks = grain.getContext('2d');
  for (let i = 0; i < 3500; i++) {
    flecks.fillStyle = i % 2 ? '#d9ceba13' : '#14191c17';
    flecks.fillRect(seed(i, 37) * 128, seed(i, 97) * 128, 1.8, 1.8);
  }
  ink.globalCompositeOperation = 'source-atop';
  ink.fillStyle = ink.createPattern(grain, 'repeat');
  ink.fillRect(0, 0, atlas.width, atlas.height);
  for (const { path, width, color } of markings) lane(path, width, color);
  const texture = new CanvasTexture(atlas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = env.lowQuality ? 2 : 8;
  const material = new MeshStandardNodeMaterial({ map: texture, alphaTest: .38, roughness: .87,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  env.prepareMaterial(material);
  env.crater.mask(material);
  const mesh = new Mesh(new PlaneGeometry(width, length), material);
  mesh.name = 'Airport pavement';
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(left + width * .5, FIELD_LEVEL + .026, near + length * .5);
  mesh.receiveShadow = true;
  env.scene.add(mesh);
  const priority = paved.reverse();
  env.airportSurface = ({ x, y, z }) => {
    if (x < left || x > left + width || z < near || z > near + length || Math.abs(y - FIELD_LEVEL) > 1.4) return;
    return priority.find(({ shape }) => ink.isPointInPath(shape, toX(x), toY(z)))?.surface;
  };
}

function label(env, text, x, z, width, height, turn, color) {
  const art = document.createElement('canvas');
  art.width = 256;
  art.height = 256;
  const ctx = art.getContext('2d');
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 152px Arial';
  ctx.fillText(text, 128, 130);
  const texture = new CanvasTexture(art);
  texture.colorSpace = SRGBColorSpace;
  const deck = new Mesh(new PlaneGeometry(width, height), new MeshBasicNodeMaterial({
    map: texture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
  }));
  env.crater.mask(deck.material);
  deck.rotation.set(-Math.PI / 2, 0, turn);
  deck.position.set(x, PAVE + .093, z);
  env.scene.add(deck);
}

function fixture(env, x, z, color, size = .42, y = PAVE + .055) {
  env.box([x, y, z], [size, .14, size], color, 'light');
}

export function buildHarborAirport(env, seed) {
  const markings = [];
  const mark = (path, width, color = YELLOW) => markings.push({ path, width, color });
  const paint = (points, width, color) => mark(toVectors(points, FIELD_LEVEL), width, color);

  for (const side of [-1, 1]) {
    const edge = RUNWAY_X + side * 31;
    paint([[edge, -1510], [edge, 1510]], .76, STRIPE);
    for (let i = 0; i < 62; i++) {
      fixture(env, RUNWAY_X + side * 35, i * 50 - 1525, i < 9 || i > 52 ? '#ffc181' : '#e5efff', .58);
    }
    for (let i = -4; i <= 4; i++) {
      if (!i) continue;
      const x = RUNWAY_X + i * 6.6;
      paint([[x, side * 1480 - 15], [x, side * 1480 + 15]], 2.15, STRIPE);
    }
    for (let i = 0; i < 14; i++) {
      const z = side * (1549 + i * 30);
      fixture(env, RUNWAY_X, z, i < 4 ? '#ff7873' : '#e7efff', .7, FIELD_LEVEL + .40);
      if (i === 3 || i === 8) {
        for (const p of [-12, -8, -4, 4, 8, 12]) fixture(env, RUNWAY_X + p, z, '#e7efff', .59, FIELD_LEVEL + .40);
      }
    }
    for (const x of [-17, 17]) {
      paint([[RUNWAY_X + x, side * 1095 - 15.5], [RUNWAY_X + x, side * 1095 + 15.5]], 4.8, STRIPE);
    }
    label(env, side < 0 ? '18' : '36', RUNWAY_X, side * 1414, 25, 26, side < 0 ? Math.PI : 0, STRIPE);
  }
  for (let z = -1335; z <= 1335; z += 49.5) {
    paint([[RUNWAY_X, z - 11.5], [RUNWAY_X, z + 11.5]], 1.05, STRIPE);
  }

  for (let z = -759; z < 838; z += 47) {
    paint([[-718.5, z], [-421.5, z]], .28, '#6f706b');
  }
  const links = [
    { name: 'A', width: 27, points: [[TAXI_X, -1492], [TAXI_X, 1492]] },
    { name: 'A1', width: 25, points: [[TAXI_X, -1492], [-222, -1506], [-163, -1497], [-126, -1459]] },
    { name: 'A2', width: 25, points: [[TAXI_X, -809], [-230, -813], [-180, -848], [-126, -895]] },
    { name: 'A3', width: 25, points: [[TAXI_X, 84], [-229, 100], [-175, 163], [-126, 214]] },
    { name: 'A4', width: 25, points: [[TAXI_X, 900], [-218, 912], [-171, 954], [-126, 996]] },
    { name: 'A5', width: 25, points: [[TAXI_X, 1492], [-225, 1506], [-165, 1497], [-126, 1460]] },
    { name: 'B1', width: 27, points: [[TAXI_X, -690], [-320, -692], [-414, -683], [-470, -650]] },
    { name: 'B2', width: 27, points: [[TAXI_X, -33], [-320, -33], [-419, -32], [-472, -3]] },
    { name: 'B3', width: 27, points: [[TAXI_X, 490], [-320, 490], [-420, 485], [-470, 517]] },
    { name: 'B', width: 24, points: [[-470, -650], [-470, 675]] },
  ].map((link) => ({ ...link, path: samplePath(link.points, PAVE) }));
  for (const route of links) {
    const { path } = route;
    const centerline = path.filter((point) => point.x < RUNWAY_X - 40);
    mark(centerline, .61);
    for (let i = 4; i < path.length - 3; i += route.name.length === 1 ? 5 : 8) {
      const p = path[i];
      if (p.x > RUNWAY_X - 56) continue;
      const tangent = path[i + 1].clone().sub(path[i - 1]).normalize();
      const cross = new Vector3(tangent.z, 0, -tangent.x);
      for (const sign of [-1, 1]) {
        const edge = p.clone().addScaledVector(cross, (route.width * .5 + .6) * sign);
        fixture(env, edge.x, edge.z, '#527dff', .47);
      }
    }
    if (route.name.length === 2 && route.name.startsWith('A')) {
      const i = path.findIndex((point) => point.x > RUNWAY_X - 69);
      if (i < 1) continue;
      const p = path[i];
      const tangent = path[i + 1].clone().sub(path[i - 1]).normalize();
      const normal = new Vector3(tangent.z, 0, -tangent.x);
      for (const d of [-1.45, -.65, .30, 1.07]) {
        const row = p.clone().addScaledVector(tangent, d).setY(PAVE + .062);
        if (d < 0) {
          mark([row.clone().addScaledVector(normal, -10), row.clone().addScaledVector(normal, 10)], .41);
        } else {
          for (let tick = -9; tick <= 9; tick += 3) {
            mark([row.clone().addScaledVector(normal, tick - .64), row.clone().addScaledVector(normal, tick + .64)], .41);
          }
        }
      }
      const paintPosition = p.clone().addScaledVector(tangent, -15);
      label(env, route.name, paintPosition.x, paintPosition.z, 10, 10, Math.atan2(tangent.x, tangent.z), YELLOW);
    }
  }

  for (let i = 0; i < 9; i++) {
    const z = -682 + i * 166;
    paint([[-470, z], [-601, z]], .49);
    paint([[-590, z - 10], [-590, z + 10]], .48);
    label(env, String(i + 1).padStart(2, '0'), -566, z - 15, 12, 12, Math.PI * .5, YELLOW);
    env.section([-690, 20, z], [96, 26, 120], i % 2 ? '#7c909d' : '#6a8295', 'glass', 1.2);
    env.box([-690, 33.3, z], [103, 2.4, 123], '#d7dcda', 'concrete');
    env.section([-621, 14.2, z], [51, 5, 5.7], '#8198a7', 'glass', .77);
    env.box([-625, 11, z], [1.4, 8, 2.1], '#3c4c56', 'concrete');
    for (let window = -5; window <= 5; window++) {
      env.box([-642, 22.7, z + window * 10], [.28, 8.7, .36], '#d2dcdd', 'concrete');
      env.box([-641.9, 25.4, z + window * 10 + 4.5], [.38, .41, 4.4], '#f6dac2', 'light');
    }
    env.box([-609, 8.2, z + 23], [5.8, 2.1, 3], '#d8d7ce', 'concrete');
    env.box([-606.4, 8.45, z + 23], [.48, 1.1, 2.62], '#3a566a', 'glass');
  }
  airportPavement(env, seed, links, markings);
  for (const z of [925, 1040, 1148]) {
    const hangar = env.section([-677, 19, z], [107, 24, 81], '#909b9a', 'concrete', 1.08);
    const roof = env.section([-677, 32.6, z], [109, 3.2, 83], '#53676c', 'concrete', .8);
    hangar.above = roof;
    env.box([-622.7, 17, z], [.5, 18, 63], '#566267', 'concrete');
    for (let i = -3; i <= 3; i++) env.box([-622.25, 17, z + i * 9], [.75, 18, .31], '#303d44', 'concrete');
  }
  const tower = env.section([-381, 29, -368], [14, 42, 14], '#bdc3bd', 'concrete', 1.14);
  tower.above = env.section([-381, 55, -368], [34, 9.8, 28], '#557588', 'glass', 1.1);
  tower.above.above = env.section([-381, 61.2, -368], [36, 2.1, 30], '#cbcfc3', 'concrete', .9);
  env.box([-381, 65, -368], [1.2, 7, 1.2], '#63737a', 'concrete');
  fixture(env, -381, -368, '#ff7e61', .7, 69);
  for (let i = 0; i < 5; i++) {
    const p = [-760 + i * 38, 15, 946];
    const tank = env.section(p, [25, 15, 25], '#aeb4b0', 'tank', .69);
    tank.mesh.geometry.dispose();
    tank.mesh.geometry = new CylinderGeometry(12.5, 12.5, 15, env.lowQuality ? 16 : 48);
  }
}
