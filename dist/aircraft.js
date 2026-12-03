import {
  Box3, Color, DataTexture, LinearFilter, MathUtils, RGBAFormat, RepeatWrapping, Vector3,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GRAVITY, RAPIER, orientation, vec } from './physics.js';
import { AirframeDebris, advanceBuckle, drawBuckle, recordSkin, setBuckle } from './airframeDamage.js';

const { clamp, damp } = MathUtils;
const DOWN = new Vector3(0, -1, 0);
const roles = { center: 'body', forward: 'body', nose: 'body', aft: 'body', canopy: 'canopy', seat: 'seat' };
const weight = { center: .36, forward: .14, nose: .067, aft: .12, canopy: .012, seat: .007, wing: .064, stabilizer: .02, fin: .028, gear: .024, engine: .049 };
const fracture = { body: 1.3, wing: .81, stabilizer: .66, fin: .77, engine: .94, gear: .83, canopy: .6, seat: .6 };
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

export async function loadAircraft({ scene, physics, spec, spawn, prepareMaterial, effects }) {
  const { scene: model } = await new GLTFLoader().loadAsync(new URL('./assets/' + spec.id + '.glb', import.meta.url).href);
  model.updateMatrixWorld(true);
  const nodes = [];
  model.traverse((node) => { if (node.name.startsWith('P_')) nodes.push(node); });
  const aircraft = new Aircraft({ scene, physics, spec, spawn, effects, prepareMaterial });
  const totalWeight = nodes.reduce((total, node) => {
    const id = node.name.slice(2);
    return total + (weight[id] ?? weight[roleFor(id)]);
  }, 0);
  const surface = surfaceTexture();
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
          if (material.metalness > .34 && child.geometry.hasAttribute('uv')) {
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
    if (role === 'engine') parentId = spec.id === 'vortex' ? 'aft' : 'wing_' + (side === '2' ? 'outer_' : 'inner_') + subtype;
    if (role === 'gear' && subtype === 'nose') parentId = 'forward';
    const parent = aircraft.byId.get(parentId) ?? aircraft.root;
    part.parent = parent;
    parent.children.push(part);
    part.physics.joint = physics.weld(parent.physics, part.physics, part.offset.clone().sub(parent.offset));
    if (part.role === 'gear') {
      // Sensor colliders retain the mass on retracted, welded gear.
      part.physics.collider.setSensor(true);
    }
  }
  aircraft.sync(0, false, 0);
  return aircraft;
}

class Aircraft {
  constructor({ scene, physics, spec, spawn, effects, prepareMaterial }) {
    Object.assign(this, { scene, physics, spec, spawn, effects });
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
      body.addForceAtPoint(normal.multiplyScalar(load).addScaledVector(across, side).addScaledVector(forward, roll), contact, true);
      part.compression = compression;
      if (compression >= travel * .93 && inwardSpeed > 7.8) {
        this.hit(part, inwardSpeed * part.mass * .78, contact, environment.time, false, { velocity, surface: 'Runway / ground' });
      }
    }
  }

  detach(part) {
    if (part === this.root || !part.physics.joint?.isValid()) return;
    this.physics.release(part.physics);
    const disown = (item) => {
      item.attached = false;
      this.physics.setFreeCollision(item.physics);
      if (item.role === 'gear') {
        item.physics.collider.setSensor(false);
      }
      for (const child of item.children) disown(child);
    };
    disown(part);
  }

  hit(part, impulse, position, time, water, contact = {}) {
    const shock = impulse / (part.mass + this.spec.mass * .014);
    if (!Number.isFinite(shock) || (shock < 1.25 && time - part.impactAt < .10)) return;
    if (shock < 2.2) {
      if (!water && shock > .38 && vec(part.physics.body.linvel()).length() > 11 && time - part.impactAt > .12) {
        this.effects.impact(position, .12, 'scrape');
        part.impactAt = time;
      }
      return;
    }
    if (time - part.impactAt < .069) return;
    const attached = part.attached;
    part.impactAt = time;
    const strength = this.spec.durability * fracture[part.role];
    const damage = Math.min(2.4, Math.pow(shock / 18.8, 1.28) / strength * (water ? .78 : 1));
    this.damagePart(part, damage, position, time, water);
    if (!water) this.effects.impact(position, Math.min(1.55, shock / 19), 'metal');
    if (attached && shock >= (part.role === 'gear' ? 13 : 8.2) && !this.firstImpact) {
      this.firstImpact = true;
      this.effects.majorImpact(position, Math.min(1.4, shock / 25), {
        section: part.name,
        surface: water ? 'Water' : contact.surface ?? 'Ground',
        speed: (contact.velocity ?? vec(part.physics.body.linvel())).length(),
      });
    }
    if (attached && damage > .40 && part.role !== 'gear') {
      const visited = new Set([part]);
      let frontier = [part];
      // Each neighboring section receives a smaller share of the game's damage score.
      for (const [hop, fraction] of [[1, .47], [2, .30], [3, .16]]) {
        const next = [];
        for (const item of frontier) {
          for (const neighbor of [item.parent, ...item.children]) {
            if (!neighbor?.attached || visited.has(neighbor)) continue;
            visited.add(neighbor);
            next.push(neighbor);
            this.stressWaves.push({ part: neighbor, score: damage * fraction, time: time + hop * .078, water, from: item });
          }
        }
        frontier = next;
      }
    }
  }

  damagePart(part, damage, point, time, water) {
    part.health = clamp(part.health - damage, 0, 1);
    if (part.role !== 'gear') setBuckle(part, point, damage * (part.id === 'nose' ? .58 : .41));
    if (damage >= .31 && part.sheds < 2 && part.role !== 'gear') {
      this.debris.shed(part, point, clamp(damage, 0, 1), time, water);
      part.sheds++;
    }
    if (!water && (part.role === 'engine' || part.role === 'wing') && part.health < .48) {
      part.burning = true;
      if (damage > .94 && !part.flashed) {
        part.flashed = true;
        this.effects.blast(point, Math.min(.97, .36 + damage * .18));
      }
    }
    if (part.health < .23 && part !== this.root && part.releaseAt === undefined) {
      part.releaseAt = time + (part.role === 'body' ? .24 : .13);
    }
    if (this.root.health < .27) this.wrecked = true;
  }

  structure(dt, load, time, environment) {
    this.stressWaves = this.stressWaves.filter((wave) => {
      if (wave.time > time) return true;
      if (wave.part.attached) {
        const location = vec(wave.part.physics.body.worldCom()).lerp(vec(wave.from.physics.body.worldCom()), .30);
        this.damagePart(wave.part, wave.score, location, time, wave.water);
      }
      return false;
    });
    this.debris.tick(time);
    for (const part of this.parts) {
      advanceBuckle(part, dt);
      if (part.releaseAt !== undefined && time >= part.releaseAt) {
        this.detach(part);
        part.releaseAt = undefined;
      }
      const p = vec(part.physics.body.translation());
      if (part.attached && part !== this.root && !this.wrecked) {
        const localLoad = part.aeroLoad / (part.mass * GRAVITY);
        const limit = (part.role === 'wing' ? 10 : 11) * this.spec.durability;
        const stress = Math.max(0, (Math.max(localLoad, Math.abs(load)) - limit) / limit);
        part.stress = clamp(part.stress + (stress - .20) * dt, 0, 10);
        if (part.stress > .22) {
          part.health = clamp(part.health - part.stress * dt * .64, 0, 1);
          if (part.stress > .68) setBuckle(part, p.clone().add(new Vector3(0, -part.size.y, 0)), dt * .38);
          if (part.health < .24) this.detach(part);
        }
      }
      if (part.burning && !environment.isSubmerged(p)) {
        part.burnAge += dt;
        part.health = Math.max(0, part.health - dt * .021);
        this.effects.burn(part.id, p, vec(part.physics.body.linvel()), dt, part.burnAge, this.spec.radius);
        if (part.burnAge > 5 && part.attached) {
          const adjacent = [part.parent, ...part.children];
          for (const neighbor of adjacent) {
            if (neighbor && neighbor.health < .75 && !neighbor.burning) neighbor.burning = true;
          }
          if (part.health < .19 && part !== this.root) this.detach(part);
        }
      }
      if (part.burning && environment.isSubmerged(p)) part.burning = false;
      if (part.attached && (part.health < .76 && part.role === 'wing') && !part.burning && (time % .09) < dt) {
        this.effects.leak(p, vec(part.physics.body.linvel()), this.spec.radius);
      }
    }
  }

  sync(dt, cockpit, rpm) {
    this.debris.sync();
    for (const part of this.parts) {
      const body = part.physics.body;
      part.node.position.copy(vec(body.translation()));
      part.node.quaternion.copy(orientation(body));
      drawBuckle(part);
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
