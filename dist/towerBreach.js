import { Box3, Matrix4, MathUtils, Quaternion, Ray, Vector3 } from 'three';
import { orientation, RAPIER, STEP, TOWER_QUERY, vec } from './physics.js';

const { clamp } = MathUtils;
const MIN_SPEED = 23;
const HORIZON = STEP * 2.6;
const SKIN = .11;
const MAX_TILES = 2;
const MAX_OPENINGS = 14;
const BIN = 128;
const still = new Vector3();
const upright = { x: 0, y: 0, z: 0, w: 1 };
const unitScale = new Vector3(1, 1, 1);

function work(volume, core, stiffness) {
  return volume * stiffness * (core ? 11200 : 6300);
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
    this.swept = new Map();
    this.nextVicinityCheck = 0;
    this.nearTower = false;
    this.bins = new Map();
    this.hulls = new WeakMap();
    this.transform = new Matrix4();
    this.rotation = new Quaternion();
    this.displacement = new Vector3();
    this.sweepBounds = new Box3();
    this.isTower = (collider) => {
      const object = world.physics.objects.get(collider.handle);
      return Boolean(object?.section?.breachable && !object.cell?.released);
    };
  }

  register(section) {
    const half = new Vector3(...section.size).multiplyScalar(.5);
    const bounds = new Box3(section.mesh.position.clone().sub(half), section.mesh.position.clone().add(half));
    for (let x = Math.floor(bounds.min.x / BIN); x <= Math.floor(bounds.max.x / BIN); x++) {
      for (let z = Math.floor(bounds.min.z / BIN); z <= Math.floor(bounds.max.z / BIN); z++) {
        const key = x + ':' + z;
        if (!this.bins.has(key)) this.bins.set(key, []);
        this.bins.get(key).push(bounds);
      }
    }
  }

  mayReachTower(bounds) {
    for (let x = Math.floor(bounds.min.x / BIN); x <= Math.floor(bounds.max.x / BIN); x++) {
      for (let z = Math.floor(bounds.min.z / BIN); z <= Math.floor(bounds.max.z / BIN); z++) {
        const floors = this.bins.get(x + ':' + z);
        if (floors?.some((floor) => floor.intersectsBox(bounds))) return true;
      }
    }
    return false;
  }

  sweptBounds(part, shape, start, rotation, incoming, horizon, out) {
    let hull = this.hulls.get(shape);
    if (!hull) {
      hull = new Box3().setFromArray(shape.vertices ?? (part.colliderCrush > 0 ? part.buckledHull : part.hullPoints));
      this.hulls.set(shape, hull);
    }
    out.copy(hull).applyMatrix4(this.transform.compose(start, this.rotation.copy(rotation), unitScale));
    const offset = this.displacement.copy(incoming).multiplyScalar(horizon);
    out.min.x += Math.min(0, offset.x); out.max.x += Math.max(0, offset.x);
    out.min.y += Math.min(0, offset.y); out.max.y += Math.max(0, offset.y);
    out.min.z += Math.min(0, offset.z); out.max.z += Math.max(0, offset.z);
    return out.expandByScalar(SKIN + .005);
  }

  ahead(craft, time) {
    const physics = this.world.physics;
    for (const [part, sweep] of this.swept) {
      const position = sweep.before.copy(part.physics.body.translation());
      const clear = !this.impact || this.impact.bounds.distanceToPoint(position) > part.contactRadius;
      if (craft.groundEntry || part.retired || (time > sweep.until && (clear || part.physics.body.isSleeping()))) {
        physics.sweepTower(part.physics, false);
        this.swept.delete(part);
        part.towerSweep = false;
      }
    }
    if (craft.groundEntry) return;
    const lead = craft.root.retired ? craft.parts.find((part) => part.role === 'body' && !part.retired) : craft.root;
    if (!lead) return;
    const root = lead.physics.body;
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
      if (incoming.lengthSq() < (part.towerSweep ? .5 : MIN_SPEED) ** 2) continue;
      const horizon = part.role === 'body' || part.towerSweep ? HORIZON : STEP * 1.35;
      const start = vec(collider.translation());
      if (start.distanceToSquared(this.center) > radius * radius) continue;
      const rotation = collider.rotation();
      const shape = collider.shape;
      // A swept AABB can reject empty space without a WASM convex cast. It
      // encloses the complete hull and motion, so passing traffic sees the
      // same narrow-phase tests and impact response.
      const bounds = this.sweptBounds(part, shape, start, rotation, incoming, horizon, this.sweepBounds);
      if (!this.mayReachTower(bounds)) continue;
      const hit = physics.world.castShape(start, rotation, incoming, shape, SKIN, horizon, false,
        RAPIER.QueryFilterFlags.ONLY_FIXED, TOWER_QUERY, collider);
      if (!hit) continue;
      const object = physics.objects.get(hit.collider.handle);
      // World casts return the fixed collider's witness and normal in world space.
      const normal = vec(hit.normal1);
      const speed = -incoming.dot(normal);
      if (speed < (part.towerSweep ? .15 : MIN_SPEED)) continue;
      const contact = vec(hit.witness1);
      this.probes.push({ part, shape, start, rotation, incoming, normal, speed, contact, horizon, bounds: bounds.clone(),
        section: object.section, arrival: hit.time_of_impact });
    }
    this.probes.sort((a, b) => a.arrival - b.arrival);
    let tiles = 0, openings = MAX_OPENINGS;
    for (const probe of this.probes) {
      if (probe.part.retired) continue;
      const { section } = probe;
      const mass = probe.part.physics.mass + (probe.part.attached ? craft.spec.mass * .038 : 0);
      const energy = .5 * mass * probe.speed * probe.speed;
      if (!section.cells) {
        const rows = section.size[1] >= 24 ? 3 : 2;
        const estimated = work(cellVolume(section.size) / (16 * rows), false, section.load);
        if (energy < estimated * 1.3 || tiles >= MAX_TILES || !openings) {
          if (probe.part.towerSweep) this.stopAtCell(probe.part, probe.normal, probe.arrival);
          continue;
        }
        this.damage.tile(section);
        tiles++;
      }
      openings -= this.cut(craft, probe, section, energy, mass, openings, time);
    }
  }

  cut(craft, probe, section, energy, mass, remaining, time) {
    const { part, shape, start, rotation, incoming, normal, speed, contact, horizon, bounds } = probe;
    const cells = [];
    const axial = craft.entryForward ? -craft.entryForward.dot(normal) : speed / incoming.length();
    const fuselage = part.attached && part.role === 'body' && axial > .61 && speed / incoming.length() > .64;
    const travelling = fuselage && (this.impact?.section === section || speed >= Math.max(41, craft.spec.trimSpeed * .59));
    // Rooms behind the façade have lighter partitions. A grazing wing still meets the full edge.
    const allowance = travelling ? (craft.spec.mass * .05) : 0;
    energy += .5 * allowance * speed * speed;
    mass += allowance;
    // The old block has been replaced before this physics step, so test the
    // small cells directly while the broad phase is still on the old snapshot.
    const [w, h, d] = section.cells[0].size;
    const reachSquared = (part.size.length() * .72 + section.cellRadius + incoming.length() * horizon) ** 2;
    for (const cell of section.cells) {
      if (cell.released) continue;
      const { x, y, z } = cell.mesh.position;
      if (x + w / 2 < bounds.min.x || x - w / 2 > bounds.max.x
          || y + h / 2 < bounds.min.y || y - h / 2 > bounds.max.y
          || z + d / 2 < bounds.min.z || z - d / 2 > bounds.max.z) continue;
      if (cell.mesh.position.distanceToSquared(start) > reachSquared) continue;
      const hit = shape.castShape(start, rotation, incoming, section.cellShape,
        cell.mesh.position, upright, still, SKIN, horizon, false);
      if (hit) cells.push({ cell, arrival: hit.time_of_impact });
    }
    cells.sort((a, b) => a.arrival - b.arrival);
    let spent = 0, opened = 0, blocked;
    for (const { cell, arrival } of cells) {
      const resistance = work(cellVolume(cell.size), cell.core, section.load) * (travelling ? .81 : 1);
      if (cell.queued || energy - spent < resistance * 1.16 || opened >= remaining) {
        blocked = arrival;
        break;
      }
      spent += resistance;
      const drift = cell.mesh.position.clone().sub(contact).clampLength(0, 12).multiplyScalar(.32)
        .addScaledVector(incoming, .13).addScaledVector(normal, -1.8);
      this.damage.releaseCell(cell, drift, this.world.time, true);
      section.openedCells = (section.openedCells ?? 0) + 1;
      if (cell.core) section.openedCore = (section.openedCore ?? 0) + 1;
      opened++;
    }
    if (!opened) {
      if (part.towerSweep && blocked !== undefined) this.stopAtCell(part, normal, blocked);
      return 0;
    }
    if (section.openedCore >= 3 && section.openedCells >= section.cells.length * .32) {
      this.damage.queueOverhang(section, contact, .27);
    }
    const exitSpeed = Math.sqrt(2 * (energy - spent) / mass);
    const impulse = Math.min(mass * (speed - exitSpeed), part.physics.mass * speed * (travelling ? .22 : .58));
    const body = part.physics.body;
    const center = vec(body.worldCom());
    const lever = contact.clone().sub(center).clampLength(0, Math.max(1, part.size.length() * .56));
    body.applyImpulseAtPoint(normal.clone().multiplyScalar(impulse), center.addScaledVector(lever, travelling ? .43 : 1), true);
    if (!craft.breakup && !this.impact && travelling && speed >= Math.max(48, craft.spec.trimSpeed * .62)) {
      this.beginImpact(craft, probe, time);
    }
    if (this.impact?.section === section && (part.attached || part.torn !== undefined)) {
      if (!part.towerSweep) {
        part.towerSweep = true;
        this.world.physics.sweepTower(part.physics, true);
        this.swept.set(part, { before: vec(body.translation()) });
      }
      this.swept.get(part).until = time + .12;
    }
    if (part.towerSweep && blocked !== undefined) this.stopAtCell(part, normal, blocked);
    craft.hit(part, impulse, contact, time, false, {
      surface: 'Tower façade', normal, normalImpulse: impulse, relative: incoming,
      velocity: incoming, structure: true, penetration: opened,
    });
    if (impulse > 100) this.world.effects.breach(contact, normal, incoming, clamp(spent / energy * 2.4, .27, 1.2));
    return opened;
  }

  stopAtCell(part, normal, arrival) {
    const body = part.physics.body;
    const velocity = vec(body.linvel());
    const inward = velocity.dot(normal);
    if (inward < 0) body.setLinvel(velocity.addScaledVector(normal, -inward * (1 - clamp(arrival / STEP - .08, 0, 1))), true);
  }

  beginImpact(craft, { part, contact, normal, incoming, speed, section }, time) {
    const direction = incoming.clone().normalize();
    const half = new Vector3(...section.size).multiplyScalar(.5);
    const bounds = new Box3(section.mesh.position.clone().sub(half), section.mesh.position.clone().add(half));
    const inside = bounds.clone().expandByScalar(-.06).clampPoint(contact, new Vector3());
    const exit = new Ray(inside, direction).intersectBox(bounds, new Vector3());
    const entry = new Ray(inside, direction.clone().negate()).intersectBox(bounds, new Vector3());
    const travel = entry.distanceTo(exit);
    if (travel < 3) return;
    const exitNormal = new Vector3();
    for (let axis = 0; axis < 3; axis++) {
      const edge = direction.getComponent(axis) >= 0 ? bounds.max : bounds.min;
      if (Math.abs(exit.getComponent(axis) - edge.getComponent(axis)) < .012) exitNormal.setComponent(axis, Math.sign(direction.getComponent(axis)));
    }
    exitNormal.normalize();
    const body = part.physics.body;
    const tip = contact.clone().sub(vec(body.translation())).applyQuaternion(orientation(body).invert());
    this.impact = craft.towerEntry = { part, section, entry, exit, exitNormal, bounds, travel,
      normal: normal.clone(), incoming: incoming.clone(), direction, tip, time, progress: 0, strength: clamp(speed / 83, .88, 1.8) };
  }

  advanceImpact(craft, time) {
    const impact = this.impact;
    if (!impact || craft.groundEntry) return;
    const { part, section, entry, exit, exitNormal, bounds, travel, normal, incoming, direction, tip, strength } = impact;
    for (const [item, sweep] of this.swept) {
      if (item.retired || item.remnant) continue;
      const body = item.physics.body;
      const velocity = vec(body.linvel());
      const reverse = velocity.dot(direction);
      if (reverse < 0) body.setLinvel(velocity.addScaledVector(direction, -reverse), true);
      // Joint reaction can also move a cutting section backward within the same tick.
      const position = vec(body.translation());
      const displacement = position.clone().sub(sweep.before).dot(direction);
      if (displacement < -.0001) body.setTranslation(position.addScaledVector(direction, -displacement), true);
    }
    if (impact.exploded === undefined) {
      const body = part.physics.body;
      const progress = tip.clone().applyQuaternion(orientation(body)).add(vec(body.translation())).sub(entry).dot(direction);
      impact.progress = Math.max(impact.progress, progress);
      const age = time - impact.time;
      const depth = clamp(travel * .36, 3.2, 11);
      // A blocked strike can burst inside the damaged façade only after entering it.
      const entered = section.openedCells >= 3 && (impact.progress >= depth
        || (age > .22 && impact.progress > Math.min(5, depth * .58) && section.openedCells >= 4));
      if (age >= .028 && entered) {
        const origin = entry.clone().addScaledVector(direction, Math.min(impact.progress, travel - .46));
        if (!craft.startBreakup(origin, normal, incoming, time)) return;
        impact.exploded = time;
        impact.origin = origin;
        craft.onEvent?.({ type: 'explosion', section: part.name, time });
        this.world.effects.catastrophicBurst(origin, normal, incoming, strength);
        this.damage.damageOpening(section, origin, normal);
      } else if (age > .49) {
        for (const item of this.swept.keys()) {
          this.world.physics.sweepTower(item.physics, false);
          item.towerSweep = false;
        }
        this.swept.clear();
        this.impact = craft.towerEntry = undefined;
      }
      return;
    }

    const age = time - impact.exploded;
    if (!impact.entryVented && age >= .055) {
      impact.entryVented = true;
      this.world.effects.towerVent(entry.clone().addScaledVector(normal, 1.2), normal, incoming, strength * .84);
    }
    if (impact.exitVented || age < .085 || age > 1.15) return;
    // Follow the cut to the exit. An intact cell on the path blocks the outward dust.
    const segment = exit.clone().sub(impact.origin);
    const length = segment.length();
    const ray = new Ray(impact.origin, segment.divideScalar(length));
    const half = new Vector3(...section.cells[0].size).multiplyScalar(.5).addScalar(.03);
    const cellBounds = new Box3();
    const crossing = new Vector3();
    for (const cell of section.cells) {
      if (cell.released) continue;
      const center = cell.mesh.position;
      cellBounds.min.copy(center).sub(half);
      cellBounds.max.copy(center).add(half);
      if (cellBounds.containsPoint(impact.origin) || (ray.intersectBox(cellBounds, crossing)
          && crossing.distanceToSquared(impact.origin) < length ** 2)) return;
    }
    if (!bounds.containsPoint(impact.origin)) return;
    impact.exitVented = true;
    this.world.effects.towerVent(exit.clone().addScaledVector(exitNormal, 1.2), exitNormal, incoming, strength * 1.12);
    craft.onEvent?.({ type: 'tower-vent', section: part.name, time });
  }
}
