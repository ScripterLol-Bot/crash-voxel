import { Euler, MathUtils, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { RAPIER, orientation, vec } from './physics.js';
import { ShardPool } from './shards.js';

export const CRUMPLED_THRESHOLD = .5;

const { clamp, smoothstep } = MathUtils;
const PANEL_COLORS = ['#a8a5a1', '#353f43', '#db9a53', '#496077'];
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

function buckle(point, crush, alpha, min, extent, cant, collapse) {
  const projection = point.dot(alpha);
  const along = (projection - min) / extent;
  const falloff = smoothstep(along, .13, .99);
  side.copy(point).addScaledVector(alpha, -projection);
  const folds = Math.sin(along * 26 + cant + side.x * .72 + side.y * .54);
  const shorten = collapse ? along * .72 + falloff * .13 : falloff * .56;
  point.addScaledVector(alpha, -extent * shorten * crush);
  point.addScaledVector(side, falloff * crush * (collapse ? .18 + folds * .55 : .13 + folds * .19));
  return point;
}

export function setBuckle(part, point, severity, collapse = false) {
  if (severity <= 0 || !part.hullPoints) return;
  const body = part.physics.body;
  if (!part.crushAxis || (!part.collapseCrush && (collapse || severity > part.largestFold))) {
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
  part.collapseCrush ||= collapse;
  part.crushTarget = clamp(part.crushTarget + severity, 0, part.collapseCrush ? .98 : part.id === 'nose' ? .94 : .68);
}

export function advanceBuckle(part, dt) {
  if (!part.crushAxis || part.crush >= part.crushTarget - .001) return;
  part.crush = Math.min(part.crushTarget, part.crush + dt * (part.collapseCrush ? 7.4 : 1.65 + part.crushTarget * 2.2));
}

export function buckleCollider(part) {
  if (part.crush - part.colliderCrush < .17) return;
  const points = part.buckledHull;
  for (let i = 0; i < points.length; i += 3) {
    buckle(scratch.fromArray(part.hullPoints, i), part.crush, part.crushAxis, part.crushStart, part.crushLength, 0, part.collapseCrush).toArray(points, i);
  }
  const replacement = RAPIER.ColliderDesc.convexHull(points);
  if (replacement) {
    part.physics.collider.setShape(replacement.shape);
    part.physics.collider.setMass(part.physics.mass);
    part.physics.collider.setRestitution(part.collapseCrush ? 0 : .07);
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
      buckle(scratch, part.crush, part.crushAxis, part.crushStart, part.crushLength, .6, part.collapseCrush).applyMatrix4(inverse);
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
    this.total = 0;
    this.seed = 56217;
    const material = new MeshStandardMaterial({ roughness: .62, metalness: .52 });
    prepareMaterial(material);
    this.pool = new ShardPool(scene, physics, new ConvexGeometry(debrisShape(.5, .36, .5, .57)), material, 36);
    this.axis = new Vector3();
    this.position = new Vector3();
    this.velocity = new Vector3();
    this.spin = new Vector3();
    this.size = new Vector3();
    this.rotation = new Quaternion();
    this.euler = new Euler();
  }

  random() {
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  shed(part, point, severity, time, wet, collapse = false) {
    const body = part.physics.body;
    const desired = collapse ? 12 : severity > .62 ? 8 : 4;
    const count = Math.min(this.pool.free.length, desired);
    if (count <= 0) return;
    const lost = part.physics.mass * (collapse ? .11 : severity > .62 ? .038 : .014) * count / desired;
    const mass = lost / count;
    const root = vec(body.worldCom());
    const linear = vec(body.linvel());
    const angular = vec(body.angvel());
    const out = point.clone().sub(root).normalize();
    part.physics.mass -= lost;
    part.physics.collider.setMass(part.physics.mass);
    for (let i = 0; i < count; i++) {
      const size = clamp(Math.sqrt(mass) * (.045 + this.random() * .048), .12, 1.28);
      const axis = this.axis.set(this.random() - .5, this.random() - .5, this.random() - .5).normalize();
      const position = this.position.copy(point).addScaledVector(out, .18 + size * .48).addScaledVector(axis, size * 1.5);
      if (!wet) position.y += size * .36;
      this.rotation.setFromEuler(this.euler.set(this.random() * 3, this.random() * 5, this.random() * 2));
      const velocity = this.velocity.copy(position).sub(root).cross(angular).negate().add(linear);
      const scatter = (i % 2 ? -1 : 1) * (2.1 + 5.1 * severity) * (wet ? .58 : 1);
      velocity.addScaledVector(axis, scatter);
      this.spin.copy(angular).addScaledVector(axis, 2.1 + severity * 3.1);
      this.size.set(size * (1 + this.random()), size * .26, size * (1 + this.random()));
      this.pool.spawn(position, this.rotation, velocity, this.spin, this.size, PANEL_COLORS[i % PANEL_COLORS.length], mass, time);
      this.total++;
    }
  }
}
