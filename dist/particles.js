import {
  AdditiveBlending, Color, DoubleSide, InstancedBufferAttribute,
  InstancedBufferGeometry, Mesh, MeshBasicMaterial, NormalBlending, PlaneGeometry,
  PointLight, RingGeometry, ShaderMaterial, Vector3,
} from 'three';

const UP = new Vector3(0, 1, 0);
const palette = Object.fromEntries(Object.entries({
  flame: '#ff7739', spark: '#ffc382', smoke: '#343b42', dust: '#a4947e',
  spray: '#d2e7f0', vapor: '#d2dae1', burner: '#7ba9ff', embers: '#ff3214',
}).map(([key, color]) => [key, new Color(color)]));

function randomVector(random) {
  const angle = random() * Math.PI * 2;
  const y = random() * 2 - 1;
  const r = Math.sqrt(1 - y * y);
  return new Vector3(Math.cos(angle) * r, y, Math.sin(angle) * r);
}

function batch(scene, additive, capacity) {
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
  for (const [name, attribute] of Object.entries(properties)) geometry.setAttribute(name, attribute);
  geometry.instanceCount = 0;
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false, blending: additive ? AdditiveBlending : NormalBlending,
    vertexShader: `
      attribute vec3 center; attribute vec3 plumeColor; attribute vec4 plume;
      varying vec2 vuv; varying vec3 rgb; varying vec3 data;
      void main() {
        vuv=uv; rgb=plumeColor; data=plume.yzw;
        float s=sin(plume.z), c=cos(plume.z);
        vec2 offset=mat2(c,-s,s,c)*position.xy*plume.x;
        vec4 pivot=viewMatrix*vec4(center,1.);
        gl_Position=projectionMatrix*vec4(pivot.xy+offset,pivot.zw);
      }`,
    fragmentShader: `
      varying vec2 vuv; varying vec3 rgb; varying vec3 data;
      float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
      float n(vec2 p){
        vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.)),f.x),f.y);
      }
      void main(){
        vec2 q=vuv*2.-1.;
        float r=length(q);
        float soft=1.-smoothstep(.12,.99,r);
        float grain=n(vuv*5.+data.z*11.)*.65+n(vuv*12.-data.z*7.)*.35;
        float opacity=soft*smoothstep(.09,.78,grain+soft*.29)*data.x;
        gl_FragColor=vec4(rgb*(.56+.64*grain+.07*q.y),opacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = additive ? 5 : 4;
  scene.add(mesh);
  return { geometry, properties, capacity };
}

export class FlightParticles {
  constructor(scene, audio, onMajor) {
    Object.assign(this, { scene, audio, onMajor });
    this.solid = batch(scene, false, 10000);
    this.glow = batch(scene, true, 7800);
    this.particles = [];
    this.waves = [];
    this.clock = new Map();
    this.seed = 10571;
  }

  random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  emit(type, position, velocity, settings) {
    const jitter = randomVector(() => this.random());
    const amount = this.random();
    this.particles.push({
      type, position: position.clone(), velocity: velocity.clone().addScaledVector(jitter, settings.spread * (.26 + amount * .74)),
      life: settings.life * (.65 + amount * .70), age: 0, size: settings.size * (.52 + this.random()),
      opacity: settings.opacity ?? .90, roll: this.random() * 6.28, spin: (this.random() - .5) * 1.34,
      growth: settings.growth, gravity: settings.gravity, seed: this.random(), additive: settings.additive,
    });
  }

  impact(position, strength, type) {
    this.audio.impact(strength, type);
    const direction = new Vector3(0, 8 * strength, 0);
    const water = type === 'water';
    const dust = type === 'dust';
    const sparks = type === 'metal' || type === 'scrape';
    const number = Math.ceil(17 + strength * (dust ? 130 : 76));
    for (let i = 0; i < number; i++) {
      if (sparks) this.emit('spark', position, direction, { spread: 8 + 24 * strength, life: .64, size: .42 + strength * .62,
        growth: -.15, gravity: -14, additive: true });
      if (type !== 'scrape') this.emit(water ? 'spray' : 'dust', position, direction, {
        spread: (dust ? 12 : 7) + strength * (water ? 24 : 8), life: water ? 1.22 : 4 + 2 * strength,
        size: water ? 1.8 : 2.3 + 3 * strength, growth: water ? 2.4 : 4.4 + strength * 3.2,
        gravity: water ? -15 : .48, additive: false, opacity: water ? .8 : .48,
      });
    }
  }

  majorImpact(position, strength, details) { this.onMajor(position.clone(), strength, details); }

  waterEntry(position, velocity, strength) {
    this.audio.impact(strength, 'water');
    const direction = velocity.clone().multiplyScalar(.24);
    direction.y = 9 + strength * 18;
    for (let i = 0; i < 24 + strength * 112; i++) {
      const mist = i % 4 === 0;
      this.emit(mist ? 'vapor' : 'spray', position, direction, {
        spread: 7 + 17 * strength, life: mist ? 3 : 1.4 + strength * .29,
        size: (mist ? 2.3 : 1.03) + strength * 1.32, growth: mist ? 7.2 : 2.2,
        gravity: mist ? -4.2 : -20, opacity: mist ? .50 : .84,
      });
    }
  }

  waterWake(position, velocity, strength) {
    const drift = velocity.clone().multiplyScalar(.12);
    drift.y = .25;
    for (let i = 0; i < 5; i++) {
      this.emit('spray', position, drift, { spread: 1.3, life: 1.08, size: .35 + strength * 1.9,
        growth: 2.4, gravity: -.7, opacity: .38 });
    }
  }

  blast(position, strength) {
    this.audio.impact(strength, 'blast');
    for (let i = 0; i < 186; i++) {
      const direction = new Vector3(0, 11 * strength, 0);
      this.emit(i % 3 ? 'flame' : 'embers', position, direction,
        { spread: 50 * strength, life: 1.1, size: 3.9 * strength, growth: 12.9 * strength, gravity: 6, additive: true });
      if (i % 2 === 0) this.emit('smoke', position, direction,
        { spread: 22 * strength, life: 8.8, size: 4.5 * strength, growth: 3.08 * strength, gravity: 1.6 });
    }
    const light = new PointLight('#ff7438', 23700 * strength, 130 * strength, 2);
    light.position.copy(position).addScaledVector(UP, 4);
    const material = new MeshBasicMaterial({ color: '#ffd5a6', transparent: true, opacity: .47, depthWrite: false, side: DoubleSide });
    const ring = new Mesh(new RingGeometry(.87, 1, 112), material);
    ring.rotation.x = -Math.PI / 2;
    ring.position.copy(position).addScaledVector(UP, 1);
    this.scene.add(light, ring);
    this.waves.push({ light, ring, strength, age: 0 });
  }

  burn(key, position, velocity, dt, age, size) {
    let time = (this.clock.get(key) ?? 0) + dt * (age < 20 ? 25 : 14);
    while (time >= 1) {
      time--;
      const rise = velocity.clone().multiplyScalar(.44).addScaledVector(UP, 2.4 + size);
      this.emit('flame', position, rise, { spread: 4.5, life: .83, size: .82 + size * .65,
        growth: 3.1, gravity: 2, additive: true });
      this.emit('smoke', position, rise, { spread: 4.0, life: 10.5, size: 2 + size * .80,
        growth: 2.85, gravity: 1.7, opacity: .80 });
      if (this.random() > .71) this.emit('spark', position, rise, { spread: 10.5, life: .77,
        size: .40 + size * .19, growth: .05, gravity: -10.3, additive: true });
    }
    this.clock.set(key, time);
  }

  leak(position, velocity, size) {
    this.emit('vapor', position, velocity.clone().multiplyScalar(.82), { spread: 3, life: 2.75,
      size: .38 + size * .37, growth: 2.05, gravity: -2.1, opacity: .43 });
  }

  exhaust(position, velocity, radius) {
    this.emit('burner', position, velocity, { spread: 2.1, life: .26, size: radius * 1.48,
      growth: 6.4, gravity: 0, opacity: .58, additive: true });
    this.emit('flame', position, velocity, { spread: 1.15, life: .16, size: radius * 1.34,
      growth: 3.05, gravity: 0, opacity: .61, additive: true });
  }

  update(dt, camera) {
    this.particles = this.particles.filter((item) => {
      item.age += dt;
      if (item.age >= item.life) return false;
      item.position.addScaledVector(item.velocity, dt);
      item.velocity.multiplyScalar(Math.exp(-dt * (item.type === 'smoke' ? .71 : .39)));
      item.velocity.y += item.gravity * dt;
      return true;
    });
    for (const wave of this.waves) {
      wave.age += dt;
      wave.ring.scale.setScalar((2 + 83 * wave.age) * wave.strength);
      wave.ring.material.opacity = Math.max(0, .31 - wave.age * .34);
      wave.light.intensity = Math.max(0, wave.strength * 23700 * Math.exp(-10 * wave.age));
      if (wave.age > 1) {
        this.scene.remove(wave.ring, wave.light);
        wave.ring.geometry.dispose();
        wave.ring.material.dispose();
        wave.light.dispose();
      }
    }
    this.waves = this.waves.filter((wave) => wave.age <= 1);
    const sorted = this.particles.filter((item) => !item.additive);
    for (const item of sorted) item.distance = item.position.distanceToSquared(camera.position);
    sorted.sort((a, b) => b.distance - a.distance);
    this.draw(this.solid, sorted);
    this.draw(this.glow, this.particles.filter((item) => item.additive));
  }

  draw(batch, items) {
    const count = Math.min(items.length, batch.capacity);
    const { center, plumeColor, plume } = batch.properties;
    for (let i = 0; i < count; i++) {
      const item = items[i];
      const { position, type, age, life } = item;
      const rgb = palette[type];
      center.setXYZ(i, position.x, position.y, position.z);
      const power = item.additive ? 1.8 : 1;
      plumeColor.setXYZ(i, rgb.r * power, rgb.g * power, rgb.b * power);
      plume.setXYZW(i, Math.max(.045, item.size + age * item.growth),
        item.opacity * (1 - age / life) ** (item.additive ? 1.03 : .64), item.roll + age * item.spin, item.seed);
    }
    center.needsUpdate = plumeColor.needsUpdate = plume.needsUpdate = true;
    batch.geometry.instanceCount = count;
  }
}
