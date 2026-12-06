import { MathUtils, Vector3 } from 'three';
import { GRAVITY, orientation, vec } from './physics.js';

const { clamp, damp, degToRad, lerp } = MathUtils;
const FORWARD = new Vector3(0, 0, -1);
const RIGHT = new Vector3(1, 0, 0);
const UP = new Vector3(0, 1, 0);
const AIR_AT_SEA_LEVEL = 1.225;
const wingFraction = (part) => part.id.includes('inner') ? .294 : .206;
const soundSpeed = (altitude) => Math.sqrt(1.4 * 287.05 * Math.max(216.65, 288.15 - .0065 * altitude));
const mix = (min, max, number) => {
  const u = clamp((number - min) / (max - min), 0, 1);
  return u * u * (3 - 2 * u);
};

export function airDensity(altitude) {
  const h = Math.max(0, altitude);
  return h <= 11000
    ? AIR_AT_SEA_LEVEL * Math.pow(1 - 2.25577e-5 * h, 4.25588)
    : .36392 * Math.exp(-(h - 11000) / 6342);
}

export function windAt(position, time, gusty, map, out = new Vector3()) {
  const phase = position.x * .0034 + position.z * .0041;
  const lift = map === 'alpine' ? 1.55 : 1;
  const gust = gusty ? 1 : .21;
  const shear = Math.tanh((position.y - 360) / 190);
  return out.set(
    gust * (3.8 + 6.5 * shear + 3.4 * Math.sin(phase + time * 1.47)),
    gust * lift * (2.4 * Math.sin(phase * 1.2 - time * 1.2) + Math.cos(position.z * .012 + time * 2.4)),
    gust * (-2.6 - 4.4 * shear + 3.3 * Math.sin(phase * .68 - time * .71)),
  );
}

function crossflowForce(flow, axis, lift, drag, out) {
  flow.normalize();
  return out.crossVectors(axis, flow).normalize().multiplyScalar(lift).addScaledVector(flow, -drag);
}

export class Aerodynamics {
  constructor(aircraft, gusty, map) {
    this.aircraft = aircraft;
    this.gusty = gusty;
    this.map = map;
    this.rpm = aircraft.spec.trimThrottle ?? .64;
    this.alpha = 0;
    this.indicated = 0;
    this.mach = 0;
    this.stall = false;
    this.point = new Vector3();
    this.flow = new Vector3();
    this.wind = new Vector3();
    this.force = new Vector3();
    this.direction = new Vector3();
    this.arm = new Vector3();
    this.aspect = aircraft.spec.span ** 2 / aircraft.spec.area;
    const spec = aircraft.spec;
    const center = aircraft.parts.reduce((sum, part) => sum + part.mass * part.physics.body.worldCom().z, 0) / spec.mass;
    const wing = aircraft.parts.filter((part) => part.role === 'wing')
      .reduce((sum, part) => sum + wingFraction(part) * part.physics.body.worldCom().z, 0);
    const tail = aircraft.parts.filter((part) => part.role === 'stabilizer')
      .reduce((sum, part) => sum + part.physics.body.worldCom().z / 2, 0);
    const tailShare = clamp((center - wing) / (tail - wing), -.17, .23);
    const totalCoefficient = spec.mass * GRAVITY / (.5 * airDensity(aircraft.spawn.y) * spec.trimSpeed ** 2 * spec.area);
    this.trimCoefficient = totalCoefficient * (1 - tailShare);
    this.tailTrim = totalCoefficient * tailShare / .156;
  }

  apply(command, time, dt, environment) {
    const craft = this.aircraft;
    const spec = craft.spec;
    const root = craft.root.physics.body;
    const position = vec(root.translation());
    const rotation = orientation(root);
    const inverse = rotation.clone().invert();
    const relative = vec(root.linvel()).sub(windAt(position, time, this.gusty, this.map, this.wind)).applyQuaternion(inverse);
    const angular = vec(root.angvel()).applyQuaternion(inverse);
    const density = airDensity(position.y);
    const speed = relative.length();
    const q = .5 * density * speed * speed;
    this.alpha = Math.atan2(-relative.y, -relative.z);
    const height = environment ? Math.max(0, position.y - Math.max(environment.water ? 0 : -Infinity,
      environment.height(position.x, position.z))) : Infinity;
    const cushion = (1 - mix(.04, .68, height / spec.span)) * (1 - mix(.18, .60, Math.abs(this.alpha)));
    this.indicated = speed * Math.sqrt(density / AIR_AT_SEA_LEVEL) * 1.943844;
    this.mach = speed / soundSpeed(position.y);
    const stallAngle = degToRad(15 + craft.flaps * 2);
    const stalled = Math.abs(this.alpha) > stallAngle || (this.indicated < spec.stall * (1 - craft.flaps * .18) && height > 11);
    this.stall = !craft.wrecked && stalled;
    const target = craft.wrecked ? 0 : command.throttle;
    this.rpm = lerp(this.rpm, target, 1 - Math.exp(-dt * (spec.prop ? 2.9 : 1.18)));
    const slipstream = spec.prop ? this.rpm ** 2 * 87 * craft.runningEngines / spec.engines : 0;
    const sonicDrag = .035 * mix(.72, .99, this.mach) * (1 - .45 * mix(1.05, 1.55, this.mach));
    for (const part of craft.parts) {
      if (part.retired) continue;
      part.physics.body.resetForces(false);
      part.physics.body.resetTorques(false);
      part.aeroLoad = 0;
      if (part.role === 'engine') {
        part.power = !part.attached || part.flameout ? 0 : part.failed ? damp(part.power, 0, 4.8, dt) : this.rpm * part.health;
      }
    }
    for (const part of craft.parts) {
      if (part.retired) continue;
      const body = part.physics.body;
      if (body.isSleeping()) continue;
      const point = this.point.copy(body.worldCom());
      const flow = this.flow.copy(body.linvel()).sub(windAt(point, time, this.gusty, this.map, this.wind));
      const v = flow.length();
      if (!part.attached || craft.wrecked) {
        if (point.y < -10 || v < .05) continue;
        const rotation = orientation(body);
        const direction = this.direction.copy(flow).divideScalar(v).applyQuaternion(rotation.clone().invert());
        const { x, y, z } = part.size;
        const area = Math.abs(direction.x) * y * z + Math.abs(direction.y) * x * z + Math.abs(direction.z) * x * y;
        const drag = Math.min(.36 * airDensity(point.y) * v * v * area, body.mass() * 24);
        // The broad face catches air off center as the wreckage tumbles.
        const arm = this.arm.set(x * .08, 0, z * .11).applyQuaternion(rotation);
        body.addForceAtPoint(flow.multiplyScalar(-drag / v), point.add(arm), false);
        continue;
      }
      const local = flow.applyQuaternion(inverse);
      const health = .12 + part.health ** 1.2 * .88;
      const partialQ = .5 * airDensity(point.y) * v * v;
      const force = this.force.set(0, 0, 0);
      if (part.role === 'wing') {
        const side = Math.sign(part.offset.x);
        const fraction = wingFraction(part);
        const alpha = Math.atan2(-local.y, -local.z);
        const aileron = part.id.includes('outer') ? 1.0 : .31;
        const deflected = alpha - side * craft.aileron * aileron * .145 * spec.roll;
        const separationGoal = mix(stallAngle * .82, stallAngle * 1.49, Math.abs(deflected));
        part.separation = damp(part.separation || 0, separationGoal, separationGoal > (part.separation ?? 0) ? 9.5 : 3.4, dt);
        const flapLift = craft.flaps * (part.id.includes('inner') ? .61 : .28);
        const attachedLift = clamp(this.trimCoefficient + 4.65 * deflected + flapLift - craft.airbrake * .41, -1.45, 2.15);
        const postStall = .88 * Math.sin(2 * (deflected + this.trimCoefficient / 5.05));
        const coefficient = lerp(attachedLift, postStall, part.separation) * health * (1 + cushion * .08);
        const induced = coefficient ** 2 / (Math.PI * this.aspect * .80) * (1 - cushion * .43);
        const drag = .0165 + induced + craft.flaps * .051 + craft.airbrake * .184
          + part.separation * (.14 + .46 * Math.sin(deflected) ** 2) + sonicDrag;
        crossflowForce(local, RIGHT, partialQ * spec.area * fraction * coefficient,
          partialQ * spec.area * fraction * drag, force);
      } else if (part.role === 'stabilizer') {
        const alpha = Math.atan2(-local.y, -local.z);
        const stabilizingAlpha = clamp(alpha - this.alpha * .33, -.64, .64);
        const elevator = craft.elevator * .98;
        const coefficient = clamp(this.tailTrim + 4.48 * stabilizingAlpha - elevator - .044 * craft.flaps, -1.18, 1.18);
        crossflowForce(local, RIGHT, (partialQ + slipstream) * spec.area * .078 * coefficient * health,
          partialQ * spec.area * .078 * (.019 + coefficient ** 2 * .075), force);
      } else if (part.role === 'fin') {
        const beta = Math.atan2(local.x, Math.max(1, -local.z));
        const tailLoad = clamp(-beta * 2.65 - craft.rudder * .64, -1.3, 1.3);
        const sideArea = spec.area * (spec.id === 'vortex' ? .047 : .10);
        force.set(tailLoad * partialQ * sideArea * health, 0, partialQ * sideArea * .018);
      } else if (part.role === 'engine') {
        const boost = spec.id === 'vortex' ? 1 + .34 * mix(.82, 1, this.rpm) : 1;
        const lapse = Math.pow(density / AIR_AT_SEA_LEVEL, spec.prop ? .87 : .62);
        const curve = spec.prop ? clamp(1.15 - speed * .0025, .34, 1.15) : 1 - .25 * mix(.58, 1.34, this.mach);
        const rpm = part.failed ? part.power : this.rpm;
        const thrust = spec.thrust / spec.engines * Math.pow(rpm, 1.66) * boost * lapse * curve;
        const wash = part.burning ? .40 : 1;
        force.copy(FORWARD).multiplyScalar(thrust * health * wash);
        const windmillDrag = part.flameout ? (spec.prop ? .24 : .10) : part.failed && spec.prop ? .17 : 0;
        force.addScaledVector(local.normalize(), -partialQ * part.dragArea * (.24 + (1 - health) * .36 + windmillDrag));
      } else if (part.role !== 'gear' || craft.gear > .2) {
        const form = part.role === 'gear' ? .85 * craft.gear : .18 + Math.abs(this.alpha) * .58;
        const rampDrag = part.id === 'aft' ? craft.ramp * .23 : 0;
        force.copy(local).normalize().multiplyScalar(-partialQ * part.dragArea * (form + (1 - health) * .68 + rampDrag));
      }
      part.aeroLoad = force.length();
      body.addForce(force.applyQuaternion(rotation), true);
    }
    if (!craft.wrecked) {
      // Damping acts in the body frame so drag on a banked airframe damps the same axes.
      const scale = Math.min(q, 25000) * spec.area * spec.span;
      const trimAngle = clamp(this.alpha, -.36, .36);
      const torque = new Vector3(-angular.x * .0172 - trimAngle * .019, -angular.y * .0088, -angular.z * .0108)
        .multiplyScalar(scale);
      const separation = mix(stallAngle, stallAngle * 1.55, Math.abs(this.alpha));
      torque.z += scale * separation * (.0028 * Math.sin(time * 9.2) - relative.x * .00013);
      root.addTorque(torque.applyQuaternion(rotation), true);
    }
    return { position, rotation, relative, angular, up: UP.clone().applyQuaternion(rotation) };
  }
}
