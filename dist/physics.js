import RAPIER from 'rapier';
import { Quaternion, Vector3 } from 'three';
import { GroundCrushContact } from './groundCrushContact.js';
import { NearbyStructures } from './nearbyStructures.js';

export const STEP = 1 / 120;
export const GRAVITY = 9.80665;
const ATTACHED = 0x00010056;
const FREE = 0x00040057;
const SHARD = 0x00080052;
const WORLD = 0x0002000D;
const TOWER = 0x0040000D;
const TOWER_FILTER = 0x0040;
const TERRAIN = 0x0010000D;
const CRATER = 0x0020000D;
const SCENERY_DEBRIS = 0x00040053;
const BREACH_DEBRIS = SHARD;
const GROUND_FILTER = 0x0030;
const CRATER_FILTER = 0x0020;
export const TERRAIN_QUERY = 0x00010010;
const CRATER_QUERY = 0x00010020;
export const TOWER_QUERY = 0x00010040;
const ROTATION = { x: 0, y: 0, z: 0, w: 1 };
let initialized;

export const vec = (value) => new Vector3(value.x, value.y, value.z);
export const orientation = (body) => {
  const q = body.rotation();
  return new Quaternion(q.x, q.y, q.z, q.w);
};

export async function createPhysics() {
  initialized ??= RAPIER.init();
  await initialized;
  return new Physics();
}

class Physics {
  constructor() {
    this.world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    this.world.timestep = STEP;
    this.world.integrationParameters.numSolverIterations = 12;
    this.world.integrationParameters.maxCcdSubsteps = 2;
    this.queue = new RAPIER.EventQueue(true);
    this.objects = new Map();
    this.groundCrush = new GroundCrushContact(this, RAPIER, STEP, TERRAIN_QUERY, CRATER_QUERY);
    this.nearby = new NearbyStructures(this);
  }

  addStructure(position, size, metadata) {
    const object = { type: 'section', ...metadata, position, size };
    this.nearby.add(object, position, size);
    return object;
  }

  loadStructure(object) {
    const shape = RAPIER.ColliderDesc.cuboid(...object.size.map((extent) => extent * .5))
      .setTranslation(...object.position).setFriction(.62);
    shape.setCollisionGroups(object.tower ? TOWER : WORLD).setRestitution(object.tower ? 0 : .15);
    if (object.tower) shape.setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min);
    object.collider = this.world.createCollider(shape);
    this.objects.set(object.collider.handle, object);
  }

  unloadStructure(object) {
    if (!object.collider) return;
    this.objects.delete(object.collider.handle);
    this.world.removeCollider(object.collider, false);
    object.collider = undefined;
  }

  addFixed(shape, position, metadata = {}) {
    shape.setTranslation(...position);
    const ground = metadata.type === 'terrain' || metadata.type === 'crater';
    const groups = metadata.type === 'crater' ? CRATER : ground ? TERRAIN : WORLD;
    shape.setCollisionGroups(groups).setFriction(ground ? (metadata.surface ? .23 : .33) : .62)
      .setRestitution(ground ? .015 : .15);
    if (ground) {
      shape.setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min);
      shape.setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min);
    }
    const collider = this.world.createCollider(shape);
    const object = { ...metadata, collider };
    this.objects.set(collider.handle, object);
    return object;
  }

  addDynamic({ position, rotation = ROTATION, velocity = new Vector3(), mass, shape, metadata, attached = false, shard = false }) {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z).setRotation(rotation)
      .setLinvel(velocity.x, velocity.y, velocity.z).setLinearDamping(shard ? .21 : .009)
      .setAngularDamping(shard ? .54 : .11).setCcdEnabled(!shard).setEnabled(!shard));
    shape.setMass(mass).setFriction(attached ? .48 : .64).setRestitution(attached ? .035 : .12)
      .setCollisionGroups(shard ? SHARD : attached ? ATTACHED : FREE);
    if (attached) shape.setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min);
    if (!shard) shape.setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(9600);
    const collider = this.world.createCollider(shape, body);
    const object = { ...metadata, body, collider, mass };
    this.objects.set(collider.handle, object);
    return object;
  }

  mobilizeScenery(object, mass, velocity, spin, through = false) {
    this.remove(object);
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(...object.position)
      .setLinvel(velocity.x, velocity.y, velocity.z).setLinearDamping(.055).setAngularDamping(.29));
    body.setAngvel(spin, true);
    // The breach already exchanged momentum with the aircraft, so these loose panels
    // only collide with the world. Other masonry chunks retain their usual contacts.
    const shape = RAPIER.ColliderDesc.cuboid(...object.size.map((extent) => extent * .47))
      .setMass(mass).setFriction(.78).setRestitution(.10).setCollisionGroups(through ? BREACH_DEBRIS : SCENERY_DEBRIS);
    if (!through) shape.setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(9600);
    const collider = this.world.createCollider(shape, body);
    const fragment = { type: 'fragment', body, collider, mass };
    this.objects.set(collider.handle, fragment);
    return fragment;
  }

  weld(parent, child, parentAnchor, childAnchor) {
    const info = RAPIER.JointData.fixed(parentAnchor, ROTATION, childAnchor, ROTATION);
    const joint = this.world.createImpulseJoint(info, parent.body, child.body, true);
    joint.setContactsEnabled(false);
    return joint;
  }

  release(part) {
    if (part.joint?.isValid()) this.world.removeImpulseJoint(part.joint, true);
  }

  useCrater(object, enabled) {
    const collider = object.collider;
    const groups = collider.collisionGroups();
    const ground = enabled ? CRATER_FILTER : 0x0010;
    if (object.compliantGround !== undefined) {
      object.compliantGround = ground;
      return;
    }
    const next = (groups & ~GROUND_FILTER) | ground;
    if (groups !== next) collider.setCollisionGroups(next);
  }

  setCompliantGround(object, enabled) {
    const groups = object.collider.collisionGroups();
    if (enabled && object.compliantGround === undefined) {
      object.compliantGround = groups & GROUND_FILTER;
      object.collider.setCollisionGroups(groups & ~GROUND_FILTER);
    } else if (!enabled && object.compliantGround !== undefined) {
      object.collider.setCollisionGroups((groups & ~GROUND_FILTER) | object.compliantGround);
      object.compliantGround = undefined;
    }
  }

  sweepTower(object, enabled) {
    const collider = object.collider;
    const groups = collider.collisionGroups();
    const next = enabled ? groups & ~TOWER_FILTER : groups | TOWER_FILTER;
    if (groups !== next) collider.setCollisionGroups(next);
  }

  setTowerSurface(object) {
    object.tower = true;
    if (!object.collider) return;
    object.collider.setCollisionGroups(TOWER);
    object.collider.setRestitution(0);
    object.collider.setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min);
  }

  setFreeCollision(part, separateFromAirframe = false) {
    const role = part.part.role;
    const small = role === 'gear' || role === 'seat' || role === 'canopy';
    const active = part.compliantGround !== undefined;
    const crater = ((part.compliantGround ?? part.collider.collisionGroups()) & CRATER_FILTER) !== 0;
    const filter = small || separateFromAirframe ? SHARD : FREE;
    part.collider.setCollisionGroups(active ? filter & ~GROUND_FILTER : filter);
    if (part.part.towerSweep) this.sweepTower(part, true);
    if (part.part.groundEntry || active) this.useCrater(part, crater);
    if (small) part.body.enableCcd(false);
    part.collider.setFriction(role === 'engine' ? .84 : role === 'wing' ? .75 : role === 'gear' ? .91 : .53);
    part.collider.setRestitution(Math.min(part.collider.restitution(), role === 'engine' ? .08 : role === 'wing' ? .11 : .22));
    part.body.setAngularDamping(role === 'engine' ? .22 : .15);
    part.body.wakeUp();
  }

  yieldSeam(parent, child, parentAnchor, childAnchor, axis, travel) {
    this.release(child);
    const desc = RAPIER.JointData.prismatic(parentAnchor, childAnchor, axis);
    const joint = this.world.createImpulseJoint(desc, parent.body, child.body, true);
    joint.setContactsEnabled(false);
    joint.setLimits(-travel, .025);
    joint.configureMotorVelocity(0, 12);
    child.joint = joint;
    return joint;
  }

  remove(object) {
    if (object.bounds) {
      this.nearby.remove(object);
      this.unloadStructure(object);
      return;
    }
    this.objects.delete(object.collider.handle);
    if (object.body) this.world.removeRigidBody(object.body);
    else this.world.removeCollider(object.collider, false);
  }

  step(onContact, ground) {
    const start = this.measure ? performance.now() : 0;
    const compliance = ground ? this.groundCrush.step(ground.craft, ground.terrain, ground.time) : [];
    if (this.measure) this.measure.crush += performance.now() - start;
    const solverStart = this.measure ? performance.now() : 0;
    this.world.step(this.queue);
    if (this.measure) this.measure.solver += performance.now() - solverStart;
    if (ground) this.groundCrush.settle();
    const contacts = [...compliance];
    this.queue.drainContactForceEvents((event) => {
      const a = this.objects.get(event.collider1());
      const b = this.objects.get(event.collider2());
      if (!a || !b) return;
      if ((!a.part && !b.part && !a.section && !b.section)
          || a.type === 'shard' || b.type === 'shard'
          || (a.part?.attached && b.part?.attached)) return;
      const impulse = event.totalForceMagnitude() * STEP;
      // Support forces from settled wreckage cannot pass the damage or scrape
      // thresholds. Skip the manifold query for stationary airframe/world pairs.
      if (impulse < 80 || (!b.mass && a.part?.entryPointSpeed < 3) || (!a.mass && b.part?.entryPointSpeed < 3)) return;
      let point, normal, normalImpulse = 0, depth = Infinity;
      this.world.contactPair(a.collider, b.collider, (manifold, flipped) => {
        for (let i = 0; i < manifold.numContacts(); i++) normalImpulse += Math.max(0, manifold.contactImpulse(i));
        for (let i = 0; i < manifold.numSolverContacts(); i++) {
          const distance = manifold.solverContactDist(i);
          if (distance >= depth) continue;
          depth = distance;
          point = vec(manifold.solverContactPoint(i));
          // Rapier's unflipped normal points from collider a toward collider b.
          normal = vec(manifold.normal()).multiplyScalar(flipped ? -1 : 1);
        }
      });
      if (!normal) {
        const direction = vec(event.maxForceDirection());
        if (direction.lengthSq() > .5) normal = direction.normalize();
      }
      contacts.push({ a, b, impulse, normalImpulse: normalImpulse > 0 ? Math.min(impulse, normalImpulse) : undefined, normal, point });
    });
    if (ground?.craft.groundEntry) this.groundCrush.dissipateWreckRebound(contacts);
    for (const contact of contacts) onContact(contact);
  }

  dispose() {
    this.queue.free();
    this.world.free();
  }
}

export { RAPIER };
