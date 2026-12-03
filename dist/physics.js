import RAPIER from 'rapier';
import { Quaternion, Vector3 } from 'three';

export const STEP = 1 / 120;
export const GRAVITY = 9.80665;
const ATTACHED = 0x00010006;
const FREE = 0x00040007;
const SHARD = 0x0008000A;
const WORLD = 0x0002000D;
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
    this.world.integrationParameters.maxCcdSubsteps = 4;
    this.queue = new RAPIER.EventQueue(true);
    this.objects = new Map();
  }

  addFixed(shape, position, metadata = {}) {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(...position));
    const collider = this.world.createCollider(shape.setCollisionGroups(WORLD).setFriction(.83), body);
    const object = { ...metadata, body, collider };
    this.objects.set(collider.handle, object);
    return object;
  }

  addDynamic({ position, rotation = ROTATION, velocity = new Vector3(), mass, shape, metadata, attached = false, shard = false }) {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z).setRotation(rotation)
      .setLinvel(velocity.x, velocity.y, velocity.z).setLinearDamping(.009)
      .setAngularDamping(.11).setCcdEnabled(true).setCanSleep(!attached));
    const collider = this.world.createCollider(shape.setMass(mass).setFriction(.64).setRestitution(.19)
      .setCollisionGroups(shard ? SHARD : attached ? ATTACHED : FREE)
      .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(80), body);
    const object = { ...metadata, body, collider, mass };
    this.objects.set(collider.handle, object);
    return object;
  }

  weld(parent, child, parentAnchor) {
    const info = RAPIER.JointData.fixed(parentAnchor, ROTATION, { x: 0, y: 0, z: 0 }, ROTATION);
    const joint = this.world.createImpulseJoint(info, parent.body, child.body, true);
    joint.setContactsEnabled(false);
    return joint;
  }

  release(part) {
    if (part.joint?.isValid()) this.world.removeImpulseJoint(part.joint, true);
  }

  setFreeCollision(part) {
    part.collider.setCollisionGroups(FREE);
    part.body.wakeUp();
  }

  remove(object) {
    this.objects.delete(object.collider.handle);
    this.world.removeRigidBody(object.body);
  }

  step(onContact) {
    this.world.step(this.queue);
    const contacts = [];
    this.queue.drainContactForceEvents((event) => {
      const a = this.objects.get(event.collider1());
      const b = this.objects.get(event.collider2());
      if (!a || !b) return;
      const direction = vec(event.maxForceDirection());
      const impulse = event.totalForceMagnitude() * STEP;
      let point, depth = Infinity;
      if (impulse >= 85 && (a.part || b.part || a.section || b.section)) {
        this.world.contactPair(a.collider, b.collider, (manifold) => {
          for (let i = 0; i < manifold.numSolverContacts(); i++) {
            const distance = manifold.solverContactDist(i);
            if (distance >= depth) continue;
            depth = distance;
            point = vec(manifold.solverContactPoint(i));
          }
        });
      }
      contacts.push({ a, b, impulse, direction, point });
    });
    for (const contact of contacts) onContact(contact);
  }

  dispose() {
    this.queue.free();
    this.world.free();
  }
}

export { RAPIER };
