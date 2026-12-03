import { Color, Euler, MathUtils, Mesh, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { RAPIER, orientation, vec } from './physics.js';

const { clamp, smoothstep } = MathUtils;
const CAP = 100;
const scratch = new Vector3();
const side = new Vector3();

export function recordSkin(node) {
  const local = node.matrixWorld.clone().invert();
  const pieces = [];
  node.traverse((mesh) => {
    if (!mesh.isMesh) return;
    let anchor = mesh;
    while (anchor !== node && !anchor.name.startsWith('A_')) anchor = anchor.parent;
    if (anchor !== node) return;
    const transform = local.clone().multiply(mesh.matrixWorld);
    const inverse = transform.clone().invert();
    const rest = mesh.geometry.getAttribute('position').clone();
    pieces.push({ mesh, rest, transform, inverse });
  });
  return pieces;
}

function buckle(point, crush, alpha, min, extent, cant) {
  const projection = point.dot(alpha);
  const along = (projection - min) / extent;
  const falloff = smoothstep(along, .13, .99);
  side.copy(point).addScaledVector(alpha, -projection);
  point.addScaledVector(alpha, -extent * falloff * crush * .56);
  point.addScaledVector(side, falloff * crush * (.128 + Math.sin(along * 24 + cant) * .19));
  return point;
}

export function setBuckle(part, point, severity) {
  if (severity <= 0 || !part.hullPoints) return;
  const body = part.physics.body;
  if (!part.crushAxis || severity > part.largestFold) {
    const direction = point.clone().sub(vec(body.worldCom())).applyQuaternion(orientation(body).invert());
    if (direction.lengthSq() < .01) direction.set(0, -.35, -1);
    part.crushAxis = direction.normalize();
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < part.hullPoints.length; i += 3) {
      const length = scratch.fromArray(part.hullPoints, i).dot(part.crushAxis);
      min = Math.min(min, length);
      max = Math.max(max, length);
    }
    part.crushStart = min;
    part.crushLength = Math.max(.3, max - min);
    part.largestFold = severity;
  }
  part.crushTarget = clamp(part.crushTarget + severity, 0, part.id === 'nose' ? .94 : .68);
}

export function advanceBuckle(part, dt) {
  if (!part.crushAxis || part.crush >= part.crushTarget - .001) return;
  part.crush = Math.min(part.crushTarget, part.crush + dt * (1.65 + part.crushTarget * 2.2));
  if (part.crush - part.colliderCrush < .17) return;
  const points = new Float32Array(part.hullPoints.length);
  for (let i = 0; i < points.length; i += 3) {
    buckle(scratch.fromArray(part.hullPoints, i), part.crush, part.crushAxis, part.crushStart, part.crushLength, 0).toArray(points, i);
  }
  const replacement = RAPIER.ColliderDesc.convexHull(points);
  if (replacement) {
    part.physics.collider.setShape(replacement.shape);
    part.physics.collider.setMass(part.physics.mass);
    part.physics.collider.setRestitution(.07);
  }
  part.colliderCrush = part.crush;
}

export function drawBuckle(part) {
  if (!part.crushAxis || Math.abs(part.crush - part.drawnCrush) < .016) return;
  for (const { mesh, rest, transform, inverse } of part.skin) {
    const geometry = mesh.geometry;
    const dest = geometry.getAttribute('position');
    for (let i = 0; i < rest.count; i++) {
      scratch.fromBufferAttribute(rest, i).applyMatrix4(transform);
      buckle(scratch, part.crush, part.crushAxis, part.crushStart, part.crushLength, .6).applyMatrix4(inverse);
      dest.setXYZ(i, scratch.x, scratch.y, scratch.z);
    }
    dest.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
  }
  part.drawnCrush = part.crush;
}

function debrisShape(x, y, z, skew) {
  const points = [];
  for (const sy of [-1, 1]) {
    points.push(new Vector3(-x * .76, sy * y, -z * .58), new Vector3(x * .92, sy * y, -z * skew),
      new Vector3(x * skew, sy * y + y * .88, z * .91), new Vector3(-x * .51, sy * y - y * .61, z * .63));
  }
  return points;
}

export class AirframeDebris {
  constructor(scene, physics, prepareMaterial) {
    Object.assign(this, { scene, physics });
    this.active = [];
    this.total = 0;
    this.seed = 56217;
    this.materials = ['#a8a5a1', '#353f43', '#db9a53', '#496077'].map((color, index) => {
      const material = new MeshStandardMaterial({ color: new Color(color), roughness: .61 - index * .09, metalness: .52 });
      prepareMaterial(material);
      return material;
    });
  }

  random() {
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  shed(part, point, severity, time, wet) {
    const body = part.physics.body;
    const count = Math.min(CAP - this.active.length, severity > .62 ? 17 : 7);
    if (count <= 0) return;
    const lost = part.mass * (severity > .62 ? .054 : .018);
    const mass = lost / count;
    const root = vec(body.worldCom());
    const linear = vec(body.linvel());
    const angular = vec(body.angvel());
    const out = point.clone().sub(root).normalize();
    part.physics.mass -= lost;
    part.physics.collider.setMass(part.physics.mass);
    for (let i = 0; i < count; i++) {
      const size = clamp(Math.sqrt(mass) * (.045 + this.random() * .048), .12, 1.28);
      const points = debrisShape(size * (1 + this.random() * 1.4), size * (.12 + this.random() * .24),
        size * (.61 + this.random() * .8), .31 + this.random() * .41);
      const geometry = new ConvexGeometry(points);
      const shape = RAPIER.ColliderDesc.convexHull(new Float32Array(points.flatMap((vertex) => vertex.toArray())));
      const material = this.materials[i % this.materials.length];
      const mesh = new Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      const axis = new Vector3(this.random() - .5, this.random() - .5, this.random() - .5).normalize();
      const position = point.clone().addScaledVector(out, .18 + size * .48).addScaledVector(axis, size * 1.5);
      if (!wet) position.y += size * .36;
      const rotation = new Quaternion().setFromEuler(new Euler(this.random() * 3, this.random() * 5, this.random() * 2));
      const velocity = new Vector3().crossVectors(angular, position.clone().sub(root)).add(linear);
      const scatter = (i % 2 ? -1 : 1) * (2.1 + 5.1 * severity) * (wet ? .58 : 1);
      velocity.addScaledVector(axis, scatter);
      const object = this.physics.addDynamic({ position, rotation, velocity, mass, shape, shard: true,
        metadata: { type: 'airframe-shard' } });
      object.body.setAngvel(angular.clone().addScaledVector(axis, 2.1 + severity * 3.1), true);
      mesh.position.copy(position);
      mesh.quaternion.copy(rotation);
      this.scene.add(mesh);
      this.active.push({ object, mesh, born: time });
      this.total++;
    }
  }

  tick(time) {
    this.active = this.active.filter(({ object, mesh, born }) => {
      if (time - born < 32 || (time - born < 55 && !object.body.isSleeping())) return true;
      this.physics.remove(object);
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      return false;
    });
  }

  sync() {
    for (const { object, mesh } of this.active) {
      mesh.position.copy(vec(object.body.translation()));
      mesh.quaternion.copy(orientation(object.body));
    }
  }
}
