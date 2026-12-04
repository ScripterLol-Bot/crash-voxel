import { BufferGeometry, DoubleSide, Euler, Float32BufferAttribute, MathUtils, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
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

function endCaps(part, edge) {
  let end = -Infinity;
  const shells = [];
  for (const { mesh, rest, transform } of part.skin) {
    const index = mesh.geometry.index;
    if (!index || !mesh.name.includes('pressure_shell')) continue;
    const axial = new Float32Array(rest.count);
    for (let i = 0; i < axial.length; i++) {
      axial[i] = scratch.fromBufferAttribute(rest, i).applyMatrix4(transform).z * edge;
      end = Math.max(end, axial[i]);
    }
    shells.push({ index, axial });
  }
  const caps = [];
  for (const { index, axial } of shells) {
    const faces = [];
    const onCap = (i) => end - axial[index.getX(i)] < .004;
    for (let i = 0; i < index.count; i += 3) {
      if (onCap(i) && onCap(i + 1) && onCap(i + 2)) faces.push(i);
    }
    if (faces.length) caps.push({ index, faces });
  }
  return caps;
}

export function openSeam(tear) {
  tear.mesh.visible = true;
  for (const { index, faces } of tear.caps) {
    for (const i of faces) {
      const edge = index.getX(i);
      index.setX(i + 1, edge);
      index.setX(i + 2, edge);
    }
    index.needsUpdate = true;
  }
}

export function tornSeam(part, edge, material) {
  if (!part.hullPoints) return null;
  const caps = endCaps(part, edge);
  const hull = part.hullPoints;
  let end = -Infinity;
  for (let i = 2; i < hull.length; i += 3) end = Math.max(end, hull[i] * edge);
  const low = new Vector3(Infinity, Infinity, 0);
  const high = new Vector3(-Infinity, -Infinity, 0);
  const reach = Math.max(.10, part.size.z * .065);
  for (let i = 0; i < hull.length; i += 3) {
    if (hull[i + 2] * edge < end - reach) continue;
    scratch.fromArray(hull, i).setZ(0);
    low.min(scratch);
    high.max(scratch);
  }
  const center = low.clone().lerp(high, .5);
  const radius = high.clone().sub(low).multiplyScalar(.5);
  const vertices = [], colors = [], indices = [];
  const count = 26;
  for (let i = 0; i <= count; i++) {
    const tooth = i % count;
    const angle = tooth / count * Math.PI * 2;
    const notch = Math.sin(tooth * 13.73) * .5 + .5;
    const tip = .87 + notch * .17;
    const z = (end + Math.max(.02, part.size.x * .008)) * edge;
    const x = Math.cos(angle) * radius.x, y = Math.sin(angle) * radius.y;
    vertices.push(center.x + x * tip, center.y + y * tip, z,
      center.x + x * (.67 + notch * .11), center.y + y * (.67 + notch * .11), z + edge * notch * reach * .75);
    colors.push(.38, .41, .41, .12, .14, .14);
    if (i) {
      const n = i * 2;
      indices.push(n - 2, n - 1, n, n, n - 1, n + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new Mesh(geometry, material);
  mesh.visible = false;
  part.node.add(mesh);
  part.skin.push({ mesh, rest: geometry.attributes.position.clone(), transform: new Matrix4(), inverse: new Matrix4() });
  return { mesh, caps };
}

export function seamMaterial() {
  return new MeshStandardMaterial({ vertexColors: true, side: DoubleSide, metalness: .35, roughness: .5 });
}

function buckle(point, crush, alpha, min, extent, cant, collapse) {
  const projection = point.dot(alpha);
  const along = (projection - min) / extent;
  const falloff = smoothstep(along, .13, .99);
  side.copy(point).addScaledVector(alpha, -projection);
  const phase = along * (collapse ? 34 : 19) + cant + side.x * .58 + side.y * .46;
  const fold = Math.sin(phase) * (.58 + .42 * Math.sin(phase * .49 + .8));
  const shorten = collapse ? .42 * along + .27 * falloff : .49 * falloff;
  point.addScaledVector(alpha, -extent * shorten * crush);
  point.addScaledVector(side, falloff * crush * (collapse ? -.08 + fold * .47 : -.12 + fold * .25));
  return point;
}

export function setBuckle(part, point, severity, { fold = false, normal } = {}) {
  if (severity <= 0 || !part.hullPoints) return;
  const body = part.physics.body;
  if (!part.crushAxis || (severity > part.largestFold * 1.18)) {
    const direction = point.clone().sub(vec(body.worldCom())).normalize();
    if (normal) direction.multiplyScalar(.42).addScaledVector(normal, -.58);
    if (direction.lengthSq() < .01) direction.set(0, -.35, -1).applyQuaternion(orientation(body));
    part.crushAxis = direction.applyQuaternion(orientation(body).invert()).normalize();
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
  part.collapseCrush ||= fold;
  part.crushTarget = clamp(part.crushTarget + severity, 0, part.collapseCrush ? .98 : part.id === 'nose' ? .94 : .68);
}

export function advanceBuckle(part, dt) {
  if (!part.crushAxis || part.crush >= part.crushTarget - .001) return;
  part.crush = Math.min(part.crushTarget, part.crush + dt * (part.collapseCrush ? 6.2 : 2.25 + part.crushTarget * 2.2));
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
    part.physics.collider.setRestitution(0);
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

function foldedPanel() {
  const panel = new BufferGeometry();
  panel.setAttribute('position', new Float32BufferAttribute([
    -.49, .10, -.48, .05, -.28, -.36, .47, -.15, -.5,
    -.39, .32, .03, -.08, -.29, -.04, .49, -.03, .07,
    -.49, .48, .43, .02, -.24, .5, .35, .21, .33,
  ], 3));
  panel.setAttribute('color', new Float32BufferAttribute([
    .63,.64,.66, .35,.38,.40, .76,.74,.71, .87,.87,.86, .91,.91,.90,
    .73,.74,.78, .48,.53,.55, .88,.88,.86, .59,.61,.62,
  ], 3));
  panel.setIndex([0,1,3,1,4,3,1,2,5,1,5,4,3,4,6,4,7,6,4,5,8,4,8,7]);
  panel.computeVertexNormals();
  return panel;
}

export class AirframeDebris {
  constructor(scene, physics, prepareMaterial, lowQuality) {
    this.total = 0;
    this.seed = 56217;
    const material = new MeshStandardMaterial({ roughness: .55, metalness: .30, side: DoubleSide, vertexColors: true });
    prepareMaterial(material);
    this.pool = new ShardPool(scene, physics, foldedPanel(), material, lowQuality ? 68 : 104);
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

  shed(part, point, severity, time, wet) {
    const body = part.physics.body;
    const desired = severity > .62 ? 8 : 4;
    const count = Math.min(this.pool.free.length, desired);
    if (count <= 0) return;
    const lost = part.physics.mass * (severity > .62 ? .038 : .014) * count / desired;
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

  scatter(part, position, normal, incoming, time, crater, tearing, ground = false, terrain) {
    const body = part.physics.body;
    const linear = vec(body.linvel());
    if (!ground) linear.clampLength(0, incoming.length());
    const angular = vec(body.angvel());
    const pose = orientation(body);
    const drift = incoming.clone().addScaledVector(normal, -incoming.dot(normal) * (crater ? 1 : .32));
    const fuselage = part.role === 'body';
    const count = ground ? (tearing ? (fuselage ? 5 : part.role === 'gear' ? 1 : 3) : (fuselage ? 8 : 4))
      : tearing ? (fuselage ? 2 : 1) : (fuselage ? 5 : part.role === 'gear' ? 1 : 2);
    const surface = part.hullPoints;
    if (fuselage && !tearing) this.pool.makeRoom(2);
    for (let i = 0; i < count; i++) {
      const axis = this.axis.set(this.random() - .5, this.random() - .5, this.random() - .5).normalize();
      const frame = i === 0 || (!tearing && i === 1 && fuselage);
      const size = clamp(part.size.length() * (frame ? .16 : .054 + this.random() * .085), .16, frame ? 3.2 : 1.6);
      this.size.set(size * (1 + this.random() * .24), size * (.25 + this.random() * .42), size * (.68 + this.random() * .58));
      this.position.set(0, 0, 0);
      if (surface) this.position.fromArray(surface, Math.floor(this.random() * surface.length / 3) * 3).applyQuaternion(pose).multiplyScalar(.69);
      this.position.addScaledVector(axis, size * .24).add(position);
      this.velocity.copy(this.position).sub(position).cross(angular).negate().clampLength(0, 14)
        .addScaledVector(linear, ground ? 1 : .79).addScaledVector(drift, ground ? 0 : crater ? .075 : .22)
        .addScaledVector(axis, ground ? 1.5 + this.random() * 4 : 3 + this.random() * 10);
      if (crater && crater.contains(this.position)) {
        // A panel born below the visible bowl would tunnel through the one-sided mesh.
        crater.placeOnSurface(this.position, this.size.y * .46, true);
        this.velocity.y = Math.max(-18, this.velocity.y * .55) + (frame ? 2.0 : 7.5);
      } else if (terrain) {
        const floor = terrain.height(this.position.x, this.position.z) + this.size.y * .65;
        if (this.position.y < floor) {
          this.position.y = floor;
          this.velocity.y = Math.max(this.velocity.y, frame ? 1.2 : 3.7);
        }
      }
      this.rotation.setFromEuler(this.euler.set(this.random() * 3.14, this.random() * 6.28, this.random() * 3.14)).premultiply(pose);
      this.spin.copy(angular).multiplyScalar(.55).addScaledVector(axis, 2 + this.random() * 8);
      const color = ground && i % 3 !== 1 ? (i % 3 ? part.debrisAccent : part.debrisFinish)
        : i % 3 === 0 ? '#dbd2c3' : PANEL_COLORS[i % PANEL_COLORS.length];
      if (!this.pool.spawn(this.position, this.rotation, this.velocity, this.spin, this.size,
        color, .7 + size ** 2 * 26, time, true, crater)) break;
      this.total++;
    }
  }
}
