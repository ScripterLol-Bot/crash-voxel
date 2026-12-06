import { Color, DynamicDrawUsage, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';

// Tiny flakes only need gravity, tumbling and a terrain contact. Reserving the
// rigid-body solver for structural wreckage keeps this field cheap to render.
export class FragmentField {
  constructor(scene, geometry, material, capacity) {
    this.mesh = new InstancedMesh(geometry, material, capacity);
    this.mesh.name = 'Airframe fragment field';
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.lastSync = -Infinity;
    this.dirty = false;
    this.free = Array.from({ length: capacity }, () => ({ position: new Vector3(), velocity: new Vector3(),
      rotation: new Quaternion(), spin: new Vector3(), size: new Vector3() }));
    this.active = [];
    this.pivot = 0;
    this.seed = 8293;
    this.matrix = new Matrix4();
    this.turn = new Quaternion();
    this.color = new Color();
    scene.add(this.mesh);
  }

  random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  spill({ point, velocity, normal, terrain, crater, count, scale, color, accent, time }) {
    const random = () => this.random();
    this.dirty = true;
    for (let i = 0; i < count; i++) {
      const index = this.free.length ? this.active.length : this.pivot++ % this.active.length;
      const item = this.free.length ? this.free.pop() : this.active[index];
      const size = scale * (.095 + random() ** 1.8 * .58);
      const side = (random() - .5) * scale * 3.5;
      item.position.copy(point).add(new Vector3(side, scale * (.32 + random()), (random() - .5) * scale * 3));
      item.velocity.copy(velocity).multiplyScalar(.46 + random() * .48);
      item.velocity.addScaledVector(normal, 2 + random() * 8.5);
      item.velocity.add(new Vector3(side * (3 + random() * 9), random() * 3, (random() - .5) * scale * 14));
      item.spin.set(random() - .5, random() - .5, random() - .5).normalize();
      item.rotation.setFromAxisAngle(item.spin, random() * Math.PI * 2);
      item.rotationSpeed = 3 + random() * 16;
      item.size.set(size * (1 + random()), size * (.15 + random() * .33), size * (.75 + random() * .85));
      item.terrain = terrain;
      item.crater = crater;
      item.bounces = 0;
      item.asleep = false;
      item.born = time;
      item.last = time;
      this.mesh.setColorAt(index, this.color.set(i % 5 === 0 ? accent : i % 4 === 0 ? '#4a5156' : color));
      this.active[index] = item;
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  sync(time) {
    if (!this.active.length || (time === this.lastSync && !this.dirty)) return;
    this.lastSync = time;
    this.dirty = false;
    const end = this.active.length;
    let first = Infinity, last = -1;
    for (let i = 0; i < end; i++) {
      const item = this.active[i];
      if (item.asleep) continue;
      const dt = Math.min(.2, time - item.last);
      item.last = time;
      const { position, velocity, crater, terrain } = item;
      position.addScaledVector(velocity, dt);
      velocity.multiplyScalar(Math.exp(-dt * 1.37));
      velocity.y -= 9.81 * dt;
      const floor = (crater?.contains(position) ? crater.heightAt(position.x, position.z)
        : terrain.surfaceHeight(position.x, position.z)) + item.size.y * .57;
      if (position.y <= floor) {
        position.y = floor;
        velocity.x *= .65; velocity.z *= .65;
        velocity.y = Math.abs(velocity.y) * .24;
        item.asleep = ++item.bounces >= 4 || velocity.lengthSq() < .9;
      }
      if (time - item.born > 12) item.asleep = true;
      item.rotation.multiply(this.turn.setFromAxisAngle(item.spin, item.rotationSpeed * dt));
      this.mesh.setMatrixAt(i, this.matrix.compose(position, item.rotation, item.size));
      first = Math.min(first, i);
      last = i;
    }
    this.mesh.count = end;
    if (last >= 0) {
      const matrix = this.mesh.instanceMatrix;
      matrix.addUpdateRange(first * 16, (last - first + 1) * 16);
      matrix.needsUpdate = true;
    }
  }
}
