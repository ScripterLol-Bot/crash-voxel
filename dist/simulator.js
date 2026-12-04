import * as T from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createPhysics, GRAVITY, orientation, RAPIER, STEP, vec } from './physics.js';
import { Aerodynamics } from './aerodynamics.js';
import { loadAircraft } from './aircraft.js';
import { loadSceneryKit } from './sceneryDetails.js';
import { Environment, spawnFor } from './destructibleWorld.js';
import { FlightParticles } from './particles.js';
import { FlightFailures } from './flightFailures.js';
import { FlightAudio } from './audio.js';
import { InputControls } from './inputControls.js';
import { ImpactReport } from './impactReport.js';
import { isBasinRunwayContact } from './cinderBasin.js';

const get = (id) => document.getElementById(id);
const { clamp, radToDeg } = T.MathUtils;
const UP = new T.Vector3(0, 1, 0);
const FORWARD = new T.Vector3(0, 0, -1);
const RIGHT = new T.Vector3(1, 0, 0);
const Z = new T.Vector3(0, 0, 1);
const CAMERAS = ['Chase', 'Cinematic', 'Cockpit', 'Orbit'];

const optics = {
  uniforms: { tDiffuse: { value: null }, drift: { value: new T.Vector2() } },
  vertexShader: `varying vec2 coords; void main(){coords=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform vec2 drift; varying vec2 coords;
    void main(){
      vec3 result=texture2D(tDiffuse,coords).rgb*.58;
      result+=texture2D(tDiffuse,coords-drift*.45).rgb*.25;
      result+=texture2D(tDiffuse,coords-drift).rgb*.17;
      vec2 p=coords-.5;
      result*=1.-.19*smoothstep(.18,.72,length(p*vec2(1.,.91)));
      gl_FragColor=vec4(result,1.);
    }`,
};

const cloudFragment = `
  uniform float seed; uniform float clock; uniform vec3 warm; uniform vec3 shade;
  varying vec2 coords;
  float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
  float n(vec2 p){
    vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
    return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.,1.)),f.x),f.y);
  }
  float cloud(vec2 p){
    float f=.56*n(p); p=p*2.1+vec2(17.1,42.0);
    f+=.26*n(p); p=p*2.0+23.15;
    f+=.13*n(p); p=p*2.06+1.67;
    return f+.05*n(p);
  }
  void main(){
    vec2 uv=coords; vec2 p=uv*2.-1.;
    vec2 noise=vec2(uv.x*5.1,uv.y*3.1) + vec2(seed*19.2+clock*.003, seed*3.7);
    float f=cloud(noise);
    float bowl=1.-smoothstep(.17,1.03,length(p*vec2(.95,1.02)));
    float alpha=smoothstep(.40,.70,f+bowl*.31)*bowl*.82;
    vec3 color=mix(shade,warm,smoothstep(.08,.83,uv.y+f*.26));
    gl_FragColor=vec4(color,alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

function lighting(scene, camera, renderer, mode, map, lowQuality) {
  const color = new T.Color(mode === 'dusk' ? '#ffd0a9' : mode === 'day' ? '#fff5dd' : '#ffd2a0');
  const elevation = mode === 'day' ? .89 : mode === 'dusk' ? .085 : .31;
  const sun = new T.Vector3(-.94, elevation, .31).normalize();
  scene.fog = new T.FogExp2(mode === 'dusk' ? '#7d91a4' : map === 'alpine' ? '#b2c4ce' : map === 'basin' ? '#d1b7a2' : '#b4c9d3', map === 'city' ? .000159 : .000124);
  const hemisphere = new T.HemisphereLight(mode === 'dusk' ? '#9bb4ec' : '#c5dbfa', '#77766a', mode === 'dusk' ? .96 : 1.23);
  scene.add(hemisphere);
  if (lowQuality) {
    scene.background = scene.fog.color.clone();
    const sunlight = new T.DirectionalLight(color, mode === 'dusk' ? 1.3 : 2.3);
    sunlight.position.copy(sun);
    scene.add(sunlight);
    return { sun };
  }
  const sky = new Sky();
  sky.scale.setScalar(48500);
  Object.assign(sky.material.uniforms.turbidity, { value: mode === 'day' ? 4 : 7 });
  sky.material.uniforms.rayleigh.value = mode === 'dusk' ? 1.85 : 2.45;
  sky.material.uniforms.mieCoefficient.value = .0094;
  sky.material.uniforms.mieDirectionalG.value = .79;
  sky.material.uniforms.sunPosition.value.copy(sun);
  sky.material.fragmentShader = sky.material.fragmentShader.replace('vec4( retColor, 1.0 )', 'vec4( min( retColor * 0.74, vec3( 4.0 ) ), 1.0 )');
  scene.add(sky);
  const room = new RoomEnvironment();
  const generator = new T.PMREMGenerator(renderer);
  const reflections = generator.fromScene(room, .04);
  room.dispose();
  generator.dispose();
  scene.environment = reflections.texture;
  scene.environmentIntensity = mode === 'dusk' ? .58 : .77;
  const shadows = new CSM({
    camera, parent: scene, maxFar: 4300, cascades: 4, mode: 'practical', shadowMapSize: 2048,
    lightDirection: sun.clone().negate(), lightIntensity: mode === 'dusk' ? 1.3 : 2.3, shadowBias: -.000003,
  });
  shadows.fade = true;
  for (const light of shadows.lights) {
    light.color.copy(color);
    light.shadow.normalBias = .35;
  }
  const cloudGeometry = new T.PlaneGeometry(1, 1);
  const clouds = [];
  for (let layer = 0; layer < 2; layer++) {
    for (let i = 0; i < 27; i++) {
      const seed = i * 37.129 + layer * 28.411;
      const rand = (offset) => {
        const value = Math.sin(seed * 1.71 + offset * 5.66) * 45718.12;
        return value - Math.floor(value);
      };
      const material = new T.ShaderMaterial({
        transparent: true, depthWrite: false, toneMapped: true,
        uniforms: { seed: { value: rand(5) }, clock: { value: 0 },
          warm: { value: new T.Color(mode === 'dusk' ? '#b5a6a6' : '#f3e6df') },
          shade: { value: new T.Color(mode === 'dusk' ? '#605d76' : '#8e9cb2') } },
        vertexShader: optics.vertexShader, fragmentShader: cloudFragment,
      });
      const cloud = new T.Mesh(cloudGeometry, material);
      cloud.position.set((rand(0) - .5) * 18000, 1150 + layer * 1120 + rand(1) * 400, (rand(2) - .53) * 18000);
      cloud.scale.set(650 + rand(3) * 1400, 185 + rand(4) * 480, 1);
      cloud.renderOrder = 1;
      scene.add(cloud);
      clouds.push(cloud);
    }
  }
  return {
    sun, shadows, reflections,
    update(time) {
      shadows.update();
      for (const cloud of clouds) {
        cloud.quaternion.copy(camera.quaternion);
        cloud.material.uniforms.clock.value = time;
      }
    },
  };
}

function destroyScene(sortie) {
  if (!sortie) return;
  const { scene, physics, light } = sortie;
  light?.shadows?.remove();
  light?.shadows?.dispose();
  light?.reflections?.dispose();
  if (scene) {
    const geometries = new Set(), materials = new Set(), textures = new Set();
    scene.traverse((child) => {
      if (child.isInstancedMesh) child.dispose();
      if (child.geometry) geometries.add(child.geometry);
      for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
        if (!material) continue;
        materials.add(material);
        for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      }
    });
    for (const item of [...geometries, ...materials, ...textures]) item.dispose();
    scene.clear();
  }
  physics?.dispose();
}

function displayParts(craft) {
  const list = get('parts-list');
  list.replaceChildren();
  for (const part of craft.parts) {
    const row = document.createElement('div');
    row.className = 'part-line';
    const label = document.createElement('span');
    label.textContent = part.name;
    const value = document.createElement('b');
    const meter = document.createElement('progress');
    meter.max = 100;
    meter.setAttribute('aria-label', part.name + ' integrity');
    row.append(label, value, meter);
    list.append(row);
    part.readout = { value, meter };
  }
}

export async function startSimulation({ aircraft, map, options, context, returnToDeck }) {
  const canvas = get('surface');
  const flight = get('flight');
  const lowQuality = options.quality === 'low';
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL 2 is unavailable in this browser.');
  const renderer = new T.WebGLRenderer({ canvas, context: gl });
  renderer.setClearColor(0x7c90a6);
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = options.sun === 'dusk' ? .91 : .84;
  renderer.shadowMap.enabled = !lowQuality;
  renderer.shadowMap.type = T.PCFShadowMap;
  const camera = new T.PerspectiveCamera(59, 1, .28, lowQuality ? 15500 : 42500);
  const composer = lowQuality ? null : new EffectComposer(renderer);
  let renderPass, lens;
  const postEffects = [];
  if (composer) {
    renderPass = new RenderPass(new T.Scene(), camera);
    lens = new ShaderPass(optics);
    postEffects.push(new UnrealBloomPass(new T.Vector2(1, 1), .31, .27, 1.35), lens, new OutputPass());
    for (const pass of [renderPass, ...postEffects]) composer.addPass(pass);
  }
  const audio = new FlightAudio(context, aircraft);
  const touchDevice = window.matchMedia('(pointer: coarse)').matches;
  const maxSteps = touchDevice ? 4 : 6;
  const entryForward = new T.Vector3();
  const contactVelocity = new T.Vector3();
  const otherVelocity = new T.Vector3();
  const events = new AbortController();
  let sortie, stopped, building, frame, requested;
  let lastFrame = 0, accumulated = 0, t = 0, load = 1, hudTimer = 0, cameraMode = 0, shake = 0;
  let paused = false, slow = false, automatic = 0, tracking, oldVelocity, impactLocation, impactCamera;
  let breachFace, focusThrough;
  const aim = new T.Vector3();
  const desired = new T.Vector3();
  const previousDirection = new T.Vector3();
  let cameraReady = false;
  const commandZero = { pitch: 0, roll: 0, yaw: 0, throttle: aircraft.trimThrottle ?? .64, wheelBrake: false };
  const control = new InputControls({ canvas, actions: dispatch, tilt: options.tilt });
  const report = new ImpactReport(aircraft, map, events.signal, () => dispatch('restart'));
  const failureDialog = get('failure-dialog');
  const failureButtons = [...failureDialog.querySelectorAll('[data-failure]')];
  const failureStatus = get('failure-status');

  function updateFailures() {
    const failures = sortie.failures;
    const log = get('failure-log');
    log.replaceChildren(...failures.history.map((message) => {
      const item = document.createElement('li');
      item.textContent = message;
      return item;
    }));
    log.hidden = failures.history.length === 0;
    get('failure-empty').hidden = !log.hidden;
    for (const button of failureButtons) button.disabled = !failures.available(button.dataset.failure);
    failureStatus.hidden = log.hidden;
    failureStatus.textContent = failures.history.at(-1) ?? '';
  }

  function resize() {
    const width = Math.max(1, flight.clientWidth || window.innerWidth);
    const height = Math.max(1, flight.clientHeight || window.innerHeight);
    const pixelRatio = lowQuality ? .67 : Math.min(window.devicePixelRatio || 1, touchDevice ? 1.25 : 1.75);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    composer?.setPixelRatio(pixelRatio);
    composer?.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    sortie?.light.shadows?.updateFrustums();
  }

  function majorImpact(position, strength, details) {
    report.begin(details, sortie.craft);
    shake = Math.max(shake, strength);
    impactLocation = position;
    const along = details.direction.clone().setY(0).normalize();
    if (along.lengthSq() < .01) along.copy(FORWARD);
    const side = new T.Vector3().crossVectors(along, UP);
    if (side.dot(camera.position.clone().sub(position)) < 0) side.negate();
    impactCamera = side.clone().multiplyScalar(1.6).addScaledVector(along, -.48).addScaledVector(UP, .62);
    if (details.penetration && Math.abs(details.normal.y) < .64) {
      breachFace = details.normal;
      focusThrough = t + 1.25;
      const tangent = side.clone().addScaledVector(breachFace, -side.dot(breachFace)).normalize();
      impactCamera.copy(tangent).addScaledVector(breachFace, 1.06).addScaledVector(UP, .42);
    } else if (Math.abs(details.normal.y) < .64) {
      const behindWall = impactCamera.dot(details.normal);
      if (behindWall < .25) impactCamera.addScaledVector(details.normal, .25 - behindWall);
    }
    if (options.autoCamera && strength >= .38 && !details.peripheral) {
      automatic = 2.4;
      setCamera(1);
    }
  }

  async function buildSortie() {
    if (building) return;
    building = true;
    try {
      const scene = new T.Scene();
      const next = { scene };
      try {
        next.physics = await createPhysics();
        next.light = lighting(scene, camera, renderer, options.sun, map.id, lowQuality);
        const prepareMaterial = (material) => next.light.shadows?.setupMaterial(material);
        next.effects = new FlightParticles(scene, audio, majorImpact, lowQuality);
        const kit = await loadSceneryKit(prepareMaterial);
        next.environment = new Environment({ map: map.id, scene, physics: next.physics,
          prepareMaterial, effects: next.effects, sun: next.light.sun, lowQuality, kit });
        next.craft = await loadAircraft({ scene, physics: next.physics, spec: aircraft, spawn: spawnFor(map.id),
          prepareMaterial, effects: next.effects, lowQuality, onEvent: (event) => report.record(event) });
        next.aero = new Aerodynamics(next.craft, options.weather === 'gusty', map.id);
        next.failures = new FlightFailures(next.craft, options.failures, updateFailures);
      } catch (error) {
        destroyScene(next);
        throw error;
      }
      if (stopped) {
        destroyScene(next);
        return;
      }
      destroyScene(sortie);
      sortie = next;
      report.reset();
      if (failureDialog.open) failureDialog.close();
      updateFailures();
      displayParts(sortie.craft);
      if (renderPass) renderPass.scene = scene;
      t = hudTimer = accumulated = shake = automatic = 0;
      load = 1;
      oldVelocity = impactLocation = impactCamera = breachFace = undefined;
      paused = slow = false;
      control.throttle = commandZero.throttle;
      control.slider.value = String(Math.round(control.throttle * 100));
      setCamera(0);
      updateButtons();
      updateHud(0, commandZero);
    } finally {
      building = false;
    }
  }

  function setCamera(index) {
    cameraMode = index;
    control.orbiting = index === 3;
    get('camera-name').textContent = CAMERAS[index];
    flight.classList.toggle('cockpit', index === 2);
    flight.classList.toggle('impact-view', index === 1 && !!impactLocation);
    get('attitude').hidden = index === 1 || index === 3;
    camera.fov = index === 2 ? 67 : index === 1 ? 47 : 59;
    camera.updateProjectionMatrix();
    sortie?.light.shadows?.updateFrustums();
    cameraReady = false;
  }

  function updateButtons() {
    get('slow-btn').setAttribute('aria-pressed', String(slow || automatic > 0));
    get('pause-btn').setAttribute('aria-pressed', String(paused));
    get('pause-btn').setAttribute('aria-label', paused ? 'Resume flight' : 'Pause flight');
  }

  function dispatch(action) { requested = [...(requested ?? []), action]; }
  function runAction(action) {
    if (action === 'back') returnToDeck();
    if (action === 'camera') setCamera((cameraMode + 1) % CAMERAS.length);
    if (action === 'pause') paused = !paused;
    if (action === 'failures' && !building && !failureDialog.open) {
      updateFailures();
      failureDialog.showModal();
    }
    if (action === 'touch') control.enableTouch(control.overlay.hidden);
    if (action === 'slow') {
      slow = automatic > 0 ? false : !slow;
      automatic = 0;
    }
    if (action === 'restart' && !building) {
      void buildSortie().catch((error) => {
        console.error(error);
        setAlert('RESTART FAILED');
      });
    }
    sortie?.craft.control(action);
    updateButtons();
  }

  function velocityAt(object, point, into) {
    const { part, body } = object;
    if (part) {
      return into.copy(point).sub(part.entryCenter).cross(part.entrySpin).negate().add(part.entryVelocity);
    }
    return object.mass ? into.copy(body.velocityAtPoint(point)) : into.set(0, 0, 0);
  }

  function aircraftContact(source, other, impulse, normalImpulse, point, normal, crush) {
    const { craft, environment } = sortie;
    if (source.part.retired) return;
    const contact = point ?? vec(source.body.worldCom());
    if (!point && other.type === 'terrain') contact.y = Math.max(environment.height(contact.x, contact.z), contact.y - aircraft.radius * .7);
    velocityAt(source, contact, contactVelocity).sub(velocityAt(other, contact, otherVelocity));
    let ground = 'Ground';
    if (map.id === 'coast') ground = environment.airportSurface(contact) ?? ground;
    if (map.id === 'basin' && isBasinRunwayContact(contact)) ground = 'Basin runway';
    const surface = other.surface ?? (other.type === 'terrain' ? ground : other.section ? 'Structure' : 'Debris');
    const structure = !!other.section || other.type === 'scenery';
    craft.hit(source.part, impulse, contact, t, false, {
      surface, velocity: source.part.entryVelocity, relative: contactVelocity, normal, normalImpulse, crush,
      solid: other.type === 'terrain' || other.type === 'crater' || structure, structure, frangible: !!other.section?.breachable,
      terrain: other.type === 'terrain' ? environment : undefined, paved: other.type === 'terrain' && surface !== 'Ground',
    });
  }

  function onContact({ a, b, impulse, normalImpulse, point, normal, crush }) {
    const { damage } = sortie.environment;
    if (a.part) aircraftContact(a, b, impulse, normalImpulse, point, normal?.clone().negate(), crush);
    if (b.part) aircraftContact(b, a, impulse, normalImpulse, point, normal, crush);
    if (a.section && b.mass) damage.hit(a.section, a.cell, b, impulse, b.part?.entryVelocity ?? vec(b.body.linvel()), point);
    if (b.section && a.mass) damage.hit(b.section, b.cell, a, impulse, a.part?.entryVelocity ?? vec(a.body.linvel()), point);
  }

  function simulate(command) {
    const { craft, aero, environment, physics, effects } = sortie;
    sortie.failures.tick(t);
    craft.actuate(command, STEP);
    tracking = aero.apply(command, t, STEP, environment);
    craft.entryForward = entryForward.copy(FORWARD).applyQuaternion(tracking.rotation);
    craft.suspension(environment, command);
    for (const { object } of environment.fragments) {
      if (object.body.isSleeping()) continue;
      object.body.resetForces(false);
      object.body.resetTorques(false);
      environment.buoyancy(object);
    }
    for (const part of craft.parts) {
      if (part.retired) continue;
      const { body } = part.physics;
      part.entryVelocity.copy(body.linvel());
      part.entrySpin.copy(body.angvel());
      part.entryCenter.copy(body.worldCom());
      part.entryPointSpeed = part.entryVelocity.length() + part.entrySpin.length() * part.contactRadius;
      if (!body.isSleeping()) environment.buoyancy(part.physics);
      if (!part.waterImpact) continue;
      craft.hit(part, part.waterImpact.impulse, part.waterImpact.splash, t, true,
        { velocity: part.waterImpact.velocity, normal: UP });
      part.waterImpact = undefined;
    }
    environment.damage.breach?.ahead(craft, t);
    physics.step(onContact, { craft, terrain: environment, time: t });
    environment.damage.breach?.advanceImpact(craft, t);
    const velocity = vec(craft.root.physics.body.linvel());
    if (oldVelocity) {
      report.sample(t, (oldVelocity.length() - velocity.length()) / (STEP * GRAVITY));
      const properAcceleration = velocity.clone().sub(oldVelocity).divideScalar(STEP).addScaledVector(UP, GRAVITY);
      const measured = clamp(properAcceleration.dot(tracking.up) / GRAVITY, -28, 38);
      load = T.MathUtils.lerp(load, measured, .10);
    }
    oldVelocity = velocity;
    const wasGroundCrash = !!craft.groundEntry;
    craft.structure(STEP, load, t, environment);
    if (!wasGroundCrash && craft.groundEntry && options.autoCamera && cameraMode !== 1 && impactCamera && !craft.towerEntry) {
      automatic = 2.4;
      setCamera(1);
    }
    report.sampleOccupants(t, environment);
    environment.update(STEP);
    effects.advanceFires(t);
    if (aircraft.id === 'vortex' && aero.rpm > .84 && t % .027 < STEP) {
      for (const part of craft.parts) {
        if (part.role !== 'engine' || !part.attached || part.burning || part.failed) continue;
        const q = orientation(part.physics.body);
        const back = Z.clone().applyQuaternion(q);
        const exit = vec(part.physics.body.translation()).addScaledVector(back, aircraft.engineLength * .61);
        effects.exhaust(exit, vec(part.physics.body.linvel()).addScaledVector(back, 38), aircraft.engineRadius);
      }
    }
    t += STEP;
  }

  function trackCamera(dt) {
    const { craft, environment } = sortie;
    const root = craft.root.physics.body;
    const position = vec(root.translation());
    const rotation = orientation(root);
    const velocity = vec(root.linvel());
    const forward = FORWARD.clone().applyQuaternion(rotation);
    const nextAim = position.clone();
    const length = aircraft.length;
    camera.up.copy(UP);
    if (cameraMode === 2) {
      desired.copy(new T.Vector3(0, aircraft.radius * .81, -length * .346).applyQuaternion(rotation).add(position));
      nextAim.copy(desired).addScaledVector(forward, 120);
      camera.up.applyQuaternion(rotation);
    } else if (cameraMode === 3) {
      const { yaw, pitch, distance } = control.orbit;
      const radius = length * distance;
      desired.set(Math.sin(yaw) * Math.cos(pitch) * radius, Math.sin(pitch) * radius,
        Math.cos(yaw) * Math.cos(pitch) * radius).add(position);
    } else if (cameraMode === 1) {
      if (impactCamera && impactLocation.distanceToSquared(position) < (length * 15) ** 2) {
        const offset = position.distanceTo(impactLocation);
        let frameScale = (length + Math.min(offset, length * 4) * .47) * Math.max(1, .85 / camera.aspect);
        if (craft.groundEntry) {
          const entry = craft.groundEntry;
          const pullback = T.MathUtils.smoothstep(t - entry.time, .23, 1.4);
          const lead = vec(entry.part.physics.body.translation());
          nextAim.copy(lead).lerp(position, .17 + pullback * .70).addScaledVector(UP, length * .035);
          frameScale = Math.max(length * (.63 + pullback * .58), (entry.crater?.radius ?? 0) * 1.12)
            * Math.max(1, .85 / camera.aspect);
        } else if (breachFace && (t < focusThrough || craft.towerEntry?.exploded !== undefined)) {
          // Keep the opening framed after the wreckage travels behind the building.
          nextAim.copy(craft.towerEntry?.entry ?? impactLocation).addScaledVector(breachFace, 1.4).addScaledVector(UP, length * .025);
          frameScale = length * 1.12 * Math.max(1, .85 / camera.aspect);
        } else {
          nextAim.lerp(impactLocation, .45);
        }
        nextAim.y = Math.max(nextAim.y, environment.height(nextAim.x, nextAim.z) + .95, environment.water ? .9 : -10000);
        desired.copy(nextAim).addScaledVector(impactCamera, frameScale);
        const view = desired.clone().sub(nextAim);
        const reach = view.length();
        const direction = view.divideScalar(reach);
        const ray = new RAPIER.Ray(nextAim, direction);
        const cover = sortie.physics.world.castRay(ray, reach, false, undefined, undefined, undefined, undefined,
          (collider) => {
            const object = sortie.physics.objects.get(collider.handle);
            return object?.type === 'section' || object?.type === 'terrain';
          });
        if (cover && cover.timeOfImpact > 1.8) desired.copy(nextAim).addScaledVector(direction, cover.timeOfImpact - .8);
      } else {
        const angle = t * .29 + .7;
        desired.set(Math.sin(angle) * length * 1.85, length * .44, Math.cos(angle) * length * 1.85).add(position);
        nextAim.addScaledVector(velocity, .07);
      }
    } else {
      const back = forward.clone().negate();
      back.y = clamp(back.y, -.76, .76);
      back.normalize();
      const right = new T.Vector3().crossVectors(UP, back).normalize();
      desired.copy(position).addScaledVector(back, length * 1.30).addScaledVector(right, length * .48);
      desired.y += length * .40;
      nextAim.addScaledVector(forward, length * .26);
    }
    desired.y = Math.max(desired.y, environment.height(desired.x, desired.z) + 2.2, environment.water ? .9 : -10000);
    const impactView = cameraMode === 1 && impactCamera;
    const turbulence = impactView ? shake * .14 : clamp(Math.abs(load - 1) * .020, 0, .12) + shake * .46;
    if (turbulence > .012) {
      desired.x += Math.sin(lastFrame * .051) * turbulence * 2.8;
      desired.y += Math.cos(lastFrame * .061) * turbulence * 2.1;
    }
    const blend = !cameraReady ? 1 : 1 - Math.exp(-dt * (cameraMode === 2 ? 45 : 8));
    camera.position.lerp(desired, blend);
    aim.lerp(nextAim, blend);
    camera.lookAt(aim);
    const direction = camera.getWorldDirection(new T.Vector3());
    const cameraDelta = cameraReady ? direction.distanceTo(previousDirection) : 0;
    lens?.uniforms.drift.value.set(clamp((direction.x - previousDirection.x) * .078, -.013, .013),
      clamp((direction.y - previousDirection.y) * .098, -.013, .013));
    if (!cameraDelta) lens?.uniforms.drift.value.set(0, 0);
    previousDirection.copy(direction);
    cameraReady = true;
    shake *= Math.exp(-dt * 2.3);
  }

  function setAlert(text) {
    const alert = get('flight-alert');
    if (alert.textContent !== text) alert.textContent = text;
    alert.hidden = !text;
  }

  function updateHud(dt, command) {
    const { craft, aero, environment } = sortie;
    const { body } = craft.root.physics;
    const rotation = orientation(body);
    const forward = FORWARD.clone().applyQuaternion(rotation);
    const right = RIGHT.clone().applyQuaternion(rotation);
    const up = UP.clone().applyQuaternion(rotation);
    const roll = -radToDeg(Math.atan2(right.y, up.y));
    const pitch = radToDeg(Math.asin(clamp(forward.y, -1, 1)));
    get('attitude-world').style.transform = 'rotate(' + roll + 'deg) translateY(' + clamp(pitch * 2.05, -75, 75) + 'px)';
    hudTimer -= dt;
    if (hudTimer > 0 && dt > 0) return;
    hudTimer = .09;
    const position = vec(body.translation());
    const velocity = vec(body.linvel());
    const terrain = environment.height(position.x, position.z);
    const anticipated = environment.height(position.x + velocity.x * 3.2, position.z + velocity.z * 3.2);
    const terrainWarning = position.y + Math.min(0, velocity.y * 3.2) < Math.max(terrain, anticipated) + 38
      && velocity.length() > 26 && craft.contactCount === 0 && (velocity.y < -4 || anticipated > terrain + 22);
    const warning = terrainWarning ? 'PULL UP' : aero.stall && craft.contactCount === 0 ? 'STALL' : '';
    const wreck = cameraMode === 1 && impactLocation ? '' : 'AIRFRAME LOST · R TO RESTART';
    setAlert(building && t > 0 ? 'RESETTING FLIGHT' : paused ? 'PAUSED' : craft.wrecked ? wreck : warning);
    if (!paused && !failureDialog.open && !craft.wrecked) audio.warning(warning);
    get('airspeed').textContent = craft.root.retired ? 0 : Math.round(t ? aero.indicated : aircraft.trimSpeed * 1.94);
    get('altitude').textContent = Math.round(position.y * 3.28084).toLocaleString('en-US');
    get('vertical').textContent = craft.root.retired ? 0 : Math.round(velocity.y * 196.85);
    get('gforce').textContent = load.toFixed(1);
    get('throttle').textContent = Math.round(command.throttle * 100);
    let integrity = 0;
    for (const part of craft.parts) {
      const partHealth = part.attached ? part.health : 0;
      integrity += partHealth * part.mass;
      part.readout.value.textContent = part.attached ? part.yield ? 'BENT' : String(Math.round(partHealth * 100)) : 'OFF';
      part.readout.meter.value = Math.round(partHealth * 100);
    }
    get('integrity-value').textContent = Math.round(integrity / aircraft.mass * 100) + '%';
    const flapDegrees = [0, 12, 24, 36][craft.flapSetting];
    get('configuration').textContent = 'GEAR ' + (craft.gearJammed ? 'JAMMED' : craft.gearGoal ? craft.gear > .92 ? 'DOWN' : 'EXTENDING' : craft.gear < .08 ? 'UP' : 'RETRACTING')
      + '  /  FLAPS ' + flapDegrees + '°  /  BRAKE ' + (craft.brakeGoal ? 'OUT' : 'IN')
      + (aircraft.id === 'vortex' ? '  /  M ' + aero.mach.toFixed(2) : '')
      + (aircraft.special === 'ramp' ? '  /  RAMP ' + (craft.ramp > .9 ? 'OPEN' : craft.ramp < .1 ? 'CLOSED' : 'MOVING') : '')
      + (aircraft.special === 'canopy' && !craft.byId.get('canopy').attached ? '  /  CANOPY OFF' : '');
    audio.update({ rpm: aero.rpm, speed: velocity.length(), cockpit: cameraMode === 2,
      health: craft.wrecked ? 0 : craft.runningEngines / aircraft.engines,
      paused: paused || failureDialog.open, slowed: slow || automatic > 0 });
  }

  function loop(now) {
    if (stopped) return;
    const dt = lastFrame ? Math.min(.15, (now - lastFrame) / 1000) : 0;
    lastFrame = now;
    const items = requested ?? [];
    requested = undefined;
    for (const item of items) {
      runAction(item);
      if (stopped) return;
    }
    const command = control.sample(dt);
    const stoppedTime = paused || building || failureDialog.open;
    if (automatic > 0 && !stoppedTime) automatic = Math.max(0, automatic - dt);
    updateButtons();
    const simTime = (stoppedTime ? 0 : dt) * (slow || automatic > 0 ? .25 : 1);
    // Drop excess elapsed time and retain only the fraction of an unconsumed fixed step.
    accumulated = Math.min(accumulated + simTime, STEP * maxSteps);
    const steps = Math.min(maxSteps, Math.floor(accumulated / STEP + 1e-8));
    for (let i = 0; i < steps; i++) simulate(command);
    const elapsed = steps * STEP;
    accumulated = Math.max(0, accumulated - elapsed);
    sortie.craft.sync(elapsed, cameraMode === 2, sortie.aero.rpm);
    trackCamera(dt);
    sortie.craft.retireSmallDebris(t, camera.position);
    sortie.craft.debris.pool.sync(t, camera.position);
    sortie.environment.sync(camera.position, elapsed);
    sortie.light.update?.(t);
    sortie.effects.update(elapsed, camera);
    audio.flushImpacts();
    report.tick(t);
    updateHud(dt, command);
    if (composer) composer.render();
    else renderer.render(sortie.scene, camera);
    frame = requestAnimationFrame(loop);
  }

  function dispose() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    events.abort();
    report.reset();
    if (failureDialog.open) failureDialog.close();
    control.dispose();
    audio.dispose();
    destroyScene(sortie);
    for (const pass of postEffects) pass.dispose();
    composer?.dispose();
    renderer.dispose();
  }

  try {
    get('flight-name').textContent = aircraft.name;
    get('flight-place').textContent = map.name;
    get('structure').open = false;
    const auxiliary = get('touch-controls').querySelector('[data-flight-action="special"]');
    auxiliary.hidden = !aircraft.special;
    auxiliary.textContent = aircraft.special === 'ramp' ? 'Ramp' : 'Eject';
    window.addEventListener('resize', resize, { signal: events.signal });
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      paused = true;
      setAlert('GRAPHICS CONTEXT LOST · RETURN TO FLIGHT DECK');
    }, { signal: events.signal });
    for (const [id, action] of [['camera-btn', 'camera'], ['slow-btn', 'slow'], ['pause-btn', 'pause'],
      ['reset-btn', 'restart'], ['touch-btn', 'touch'], ['failure-btn', 'failures']]) {
      get(id).addEventListener('click', () => dispatch(action), { signal: events.signal });
    }
    get('failure-close').addEventListener('click', () => failureDialog.close(), { signal: events.signal });
    failureDialog.addEventListener('close', () => canvas.focus({ preventScroll: true }), { signal: events.signal });
    for (const button of failureButtons) {
      button.addEventListener('click', () => {
        if (!building) sortie.failures.trigger(button.dataset.failure);
        failureDialog.close();
      }, { signal: events.signal });
    }
    resize();
    await buildSortie();
    frame = requestAnimationFrame(loop);
    return { dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
