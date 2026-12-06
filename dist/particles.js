import {
  Color, CustomBlending, DynamicDrawUsage, InstancedBufferAttribute,
  InstancedBufferGeometry, Mesh, OneFactor, OneMinusSrcAlphaFactor, PlaneGeometry, NodeMaterial, Vector3,
} from 'three';
import { attribute, cameraProjectionMatrix, cameraViewMatrix, float, mix, positionGeometry, smoothstep, uv, varying, vec2, vec4 } from 'three/tsl';
import { tabletParticles } from './tabletShaders.js';

const UP = new Vector3(0, 1, 0);
const palette = Object.fromEntries(Object.entries({
  flame: '#ff7739', spark: '#ffc382', smoke: '#343b42', dust: '#a4947e', glass: '#b8e4f0', grit: '#777d83',
  spray: '#d2e7f0', vapor: '#d2dae1', burner: '#7ba9ff', embers: '#ff3214', metal: '#a8a1a0',
  soil: '#c9a879', runwayDust: '#a0a1a0',
}).map(([key, color]) => [key, new Color(color)]));

const MIN_DISTANCE = 4;
// Limit the total projected billboard area as well as the number of particles.
const SMOKE_SCREEN_BUDGET = 1.0;
const GLOW_SCREEN_BUDGET = .44;
const backToFront = (a, b) => b.depth - a.depth;

function batch(scene, capacity, directGL) {
  const base = new PlaneGeometry(1, 1);
  const geometry = new InstancedBufferGeometry();
  geometry.index = base.index;
  geometry.attributes.position = base.attributes.position;
  geometry.attributes.uv = base.attributes.uv;
  const properties = {
    center: new InstancedBufferAttribute(new Float32Array(capacity * 3), 3),
    plumeColor: new InstancedBufferAttribute(new Float32Array(capacity * 3), 3),
    plume: new InstancedBufferAttribute(new Float32Array(capacity * 4), 4),
  };
  for (const [name, attribute] of Object.entries(properties)) {
    geometry.setAttribute(name, attribute.setUsage(DynamicDrawUsage));
  }
  geometry.instanceCount = 0;
  // Premultiplied alpha lets hot particles add light and smoke absorb it in the same draw.
  const material = directGL ? tabletParticles() : nodeParticles();
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  scene.add(mesh);
  return { geometry, properties };
}

function nodeParticles() {
  const material = new NodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = OneMinusSrcAlphaFactor;
  const plume = attribute('plume', 'vec4');
  const data = varying(plume.yzw);
  const pigment = varying(attribute('plumeColor', 'vec3'));
  const turn = plume.z;
  const corner = positionGeometry.xy;
  const rotated = vec2(corner.x.mul(turn.cos()).add(corner.y.mul(turn.sin())),
    corner.y.mul(turn.cos()).sub(corner.x.mul(turn.sin())));
  const view = cameraViewMatrix.mul(vec4(attribute('center', 'vec3'), 1));
  material.vertexNode = cameraProjectionMatrix.mul(vec4(view.xy.add(rotated.mul(plume.x)), view.zw));
  const p = uv().mul(2).sub(1);
  const edge = p.dot(p);
  const seed = data.z.abs().fract().mul(6.283);
  const waves = p.x.mul(8).add(seed).sin().mul(p.y.mul(7).sub(seed).sin());
  const lobe = vec2(seed.cos(), seed.sin()).mul(.28);
  const lobes = p.sub(lobe).length().min(p.add(lobe).length().mul(1.14));
  const round = float(1).sub(smoothstep(.03, .99, edge));
  const rolling = float(1).sub(smoothstep(.32, .82, lobes.add(waves.mul(.07))))
    .mul(float(1).sub(smoothstep(.73, 1, edge)));
  const soft = mix(round, rolling, data.z.abs().greaterThan(1).select(1, 0));
  const opacity = soft.mul(smoothstep(.02, .65, soft.add(waves.mul(.24))), data.x);
  material.fragmentNode = vec4(pigment.mul(float(.85).add(waves.mul(.15), p.y.mul(.07)), opacity),
    data.z.lessThan(0).select(0, opacity));
  return material;
}

export class FlightParticles {
  constructor(scene, audio, onMajor, lowQuality = false, directGL = false) {
    Object.assign(this, { audio, onMajor });
    const capacity = lowQuality ? 224 : 512;
    this.frameEmission = lowQuality ? 72 : 144;
    this.burstLimit = lowQuality ? 36 : 72;
    this.coverageScale = lowQuality ? .6 : 1;
    this.batch = batch(scene, capacity, directGL);
    this.free = Array.from({ length: capacity }, () => ({ position: new Vector3(), velocity: new Vector3() }));
    this.active = [];
    this.sorted = [];
    this.clock = new Map();
    this.wreckFires = [];
    this.direction = new Vector3();
    this.viewPoint = new Vector3();
    this.breachOrigin = new Vector3();
    this.flashReserve = lowQuality ? 32 : 48;
    this.tangent = new Vector3();
    this.seed = 10571;
    this.emitted = 0;
    this.impactBurst = 0;
  }

  random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  emit(type, position, velocity, spread, life, size, growth, gravity, opacity, additive = false, burst = false, flash = false) {
    const reserve = flash ? 0 : this.flashReserve;
    const frameLimit = burst ? this.frameEmission - reserve : this.frameEmission / 2;
    if (this.free.length <= reserve || this.emitted >= frameLimit
        || (!burst && this.free.length < this.burstLimit)) return;
    this.emitted++;
    const item = this.free.pop();
    const angle = this.random() * Math.PI * 2;
    const y = this.random() * 2 - 1;
    const r = Math.sqrt(1 - y * y);
    const amount = this.random();
    item.type = type;
    item.position.copy(position);
    item.velocity.set(Math.cos(angle) * r, y, Math.sin(angle) * r)
      .multiplyScalar(spread * (.26 + amount * .74)).add(velocity);
    item.life = life * (.72 + amount * .56);
    item.age = 0;
    item.size = size * (.62 + this.random() * .76);
    item.opacity = opacity;
    item.roll = this.random() * 6.28;
    item.spin = (this.random() - .5) * 1.34;
    item.growth = growth;
    item.gravity = gravity;
    const rollingDust = type === 'soil' || type === 'runwayDust';
    item.seed = (this.random() * .98 + .01 + (rollingDust ? 1 : 0)) * (additive ? -1 : 1);
    this.active.push(item);
    return item;
  }

  impact(position, strength, type) {
    this.audio.impact(strength, type);
    if (this.impactBurst >= this.burstLimit || this.emitted >= this.frameEmission * .75) return;
    const direction = this.direction.set(0, 5 * strength, 0);
    const scrape = type === 'scrape';
    const water = type === 'water';
    const sparks = type === 'metal' || type === 'break' || scrape;
    const count = Math.min(36, Math.ceil(4 + strength * 17), this.burstLimit - this.impactBurst);
    this.impactBurst += count;
    for (let i = 0; i < count; i++) {
      if (sparks && (scrape || i % 2 === 0)) {
        this.emit('spark', position, direction, 8 + 22 * strength, .44, .27 + strength * .28, -.12, -14, .94, true, true);
      }
      if (!scrape) {
        this.emit(water ? 'spray' : 'dust', position, direction, 8 + 9 * strength, water ? .85 : 1.25 + .39 * strength,
          2 + 1.8 * strength, 2.1 + strength, water ? -12 : .48, .49, false, true);
      }
    }
  }

  majorImpact(position, strength, details) { this.onMajor(position.clone(), strength, details); }

  contactBurst(position, normal, velocity, strength, surface) {
    const scrape = surface === 'scrape' || surface === 'ground-scrape';
    const ground = surface === 'ground' || surface === 'ground-scrape';
    this.audio.impact(strength, scrape ? 'scrape' : 'metal');
    const room = this.burstLimit - this.impactBurst;
    if (room <= 0) return;
    const kick = this.tangent.copy(velocity).addScaledVector(normal, -velocity.dot(normal)).clampLength(0, 64);
    const drift = this.direction.copy(kick).multiplyScalar(ground || scrape ? .32 : .17).addScaledVector(normal, 3 * strength);
    const count = Math.min(room, Math.ceil((ground ? 25 : 16) * strength));
    this.impactBurst += count;
    for (let i = 0; i < count; i++) {
      const spark = scrape ? !ground || i % 3 !== 0 : i % 4 === 0;
      const mote = this.emit(spark ? 'spark' : 'dust', position, drift, strength * (spark ? 20 : 13),
        spark ? .38 : .84 + strength * .4, spark ? .18 + strength * .17 : 1.2 + strength * 1.1,
        spark ? -.09 : 2.1, spark ? -15 : .38, spark ? .92 : .51, spark, true);
      if (!mote) break;
      const outward = mote.velocity.dot(normal);
      if (ground && !spark) mote.velocity.addScaledVector(normal, Math.abs(outward) * .28 - outward);
      else if (outward < 0) mote.velocity.addScaledVector(normal, -outward);
    }
  }

  skidTrail(position, normal, velocity, strength, paved) {
    const drift = this.direction.copy(velocity).addScaledVector(normal, -velocity.dot(normal));
    drift.clampLength(0, 38).multiplyScalar(.42).addScaledVector(normal, 2.2 * strength);
    const source = this.breachOrigin.copy(position).addScaledVector(normal, .35);
    const count = Math.min(9, 3 + Math.ceil(4 * strength));
    for (let i = 0; i < count; i++) {
      const spark = i < (paved ? 3 : 1);
      const mote = this.emit(spark ? 'spark' : paved ? 'runwayDust' : 'soil', source, drift,
        strength * (spark ? 13 : 8), spark ? .52 : 1.65 + strength * .9,
        spark ? .22 : .9 + strength * 1.55, spark ? -.12 : 2.3 + strength * .7,
        spark ? -13 : .23, spark ? .96 : .78, spark, true);
      if (!mote) break;
      const outward = mote.velocity.dot(normal);
      if (outward < .4) mote.velocity.addScaledVector(normal, .4 - outward * 1.1);
    }
  }

  groundFlare(position, normal, velocity, strength) {
    this.audio.impact(strength, 'blast');
    const drift = this.direction.copy(velocity).addScaledVector(normal, -velocity.dot(normal));
    drift.multiplyScalar(.26).addScaledVector(normal, 7.5 + strength * 5);
    for (let i = 0; i < this.flashReserve; i++) {
      const smoke = i % 3 === 0;
      const ember = !smoke && i % 5 === 0;
      this.emit(smoke ? 'smoke' : ember ? 'embers' : 'flame', position, drift, 10 + strength * 10,
        smoke ? 4.10 : ember ? 1.2 : .85, smoke ? 4.8 * strength : ember ? .38 : 3.9 * strength,
        smoke ? 3.9 : ember ? -.1 : 5.4, smoke ? .95 : ember ? -7 : 2.7,
        smoke ? .79 : 1, !smoke, true, true);
    }
  }

  collapseDust(position, normal, velocity, strength) {
    const drift = this.direction.copy(velocity).addScaledVector(normal, -velocity.dot(normal)).clampLength(0, 42).multiplyScalar(.28);
    const origin = this.breachOrigin.copy(position).addScaledVector(normal, .65);
    const count = Math.max(0, Math.min(Math.ceil(13 * strength + 3), this.burstLimit - this.impactBurst));
    for (let i = 0; i < count; i++) {
      const angle = i * 2.39996;
      this.tangent.set(Math.cos(angle) * 8.5, 2.5 + this.random() * 4.5, Math.sin(angle) * 8.5)
        .multiplyScalar(strength).add(drift);
      const cloud = this.emit(i % 5 ? 'soil' : 'grit', origin, this.tangent, 5, 2.9 + strength,
        2 + 1.8 * strength, 3.1 + strength, .32, .88, false, true);
      if (!cloud) break;
      this.impactBurst++;
      cloud.velocity.y = Math.max(.9, cloud.velocity.y);
    }
  }

  breach(position, normal, incoming, strength) {
    this.audio.impact(strength, strength > .75 ? 'break' : 'scrape');
    const count = Math.min(this.burstLimit - this.impactBurst, Math.ceil(8 + strength * 15));
    this.impactBurst += count;
    const origin = this.breachOrigin.copy(position).addScaledVector(normal, .7);
    const drift = this.direction.copy(incoming).addScaledVector(normal, -incoming.dot(normal)).multiplyScalar(.13);
    for (let i = 0; i < count; i++) {
      const flake = i % 3 === 0;
      const outward = i % 4 !== 3;
      const launch = outward ? 5 + strength * 8 : -4 - strength * 9;
      drift.addScaledVector(normal, launch);
      this.emit(flake ? 'glass' : 'grit', outward ? origin : position, drift, 6 + strength * 14,
        flake ? .52 : 1.07 + strength * .44, flake ? .28 : 1.6 + strength * 1.25, flake ? -.12 : 3.1,
        flake ? -11 : .17, flake ? .78 : .55, flake, true);
      drift.addScaledVector(normal, -launch);
    }
  }

  catastrophicBurst(position, normal, incoming, strength, ground = false) {
    this.audio.impact(strength, 'blast');
    const drift = this.direction.copy(incoming);
    if (ground) drift.addScaledVector(normal, -incoming.dot(normal));
    drift.multiplyScalar(ground ? .20 : .27).addScaledVector(normal, ground ? 21 : 2);
    // Keep a share of the usual frame and pool budget free for the fireball.
    const fireCount = ground ? this.flashReserve / 2 : this.flashReserve * .75;
    this.emit('flame', position, drift, 1.6, .46, strength * 12, 17, 4, 1, true, true, true);
    for (let i = 1; i < fireCount; i++) {
      const smoke = i % 4 === 0;
      this.emit(smoke ? 'smoke' : i % 3 === 0 ? 'embers' : 'flame', position, drift,
        15 + strength * 16, smoke ? 3.65 : .64 + strength * .18,
        smoke ? strength * 4.4 : strength * 3.3, smoke ? 4.7 : 9.6,
        smoke ? 1.4 : 4.6, smoke ? .66 : .97, !smoke, true, true);
    }
    const dustCount = this.flashReserve - fireCount;
    for (let i = 0; i < dustCount; i++) {
      const angle = (i + this.random() * .6) / dustCount * Math.PI * 2;
      const push = (9 + this.random() * 17) * strength;
      this.tangent.set(Math.sin(angle) * push, (2.1 + this.random() * 6.6) * strength, Math.cos(angle) * push);
      if (!ground) this.tangent.addScaledVector(drift, .42);
      const source = this.breachOrigin.copy(position).addScaledVector(this.tangent, .14);
      this.emit('dust', source, this.tangent, 4.2, ground ? 3.65 : 2.35, strength * 5.5,
        ground ? 7.1 : 5.8, .26, .73, false, true, true);
    }
  }

  towerVent(position, normal, incoming, strength) {
    const push = this.direction.copy(incoming).multiplyScalar(.22).addScaledVector(normal, 18 * strength);
    const outward = push.dot(normal);
    if (outward < 13) push.addScaledVector(normal, 13 - outward);
    for (let i = 0; i < this.flashReserve / 2; i++) {
      const spark = i % 5 === 0;
      this.emit(spark ? 'embers' : 'dust', position, push, 10 * strength, spark ? 1.05 : 3.15,
        spark ? .72 : 3.6 * strength, spark ? -.24 : 7.5, spark ? -8 : .61, spark ? 1 : .80, spark, true, true);
    }
  }

  wreckFire(position, size, start) {
    this.wreckFires.push({ position: position.clone(), size, start, next: start });
  }

  advanceFires(time) {
    let count = 0;
    for (const fire of this.wreckFires) {
      const age = time - fire.start;
      if (age > 13) continue;
      this.wreckFires[count++] = fire;
      if (time < fire.next) continue;
      fire.next = time + .13 + this.random() * .12 + age * .015;
      const size = fire.size * (1 - age * .045);
      const rise = this.direction.set(1.1, 4.1 + size * 1.55, .55);
      this.emit('flame', fire.position, rise, size * 1.15, 1.05, size * 1.65, 3.2, 2.4, 1, true, true);
      if (this.random() < .68) this.emit('smoke', fire.position, rise, size, 4.25, size * 1.4, 4.2, 1.3, .70, false, true);
    }
    this.wreckFires.length = count;
  }

  fragmentCloud(position, normal, incoming, strength, ground) {
    const drift = this.direction.copy(incoming);
    if (ground) drift.addScaledVector(normal, -incoming.dot(normal));
    drift.multiplyScalar(.38).addScaledVector(normal, 12);
    for (let i = 0; i < 6; i++) {
      const ember = i % 3 === 0;
      this.emit(ember ? 'embers' : 'metal', position, drift, 32 * strength, ember ? .83 : 1.36,
        ember ? .40 : .64, -.22, -9.5, .93, ember, true);
    }
    const dustVelocity = drift.multiplyScalar(.48).addScaledVector(normal, ground ? 8 : 2);
    for (let i = 0; i < 3; i++) {
      this.emit('dust', position, dustVelocity, 7.5, 1.8 + strength * .46, 2.2 * strength, 4.2, .45, .65, false, true);
    }
  }

  waterEntry(position, velocity, strength) {
    this.audio.impact(strength, 'water');
    const direction = this.direction.copy(velocity).multiplyScalar(.24);
    direction.y = 9 + strength * 18;
    const count = Math.min(44, Math.ceil(7 + strength * 18), this.burstLimit - this.impactBurst);
    this.impactBurst += count;
    for (let i = 0; i < count; i++) {
      const mist = i % 4 === 0;
      this.emit(mist ? 'vapor' : 'spray', position, direction, 7 + 14 * strength, mist ? 1.44 : .87,
        (mist ? 1.7 : .8) + strength, mist ? 3.6 : 1.8, mist ? -4.2 : -20, mist ? .44 : .83, false, true);
    }
  }

  waterWake(position, velocity, strength) {
    const drift = this.direction.copy(velocity).multiplyScalar(.12);
    drift.y = .25;
    for (let i = 0; i < 3; i++) {
      this.emit('spray', position, drift, 1.3, .84, .35 + strength * 1.5, 1.8, -.7, .38);
    }
  }

  blast(position, strength) {
    this.audio.impact(strength, 'blast');
    const direction = this.direction.set(0, 11 * strength, 0);
    const count = Math.ceil(12 + strength * 20);
    this.emit('flame', position, direction, 0, .18, 10 * strength, 9, 1, 1, true, true);
    for (let i = 0; i < count; i++) {
      this.emit(i % 3 ? 'flame' : 'embers', position, direction,
        36 * strength, .66, 2.8 * strength, 5.6 * strength, 6, .96, true, true);
      if (i % 3 === 0) this.emit('smoke', position, direction,
        14 * strength, 2.5, 4 * strength, 1.8 * strength, 1.6, .73, false, true);
    }
  }

  burn(key, position, velocity, dt, age, size) {
    const time = (this.clock.get(key) ?? 0) + dt * (age < 4 ? 7 : 3);
    this.clock.set(key, time % 1);
    if (time < 1) return;
    const rise = this.direction.copy(velocity).multiplyScalar(.32).addScaledVector(UP, 2.4 + size);
    this.emit('flame', position, rise, 2.7, .58, .6 + size * .42, 1.8, 2, .93, true);
    this.emit('smoke', position, rise, 3.2, 2.3, 1.6 + size * .43, 1.7, 1.7, .58);
  }

  leak(position, velocity, size) {
    this.emit('vapor', position, this.direction.copy(velocity).multiplyScalar(.82),
      2, 1.04, .38 + size * .37, 1.4, -2.1, .37);
  }

  exhaust(position, velocity, radius) {
    this.emit('burner', position, velocity, 2.1, .26, radius * 1.48, 6.4, 0, .58, true);
    this.emit('flame', position, velocity, 1.15, .16, radius * 1.34, 3.05, 0, .61, true);
  }

  update(dt, camera) {
    const { active, sorted } = this;
    const { geometry, properties: { center, plumeColor, plume } } = this.batch;
    this.emitted = this.impactBurst = 0;
    if (!active.length) {
      geometry.instanceCount = 0;
      return;
    }
    camera.updateMatrixWorld();
    sorted.length = 0;
    const projection = camera.projectionMatrix.elements;
    const drag = Math.exp(-dt * .39), smokeDrag = Math.exp(-dt * .71);
    let live = 0;
    for (const item of active) {
      item.age += dt;
      if (item.age >= item.life) {
        this.free.push(item);
        continue;
      }
      active[live++] = item;
      item.position.addScaledVector(item.velocity, dt);
      item.velocity.multiplyScalar(item.type === 'smoke' ? smokeDrag : drag);
      item.velocity.y += item.gravity * dt;
      const projected = this.viewPoint.copy(item.position).applyMatrix4(camera.matrixWorldInverse);
      item.depth = -projected.z;
      if (item.depth < MIN_DISTANCE || item.depth > 1400) continue;
      item.diameter = Math.min(15, item.depth * (item.seed < 0 ? .23 : .16), Math.max(.045, item.size + item.age * item.growth));
      const pad = item.diameter * .72;
      if (Math.abs(projected.x) > item.depth / projection[0] + pad
          || Math.abs(projected.y) > item.depth / projection[5] + pad) continue;
      const ratio = item.diameter / item.depth;
      item.coverage = ratio * ratio * projection[0] * projection[5] * .25;
      sorted.push(item);
    }
    active.length = live;
    sorted.sort(backToFront);
    let smokeArea = 0, glowArea = 0;
    for (let i = sorted.length - 1; i >= 0; i--) {
      const item = sorted[i];
      const glow = item.seed < 0;
      const area = (glow ? glowArea : smokeArea) + item.coverage;
      item.draw = area <= (glow ? GLOW_SCREEN_BUDGET : SMOKE_SCREEN_BUDGET) * this.coverageScale;
      if (!item.draw) continue;
      if (glow) glowArea = area;
      else smokeArea = area;
    }
    let count = 0;
    for (const item of sorted) {
      if (!item.draw) continue;
      const { position, type, seed, age, life, opacity, roll, spin, diameter } = item;
      const i = count++;
      const rgb = palette[type];
      const power = seed < 0 ? ((type === 'spark' || type === 'glass') ? 2.7 : 3.8) : 1;
      center.setXYZ(i, position.x, position.y, position.z);
      plumeColor.setXYZ(i, rgb.r * power, rgb.g * power, rgb.b * power);
      plume.setXYZW(i, diameter, opacity * (1 - age / life) ** (seed < 0 ? 1.03 : .70), roll + age * spin, seed);
    }
    for (const attribute of [center, plumeColor, plume]) {
      if (!count) break;
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
    geometry.instanceCount = count;
  }
}
