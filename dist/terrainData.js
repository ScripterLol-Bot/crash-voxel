import { BufferAttribute, BufferGeometry, Color, MathUtils } from 'https://cdn.jsdelivr.net/npm/three@0.179.1/build/three.core.js';

export const HALF = 9200;
export const CUTS = 470;
let cached;

export function prepareTerrain(map, detail) {
  if (cached?.map === map && cached.detail === detail) return cached.promise;
  const promise = new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./terrainWorker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      worker.terminate();
      resolve(data);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      worker.terminate();
      reject(new Error(event.message || 'Terrain worker could not start.'));
    };
    worker.postMessage({ map, detail });
  }).catch(() => buildTerrainData(map, detail));
  cached = { map, detail, promise };
  return promise;
}
export const FIELD_LEVEL = 7;
export const BASIN_RUNWAY_X = -330;
const { clamp, lerp, smoothstep } = MathUtils;
const mesas = [[-1570, 440, 740, 510, 275], [1190, 360, 590, 605, 238],
  [520, -1690, 650, 570, 305], [-1260, -2080, 700, 540, 198], [1890, -850, 370, 570, 170]];
export const cityCanal = (z) => -590 + 175 * Math.sin(z * .00118);

function basinHeight(x, z, noise) {
  const grade = (1 - smoothstep(Math.abs(x - BASIN_RUNWAY_X), 240, 680)) * (1 - smoothstep(Math.abs(z), 1080, 1570));
  const washes = 23 * (1 - smoothstep(Math.abs(x - 410 - 210 * Math.sin(z * .0017)), 45, 180));
  const floor = 35 + 41 * noise(x * .0013, z * .0013) - washes;
  const erosion = (noise(x * .0038, z * .0038) - .48) * .24;
  let mesa = 0;
  for (const [cx, cz, rx, rz, height] of mesas) {
    const rim = Math.hypot((x - cx) / rx, (z - cz) / rz) + erosion;
    const shoulder = 1 - smoothstep(rim, .72, 1.25);
    const cap = 1 - smoothstep(rim, .70, .96);
    mesa = Math.max(mesa, height * (shoulder * .34 + cap * .66));
  }
  return lerp(floor + mesa, 46, grade);
}

export const smooth = (a, b, value) => {
  const u = clamp((value - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};
export const hash = (x, z) => {
  const n = Math.imul(x, 374761393) + Math.imul(z, 668265263) | 0;
  return ((Math.imul(n ^ n >>> 13, 1274126177) ^ n >>> 16) >>> 0) / 4294967295;
};
function noise(x, z) {
  const i = Math.floor(x);
  const j = Math.floor(z);
  return lerp(lerp(hash(i, j), hash(i + 1, j), smooth(0, 1, x - i)),
    lerp(hash(i, j + 1), hash(i + 1, j + 1), smooth(0, 1, x - i)), smooth(0, 1, z - j));
}
export const fbm = (x, z) => {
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
export const coastLine = (z) => 825 + Math.sin(z * .00081) * 160 + Math.cos(z * .00146) * 85;
export const river = (z) => -1130 + 180 * Math.sin(z * .00116);
export const valley = (z) => 276 * Math.sin(z * .0011) + 135 * Math.sin(z * .00232);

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

export function buildTerrainData(map, detail) {
  const count = CUTS + 1;
  const renderCount = CUTS / detail + 1;
  const vertices = new Float32Array(count * count * 3);
  const triangles = new Uint32Array(CUTS * CUTS * 6);
  const renderVertices = detail === 1 ? vertices : new Float32Array(renderCount ** 2 * 3);
  const renderTriangles = detail === 1 ? triangles : new Uint16Array((renderCount - 1) ** 2 * 6);
  const colors = new Float32Array(renderVertices.length);
  const uv = new Float32Array(renderCount ** 2 * 2);
  const step = HALF * 2 / CUTS;
  for (let j = 0; j < count; j++) {
    for (let i = 0; i < count; i++) {
      const x = i * step - HALF;
      const z = j * step - HALF;
      const y = terrainHeight(map, x, z);
      const a = i + j * count;
      vertices[a * 3] = x;
      vertices[a * 3 + 1] = y;
      vertices[a * 3 + 2] = z;
      if (i % detail === 0 && j % detail === 0) {
        const renderIndex = i / detail + j / detail * renderCount;
        if (detail > 1) {
          renderVertices[renderIndex * 3] = x;
          renderVertices[renderIndex * 3 + 1] = y;
          renderVertices[renderIndex * 3 + 2] = z;
          if (i < CUTS && j < CUTS) {
            const next = renderIndex + renderCount;
            const offset = (i / detail + j / detail * (renderCount - 1)) * 6;
            renderTriangles.set([renderIndex, next, renderIndex + 1, renderIndex + 1, next, next + 1], offset);
          }
        }
        const slope = Math.hypot(terrainHeight(map, x + 18, z) - y, terrainHeight(map, x, z + 18) - y) / 18;
        const color = terrainTint(map, x, y, z, slope);
        color.toArray(colors, renderIndex * 3);
        uv[renderIndex * 2] = x / 178;
        uv[renderIndex * 2 + 1] = z / 178;
      }
      if (i === CUTS || j === CUTS) continue;
      triangles.set([a, a + count, a + 1, a + 1, a + count, a + count + 1], (i + j * CUTS) * 6);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(renderVertices, 3));
  geometry.setIndex(new BufferAttribute(renderTriangles, 1));
  geometry.computeVertexNormals();
  return { count, detail, step, vertices, triangles, renderVertices, renderTriangles, renderCount, colors, uv,
    normals: geometry.attributes.normal.array };
}
