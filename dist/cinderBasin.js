import { CylinderGeometry, MathUtils, Quaternion, Vector3 } from 'three';
import { ribbon } from './airfield.js';
import { RAPIER } from './physics.js';

const { lerp, smoothstep } = MathUtils;
const runwayX = -330;
const runwayY = 46.24;
const runwayLength = 1900;
const mesas = [[-1570, 440, 740, 510, 275], [1190, 360, 590, 605, 238],
  [520, -1690, 650, 570, 305], [-1260, -2080, 700, 540, 198], [1890, -850, 370, 570, 170]];

export function isBasinRunwayContact(point) {
  return Math.abs(point.x - runwayX) <= 26 && Math.abs(point.z) <= runwayLength / 2
    && Math.abs(point.y - runwayY) < 1.4;
}

export function basinHeight(x, z, noise) {
  const grade = (1 - smoothstep(Math.abs(x - runwayX), 240, 680)) * (1 - smoothstep(Math.abs(z), 1080, 1570));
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

function road(env, points, surfaceLift = .17) {
  const route = [];
  for (let i = 1; i < points.length; i++) {
    const [x, z] = points[i - 1];
    const [nextX, nextZ] = points[i];
    const steps = Math.ceil(Math.hypot(nextX - x, nextZ - z) / 23);
    for (let j = 0; j < steps; j++) route.push(new Vector3(lerp(x, nextX, j / steps), 0, lerp(z, nextZ, j / steps)));
  }
  route.push(new Vector3(points.at(-1)[0], 0, points.at(-1)[1]));
  ribbon(env, route, 12, env.material('#53463f'), { surfaceLift });
}

function building(env, x, z, width, depth, height, name) {
  const y = env.foundation(x, z, width, depth, '#a89173');
  const section = env.section([x, y + height / 2, z], [width, height, depth], '#c9ae86');
  section.physics.surface = name;
  env.box([x, y + height + .45, z], [width + 3, .9, depth + 3], '#6f746c', 'concrete');
  env.box([x + width / 2 + .05, y + height * .45, z], [.16, height * .65, depth * .66], '#61574b', 'concrete');
}

export function buildCinderBasin(env, seed) {
  env.box([runwayX, runwayY - .24, 0], [52, .48, runwayLength], '#423f3c', 'concrete');
  env.physics.addFixed(RAPIER.ColliderDesc.cuboid(26, .24, runwayLength / 2),
    [runwayX, runwayY - .24, 0], { type: 'terrain', surface: 'Basin runway' });
  for (const side of [-1, 1]) {
    env.box([runwayX + side * 22, runwayY + .03, 0], [.37, .05, runwayLength - 12], '#dad0af', 'concrete');
    for (let z = -920; z <= 920; z += 46) {
      env.box([runwayX + side * 26.3, runwayY - .04, z], [.57, .22, .57], '#ffda9f', 'light');
    }
    for (let i = -3; i <= 3; i++) {
      env.box([runwayX + i * 5.7, runwayY + .035, side * 889], [2.05, .06, 26], '#f0e4c4', 'concrete');
    }
  }
  for (let z = -820; z < 830; z += 42) {
    env.box([runwayX, runwayY + .035, z], [.72, .06, 18], '#eaddb9', 'concrete');
  }
  road(env, [[-356, 270], [-424, 275], [-452, 230], [-452, -820], [-620, -1010], [-880, -1010]]);
  // The crossing ends at either side of the runway. Its asphalt stays below the runway cap.
  road(env, [[-452, -380], [-355.8, -383]], .13);
  road(env, [[-304.2, -385], [-137, -390], [90, -420], [260, -490], [377, -740], [570, -850]]);
  for (const [z, width, depth, height] of [[192, 74, 51, 19], [75, 66, 46, 16], [-71, 56, 43, 13], [-175, 68, 48, 17]]) {
    building(env, -510, z, width, depth, height, 'Test range hangar');
  }
  const tower = env.section([-456, 60, 338], [9, 28, 9], '#bba583');
  tower.physics.surface = 'Range control tower';
  tower.above = env.section([-456, 76.5, 338], [17, 5, 15], '#556e71', 'glass');
  env.box([-456, 80, 338], [18, 1.5, 16], '#c6ac85', 'concrete');
  for (const [x, z] of [[524, -862], [614, -888], [585, -980]]) building(env, x, z, 55, 37, 13, 'Research station');

  // Repeated solar panels, stone outcrops and towers stay in static instance batches.
  const panel = env.material('#435b69', 'glass');
  const panelSlope = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -.28);
  for (let row = 0; row < 7; row++) {
    for (let col = 0; col < 12; col++) {
      const x = 490 + col * 15, z = -1060 - row * 12, y = env.height(x, z);
      env.batch('solar panels', env.unitBox, panel, [x, y + 2.5, z], [11.5, .25, 6.8], panelSlope);
      env.box([x, y + 1.2, z], [.62, 2.5, .64], '#655b50', 'concrete');
    }
  }
  const rock = new CylinderGeometry(.33, .56, 1, 6);
  for (let i = 0; i < (env.lowQuality ? 104 : 210); i++) {
    const x = (seed(i, 3) - .5) * 5300;
    const z = (seed(i, 23) - .5) * 5200;
    if (Math.abs(x - runwayX) < 360 || (x > 420 && x < 710 && z < -810 && z > -1180)) continue;
    const width = 3 + seed(i, 11) * 24;
    const height = width * (.3 + seed(i, 51) * .85);
    env.batch('basin rock', rock, env.material('#996547'), [x, env.height(x, z) + height * .28, z], [width, height, width * .78]);
  }
  for (const [x, z] of [[-1250, 410], [956, 420], [518, -1730]]) {
    const y = env.height(x, z);
    const mast = env.section([x, y + 23, z], [3.3, 46, 3.3], '#89725d');
    mast.physics.surface = 'Survey mast';
    env.box([x, y + 38, z], [18, 1.2, 1.6], '#b48464', 'concrete');
    env.box([x, y + 47, z], [1.6, 1.7, 1.6], '#ff8b61', 'light');
  }
}
