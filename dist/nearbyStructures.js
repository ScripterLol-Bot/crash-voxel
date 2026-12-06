import { Box3, Vector3 } from 'three';

const CELL = 240;
const bin = (value) => Math.floor(value / CELL);

// Rendering and destruction state are independent of whether the fixed collider
// is currently in Rapier. Only structures near a moving assembly need a collider.
export class NearbyStructures {
  constructor(physics) {
    this.physics = physics;
    this.cells = new Map();
    this.active = new Set();
    this.wanted = new Set();
    this.window = new Box3();
    this.interest = new Box3();
    this.envelope = new Box3();
    this.point = new Vector3();
    this.end = new Vector3();
  }

  visit(bounds, callback) {
    for (let x = bin(bounds.min.x); x <= bin(bounds.max.x); x++) {
      for (let y = bin(bounds.min.y); y <= bin(bounds.max.y); y++) {
        for (let z = bin(bounds.min.z); z <= bin(bounds.max.z); z++) callback(x + ':' + y + ':' + z);
      }
    }
  }

  add(object, position, size) {
    const center = new Vector3(...position);
    const half = new Vector3(...size).multiplyScalar(.5);
    const bounds = new Box3(center.clone().sub(half), center.add(half));
    object.bounds = bounds;
    this.visit(bounds, (key) => {
      if (!this.cells.has(key)) this.cells.set(key, new Set());
      this.cells.get(key).add(object);
    });
    if (bounds.intersectsBox(this.interest)) {
      this.physics.loadStructure(object);
      this.active.add(object);
    }
  }

  remove(object) {
    this.active.delete(object);
    this.visit(object.bounds, (key) => {
      const cell = this.cells.get(key);
      cell.delete(object);
      if (!cell.size) this.cells.delete(key);
    });
  }

  update(craft, fragments, camera) {
    const envelope = this.envelope.makeEmpty();
    const include = (position, radius, velocity) => {
      const point = this.point.copy(position);
      const end = this.end.copy(point).addScaledVector(velocity, .28);
      envelope.min.x = Math.min(envelope.min.x, point.x - radius, end.x - radius);
      envelope.min.y = Math.min(envelope.min.y, point.y - radius, end.y - radius);
      envelope.min.z = Math.min(envelope.min.z, point.z - radius, end.z - radius);
      envelope.max.x = Math.max(envelope.max.x, point.x + radius, end.x + radius);
      envelope.max.y = Math.max(envelope.max.y, point.y + radius, end.y + radius);
      envelope.max.z = Math.max(envelope.max.z, point.z + radius, end.z + radius);
    };
    envelope.expandByPoint(this.point.copy(craft.root.physics.body.translation()));
    if (camera) envelope.expandByPoint(camera);
    for (const part of craft.parts) {
      if (!part.retired) include(part.entryCenter, part.contactRadius, part.entryVelocity);
    }
    for (const { object, radius } of fragments) include(object.body.translation(), radius ?? 32, object.body.linvel());
    if (this.window.containsBox(envelope)) return;

    // Keeping a larger window avoids activation churn at cell boundaries.
    this.window.copy(envelope).expandByScalar(100);
    const interest = this.interest.copy(this.window).expandByScalar(115);
    this.wanted.clear();
    this.visit(interest, (key) => {
      for (const object of this.cells.get(key) ?? []) {
        if (object.bounds.intersectsBox(interest)) this.wanted.add(object);
      }
    });
    for (const object of this.active) {
      if (this.wanted.has(object)) continue;
      this.physics.unloadStructure(object);
      this.active.delete(object);
    }
    for (const object of this.wanted) {
      if (this.active.has(object)) continue;
      this.physics.loadStructure(object);
      this.active.add(object);
    }
  }
}
