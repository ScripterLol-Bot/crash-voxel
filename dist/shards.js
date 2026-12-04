import { Color, DynamicDrawUsage, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import { RAPIER } from './physics.js';

export class ShardPool {
  constructor(scene, physics, geometry, material, capacity) {
    this.physics = physics;
    this.mesh = new InstancedMesh(geometry, material, capacity);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.mesh.count = 0;
    scene.add(this.mesh);
    const color = new Color();
    this.free = Array.from({ length: capacity }, (_, i) => {
      this.mesh.setColorAt(i, color);
      const object = physics.addDynamic({ position: new Vector3(), mass: 1,
        shape: RAPIER.ColliderDesc.cuboid(.5, .5, .5), shard: true, metadata: { type: 'shard' } });
      return { object, size: new Vector3(), color: new Color(), born: 0 };
    });
    this.mesh.instanceColor.setUsage(DynamicDrawUsage);
    this.active = [];
    this.position = new Vector3();
    this.rotation = new Quaternion();
    this.half = new Vector3();
    this.matrix = new Matrix4();
  }

  spawn(position, rotation, velocity, spin, size, color, mass, time, wreckage = false, crater) {
    if (!this.free.length) return false;
    const item = this.free.pop();
    const { body, collider } = item.object;
    item.size.copy(size);
    item.color.set(color);
    item.born = time;
    item.wreckage = wreckage;
    item.settled = false;
    item.crater = crater;
    this.physics.useCrater(item.object, !!crater?.contains(position, 1.1));
    body.setTranslation(position, false);
    body.setRotation(rotation, false);
    collider.setHalfExtents(this.half.copy(size).multiplyScalar(.5));
    collider.setMass(mass);
    body.recomputeMassPropertiesFromColliders();
    body.setEnabled(true);
    body.setLinvel(velocity, true);
    body.setAngvel(spin, true);
    this.active.push(item);
    return true;
  }

  makeRoom(count) {
    const older = this.active.splice(0, Math.max(0, count - this.free.length));
    for (const item of older) {
      item.object.body.setEnabled(false);
      this.free.push(item);
    }
  }

  sync(time, cameraPosition) {
    let live = 0;
    for (const item of this.active) {
      const { body } = item.object;
      const p = body.translation();
      this.position.set(p.x, p.y, p.z);
      const age = time - item.born;
      if (item.crater && !item.settled) this.physics.useCrater(item.object, item.crater.contains(this.position, 1.12));
      if (item.wreckage && !item.settled && body.isSleeping()) {
        body.setEnabled(false);
        item.settled = true;
      }
      const range = item.wreckage ? 350 : 250;
      if (!item.settled && (age > (item.wreckage ? 16 : 8)
          || (age > 2 && ((!item.wreckage && body.isSleeping()) || this.position.distanceToSquared(cameraPosition) > range ** 2)))) {
        body.setEnabled(false);
        this.free.push(item);
        continue;
      }
      const q = body.rotation();
      this.rotation.set(q.x, q.y, q.z, q.w);
      this.mesh.setMatrixAt(live, this.matrix.compose(this.position, this.rotation, item.size));
      this.mesh.setColorAt(live, item.color);
      this.active[live++] = item;
    }
    this.active.length = this.mesh.count = live;
    if (live) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor.needsUpdate = true;
    }
  }
}
