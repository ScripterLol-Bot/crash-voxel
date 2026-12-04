import {
  Box3, Color, DataTexture, LinearFilter, MathUtils, RGBAFormat, RepeatWrapping, Vector3,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GRAVITY, RAPIER, orientation, vec } from './physics.js';
import { CRUMPLED_THRESHOLD, AirframeDebris, advanceBuckle, buckleCollider, drawBuckle, recordSkin, setBuckle } from './airframeDamage.js';

const { clamp, damp } = MathUtils;
const FORWARD = new Vector3(0, 0, -1);
const DOWN = new Vector3(0, -1, 0);
const roles = { center: 'body', forward: 'body', nose: 'body', aft: 'body', canopy: 'canopy', seat: 'seat' };
const weight = { center: .36, forward: .14, nose: .067, aft: .12, canopy: .012, seat: .007, wing: .064, stabilizer: .02, fin: .028, gear: .024, engine: .049 };
const fracture = { body: 1.3, wing: .81, stabilizer: .66, fin: .77, engine: .94, gear: .83, canopy: .6, seat: .6 };
const jointStrength = { nose: .72, forward: 1.16, aft: .95, wing: .88, engine: .83, stabilizer: .68, fin: .72, gear: .72 };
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
  const aircraft = new Aircraft({ scene, physics, spec, spawn, effects, prepareMaterial, onEvent });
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
      size, hullPoints, skin, mass, dragArea: Math.max(.35, size.x * size.y), health: 1, attached: true, burning: false, burnAge: 0,
      fuel: role === 'engine' ? .55 : role === 'wing' && id.includes('inner') ? 1 : 0,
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
    part.jointAnchor = arm.clone().clamp(part.size.clone().multiplyScalar(-.34), part.size.clone().multiplyScalar(.34));
    part.physics.joint = physics.weld(parent.physics, part.physics, part.jointAnchor.clone().sub(arm), part.jointAnchor);
    if (part.role === 'gear') {
      // Sensor colliders retain the mass on retracted, welded gear.
      part.physics.collider.setSensor(true);
    }
  }
  aircraft.sync(0, false, 0);
  return aircraft;
}

class Aircraft {
  constructor({ scene, physics, spec, spawn, effects, prepareMaterial, onEvent }) {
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
    this.debris = new AirframeDebris(scene, physics, prepareMaterial);
    this.stressWaves = [];
    this.buckleCursor = 0;
  }

  control(action) {
    if (this.wrecked) return;
    if (action === 'gear') this.gearGoal = 1 - this.gearGoal;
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
    this.elevator = damp(this.elevator, this.wrecked ? 0 : command.pitch, 13, dt);
    this.rudder = damp(this.rudder, this.wrecked ? 0 : command.yaw, 10, dt);
    this.aileron = damp(this.aileron, this.wrecked ? 0 : command.roll, 9 + this.spec.roll * 5, dt);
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
        const surface = this.physics.objects.get(hit.collider.handle)?.surface ?? 'Ground';
        this.hit(part, inwardSpeed * part.mass * .78, contact, environment.time, false, { velocity, normal, surface });
      }
    }
  }

  detach(part, failure, time) {
    if (part === this.root || !part.physics.joint?.isValid()) return;
    const body = part.physics.body;
    const anchor = part.jointAnchor.clone().applyQuaternion(orientation(body)).add(vec(body.translation()));
    this.physics.release(part.physics);
    if (failure) {
      const parent = part.parent.physics.body;
      const direction = anchor.clone().sub(vec(parent.worldCom())).normalize();
      // The solver has applied the collision impulse. Release a small, paired impulse at the torn joint.
      const speed = Math.min(3.8, failure.speed * .035);
      const recoil = direction.multiplyScalar(speed * Math.min(part.physics.mass, part.parent.physics.mass) * failure.severity);
      body.applyImpulseAtPoint(recoil, anchor, true);
      parent.applyImpulseAtPoint(recoil.negate(), anchor, true);
      this.effects.impact(anchor, Math.min(1.2, .22 + speed * failure.severity * .23), failure.water ? 'water' : 'break');
    }
    const disown = (item) => {
      item.attached = false;
      if (item.dissipateUntil === undefined) this.physics.setFreeCollision(item.physics);
      else this.physics.setCrushCollision(item.physics);
      if (item.role === 'gear') {
        item.physics.collider.setSensor(false);
      }
      for (const child of item.children) disown(child);
    };
    disown(part);
    if (time !== undefined) this.onEvent?.({ type: 'separation', section: part.name, time });
  }

  startCollapse(part, point, normal, inward, time) {
    this.collapse = { position: point.clone(), normal: normal.clone(), speed: inward, time, flashed: false };
    this.wrecked = true;
    this.stressWaves.length = 0;
    this.onEvent?.({ type: 'collapse', time });
    this.effects.crumble(point, normal, Math.min(1.45, inward / 69), true);
    for (const item of this.parts) {
      if (!item.attached) continue;
      const travel = clamp((item.offset.z - part.offset.z) / this.spec.length, 0, 1);
      item.crushAt = time + .018 + travel * .41;
      item.dissipateUntil = time + .16;
      this.physics.setCrushCollision(item.physics);
      // The contact solver has already applied the impact impulse. Lose the spring-back
      // from the old, stiff joints while the crush front travels toward the tail.
      const velocity = vec(item.physics.body.linvel());
      const outward = velocity.dot(normal);
      velocity.multiplyScalar(.35).addScaledVector(normal, clamp(outward, -18 - 28 * travel, 0) - outward * .35);
      item.physics.body.setLinvel(velocity, true);
      item.physics.body.setAngvel(vec(item.physics.body.angvel()).clampLength(0, 3.1).multiplyScalar(.57), true);
    }
  }

  advanceCollapse(part, time) {
    const { position, normal, speed } = this.collapse;
    const { body } = part.physics;
    if (part.crushAt !== undefined && time >= part.crushAt) {
      part.crushAt = undefined;
      part.releaseAt = part.failure = undefined;
      part.dissipateUntil = time + .95;
      part.health = 0;
      const point = vec(body.worldCom()).addScaledVector(normal, -Math.max(.55, part.size.y * .6));
      point.addScaledVector(normal, Math.max(0, normal.dot(position) + .32 - normal.dot(point)));
      setBuckle(part, point, .98, true);
      this.detach(part, undefined, time);
      this.physics.setCrushCollision(part.physics);
      if (part.role === 'body' || part.role === 'wing') {
        this.debris.shed(part, point, 1, time, false, true);
        this.effects.crumble(point, normal, Math.min(1.15, speed / 85), false);
      }
      if (part.fuel > .08) this.ignite(part, point, Math.min(1.3, speed * .012), time, !this.collapse.flashed);
    }
    const crumpledFuselage = part.collapseCrush && part.role === 'body' && time - this.collapse.time < 4;
    if (time <= part.dissipateUntil || crumpledFuselage) {
      const velocity = vec(body.linvel());
      const rebound = velocity.dot(normal);
      if (rebound <= 0) return;
      // Keep the solver's slow correction when the new, folded collider intersects the surface.
      const clearance = vec(body.worldCom()).sub(position).dot(normal);
      const correction = clamp(.32 - clearance, 0, 2);
      if (rebound > correction) body.setLinvel(velocity.addScaledVector(normal, correction - rebound), false);
    }
  }

  hit(part, impulse, position, time, water, contact = {}) {
    const relative = contact.relative ?? contact.velocity ?? vec(part.physics.body.linvel());
    const speed = relative.length();
    const normal = contact.normal;
    const inward = normal ? Math.max(0, -relative.dot(normal)) : speed;
    const incidence = speed > .01 ? clamp(inward / speed, 0, 1) : 0;
    const baseShock = impulse / (part.physics.mass + this.spec.mass * .014);
    if (!Number.isFinite(baseShock) || time - part.impactAt < .069) return;
    const tangential = speed * Math.sqrt(1 - incidence ** 2);
    if (!water && tangential > 6 && baseShock > .38 && (baseShock < 2.2 || incidence < .34)) {
      this.effects.impact(position, clamp(baseShock * tangential * .005, .10, .75), 'scrape');
      part.impactAt = time;
    }
    if (baseShock < 2.2) return;
    const attached = part.attached;
    part.impactAt = time;
    const snag = contact.structure && (part.role === 'wing' || part.role === 'engine')
      ? Math.min(.34, tangential * .005) : 0;
    const shock = baseShock * (.66 + .34 * incidence + snag);
    const strength = this.spec.durability * fracture[part.role];
    const damage = Math.min(2.4, Math.pow(shock / 18.8, 1.28) / strength * (water ? .78 : 1));
    const force = normal ?? relative.clone().normalize().negate();
    const forward = this.entryForward ?? FORWARD.clone().applyQuaternion(orientation(this.root.physics.body));
    const details = { type: 'contact', time, impulse, inward,
      section: part.name, surface: water ? 'Water' : contact.surface ?? 'Ground',
      speed: (contact.velocity ?? relative).length(), pitch: Math.asin(clamp(forward.y, -1, 1)) * 180 / Math.PI,
    };
    if (attached && shock >= (part.role === 'gear' ? 13 : 8.2) && !this.firstImpact) {
      this.firstImpact = true;
      this.effects.majorImpact(position, Math.min(1.4, shock / 25), details);
    }
    if (shock >= 4) this.onEvent?.(details);
    if (!this.collapse && attached && contact.solid && normal && forward.y < -.48 && part.role !== 'gear'
        && inward >= 36 * this.spec.durability && shock >= 11 && -forward.dot(normal) >= .57) {
      this.startCollapse(part, position, normal, inward, time);
      return;
    }
    if (this.collapse && part.dissipateUntil !== undefined) return;
    this.damagePart(part, damage, position, time, water, shock, speed);
    this.loadJoint(part, shock * .037, position, force, speed, time, water);
    if (!water) this.effects.impact(position, Math.min(1.55, shock / 19), 'metal');
    if (attached && damage > .40 && part.role !== 'gear') {
      const visited = new Set([part]);
      let frontier = [part];
      for (const [hop, fraction] of [[1, .55], [2, .33], [3, .17]]) {
        const next = [];
        for (const item of frontier) {
          for (const neighbor of [item.parent, ...item.children]) {
            if (!neighbor?.attached || visited.has(neighbor)) continue;
            visited.add(neighbor);
            next.push(neighbor);
            this.stressWaves.push({ part: neighbor, score: damage * fraction, load: shock * .037 * fraction,
              time: time + hop * .065, water, point: position, force, speed });
          }
        }
        frontier = next;
      }
    }
  }

  loadJoint(part, load, point, normal, speed, time, water) {
    if (!part.physics.joint?.isValid()) return;
    const body = part.physics.body;
    const anchor = part.jointAnchor.clone().applyQuaternion(orientation(body)).add(vec(body.translation()));
    const lever = point.clone().sub(anchor);
    const bend = Math.min(1.4, lever.cross(normal).length() / Math.max(1, part.size.length() * .55));
    const threshold = this.spec.durability * (jointStrength[part.id] ?? jointStrength[part.role] ?? .82);
    part.jointLoad += load * (.58 + bend * .79) / threshold;
    if (part.jointLoad >= 1 || part.health < .23) {
      const severity = clamp(part.jointLoad, .3, 1);
      if (!part.failure || severity > part.failure.severity) part.failure = { speed, severity, water };
      part.releaseAt ??= time + (part.role === 'body' ? .14 : .074);
    }
  }

  damagePart(part, damage, point, time, water, shock, speed) {
    part.health = clamp(part.health - damage, 0, 1);
    if (part.role !== 'gear') setBuckle(part, point, damage * (part.id === 'nose' ? .58 : .41));
    if (damage >= .31 && part.sheds < 2 && part.role !== 'gear') {
      this.debris.shed(part, point, clamp(damage, 0, 1), time, water);
      part.sheds++;
    }
    const ignition = part.role === 'engine' ? 17 - 7 * part.power : 14;
    if (!water && part.fuel > .08 && shock > ignition && speed > 14 && part.health < .49) {
      this.ignite(part, point, clamp(shock * .019 * (.65 + part.fuel * .35), .35, 1.1), time, shock > 23);
    }
    if (this.root.health < .27) this.wrecked = true;
  }

  ignite(part, point, strength, time, flash) {
    if (!part.burning) this.onEvent?.({ type: 'fire', time, section: part.name });
    part.burning = true;
    if (flash && !part.flashed) {
      part.flashed = true;
      if (this.collapse) this.collapse.flashed = true;
      this.effects.blast(point, strength);
    }
  }

  structure(dt, load, time, environment) {
    let pending = 0;
    for (const wave of this.stressWaves) {
      if (wave.time > time) {
        this.stressWaves[pending++] = wave;
        continue;
      }
      if (wave.part.attached) {
        const location = vec(wave.part.physics.body.worldCom()).lerp(wave.point, .22);
        const localShock = wave.load / .037;
        this.damagePart(wave.part, wave.score, location, time, wave.water, localShock, wave.speed);
        this.loadJoint(wave.part, wave.load, wave.point, wave.force, wave.speed, time, wave.water);
      }
    }
    this.stressWaves.length = pending;
    for (const part of this.parts) {
      if (part.retired) continue;
      if (this.collapse) this.advanceCollapse(part, time);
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
        const limit = (part.role === 'wing' ? 10 : 11) * this.spec.durability;
        const stress = Math.max(0, (Math.max(localLoad, Math.abs(load)) - limit) / limit);
        part.stress = clamp(part.stress + (stress - .20) * dt, 0, 10);
        if (part.stress > .22) {
          part.health = clamp(part.health - part.stress * dt * .64, 0, 1);
          if (part.stress > .68) setBuckle(part, vec(part.physics.body.translation()).add(new Vector3(0, -part.size.y, 0)), dt * .38);
          if (part.health < .24) this.detach(part, undefined, time);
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
      let hulls = 1, meshes = 2;
      for (let i = 0; i < this.parts.length && (hulls || meshes); i++) {
        const part = this.parts[this.buckleCursor];
        this.buckleCursor = (this.buckleCursor + 1) % this.parts.length;
        if (hulls && part.crush - part.colliderCrush >= .17) {
          buckleCollider(part);
          hulls--;
        }
        if (meshes && part.crush - part.drawnCrush >= .016) {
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
        if (name.includes('prop')) link.rotation.z += (16 + rpm * 83) * dt * side;
        if (name.includes('ramp')) link.rotation.x = -this.ramp * .77;
      }
    }
  }
}
