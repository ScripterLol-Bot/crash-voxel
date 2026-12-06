import { BoxGeometry, CanvasTexture, Color, MathUtils, Mesh, RepeatWrapping, SRGBColorSpace, Quaternion, Vector3 } from 'three';
import { ShardPool } from './shards.js';
import { RAPIER } from './physics.js';
import { TowerBatches } from './towerBatches.js';
import { TowerBreach } from './towerBreach.js';
import { SectionBatches } from './sectionBatches.js';

const { clamp } = MathUtils;
const vector = (array) => new Vector3(...array);
const MAX_CHUNKS = 24;
const identity = new Quaternion();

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
    this.fractures = new Map();
    this.overhangs = [];
    this.materials = new Map();
    this.boxes = new SectionBatches(world.scene, world.material('#ffffff'));
    if (world.map === 'city' || world.map === 'jaya') {
      this.towers = new TowerBatches(world);
      this.breach = new TowerBreach(world, this);
    }
    this.shards = new ShardPool(world.scene, world.physics, new BoxGeometry(1, 1, 1), world.material('#ffffff'), 28);
    this.shardSize = new Vector3();
    this.shardSpin = new Vector3();
    this.shardPosition = new Vector3();
    this.shardVelocity = new Vector3();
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
      atlas.anisotropy = this.world.lowQuality ? 1 : 4;
      const material = this.world.standardMaterial({ color: new Color(section.color).lerp(new Color('#dce1dd'), .58),
        roughness: .31, metalness: .60, map: atlas,
        emissiveMap: this.world.lowQuality ? null : atlas,
        emissive: new Color('#a99b86'), emissiveIntensity: this.world.lowQuality ? .036 : .17 });
      this.world.prepareMaterial(material);
      this.materials.set(key, material);
    }
    section.facadeMaterial = this.materials.get(key);
    this.clad(section.mesh, section.facadeMaterial, section.color);
    if (section.breachable) {
      this.world.physics.setTowerSurface(section.physics);
      this.breach.register(section);
    }
    this.towers?.addFloor(section);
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
    if (world.time - (section.chipAt ?? -10) < .12 || (section.nicks ?? 0) >= 9
        || (!section.mesh.visible && !section.instance && !section.boxInstance && !section.propInstances)) return;
    if (section.instance || section.boxInstance) {
      if (section.instance) this.towers.remove(section);
      else this.boxes.remove(section);
      section.mesh.visible = true;
      world.scene.add(section.mesh);
    }
    section.chipAt = world.time;
    section.nicks = (section.nicks ?? 0) + 1;
    const face = faceAt(hit, section);
    const width = clamp(small ? section.size[0] * .041 : section.size[0] * .10, .45, small ? 2.4 : 5.2);
    const size = [width, width * .82, width * 1.13];
    size[face.axis] = .07;
    const color = section.section?.color ?? section.color;
    if (!section.propInstances) {
      const scar = new Mesh(new BoxGeometry(...size), world.material('#272e32'));
      scar.position.copy(face.point);
      section.mesh.add(scar);
    }
    const origin = section.mesh.position.clone().add(face.point).addScaledVector(face.normal, .5);
    const count = Math.min(small ? 2 : 4, this.shards.free.length);
    for (let i = 0; i < count; i++) {
      const scale = width * (.14 + .05 * i);
      this.shardSize.set(scale, scale * .75, scale * .61);
      const position = this.shardPosition.set(i * .12, i * .09, -i * .06).add(origin).addScaledVector(face.normal, scale * .5);
      const velocity = this.shardVelocity.copy(incoming).multiplyScalar(.14).addScaledVector(face.normal, 2.5 + i);
      this.shardSpin.set(1 + i, .6, -.8);
      this.shards.spawn(position, identity, velocity, this.shardSpin, this.shardSize, color, 16 * scale ** 2, world.time);
    }
    world.effects.impact(origin, small ? .16 : .35, 'dust');
  }

  tile(section) {
    const world = this.world;
    this.boxes.remove(section);
    this.towers?.remove(section);
    for (const instance of section.propInstances ?? []) world.tiles.remove(instance);
    const center = section.mesh.position;
    const cuts = section.breachable
      ? [4, section.size[1] >= 24 ? 3 : 2, 4]
      : section.size.map((length, axis) => length > (axis === 1 ? 10 : 20) ? 3 : 2);
    const size = section.size.map((length, axis) => length / cuts[axis]);
    section.cells = [];
    if (section.breachable) {
      section.cellShape = new RAPIER.Cuboid(...size.map((length) => length * .5));
      section.cellRadius = Math.hypot(...size) * .5;
      section.cellGeometry = new BoxGeometry(...size);
    }
    for (let i = 0; i < cuts[0]; i++) {
      for (let j = 0; j < cuts[1]; j++) {
        for (let k = 0; k < cuts[2]; k++) {
          const coordinates = [
            center.x + (i + .5 - cuts[0] * .5) * size[0],
            center.y + (j + .5 - cuts[1] * .5) * size[1],
            center.z + (k + .5 - cuts[2] * .5) * size[2],
          ];
          const mesh = new Mesh(section.cellGeometry ?? new BoxGeometry(...size), world.material(section.color));
          if (!section.cellGeometry || !section.cells.length) this.clad(mesh, section.facadeMaterial, section.color);
          else mesh.material = section.cells[0].mesh.material;
          mesh.position.set(...coordinates);
          mesh.updateMatrix();
          mesh.matrixAutoUpdate = false;
          mesh.castShadow = mesh.receiveShadow = true;
          if (!section.breachable) world.scene.add(mesh);
          const cell = { mesh, size, section, core: (i === 1 || i === 2) && (k === 1 || k === 2) };
          cell.physics = world.physics.addStructure(coordinates, size, { section, cell });
          if (section.breachable) world.physics.setTowerSurface(cell.physics);
          section.cells.push(cell);
        }
      }
    }
    if (section.breachable) {
      this.towers.add(section.cells, section.facadeMaterial);
    }
    world.physics.remove(section.physics);
    section.physics = undefined;
    section.mesh.visible = false;
  }

  hit(section, cell, source, impulse, incoming, hit) {
    const world = this.world;
    if (cell?.released || !source.mass || !Number.isFinite(impulse)) return;
    const small = (source.type === 'fragment' || source.part && !source.part.attached) && source.mass < 180;
    const scale = Math.max(3100, section.size[0] * section.size[1] * 17) * section.load;
    const severity = impulse / scale;
    const position = hit ?? (cell?.mesh ?? section.mesh).position;
    if (severity < (small ? .02 : .10)) return;
    const useBreachOnly = section.breachable && source.part && (world.map !== 'jaya' || severity < 1.3);
    if ((small || severity < .83 || useBreachOnly) && !cell?.queued) {
      this.chip(cell ?? section, position, incoming, small);
      return;
    }
    if (small || severity < .55 || cell?.queued || this.pending.length + world.fragments.length >= MAX_CHUNKS) return;
    if (!section.cells) {
      const current = this.fractures.get(section);
      if (severity > (current?.severity ?? 0) && (current || this.fractures.size < 8)) {
        this.fractures.set(section, { position: position.clone(), incoming: incoming.clone(), severity, aircraft: source.type === 'aircraft' });
      }
      return;
    }
    this.fracture(section, position, incoming, severity, source.type === 'aircraft');
  }

  fracture(section, position, incoming, severity, aircraft) {
    const world = this.world;
    const remaining = MAX_CHUNKS - world.fragments.length - this.pending.length;
    if (remaining <= 0) return;
    if (section.kind === 'tank' && !section.blast) {
      world.effects.blast(position, .83);
      section.blast = true;
    }
    if (!section.cells) this.tile(section);
    const available = section.cells.filter((piece) => !piece.queued && !piece.released);
    available.sort((a, b) => a.mesh.position.distanceToSquared(position) - b.mesh.position.distanceToSquared(position));
    const count = Math.min(available.length, Math.ceil(clamp(severity, 1.2, 6.4) * 1.8), remaining);
    if (!count) return;
    for (let i = 0; i < count; i++) {
      const piece = available[i];
      piece.queued = true;
      const drift = piece.mesh.position.clone().sub(position).normalize().multiplyScalar(1.8 + .43 * i);
      drift.addScaledVector(incoming, .11).y += i % 2 ? -.7 : .4;
      this.pending.push({ piece, velocity: drift, at: world.time + i * .047 + .025 });
    }
    if (aircraft && count >= 5) this.queueOverhang(section, position, .39);
    world.effects.impact(position, Math.min(1.5, .34 + severity * .28), 'dust');
  }

  damageOpening(section, point, normal) {
    const reach = section.cellRadius * 2.6;
    const loose = section.cells.filter((cell) => !cell.released && !cell.queued && !cell.core
      && cell.mesh.position.distanceToSquared(point) < reach * reach)
      .sort((a, b) => a.mesh.position.distanceToSquared(point) - b.mesh.position.distanceToSquared(point));
    for (const cell of loose.slice(0, 3)) {
      const velocity = cell.mesh.position.clone().sub(point).normalize().multiplyScalar(4).addScaledVector(normal, 4);
      this.releaseCell(cell, velocity, this.world.time, true);
      section.openedCells++;
    }
    this.queueOverhang(section, point, .21);
  }

  queueOverhang(section, position, delay) {
    if (!section.above || section.overhangQueued || this.overhangs.length >= 4) return;
    section.overhangQueued = true;
    this.overhangs.push({ base: section, section: section.above, point: position.clone(), at: this.world.time + delay });
  }

  stageFractures() {
    // Subdivision allocates fixed cells and meshes. Spread that work over rendered frames.
    let next;
    for (const candidate of this.fractures) {
      if (!next || candidate[1].severity > next[1].severity) next = candidate;
    }
    if (!next) return;
    const [section, { position, incoming, severity, aircraft }] = next;
    this.fractures.delete(section);
    this.fracture(section, position, incoming, severity, aircraft);
  }

  releaseCell(piece, velocity, time, through = false) {
    const { world } = this;
    const object = piece.physics;
    if (piece.section.breachable) {
      this.towers.remove(piece);
      if (piece.released) return;
      if (world.fragments.length + (through ? this.pending.length : 0) >= MAX_CHUNKS) {
        world.physics.remove(object);
        piece.released = true;
        piece.mesh.visible = false;
        return;
      }
      piece.mesh.geometry = piece.mesh.geometry.clone();
      piece.mesh.visible = true;
      if (!piece.mesh.parent) world.scene.add(piece.mesh);
      if (piece.core) piece.mesh.material = world.material('#665f57');
    }
    piece.mesh.matrixAutoUpdate = true;
    const p = piece.mesh.position;
    const spin = new Vector3(.7 + p.z % .8, .23 + p.y % .79, -.30 + p.x % .8);
    piece.physics = world.physics.mobilizeScenery(object, piece.size[0] * piece.size[1] * piece.size[2] * 9, velocity, spin, through);
    piece.released = true;
    world.fragments.push({ object: piece.physics, mesh: piece.mesh, born: time });
  }

  update(time) {
    const { world } = this;
    // Release at most two cells per tick so simultaneous façade hits cannot flood the solver.
    let remaining = 2;
    let waiting = 0;
    for (const event of this.pending) {
      const { piece, velocity, at } = event;
      if (at > time || remaining === 0) {
        this.pending[waiting++] = event;
        continue;
      }
      remaining--;
      this.releaseCell(piece, velocity, time);
    }
    this.pending.length = waiting;
    this.overhangs = this.overhangs.filter(({ base, section, point, at }) => {
      if (at > time) return true;
      const count = Math.max(0, Math.min(2, MAX_CHUNKS - world.fragments.length - this.pending.length));
      if (!count) {
        base.overhangQueued = false;
        return false;
      }
      if (!section.cells) {
        if (this.fractures.size < 8 && !this.fractures.has(section)) {
          this.fractures.set(section, { position: point, incoming: vector([0, -4, 0]), severity: 1.2, aircraft: false });
        }
        return false;
      }
      const below = section.cells.filter((piece) => !piece.queued && !piece.released)
        .sort((a, b) => a.mesh.position.distanceToSquared(point) - b.mesh.position.distanceToSquared(point));
      for (let i = 0; i < Math.min(count, below.length); i++) {
        const piece = below[i];
        piece.queued = true;
        const offset = piece.mesh.position.clone().sub(section.mesh.position).setY(0).normalize();
        this.pending.push({ piece, velocity: offset.multiplyScalar(1.7), at: time + i * .13 });
      }
      return false;
    });
  }
}
