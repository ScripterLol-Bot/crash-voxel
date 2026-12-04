import { MathUtils, Vector3 } from 'three';
import { RAPIER, STEP, vec } from './physics.js';

const { clamp } = MathUtils;
const MIN_SPEED = 23;
const HORIZON = STEP * 1.35;
const SKIN = .11;
const MAX_TILES = 2;
const MAX_OPENINGS = 14;
const still = new Vector3();
const upright = { x: 0, y: 0, z: 0, w: 1 };

function work(volume, core, stiffness) {
  return volume * stiffness * (core ? 19000 : 6300);
}

function cellVolume(size) {
  return size[0] * size[1] * size[2];
}

export class TowerBreach {
  constructor(world, damage) {
    this.world = world;
    this.damage = damage;
    this.probes = [];
    this.center = new Vector3();
    this.reach = new Vector3();
    this.nextVicinityCheck = 0;
    this.nearTower = false;
    this.isTower = (collider) => {
      const object = world.physics.objects.get(collider.handle);
      return Boolean(object?.section?.breachable && !object.cell?.released);
    };
  }

  ahead(craft, time) {
    const physics = this.world.physics;
    const root = craft.root.physics.body;
    const radius = Math.max(craft.spec.length, craft.spec.span) * .75 + 5;
    this.center.copy(root.translation());
    if (time >= this.nextVicinityCheck) {
      this.nextVicinityCheck = time + .045;
      this.nearTower = false;
      this.reach.setScalar(radius + vec(root.linvel()).length() * .055);
      physics.world.collidersWithAabbIntersectingAabb(this.center, this.reach, (collider) => {
        this.nearTower = this.isTower(collider);
        return !this.nearTower;
      });
    }
    if (!this.nearTower) return;
    this.probes.length = 0;
    for (const part of craft.parts) {
      if (part.retired || !part.hullPoints || part.physics.body.isSleeping()) continue;
      const collider = part.physics.collider;
      if (collider.isSensor()) continue;
      const incoming = vec(part.physics.body.linvel());
      if (incoming.lengthSq() < MIN_SPEED ** 2) continue;
      const start = vec(collider.translation());
      if (start.distanceToSquared(this.center) > radius * radius) continue;
      const rotation = collider.rotation();
      const shape = collider.shape;
      const hit = physics.world.castShape(start, rotation, incoming, shape, SKIN, HORIZON, false,
        RAPIER.QueryFilterFlags.ONLY_FIXED, undefined, collider, undefined, this.isTower);
      if (!hit) continue;
      const object = physics.objects.get(hit.collider.handle);
      // World casts return the fixed collider's witness and normal in world space.
      const normal = vec(hit.normal1);
      const speed = -incoming.dot(normal);
      if (speed < MIN_SPEED) continue;
      const contact = vec(hit.witness1);
      this.probes.push({ part, shape, start, rotation, incoming, normal, speed, contact, section: object.section, arrival: hit.time_of_impact });
    }
    this.probes.sort((a, b) => a.arrival - b.arrival);
    let tiles = 0, openings = MAX_OPENINGS;
    for (const probe of this.probes) {
      if (!openings) break;
      if (probe.part.retired) continue;
      const { section } = probe;
      const mass = probe.part.physics.mass + (probe.part.attached ? craft.spec.mass * .038 : 0);
      const energy = .5 * mass * probe.speed * probe.speed;
      if (!section.cells) {
        const rows = section.size[1] >= 24 ? 3 : 2;
        const estimated = work(cellVolume(section.size) / (16 * rows), false, section.load);
        if (energy < estimated * 1.3 || tiles >= MAX_TILES) continue;
        this.damage.tile(section);
        tiles++;
      }
      openings -= this.cut(craft, probe, section, energy, mass, openings, time);
    }
  }

  cut(craft, probe, section, energy, mass, remaining, time) {
    const { part, shape, start, rotation, incoming, normal, speed, contact } = probe;
    const cells = [];
    // The old block has been replaced before this physics step, so test the
    // small cells directly while the broad phase is still on the old snapshot.
    const reach = part.size.length() * .72 + section.cellRadius + incoming.length() * HORIZON;
    for (const cell of section.cells) {
      if (cell.released || cell.queued) continue;
      if (cell.mesh.position.distanceToSquared(start) > reach * reach) continue;
      const hit = shape.castShape(start, rotation, incoming, section.cellShape,
        cell.mesh.position, upright, still, SKIN, HORIZON, false);
      if (hit) cells.push({ cell, arrival: hit.time_of_impact });
    }
    cells.sort((a, b) => a.arrival - b.arrival);
    let spent = 0, opened = 0;
    for (const { cell } of cells) {
      const resistance = work(cellVolume(cell.size), cell.core, section.load);
      if (energy - spent < resistance * 1.18 || opened >= remaining) break;
      spent += resistance;
      const drift = cell.mesh.position.clone().sub(contact).clampLength(0, 12).multiplyScalar(.32)
        .addScaledVector(incoming, .13).addScaledVector(normal, -1.8);
      this.damage.releaseCell(cell, drift, this.world.time, true);
      section.openedCells = (section.openedCells ?? 0) + 1;
      if (cell.core) section.openedCore = (section.openedCore ?? 0) + 1;
      opened++;
    }
    if (!opened) return 0;
    if (section.openedCore >= 3 && section.openedCells >= section.cells.length * .32) {
      this.damage.queueOverhang(section, contact, .27);
    }
    const exitSpeed = Math.sqrt(2 * (energy - spent) / mass);
    const impulse = Math.min(mass * (speed - exitSpeed), part.physics.mass * speed * .62);
    const body = part.physics.body;
    const center = vec(body.worldCom());
    const lever = contact.clone().sub(center).clampLength(0, Math.max(1, part.size.length() * .56));
    body.applyImpulseAtPoint(normal.clone().multiplyScalar(impulse), center.add(lever), true);
    craft.hit(part, impulse, contact, time, false, {
      surface: 'Tower façade', normal, normalImpulse: impulse, relative: incoming,
      velocity: incoming, structure: true, penetration: opened,
    });
    const flash = craft.towerExplosion(part, contact, speed, opened, time);
    const fragmented = part.attached && part.role === 'body' && speed >= 76 && section.openedCells >= 4
      && craft.startBreakup(contact, normal, incoming, time);
    if (flash || fragmented) {
      // The collider witness may be deep inside a damaged floor. Vent through the outside face.
      const local = contact.clone().sub(section.mesh.position);
      let exit = Infinity;
      for (let axis = 0; axis < 3; axis++) {
        const direction = normal.getComponent(axis);
        if (Math.abs(direction) < .01) continue;
        const edge = Math.sign(direction) * section.size[axis] * .5;
        exit = Math.min(exit, (edge - local.getComponent(axis)) / direction);
      }
      const vent = contact.clone().addScaledVector(normal, Math.max(0, exit) + 2);
      this.world.effects.catastrophicBurst(vent, normal, incoming, clamp(speed / 88, .95, 1.8));
      this.damage.damageOpening(section, contact, normal);
    }
    if (impulse > 100) this.world.effects.breach(contact, normal, incoming, clamp(spent / energy * 2.4, .27, 1.2));
    return opened;
  }
}
