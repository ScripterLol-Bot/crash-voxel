import { BufferGeometry, CanvasTexture, Float32BufferAttribute, Mesh, RepeatWrapping, SRGBColorSpace } from 'three';

function facade(env) {
  const atlas = document.createElement('canvas');
  atlas.width = atlas.height = 64;
  const ink = atlas.getContext('2d');
  const glass = ink.createLinearGradient(0, 0, 0, 64);
  glass.addColorStop(0, '#243c4f');
  glass.addColorStop(.7, '#5a7887');
  glass.addColorStop(1, '#75949e');
  ink.fillStyle = glass;
  ink.fillRect(0, 0, 64, 64);
  ink.fillStyle = '#acc1c5';
  ink.fillRect(0, 1, 64, 6);
  ink.fillRect(0, 51, 64, 5);
  ink.fillStyle = '#d1dee0';
  ink.fillRect(2, 0, 4, 64);
  ink.fillRect(31, 0, 2, 64);
  ink.fillStyle = '#6d8790';
  ink.fillRect(0, 56, 64, 8);
  const texture = new CanvasTexture(atlas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  return env.standardMaterial({ map: texture, color: '#dfe7e7', roughness: .40, metalness: .36 });
}

function skin(rings, geometryPoints, repeats) {
  const vertices = [], uv = [], indices = [];
  for (const [y, radius] of rings) {
    for (let i = 0; i <= geometryPoints; i++) {
      const theta = 2 * Math.PI * i / geometryPoints;
      const rib = geometryPoints === 32 ? [1, .89, .84, .89][i % 4] : 1;
      vertices.push(Math.sin(theta) * radius * rib, y, Math.cos(theta) * radius * rib);
      uv.push(i * repeats / geometryPoints, y / 4.1);
    }
  }
  const row = geometryPoints + 1;
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < geometryPoints; j++) {
      const a = i * row + j, b = a + row;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function buildTwinTowers(env, x, y, z) {
  const glazing = facade(env);
  const steel = env.material('#c2cdd0', 'glass');
  const pod = env.section([x, y + 4.5, z], [180, 9, 102], '#b3bcb7');
  pod.physics.surface = 'Twin towers podium';
  const heights = [9, 30, 59, 87, 114, 141, 166, 190, 220, 250, 279, 306, 329, 348, 366, 381, 394, 412, 436, 452];
  const radii = [24, 24, 24, 24, 24, 24, 23, 23, 23, 22, 21, 19.5, 18, 16, 13.5, 11, 7.8, 2.4, 1.75, .22];
  for (const side of [-1, 1]) {
    let previous;
    for (let i = 0; i < heights.length - 1; i++) {
      const height = heights[i + 1] - heights[i], half = height / 2;
      const radius = radii[i], next = radii[i + 1];
      // The upper levels taper into a dome and stainless steel pinnacles.
      const rings = [[-half, radius * .88], [-half + 1, radius], [half - 1.2, Math.max(next, radius * .87)],
        [half, next * .88]];
      const section = env.section([x + side * 48, y + heights[i] + half, z],
        [radius * 1.78, height, radius * 1.78], '#aebec4', 'glass', i < 17 ? 1.12 : .68);
      section.mesh.geometry.dispose();
      section.mesh.geometry = skin(rings, i < 17 ? 32 : 12, i < 17 ? 32 : 6);
      section.mesh.material = i < 16 ? glazing : steel;
      env.crater.mask(section.mesh.material);
      section.physics.surface = side < 0 ? 'Jaya twin tower west' : 'Jaya twin tower east';
      if (previous) previous.above = section;
      previous = section;
    }
  }
  for (const [height, color] of [[167, '#7b9caa'], [171.5, '#8aa7b4']]) {
    const bridge = env.section([x, y + height, z], [59, 3.7, 9.8], color, 'glass', .84);
    bridge.physics.surface = 'Twin towers skybridge';
    const railing = new Mesh(env.unitBox, steel);
    railing.scale.set(1.02 * 59, .38, 10.1);
    railing.position.y = 1.86;
    bridge.mesh.add(railing);
  }
}
