import {
  Box3, Color, DataTexture, LinearFilter, MathUtils, RGBAFormat, RepeatWrapping, Vector3,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { resolveCrashLoad, transmitCrashLoad } from './crashLoads.js';
import { GroundImpact } from './groundImpact.js';
import { GRAVITY, RAPIER, orientation, vec } from './physics.js';
import { CRUMPLED_THRESHOLD, AirframeDebris, advanceBuckle, buckleCollider, drawBuckle, openSeam, recordSkin, seamMaterial, setBuckle, tornSeam } from './airframeDamage.js';

const { clamp, damp } = MathUtils;
const FORWARD = new Vector3(0, 0, -1);
const DOWN = new Vector3(0, -1, 0);
const roles = { center: 'body', forward: 'body', nose: 'body', aft: 'body', canopy: 'canopy', seat: 'seat' };
const weight = { center: .36, forward: .14, nose: .067, aft: .12, canopy: .012, seat: .007, wing: .064, stabilizer: .02, fin: .028, gear: .024, engine: .049 };
const fracture = { body: 1.3, wing: .81, stabilizer: .66, fin: .77, engine: .94, gear: .83, canopy: .6, seat: .6 };
const jointStrength = { nose: .72, forward: 1.16, aft: .95, wing: .88, engine: .83, stabilizer: .68, fin: .72, gear: .72 };
const wingReserve = { vortex: 1.78, wren: 1.95, kestrel: 1.57 };
const scorch = new Color('#211613');

function roleFor(id) {
  if (roles[id]) return roles[id];
  return id.split('_')[0];
}

function nameFor(id) {
  const pretty = id.split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  return { center: 'Center fuselage', forward: 'Forward fuselage', aft: 'Rear fuselage', nose: 'Nose section' }[id] ?? pretty;
}

function surfaceTexture() {
  const size = 512;
  const data = new Uint8Array(size * size * 4);
  let seed = 4371;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = 223 + (seed >>> 29) * 3;
      const seam = (x % 128 < 2 || y % 171 < 2) ? 22 : 0;
      const rivet = (x % 16 < 2 && y % 171 < 4) ? 15 : 0;
      const luminance = grain - seam - rivet;
      data.set([luminance, luminance, luminance, 255], (x + y * size) * 4);
    }
  }
  const map = new DataTexture(data, size, size, RGBAFormat);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.magFilter = map.minFilter = LinearFilter;
  map.needsUpdate = true;
  return map;
}

function collisionShape(node, role, spec, bounds) {
  if (role === 'gear') return { shape: RAPIER.ColliderDesc.ball(spec.radius * .26).setTranslation(0, -spec.radius * .98, 0).setFriction(1) };
  const skin = node.children.find((child) => child.userData.hull);
  if (skin) {
    const positions = [];
    const vertex = new Vector3();
    const inverse = node.matrixWorld.clone().invert();
    skin.traverse((mesh) => {
      const attr = mesh.geometry?.getAttribute('position');
      if (!attr) return;
      const local = inverse.clone().multiply(mesh.matrixWorld);
      const stride = Math.max(1, Math.floor(attr.count / 480));
      for (let i = 0; i < attr.count; i += stride) {
        vertex.fromBufferAttribute(attr, i).applyMatrix4(local).multiplyScalar(.992);
        positions.push(vertex.x, vertex.y, vertex.z);
      }
    });
    const hullPoints = new Float32Array(positions);
    const hull = RAPIER.ColliderDesc.convexHull(hullPoints);
    if (hull) return { shape: hull, hullPoints };
  }
  const size = bounds.getSize(new Vector3()).multiplyScalar(.48);
  const center = bounds.getCenter(new Vector3()).sub(node.position);
  return { shape: RAPIER.ColliderDesc.cuboid(Math.max(.12, size.x), Math.max(.12, size.y), Math.max(.12, size.z))
    .setTranslation(center.x, center.y, center.z) };
}

export async function loadAircraft({ scene, physics, spec, spawn, prepareMaterial, effects, lowQuality, onEvent }) {
  const { scene: model } = await new GLTFLoader().loadAsync(new URL('./assets/' + spec.id + '.glb', import.meta.url).href);
  model.updateMatrixWorld(true);
  const nodes = [];
  model.traverse((node) => { if (node.name.startsWith('P_')) nodes.push(node); });
  const aircraft = new Aircraft({ scene, physics, spec, spawn, effects, prepareMaterial, onEvent, lowQuality });
  const totalWeight = nodes.reduce((total, node) => {
    const id = node.name.slice(2);
    return total + (weight[id] ?? weight[roleFor(id)]);
  }, 0);
  const surface = lowQuality ? null : surfaceTexture();
  for (const node of nodes) {
    const id = node.name.slice(2);
    const role = roleFor(id);
    const bounds = new Box3().setFromObject(node);
    const { shape, hullPoints } = collisionShape(node, role, spec, bounds);
    const skin = hullPoints ? recordSkin(node) : [];
    const offset = node.getWorldPosition(new Vector3());
    const controls = [];
    const materials = new Map();
    node.traverse((child) => {
      if (child.name.startsWith('A_')) controls.push(child);
      if (!child.isMesh) return;
      child.castShadow = true;
      child.receiveShadow = true;
      const materialList = Array.isArray(child.material) ? child.material : [child.material];
      const copies = materialList.map((material) => {
        if (!materials.has(material)) {
          const copy = material.clone();
          if (surface && material.metalness > .34 && child.geometry.hasAttribute('uv')) {
            copy.roughnessMap = surface;
            copy.bumpMap = surface;
            copy.bumpScale = .032;
          }
          materials.set(material, { copy, original: copy.color.clone() });
          prepareMaterial(copy);
        }
        return materials.get(material).copy;
      });
      child.material = Array.isArray(child.material) ? copies : copies[0];
    });
    scene.add(node);
    const mass = spec.mass * (weight[id] ?? weight[role]) / totalWeight;
    const physicsObject = physics.addDynamic({
      position: offset.clone().add(spawn), mass, shape,
      velocity: new Vector3(0, 0, -spec.trimSpeed), attached: true, metadata: { type: 'aircraft' },
    });
    const size = bounds.getSize(new Vector3());
    const part = { id, role, name: nameFor(id), offset, node, controls, materials, physics: physicsObject,
      size, hullPoints, skin, mass, contactRadius: size.length() * .51, dragArea: Math.max(.35, size.x * size.y), health: 1, attached: true, burning: false, burnAge: 0,
      fuel: role === 'engine' ? .55 : role === 'wing' && id.includes('inner') ? 1 : 0,
      debrisFinish: spec.finish, debrisAccent: spec.accent,
      entryVelocity: new Vector3(), entrySpin: new Vector3(), entryCenter: new Vector3(), jointLoad: 0, power: 0,
      buckledHull: hullPoints ? new Float32Array(hullPoints.length) : undefined,
      impactAt: -10, stress: 0, crush: 0, crushTarget: 0, colliderCrush: 0, drawnCrush: 0, sheds: 0,
      aeroLoad: 0, children: [] };
    physicsObject.part = part;
    aircraft.parts.push(part);
    aircraft.byId.set(id, part);
  }
  aircraft.root = aircraft.byId.get('center');
  if (!aircraft.root) throw new Error('Aircraft is missing its center fuselage.');
  const tornMetal = seamMaterial();
  prepareMaterial(tornMetal);
  for (const part of aircraft.parts) {
    if (part === aircraft.root) continue;
    const [role, subtype, side] = part.id.split('_');
    let parentId = 'center';
    if (role === 'nose' || role === 'canopy' || role === 'seat') parentId = 'forward';
    if (role === 'fin' || role === 'stabilizer') parentId = 'aft';
    if (role === 'wing' && subtype === 'outer') parentId = 'wing_inner_' + side;
    if (role === 'engine') {
      if (subtype === 'front') parentId = 'nose';
      else if (spec.id === 'vortex' || spec.rearEngines) parentId = 'aft';
      else parentId = 'wing_' + (side === '2' ? 'outer_' : 'inner_') + subtype;
    }
    if (role === 'stabilizer' && spec.tTail) parentId = 'fin';
    if (role === 'gear' && subtype === 'nose') parentId = 'forward';
    const parent = aircraft.byId.get(parentId) ?? aircraft.root;
    part.parent = parent;
    parent.children.push(part);
    const arm = parent.offset.clone().sub(part.offset);
    const mount = part.node.userData.mountAnchor;
    part.jointAnchor = Array.isArray(mount) && mount.length === 3
      ? new Vector3(mount[0], mount[2], -mount[1])
      : arm.clone().clamp(part.size.clone().multiplyScalar(-.34), part.size.clone().multiplyScalar(.34));
    part.parentAnchor = part.jointAnchor.clone().sub(arm);
    part.physics.joint = physics.weld(parent.physics, part.physics, part.parentAnchor, part.jointAnchor);
    if (part.role === 'body' && parent.role === 'body') {
      part.seamAxis = new Vector3(0, 0, Math.sign(part.offset.z - parent.offset.z));
      part.seamTravel = Math.min(part.size.z, parent.size.z) * .24;
      const edge = part.seamAxis.z;
      part.tear = [tornSeam(part, -edge, tornMetal), tornSeam(parent, edge, tornMetal)].filter(Boolean);
    }
    if (part.role === 'gear') {
      // Sensor colliders retain the mass on retracted, welded gear.
      part.physics.collider.setSensor(true);
    }
  }
  aircraft.sync(0, false, 0);
  return aircraft;
}

class Aircraft {
  constructor({ scene, physics, spec, spawn, effects, prepareMaterial, onEvent, lowQuality }) {
    Object.assign(this, { scene, physics, spec, spawn, effects, onEvent });
    this.parts = [];
    this.byId = new Map();
    this.flapSetting = this.flaps = 0;
    this.gearGoal = this.gear = 0;
    this.brakeGoal = this.airbrake = 0;
    this.elevator = this.rudder = this.aileron = 0;
    this.ramp = this.rampGoal = 0;
    this.wrecked = false;
    this.firstImpact = false;
    this.contactCount = 0;
    this.debris = new AirframeDebris(scene, physics, prepareMaterial, lowQuality);
    this.groundImpact = new GroundImpact(spec);
    this.buckleCursor = this.colliderCursor = this.nextHullUpdate = 0;
  }

  get runningEngines() {
    let count = 0;
    for (const part of this.parts) {
      if (part.role === 'engine' && part.attached && !part.failed) count++;
    }
    return count;
  }

  control(action) {
    if (this.wrecked) return;
    if (action === 'gear' && !this.gearJammed) this.gearGoal = 1 - this.gearGoal;
    if (action === 'flaps') this.flapSetting = (this.flapSetting + 1) % 4;
    if (action === 'brake') this.brakeGoal = 1 - this.brakeGoal;
    if (action === 'special' && this.spec.special === 'ramp') this.rampGoal = 1 - this.rampGoal;
    if (action === 'special' && this.spec.special === 'canopy') {
      for (const [id, speed] of [['canopy', 15], ['seat', 10]]) {
        const part = this.byId.get(id);
        if (!part?.attached) continue;
        part.ejected = true;
        this.detach(part);
        const up = new Vector3(id === 'canopy' ? -.27 : .23, 1, .14).applyQuaternion(orientation(this.root.physics.body));
        part.physics.body.applyImpulse(up.multiplyScalar(part.mass * speed), true);
      }
    }
  }

  actuate(command, dt) {
    this.flaps = damp(this.flaps, this.flapSetting / 3, 3.0, dt);
    this.gear = damp(this.gear, this.gearGoal, 2.7, dt);
    this.airbrake = damp(this.airbrake, this.brakeGoal, 5.2, dt);
    const authority = this.wrecked ? 0 : this.controlsFailed ? .42 : 1;
    this.elevator = damp(this.elevator, command.pitch * authority, 13, dt);
    this.rudder = damp(this.rudder, command.yaw * authority, 10, dt);
    this.aileron = damp(this.aileron, command.roll * authority, 9 + this.spec.roll * 5, dt);
    this.ramp = damp(this.ramp, this.rampGoal, 2, dt);
    this.contactCount = 0;
  }

  suspension(environment, command) {
    if (this.gear < .90 || this.wrecked) return;
    const radius = this.spec.radius;
    const travel = radius * .66;
    const tire = radius * .24;
    for (const part of this.parts) {
      if (part.role !== 'gear' || !part.attached) continue;
      const body = part.physics.body;
      const q = orientation(body);
      const down = DOWN.clone().applyQuaternion(q);
      const hub = vec(body.translation());
      if (down.y > -.43) continue;
      const extension = radius * .99;
      const ray = new RAPIER.Ray(hub, down);
      const hit = this.physics.world.castRayAndGetNormal(ray, extension + tire, true, undefined, undefined, undefined, body,
        (collider) => this.physics.objects.get(collider.handle)?.type === 'terrain');
      part.compression = 0;
      if (!hit) continue;
      this.contactCount++;
      const normal = vec(hit.normal);
      const contact = hub.clone().addScaledVector(down, hit.timeOfImpact);
      const velocity = new Vector3().crossVectors(vec(body.angvel()), contact.clone().sub(vec(body.worldCom())))
        .add(vec(body.linvel()));
      const inwardSpeed = -velocity.dot(normal);
      const weightPerWheel = this.spec.mass * GRAVITY * (part.id === 'gear_nose' ? .16 : .42);
      const compression = clamp(extension + tire - hit.timeOfImpact, 0, travel);
      const spring = weightPerWheel * 1.94 / travel;
      const load = clamp(compression * spring + inwardSpeed * spring * .095, 0, weightPerWheel * 4.2);
      const forward = new Vector3(0, 0, -1).applyQuaternion(q);
      forward.addScaledVector(normal, -forward.dot(normal)).normalize();
      if (part.id === 'gear_nose') {
        forward.applyAxisAngle(normal, -command.yaw * .38);
      }
      const across = new Vector3().crossVectors(forward, normal);
      const side = clamp(-velocity.dot(across) * weightPerWheel * .22, -load * .86, load * .86);
      const roll = clamp(-velocity.dot(forward) * weightPerWheel * (command.wheelBrake ? .12 : .003), -load * .72, load * .72);
      body.addForceAtPoint(normal.clone().multiplyScalar(load).addScaledVector(across, side).addScaledVector(forward, roll), contact, true);
      part.compression = compression;
      if (compression >= travel * .93 && inwardSpeed > 7.8) {
        const surface = this.physics.objects.get(hit.collider.handle)?.surface ?? environment.airportSurface?.(contact) ?? 'Ground';
        this.hit(part, inwardSpeed * part.mass * .78, contact, environment.time, false, { velocity, normal, surface });
      }
    }
  }

  detach(part, failure, time) {
    if (part === this.root || !part.physics.joint?.isValid()) return;
    this.physics.release(part.physics);
    const disown = (item) => {
      if (!item.attached) return;
      item.attached = false;
      this.physics.setFreeCollision(item.physics);
      if (item.role === 'gear') item.physics.collider.setSensor(false);
      for (const child of item.children) disown(child);
    };
    disown(part);
    if (failure) {
      const body = part.physics.body;
      const anchor = part.jointAnchor.clone().applyQuaternion(orientation(body)).add(vec(body.translation()));
      if (!failure.water) this.effects.impact(anchor, clamp(.28 + failure.shock / 75, .28, 1.25), 'break');
      part.tear?.forEach(openSeam);
    }
    if (time !== undefined) this.onEvent?.({ type: 'separation', section: part.name, time });
  }

  hit(part, impulse, position, time, water, contact = {}) {
    if (part.retired) return;
    const relative = contact.relative ?? contact.velocity ?? vec(part.physics.body.linvel());
    const normal = contact.normal ?? relative.clone().normalize().negate();
    const load = resolveCrashLoad(part, this.spec.mass,
      impulse, contact.normalImpulse, relative, normal, water);
    const { speed, normalSpeed, slideSpeed, shock } = load;
    const penetration = contact.penetration ?? 0;
    if (!Number.isFinite(shock)) return;
    const ground = !water && contact.solid && !contact.structure && normal.y > .30;
    if (ground) {
      if (!this.breakup && !this.towerEntry) this.groundImpact.sample(part, load, position, normal, relative, time, contact);
      if (shock > 4.5) part.groundStrike = { time, point: position.clone(), normal: normal.clone(), shock };
      const trace = this.groundImpact.trace(part, load, position, time);
      if (trace) {
        this.effects.skidTrail(position, normal, relative, trace.strength, contact.paved);
        if (trace.from && normal.y > .65) contact.terrain?.skidMarks.add(trace.from, position, clamp(part.size.y * .65, .24, 3.6));
      }
    }
    if (part.remnant) return;
    // A blocked cut can hit a solid core cell in the same tick that a façade
    // cell broke. The damage cooldown must not suppress solid contact damping.
    if (contact.frangible && normalSpeed > 13 && shock > 6 && part.role !== 'gear') {
      this.absorbRebound(part, normal, normalSpeed, time);
    }
    const towerWing = part.role === 'wing' && (contact.frangible || penetration > 0);
    if (!penetration && time < part.impactAt + .05) return;
    if (shock < 4.2 && !penetration) {
      if (!water && slideSpeed > 9 && impulse > part.physics.mass * .18 && time > (part.scrapeAt ?? -10) + .13) {
        part.scrapeAt = time;
        this.effects.contactBurst(position, normal, relative, clamp(slideSpeed / 85, .18, .85),
          contact.solid && !contact.structure ? 'ground-scrape' : 'scrape');
      }
      return;
    }
    part.impactAt = time;
    const details = { type: 'contact', time, impulse, inward: normalSpeed,
      section: part.name, surface: water ? 'Water' : contact.surface ?? 'Ground',
      speed: (contact.velocity ?? relative).length(), pitch: Math.asin(clamp(this.entryForward?.y ?? 0, -1, 1)) * 180 / Math.PI,
      direction: relative.clone(), normal: normal.clone(), water, penetration, peripheral: part.role === 'wing',
    };
    const towerEntry = part === this.towerEntry?.part && penetration > 0 && !this.towerEntry.reported;
    if (part.attached && (penetration || shock >= (part.role === 'gear' ? 11 : 8)) && (!this.firstImpact || towerEntry)) {
      this.firstImpact = true;
      if (towerEntry) this.towerEntry.reported = true;
      const cameraStrength = penetration ? Math.max(shock / 32, Math.min(.86, normalSpeed / 160)) : shock / 32;
      this.effects.majorImpact(position, Math.min(1.25, cameraStrength), details);
    }
    if (shock >= 7 || penetration) this.onEvent?.(details);
    if (penetration) this.onEvent?.({ type: 'breach', section: part.name, cells: penetration, time });
    if (!water && !penetration) this.effects.contactBurst(position, normal, relative, clamp(shock / 37, .15, 1.32),
      contact.structure ? 'structure' : contact.solid ? 'ground' : 'metal');
    if (!water && contact.structure && contact.solid && !contact.frangible && part.role !== 'gear' && normalSpeed > 24 && shock > 22) {
      this.absorbRebound(part, normal, normalSpeed, time);
    }
    const hit = { point: position, normal, speed, shock: towerWing && !penetration ? Math.min(shock, 19 + normalSpeed * .31) : shock,
      due: time, water, direct: true, penetration, ground, structure: contact.structure };
    this.absorbLoad(part, hit, time);
    const transmitted = towerWing ? hit.shock * .34
      : ground && part.role === 'wing' ? hit.shock * (part.id.includes('outer') ? .65 : .83) : hit.shock;
    if (transmitted >= 15) transmitCrashLoad(part, { ...hit, shock: transmitted }, this.spec.length);
  }

  beginGroundEntry(entry, time) {
    const { part, point, normal, incoming, normalSpeed, terrain, paved } = entry;
    const steep = this.entryForward?.y < -.48 && normalSpeed > this.spec.trimSpeed * .70;
    const strength = clamp(.53 + incoming.length() / this.spec.trimSpeed * .40, .65, 1.5);
    const crater = steep && terrain && !terrain.isSubmerged(point) ? terrain.crater : undefined;
    if (crater) {
      crater.excavate(point, incoming, this.spec.length, strength, paved);
      for (const item of this.parts) {
        if (!item.attached || item.retired) continue;
        item.groundEntry = true;
        this.physics.useCrater(item.physics, crater.contains(item.physics.body.translation(), 1.05));
      }
    }
    this.groundEntry = { ...entry, crater, time, strength, fires: 0 };
    this.startBreakup(point, normal, incoming, time, crater);
    if (crater) {
      this.effects.catastrophicBurst(point, normal, incoming, strength, true);
      this.groundEntry.burstAt = time;
      this.onEvent?.({ type: 'ground-explosion', section: part.name, time });
    }
  }

  startBreakup(point, normal, incoming, time, crater) {
    if (this.breakup) return false;
    this.wrecked = true;
    this.debris.pool.makeRoom(40);
    const direction = incoming.clone().normalize();
    this.breakup = { point: point.clone(), normal: normal.clone(), incoming: incoming.clone(), crater, direction,
      ground: !!this.groundEntry };
    for (const item of this.parts) {
      if (item.ejected || item.retired) continue;
      const offset = vec(item.physics.body.translation()).sub(point);
      if (crater ? !item.groundEntry : !item.attached && offset.length() > this.spec.length * .54) continue;
      const distance = Math.max(0, -offset.dot(direction));
      item.crushAfter = time + Math.min(.55, distance / Math.max(22, incoming.length() * .78));
      item.tearAfter = item.crushAfter + .12;
    }
    this.onEvent?.({ type: 'fragmentation', time });
    return true;
  }

  fragment(part, time) {
    const { incoming, normal, crater } = this.breakup;
    const position = vec(part.physics.body.translation());
    this.debris.scatter(part, position, normal, incoming, time, crater, false, this.breakup.ground, this.groundEntry?.terrain);
    this.effects.fragmentCloud(position, normal, incoming, Math.min(1.5, .5 + part.size.length() * .026), !!crater);
    this.physics.release(part.physics);
    for (const child of part.children) this.detach(child, undefined, time);
    part.physics.body.setEnabled(false);
    part.node.visible = part.attached = part.burning = false;
    part.retired = true;
    part.health = 0;
    part.crush = 1;
  }

  advanceFragment(part, time) {
    if (part.remnant || part.crushAfter === undefined || time < part.crushAfter) return false;
    if (this.breakup.ground) return this.advanceGroundFragment(part, time);
    const { point, normal, direction, incoming } = this.breakup;
    const body = part.physics.body;
    const position = vec(body.translation());
    const nearImpact = position.clone().sub(point).dot(direction) > -part.size.length() * .43;
    const stoppedNearby = time > part.tearAfter + .17 && vec(body.linvel()).lengthSq() < 16 ** 2
      && position.distanceToSquared(point) < (this.spec.length * .52) ** 2;
    const arriving = nearImpact || stoppedNearby;
    if (part.crushStarted === undefined && (arriving || part.attached)) {
      part.crushStarted = time;
      const crease = position.clone().addScaledVector(direction, part.size.length() * .44);
      setBuckle(part, crease, .89, { fold: true, normal });
      part.health = Math.min(part.health, .46);
    }
    if (part.crushStarted === undefined) return false;
    if (part.torn === undefined && time >= part.tearAfter && (arriving || time - part.crushStarted >= .19)) {
      part.torn = time;
      if (part !== this.root) this.detach(part, undefined, time);
      part.tear?.forEach(openSeam);
      this.debris.scatter(part, position, normal, incoming, time, undefined, true);
      this.effects.fragmentCloud(position, normal, incoming, Math.min(1.15, part.size.length() * .09), false);
    }
    if (part.torn !== undefined && time >= part.torn + (part.role === 'body' ? .24 : .15)) {
      if (part.role === 'body') {
        this.leaveFuselageWreckage(part, time);
        return false;
      }
      this.fragment(part, time);
      return true;
    }
    return false;
  }

  advanceGroundFragment(part, time) {
    const entry = this.groundEntry;
    const { point, direction, incoming, crater } = this.breakup;
    const body = part.physics.body;
    const position = vec(body.translation());
    const velocity = vec(body.linvel());
    const strike = part.groundStrike;
    const onSurface = strike && time - strike.time < .5;
    const surface = entry.terrain?.surfaceHeight(position.x, position.z) ?? point.y;
    const inBowl = crater?.contains(position, 1.09) && position.y < crater.center.y + part.size.length() * .27;
    const trailing = position.clone().sub(point).dot(direction) > -part.size.length() * .63;
    const low = position.y - surface < part.size.y * .72 + 1.3;
    const strained = part.attached && trailing && (part.jointLoad > .40 || part.health < .75 || low);
    if (part.crushStarted === undefined && (onSurface || inBowl || strained || part === entry.part)) {
      part.crushStarted = time;
      const normal = strike?.normal ?? entry.normal;
      const crease = strike?.point ?? position.clone().addScaledVector(direction, part.size.z * .42);
      const buckle = clamp(.54 + entry.severity * .30 + (strike?.shock ?? 0) * .012, .61, 1.15);
      setBuckle(part, crease, buckle, { fold: true, normal });
      part.health = Math.min(part.health, .54);
      if (part.role !== 'gear') this.effects.skidTrail(crease, normal, velocity, entry.strength, entry.paved);
    }
    if (part.crushStarted === undefined) return false;
    const age = time - part.crushStarted;
    if (part.torn === undefined && age >= (part.role === 'body' ? .13 : .09)) {
      part.torn = time;
      if (part !== this.root) this.detach(part, undefined, time);
      part.tear?.forEach(openSeam);
      const normal = strike?.normal ?? entry.normal;
      this.debris.scatter(part, position, normal, incoming, time, crater, true, true, entry.terrain);
      this.effects.fragmentCloud(position, normal, velocity, Math.min(1.25, part.size.length() * .075), true);
      if ((part.fuel > .08 || part === entry.part) && (onSurface || low || inBowl) && entry.fires < 8) {
        const fire = strike?.point.clone() ?? position.clone().setY(surface + .36);
        if (inBowl) crater.placeOnSurface(fire, .48);
        this.effects.wreckFire(fire, this.spec.radius * .48 + entry.strength, time);
        entry.fires++;
        if (entry.burstAt === undefined) {
          entry.burstAt = time;
          this.effects.groundFlare(fire, normal, velocity, entry.strength);
          this.onEvent?.({ type: 'ground-explosion', section: part.name, time });
        }
      }
    }
    if (part.torn === undefined || time - part.torn < (part.role === 'body' ? .33 : .14)) return false;
    if (!crater && (part.role === 'body' || part.role === 'engine' || part.role === 'wing' && part.id.includes('inner'))) {
      this.leaveFuselageWreckage(part, time);
      return false;
    }
    this.fragment(part, time);
    return true;
  }

  leaveFuselageWreckage(part, time) {
    const { body, collider } = part.physics;
    const { incoming, normal } = this.breakup;
    this.debris.scatter(part, vec(body.translation()), normal, incoming, time, undefined, true, this.breakup.ground, this.groundEntry?.terrain);
    this.physics.release(part.physics);
    for (const child of part.children) this.detach(child, undefined, time);
    part.remnant = true;
    part.attached = false;
    part.health = 0;
    part.crashLoad = part.releaseAt = part.failure = undefined;
    this.physics.setFreeCollision(part.physics);
    collider.setRestitution(0);
    body.setAngularDamping(this.breakup.ground ? .23 : .68);
    body.setLinearDamping(this.breakup.ground ? .065 : .29);
  }

  absorbRebound(part, normal, normalSpeed, time) {
    if (time < (this.reboundAt ?? -10) + .065) return;
    const assembly = part.attached ? this.parts : [part];
    let momentum = 0, mass = 0;
    for (const item of assembly) {
      if (part.attached && !item.attached) continue;
      const weight = item.physics.mass;
      momentum += weight * vec(item.physics.body.linvel()).dot(normal);
      mass += weight;
    }
    // Remove only the bulk speed leaving the contact. Sliding, rotation and relative
    // motion across the seams remain with the solver.
    const rebound = momentum / mass - normalSpeed * .032;
    if (rebound <= 0) return;
    for (const item of assembly) {
      if (part.attached && !item.attached) continue;
      item.physics.body.applyImpulse(normal.clone().multiplyScalar(-rebound * item.physics.mass), true);
    }
    this.reboundAt = time;
  }

  absorbLoad(part, hit, time) {
    const { point, normal, shock, speed, water, direct } = hit;
    const cuttingWing = direct && hit.penetration && part.role === 'wing';
    const wingScale = part.role === 'wing' && !hit.structure && !cuttingWing ? wingReserve[this.spec.id] ?? 1 : 1;
    const strength = fracture[part.role] * this.spec.durability * wingScale;
    const damage = Math.min(1.12, .47 * (shock / (29 * strength)) ** 1.25
      + (cuttingWing ? Math.min(.42, hit.penetration * shock * .022) : 0));
    const body = part.physics.body;
    const center = vec(body.worldCom());
    const crease = direct ? point : center.clone().addScaledVector(normal, -Math.max(.55, part.size.z * .28));
    this.damagePart(part, damage, crease, time, water, shock, speed, normal, hit.ground);
    if (!part.physics.joint?.isValid()) return;
    const rotation = orientation(body);
    const anchor = part.jointAnchor.clone().applyQuaternion(rotation).add(vec(body.translation()));
    const moment = clamp(point.clone().sub(anchor).cross(normal).length() / Math.max(.6, part.size.length() * .52), 0, 1);
    const axial = part.seamAxis ? Math.abs(part.seamAxis.clone().applyQuaternion(rotation).dot(normal)) : 0;
    const strengthAtJoint = (jointStrength[part.id] ?? jointStrength[part.role] ?? .82) * this.spec.durability * wingScale;
    part.jointLoad += (shock / (cuttingWing ? 23 : 33)) * (.55 + .43 * moment + .21 * axial) / strengthAtJoint;
    if (!part.yield && !water && axial > .64 && part.jointLoad > .78 && part.seamTravel > .12) {
      const joint = this.physics.yieldSeam(part.parent.physics, part.physics, part.parentAnchor,
        part.jointAnchor, part.seamAxis, part.seamTravel);
      part.yield = { joint, max: .025, since: time };
      this.onEvent?.({ type: 'yield', section: part.name, time });
    }
    if (cuttingWing) {
      part.sparDamage = (part.sparDamage ?? 0) + Math.min(.78, hit.penetration * .132 + shock * .025) * (.77 + .40 * moment);
    }
    if (part.jointLoad > 1.20 || part.health < .23 || part.sparDamage >= 1) {
      if (!part.failure || shock > part.failure.shock) part.failure = hit;
      part.releaseAt ??= time + (part.yield ? .17 : hit.ground && part.role === 'wing' ? .105 : .035);
    }
  }

  advanceSeam(part, time) {
    if (!part.yield?.joint.isValid()) return;
    const parent = part.parent.physics.body;
    const body = part.physics.body;
    const q = orientation(parent);
    const a = part.parentAnchor.clone().applyQuaternion(q).add(vec(parent.translation()));
    const b = part.jointAnchor.clone().applyQuaternion(orientation(body)).add(vec(body.translation()));
    const travel = b.sub(a).dot(part.seamAxis.clone().applyQuaternion(q));
    const limit = clamp(travel + .025, -part.seamTravel + .005, part.yield.max);
    if (limit < part.yield.max - .018) {
      part.yield.max = limit;
      part.yield.joint.setLimits(-part.seamTravel, limit);
    }
    if (part.failure && time - part.yield.since > .028 && travel < -part.seamTravel * .78) part.releaseAt = time;
  }

  damagePart(part, damage, point, time, water, shock, speed, normal, ground) {
    part.health = clamp(part.health - damage, 0, 1);
    if (part.role !== 'gear') setBuckle(part, point, damage * (part.id === 'nose' ? 1.05 : .83), {
      fold: part.role === 'body' && damage > .36, normal,
    });
    if (!this.breakup && damage >= .25 && part.sheds < 2 && part.role !== 'gear') {
      this.debris.shed(part, point, clamp(damage, 0, 1), time, water);
      part.sheds++;
    }
    const ignition = part.role === 'engine' ? 17 - 7 * part.power : 14;
    if (!water && part.fuel > .08 && shock > ignition && speed > 14 && part.health < .49) {
      this.ignite(part, point, clamp(shock * .019 * (.65 + part.fuel * .35), .35, 1.1), time,
        shock > 23 && !ground && !this.groundEntry && !this.towerEntry);
    }
    if (this.root.health < .27) this.wrecked = true;
  }

  ignite(part, point, strength, time, flash) {
    if (!part.burning) this.onEvent?.({ type: 'fire', time, section: part.name });
    part.burning = true;
    if (flash && !part.flashed) {
      part.flashed = true;
      this.effects.blast(point, strength);
    }
  }

  structure(dt, load, time, environment) {
    if (!this.breakup && !this.towerEntry) {
      const entry = this.groundImpact.take(time);
      if (entry) this.beginGroundEntry(entry, time);
    }
    const crater = this.groundEntry?.crater;
    for (const part of this.parts) {
      if (part.retired) continue;
      if (crater && part.groundEntry) {
        this.physics.useCrater(part.physics, crater.contains(part.physics.body.translation(), 1.05));
      }
      if (this.breakup && this.advanceFragment(part, time)) continue;
      if (part.crashLoad && time >= part.crashLoad.due) {
        const hit = part.crashLoad;
        part.crashLoad = undefined;
        this.absorbLoad(part, hit, time);
      }
      this.advanceSeam(part, time);
      const previousCrush = part.crush;
      advanceBuckle(part, dt);
      if (previousCrush < CRUMPLED_THRESHOLD && part.crush >= CRUMPLED_THRESHOLD) this.onEvent?.({ type: 'crushed', section: part.name, time });
      if (part.releaseAt !== undefined && time >= part.releaseAt) {
        this.detach(part, part.failure, time);
        part.releaseAt = part.failure = undefined;
      }
      if (!part.attached) part.detachedAt ??= time;
      part.jointLoad *= Math.exp(-dt * .94);
      if (part.attached && part !== this.root && !this.wrecked) {
        const localLoad = part.aeroLoad / (part.mass * GRAVITY);
        const reserve = part.role === 'wing' ? wingReserve[this.spec.id] ?? 1 : 1;
        const limit = (part.role === 'wing' ? 10 : 11) * this.spec.durability * reserve;
        const stress = Math.max(0, (Math.max(localLoad, Math.abs(load)) - limit) / limit);
        part.stress = clamp(part.stress + (stress - .20) * dt, 0, 10);
        if (part.stress > .22) {
          part.health = clamp(part.health - part.stress * dt * .64, 0, 1);
          if (part.stress > .68) setBuckle(part, vec(part.physics.body.translation()).add(new Vector3(0, -part.size.y, 0)), dt * .38);
          if (part.health < .24) this.detach(part, { shock: part.stress * 10, water: false }, time);
        }
      }
      if (part.burning) {
        const p = vec(part.physics.body.translation());
        if (environment.isSubmerged(p) || part.fuel <= 0) {
          part.burning = false;
          continue;
        }
        part.burnAge += dt;
        part.fuel -= dt * .069;
        part.health = Math.max(0, part.health - dt * .021);
        this.effects.burn(part.id, p, vec(part.physics.body.linvel()), dt, part.burnAge, this.spec.radius);
        if (part.burnAge > 5 && part.health < .19 && part.attached) this.detach(part, undefined, time);
      } else if (part.fuel > 0 && part.health < .76 && part.role === 'wing' && (time % .15) < dt) {
        part.fuel -= .004;
        this.effects.leak(vec(part.physics.body.translation()), vec(part.physics.body.linvel()), this.spec.radius);
      }
    }
    if (time < this.nextHullUpdate) return;
    // Update one collision hull every three fixed physics steps. Rendering cadence
    // can delay the mesh redraw without changing the physical contact shape.
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[this.colliderCursor];
      this.colliderCursor = (this.colliderCursor + 1) % this.parts.length;
      if (part.retired || part.crush - part.colliderCrush < .17) continue;
      buckleCollider(part);
      this.nextHullUpdate = time + dt * 2.9;
      break;
    }
  }

  retireSmallDebris(time, cameraPosition) {
    for (const part of this.parts) {
      if (part.attached || part.ejected || part.retired || part.detachedAt === undefined || time - part.detachedAt < 2.5) continue;
      if (part.role !== 'gear' && part.role !== 'canopy' && part.role !== 'seat') continue;
      if (part.physics.joint?.isValid() || part.children.some((child) => child.physics.joint?.isValid())) continue;
      if (part.node.position.distanceToSquared(cameraPosition) < 220 ** 2) continue;
      part.retired = true;
      part.physics.body.setEnabled(false);
      part.node.visible = false;
    }
  }

  sync(dt, cockpit, rpm) {
    if (dt > 0) {
      let meshes = 2;
      for (let i = 0; i < this.parts.length && meshes; i++) {
        const part = this.parts[this.buckleCursor];
        this.buckleCursor = (this.buckleCursor + 1) % this.parts.length;
        if (!part.retired && part.crush - part.drawnCrush >= .016) {
          drawBuckle(part);
          meshes--;
        }
      }
    }
    for (const part of this.parts) {
      if (part.retired) continue;
      const body = part.physics.body;
      part.node.position.copy(vec(body.translation()));
      part.node.quaternion.copy(orientation(body));
      part.node.visible = !(cockpit && part.attached && (part.id === 'nose' || part.id === 'canopy' || part.id === 'forward' || part.id === 'seat'))
        && !(part.role === 'gear' && part.attached && this.gear < .075);
      if (part.health < .999) {
        for (const { copy, original } of part.materials.values()) {
          copy.color.copy(original).lerp(scorch, Math.min(.93, (1 - part.health) * (part.burning ? .91 : .46)));
        }
      }
      for (const link of part.controls) {
        const name = link.name;
        const side = part.offset.x < 0 ? -1 : 1;
        if (name.includes('flap')) link.rotation.x = -this.flaps * .66;
        if (name.includes('spoiler')) link.rotation.x = this.airbrake * .96;
        if (name.includes('aileron')) link.rotation.x = side * this.aileron * .42;
        if (name.includes('elevator')) link.rotation.x = -this.elevator * .36;
        if (name.includes('rudder')) link.rotation.y = -this.rudder * .38;
        if (name.includes('strut')) {
          link.rotation.x = part.attached ? (1 - this.gear) * 1.37 : 0;
          link.position.y = part.compression || 0;
        }
        if (name.includes('prop')) link.rotation.z += (part.failed ? 16 * part.power : 16 + rpm * 83) * dt * side;
        if (name.includes('ramp')) link.rotation.x = -this.ramp * .77;
      }
    }
  }
}
