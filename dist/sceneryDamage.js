import { BoxGeometry, CanvasTexture, Color, MathUtils, Mesh, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, Vector3 } from 'three';
import { RAPIER } from './physics.js';

const { clamp } = MathUtils;
const vector = (array) => new Vector3(...array);
const edge = (size) => RAPIER.ColliderDesc.cuboid(...size.map((length) => length / 2));

function faceAt(hit, section) {
  const local = hit.clone().sub(section.mesh.position);
  const half = vector(section.size).multiplyScalar(.5);
  const limit = [Math.abs(local.x / half.x), Math.abs(local.y / half.y), Math.abs(local.z / half.z)];
  const axis = limit.indexOf(Math.max(...limit));
  const side = Math.sign(local.getComponent(axis)) || 1;
  const normal = new Vector3().setComponent(axis, side);
  const point = local.clamp(half.clone().negate(), half).setComponent(axis, side * (half.getComponent(axis) + .035));
  return { axis, normal, point };
}

export class SceneryDamage {
  constructor(world) {
    this.world = world;
    this.pending = [];
    this.overhangs = [];
    this.materials = new Map();
  }

  facade(section, variant) {
    const key = section.color + (variant % 4);
    if (!this.materials.has(key)) {
      const canvas = document.createElement('canvas');
      canvas.width = 192;
      canvas.height = 171;
      const ink = canvas.getContext('2d');
      ink.fillStyle = '#798d99';
      ink.fillRect(0, 0, canvas.width, canvas.height);
      const glaze = ink.createLinearGradient(0, 0, 193, 130);
      glaze.addColorStop(0, '#233c51');
      glaze.addColorStop(.48, '#658499');
      glaze.addColorStop(1, '#2e4453');
      for (let column = 0; column < 3; column++) {
        for (let row = 0; row < 3; row++) {
          const x = column * 64 + 3, y = row * 57 + 5;
          const warm = (column * 43 + row * 19 + variant * 7) % 11 < 3;
          ink.fillStyle = warm ? '#d8bc96' : glaze;
          ink.fillRect(x, y, 58, 47);
          ink.fillStyle = warm ? '#f2d7aa' : '#7899ac';
          ink.fillRect(x + 2, y + 1, 54, 2);
          ink.fillStyle = '#344655';
          ink.fillRect(x + 29, y, 1, 47);
        }
      }
      const atlas = new CanvasTexture(canvas);
      atlas.colorSpace = SRGBColorSpace;
      atlas.wrapS = atlas.wrapT = RepeatWrapping;
      atlas.anisotropy = 8;
      const material = new MeshStandardMaterial({ color: new Color(section.color).lerp(new Color('#dce1dd'), .58),
        roughness: .31, metalness: .60, map: atlas, emissiveMap: atlas,
        emissive: new Color('#a99b86'), emissiveIntensity: .17 });
      this.world.prepareMaterial(material);
      this.materials.set(key, material);
    }
    section.facadeMaterial = this.materials.get(key);
    this.clad(section.mesh, section.facadeMaterial, section.color);
  }

  clad(mesh, facade, color) {
    if (!facade) return;
    const { geometry } = mesh;
    const uv = geometry.getAttribute('uv');
    const positions = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    for (let i = 0; i < positions.count; i++) {
      const x = normal.getX(i);
      if (Math.abs(normal.getY(i)) > .7) continue;
      const siding = Math.abs(x) > .7 ? positions.getZ(i) * Math.sign(x) : positions.getX(i) * Math.sign(normal.getZ(i));
      uv.setXY(i, siding / 12.7 + .5, positions.getY(i) / 11.7 + .5);
    }
    uv.needsUpdate = true;
    const cap = this.world.material(color);
    mesh.material = [facade, facade, cap, cap, facade, facade];
  }

  chip(section, hit, incoming, small) {
    const world = this.world;
    if (world.time - (section.chipAt ?? -10) < .12 || (section.nicks ?? 0) >= 9 || !section.mesh.visible) return;
    section.chipAt = world.time;
    section.nicks = (section.nicks ?? 0) + 1;
    const face = faceAt(hit, section);
    const width = clamp(small ? section.size[0] * .041 : section.size[0] * .10, .45, small ? 2.4 : 5.2);
    const size = [width, width * .82, width * 1.13];
    size[face.axis] = .07;
    const color = section.section?.color ?? section.color;
    const scar = new Mesh(new BoxGeometry(...size), world.material('#272e32'));
    scar.position.copy(face.point);
    section.mesh.add(scar);
    const origin = section.mesh.position.clone().add(face.point).addScaledVector(face.normal, .5);
    for (let i = 0; i < (small ? 3 : 5) && world.fragments.length < 230; i++) {
      const scale = width * (.14 + .05 * i);
      const shardSize = [scale, scale * .75, scale * .61];
      const position = origin.clone().addScaledVector(face.normal, scale * .5).add(new Vector3(i * .12, i * .09, -i * .06));
      const velocity = incoming.clone().multiplyScalar(.14).addScaledVector(face.normal, 2.5 + i);
      this.fragment(new Mesh(new BoxGeometry(...shardSize), world.material(color)), shardSize, position, velocity, 16 * scale ** 2);
    }
    world.effects.impact(origin, small ? .16 : .35, 'dust');
  }

  fragment(mesh, size, position, velocity, mass) {
    const world = this.world;
    mesh.position.copy(position);
    mesh.castShadow = mesh.receiveShadow = true;
    world.scene.add(mesh);
    const object = world.physics.addDynamic({ position, velocity, mass: Math.max(9, mass), shape: edge(size),
      metadata: { type: 'fragment' } });
    object.body.setAngvel(new Vector3(.7 + position.z % .8, .23 + position.y % .79, -.30 + position.x % .8), true);
    world.fragments.push({ object, mesh, born: world.time });
    return object;
  }

  tile(section) {
    const world = this.world;
    const center = section.mesh.position;
    const cuts = section.size.map((length, axis) => length > (axis === 1 ? 10 : 20) ? 3 : 2);
    const size = section.size.map((length, axis) => length / cuts[axis]);
    section.cells = [];
    for (let i = 0; i < cuts[0]; i++) {
      for (let j = 0; j < cuts[1]; j++) {
        for (let k = 0; k < cuts[2]; k++) {
          const coordinates = [
            center.x + (i + .5 - cuts[0] * .5) * size[0],
            center.y + (j + .5 - cuts[1] * .5) * size[1],
            center.z + (k + .5 - cuts[2] * .5) * size[2],
          ];
          const mesh = new Mesh(new BoxGeometry(...size), world.material(section.color));
          this.clad(mesh, section.facadeMaterial, section.color);
          mesh.position.set(...coordinates);
          mesh.castShadow = mesh.receiveShadow = true;
          world.scene.add(mesh);
          const cell = { mesh, size, section };
          cell.physics = world.physics.addFixed(edge(size), coordinates, { type: 'section', section, cell });
          section.cells.push(cell);
        }
      }
    }
    world.physics.remove(section.physics);
    section.physics = undefined;
    section.mesh.visible = false;
  }

  hit(section, cell, source, impulse, incoming, hit) {
    const world = this.world;
    if (cell?.released || !source.mass || !Number.isFinite(impulse)) return;
    const small = source.type === 'airframe-shard' || (source.type === 'fragment' && source.mass < 180);
    const scale = Math.max(3100, section.size[0] * section.size[1] * 17) * section.load;
    const severity = impulse / scale;
    const position = hit ?? (cell?.mesh ?? section.mesh).position;
    if (severity < (small ? .02 : .10)) return;
    if ((small || severity < .83) && !cell?.queued) {
      this.chip(cell ?? section, position, incoming, small);
      return;
    }
    if (small || severity < .55 || (cell && cell.queued)) return;
    if (section.kind === 'tank' && !section.blast) {
      world.effects.blast(position, .83);
      section.blast = true;
    }
    if (!section.cells) this.tile(section);
    const available = section.cells.filter((piece) => !piece.queued && !piece.released);
    available.sort((a, b) => a.mesh.position.distanceToSquared(position) - b.mesh.position.distanceToSquared(position));
    const count = Math.min(available.length, Math.ceil(clamp(severity, 1.2, 6.4) * 1.8));
    for (let i = 0; i < count; i++) {
      const piece = available[i];
      piece.queued = true;
      const drift = piece.mesh.position.clone().sub(position).normalize().multiplyScalar(1.8 + .43 * i);
      drift.addScaledVector(incoming, .11).y += i % 2 ? -.7 : .4;
      this.pending.push({ piece, velocity: drift, at: world.time + i * .047 + .025 });
    }
    if (source.type === 'aircraft' && count >= 5 && section.above && !section.overhangQueued) {
      section.overhangQueued = true;
      this.overhangs.push({ section: section.above, point: position.clone(), at: world.time + .39 });
    }
    world.effects.impact(position, Math.min(1.5, .34 + severity * .28), 'dust');
  }

  update(time) {
    this.pending = this.pending.filter(({ piece, velocity, at }) => {
      if (at > time) return true;
      this.world.physics.remove(piece.physics);
      piece.released = true;
      const pos = piece.mesh.position.clone();
      this.fragment(piece.mesh, piece.size.map((length) => length * .94), pos, velocity, piece.size.reduce((a, b) => a * b) * 9);
      return false;
    });
    this.overhangs = this.overhangs.filter(({ section, point, at }) => {
      if (at > time) return true;
      if (!section.cells) this.tile(section);
      const below = section.cells.filter((piece) => !piece.queued && !piece.released)
        .sort((a, b) => a.mesh.position.distanceToSquared(point) - b.mesh.position.distanceToSquared(point));
      for (const [index, piece] of below.slice(0, 2).entries()) {
        piece.queued = true;
        const offset = piece.mesh.position.clone().sub(section.mesh.position).setY(0).normalize();
        this.pending.push({ piece, velocity: offset.multiplyScalar(1.7), at: time + index * .13 });
      }
      return false;
    });
  }
}
