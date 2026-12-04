import { MathUtils, Vector3 } from 'three';

const { clamp, smoothstep } = MathUtils;
const links = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [-1, 1, 0],
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1]];

// A deformable cage embedded in each airframe section. Plastic changes in the
// cage's bonds persist after a load is removed. The skin and collision hull
// sample the same solved field.
export class CrushLattice {
  constructor(part) {
    this.part = part;
    const min = this.min = new Vector3(Infinity, Infinity, Infinity);
    const max = this.max = new Vector3(-Infinity, -Infinity, -Infinity);
    const sample = new Vector3();
    for (let i = 0; i < part.hullPoints.length; i += 3) {
      sample.fromArray(part.hullPoints, i);
      min.min(sample); max.max(sample);
    }
    const size = max.clone().sub(min).max(new Vector3(.12, .12, .12));
    this.size = size;
    const reference = Math.max(.45, Math.min(size.x, size.y, size.z) * .47);
    this.resolution = [size.x, size.y, size.z].map((span) => clamp(Math.ceil(span / reference), 3, 9));
    this.nodes = [];
    this.bonds = [];
    const [nx, ny, nz] = this.resolution;
    for (let z = 0; z <= nz; z++) for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) {
      const rest = new Vector3(x / nx, y / ny, z / nz).multiply(size).add(min);
      this.nodes.push({ rest, pos: rest.clone(), previous: rest.clone(), target: rest.clone(), load: 0, layer: z });
    }
    for (let z = 0; z <= nz; z++) for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) {
      const a = this.nodes[this.index(x, y, z)];
      for (const [dx, dy, dz] of links) {
        const ix = x + dx, iy = y + dy, iz = z + dz;
        if (ix < 0 || ix > nx || iy < 0 || iy > ny || iz > nz) continue;
        const b = this.nodes[this.index(ix, iy, iz)];
        const length = a.rest.distanceTo(b.rest);
        this.bonds.push({ a, b, length, rest: length, fatigue: 0, broken: false });
      }
    }
    this.delta = new Vector3();
    this.offset = new Vector3();
    this.impact = new Vector3();
    this.fractures = 0;
  }

  index(x, y, z) {
    const [nx, ny] = this.resolution;
    return x + (nx + 1) * (y + (ny + 1) * z);
  }

  step(patches) {
    const { part, size, nodes, delta, impact } = this;
    const [,, nz] = this.resolution;
    const axial = part.role === 'body';
    const radius = Math.max(.13, Math.min(size.x, size.y, size.z) * .5);
    const connected = (item) => item?.role === 'body' && item.physics.joint?.isValid();
    const own = axial && connected(part) ? -Math.sign(part.seamAxis?.z ?? 0) : 0;
    const front = axial && (own < 0 || part.children.some((item) => item.seamAxis?.z < 0 && connected(item)));
    const rear = axial && (own > 0 || part.children.some((item) => item.seamAxis?.z > 0 && connected(item)));
    for (const node of nodes) {
      node.pinned = (front && node.layer === 0) || (rear && node.layer === nz);
      node.load = 0;
      impact.set(0, 0, 0);
      for (const patch of patches) {
        if (patch.progress < .001) continue;
        delta.copy(node.rest).sub(patch.center);
        const along = delta.dot(patch.axis);
        delta.addScaledVector(patch.axis, -along);
        const reach = axial ? Math.min(patch.reach, radius * 2.3) : patch.reach;
        const depth = axial ? Math.min(patch.extent, radius * (part.id === 'nose' ? 3.65 : 2.75)) : patch.extent * .62;
        const lateral = 1 - smoothstep(delta.length(), reach * .17, reach);
        const normal = smoothstep(along, -depth, -depth * .12);
        const amount = lateral * normal * patch.progress;
        node.load = Math.max(node.load, amount);
        // Short, independently buckling bays, with a local inward collapse and
        // alternating lateral folds that preserve each side's silhouette.
        const fold = Math.sin(node.rest.z * 2.4 / radius + node.rest.x / radius * 2.3);
        impact.addScaledVector(patch.axis, -depth * amount * (.49 + patch.fold * .16));
        impact.addScaledVector(delta, (.13 * fold - .23) * amount);
      }
      node.target.copy(node.rest).add(impact.clampLength(0, radius * 2.1));
      if (node.pinned) {
        node.pos.copy(node.rest); node.previous.copy(node.rest);
      } else {
        delta.copy(node.pos).sub(node.previous).multiplyScalar(.29);
        node.previous.copy(node.pos);
        node.pos.add(delta).lerp(node.target, .33);
      }
    }
    // Shorten loaded bonds permanently. Tensile bonds that have accumulated
    // enough damage stop carrying force and expose a local fracture front.
    for (const bond of this.bonds) {
      if (bond.broken) continue;
      const { a, b, length } = bond;
      const local = (a.load + b.load) * .5;
      if (local < .15) continue;
      const ratio = a.pos.distanceTo(b.pos) / bond.rest;
      if (ratio < .90) bond.rest = Math.max(length * .29, bond.rest * (1 - local * .027));
      if (ratio > 1.23) bond.fatigue += (ratio - 1.2) * local;
      if (bond.fatigue > .80) { bond.broken = true; this.fractures++; }
    }
    for (let iteration = 0; iteration < 4; iteration++) {
      for (const { a, b, broken, rest } of this.bonds) {
        if (broken || (a.pinned && b.pinned)) continue;
        delta.copy(b.pos).sub(a.pos);
        const distance = delta.length();
        if (distance < .0001) continue;
        const compliance = .26 - Math.max(a.load, b.load) * .16;
        delta.multiplyScalar((distance - rest) / distance * compliance);
        if (!a.pinned) a.pos.addScaledVector(delta, b.pinned ? 1 : .5);
        if (!b.pinned) b.pos.addScaledVector(delta, a.pinned ? -1 : -.5);
      }
    }
  }

  deform(point) {
    const [nx, ny, nz] = this.resolution;
    const x = clamp((point.x - this.min.x) / this.size.x * nx, 0, nx);
    const y = clamp((point.y - this.min.y) / this.size.y * ny, 0, ny);
    const z = clamp((point.z - this.min.z) / this.size.z * nz, 0, nz);
    const i = Math.min(Math.floor(x), nx - 1), j = Math.min(Math.floor(y), ny - 1), k = Math.min(Math.floor(z), nz - 1);
    const dx = x - i, dy = y - j, dz = z - k;
    const offset = this.offset.set(0, 0, 0);
    for (let c = 0; c < 2; c++) for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) {
      const node = this.nodes[this.index(i + a, j + b, k + c)];
      const weight = (a ? dx : 1 - dx) * (b ? dy : 1 - dy) * (c ? dz : 1 - dz);
      offset.addScaledVector(this.delta.copy(node.pos).sub(node.rest), weight);
    }
    return point.add(offset);
  }
}
