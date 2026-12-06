import { CylinderGeometry, Vector3 } from 'three';
import { ribbon } from './airfield.js';

const concrete = '#899397';
const steel = '#394f57';
const lights = '#ffce87';
const cargo = ['#ad624d', '#507783', '#c5954e', '#678574', '#aeb5af'];
const pavement = '#434949';

function structure(env, position, size, color, name, kind = 'concrete') {
  const section = env.section(position, size, color, kind);
  section.physics.surface = name;
  return section;
}

function pavedRoad(env, points, width, lift = .24, marked = true) {
  const path = [];
  for (let i = 1; i < points.length; i++) {
    const [x, z] = points[i - 1];
    const [nextX, nextZ] = points[i];
    const count = Math.ceil(Math.hypot(nextX - x, nextZ - z) / 15);
    for (let j = 0; j < count; j++) path.push(new Vector3(x + (nextX - x) * j / count, 0, z + (nextZ - z) * j / count));
  }
  const [x, z] = points.at(-1);
  path.push(new Vector3(x, 0, z));
  const material = env.material(pavement);
  ribbon(env, path, width, material, { surfaceLift: lift });
  if (marked && width >= 12) ribbon(env, path, .23, env.material('#d4c99d'), { surfaceLift: lift + .09 });
}

function cargoStack(env, x, y, z, rows, seed) {
  for (let i = 0; i < rows; i++) {
    const height = 1 + (seed + i * 3) % 4;
    let lower;
    for (let j = 0; j < height; j++) {
      const container = structure(env, [x + i * 3.4, y + 1.3 + j * 2.6, z], [3.18, 2.58, 12.25],
        cargo[(seed + i + j * 3) % cargo.length], 'Cargo container');
      if (lower) lower.above = container;
      lower = container;
    }
  }
}

function ship(env, x, z, seed, bow) {
  const hull = structure(env, [x, .8, z], [25, 8.4, 118], '#344651', 'Cargo ship');
  hull.above = structure(env, [x, 8.1, z - 42 * bow], [19, 7, 16], '#c1cdca', 'Ship bridge');
  env.box([x, 12, z - 42 * bow], [19.4, 1.8, 16.4], '#406777', 'glass');
  env.box([x, 15, z - 42 * bow], [1, 5, 1], steel, 'concrete');
  env.box([x, .5, z], [26, 2.4, 119], '#8c5149', 'concrete');
  env.batch('ship bow', env.harborCylinder, env.material('#344651'), [x, .8, z + 53 * bow], [25, 8.4, 49]);
  for (let i = 0; i < 5; i++) cargoStack(env, x - 8.5, 5, z - 25 + 14 * i, 6, seed + i);
}

function crane(env, x, z) {
  const orange = '#ba7747';
  const gantry = structure(env, [x, 41, z], [23, 4, 5.2], orange, 'Crane gantry');
  gantry.above = structure(env, [x + 32, 46, z], [114, 3, 3.1], orange, 'Crane boom');
  for (const offset of [-8, 8]) {
    structure(env, [x + offset, 24, z], [3.7, 36, 4], orange, 'Port crane').above = gantry;
    env.box([x + offset, 8, z], [7, 4, 8], steel, 'concrete');
  }
  env.box([x + 78, 35, z], [1.1, 20, .8], steel, 'concrete');
  env.box([x + 78, 24.5, z], [4.2, .8, 10], steel, 'concrete');
  env.box([x - 5, 52, z], [1.1, 6, 1.1], '#ffab71', 'light');
}

function buildCargoPort(env, coastLine) {
  const z = -600;
  const x = coastLine(z) - 44;
  for (const [index, berth] of [-240, -75, 90, 255].entries()) {
    const pier = z + berth;
    structure(env, [x + 73, 2.25, pier], [275, 6.5, 124], concrete, 'Cargo pier');
    env.box([x + 75, 5.55, pier + 45], [252, .08, .50], '#d0ba74', 'concrete');
    env.box([x + 75, 5.55, pier - 45], [252, .08, .50], '#d0ba74', 'concrete');
    for (let row = 0; row < 6; row++) cargoStack(env, x - 20 + row * 26, 5.5, pier + (row % 2 ? 26 : -26), 5, row + index);
    crane(env, x + 148, pier - 25);
    if (index !== 1) ship(env, x + 226, pier + 13, index, index % 2 ? -1 : 1);
    for (let i = 0; i < 5; i++) {
      env.box([x + i * 41, 11, pier + 46], [.58, 11, .58], steel, 'concrete');
      env.box([x + i * 41, 16.6, pier + 46], [1.8, .45, 1.2], lights, 'light');
    }
  }
  for (const offset of [-242, -77, 88, 253]) {
    const xLand = coastLine(z + offset) - 225;
    const base = env.foundation(xLand, z + offset, 68, 96, concrete);
    const warehouse = structure(env, [xLand, base + 9, z + offset], [68, 18, 96], concrete, 'Port warehouse');
    warehouse.above = structure(env, [xLand, base + 19, z + offset], [72, 2, 100], '#52697a', 'Warehouse roof');
    for (const door of [-27, 0, 27]) env.box([xLand + 34.5, base + 5.5, z + offset + door], [1.1, 9, 15], steel, 'concrete');
    pavedRoad(env, [[xLand + 35, z + offset], [x - 62, z + offset]], 14, .20, false);
  }
  pavedRoad(env, [[x - 180, -1060], [x - 175, -878], [x - 163, -659], [x - 155, -340], [x - 202, -182], [380, -150]], 18);
}

function buildCoastalTown(env) {
  const roofs = ['#674c41', '#526274', '#665350'];
  const walls = ['#a4987c', '#c9bd9e', '#96a5a4', '#b1a597'];
  pavedRoad(env, [[285, -680], [285, 1250], [335, 1490], [530, 1540], [660, 1390]], 19);
  for (const [row, z] of [265, 465, 665, 865, 1065, 1265].entries()) {
    pavedRoad(env, [[285, z], [365, z - 15], [454, z - 15], [514, z + 15]], 12, .20, false);
    for (let i = 0; i < 6; i++) {
      const x = 336 + (i % 3) * 55;
      const blockZ = z + (i < 3 ? -53 : 55);
      const width = 23 + (i % 3) * 4;
      const depth = 23 + (i % 2) * 5;
      const height = 8 + ((i + row * 3) % 5) * 3;
      const base = env.foundation(x, blockZ, width, depth, walls[(i + row) % walls.length]);
      structure(env, [x, base + height / 2, blockZ], [width, height, depth], walls[(i + row) % walls.length], 'Harbor town');
      env.box([x, base + height, blockZ], [width + 2, 2, depth + 2], roofs[(i + row) % roofs.length], 'concrete');
      for (const side of [-1, 1]) {
        env.box([x + width * .21 * side, base + height * .72, blockZ - depth / 2 - .08], [4, 2.6, .22], '#4e6772', 'glass');
      }
    }
  }
}

export function buildHarborScenery(env, coastLine) {
  env.harborCylinder = new CylinderGeometry(.5, .5, 1, 8);
  buildCargoPort(env, coastLine);
  buildCoastalTown(env);
  const z = 1530;
  const x = coastLine(z) - 155;
  const base = env.foundation(x, z, 10.7, 10.7, '#aaa499');
  const lighthouse = structure(env, [x, base + 16, z], [9, 32, 9], '#ded8c9', 'Lighthouse');
  lighthouse.mesh.geometry.dispose();
  lighthouse.mesh.geometry = new CylinderGeometry(3.4, 4.5, 32, 14);
  env.batch('lighthouse band', env.harborCylinder, env.material('#af584a'), [x, base + 21, z], [8.3, 5, 8.3]);
  env.batch('lighthouse lamp', env.harborCylinder, env.material(lights, 'light'), [x, base + 34, z], [9.5, 4, 9.5]);
  env.batch('lighthouse roof', env.harborCylinder, env.material(steel), [x, base + 36.5, z], [10.5, 1.5, 10.5]);
  for (let i = 0; i < 24; i++) {
    const distance = i * 13.5;
    env.box([x + 123 + distance, 1.08, z + 95 + Math.sin(i * .15) * 50], [16, 4.6, 22], i % 3 ? '#626e6d' : '#838a81', 'concrete');
  }
}
