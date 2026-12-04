import { MathUtils } from 'three';
import { orientation, vec } from './physics.js';

const { clamp } = MathUtils;

export function resolveCrashLoad(part, airframeMass, impulse, normalImpulse, relative, normal, water) {
  const speed = relative.length();
  const normalSpeed = Math.max(0, -relative.dot(normal));
  const slideSpeed = Math.sqrt(Math.max(0, speed * speed - normalSpeed * normalSpeed));
  const effectiveMass = part.physics.mass + airframeMass * .038;
  const closure = Math.min(normalSpeed, (normalImpulse ?? impulse) / effectiveMass);
  // A sideways scrape can load a joint, but stationary contact forces cannot crush the aircraft.
  const shear = Math.min(slideSpeed, Math.max(0, impulse - (normalImpulse ?? impulse) * .65) / effectiveMass);
  return { speed, normalSpeed, slideSpeed, shock: Math.hypot(closure, shear * (water ? .22 : .51)) };
}

export function transmitCrashLoad(source, hit, airframeLength) {
  const visited = new Set([source]);
  const frontier = [{ part: source, shock: hit.shock, due: hit.due }];
  for (let index = 0; index < frontier.length; index++) {
    const { part, shock, due } = frontier[index];
    for (const neighbor of [part.parent, ...part.children]) {
      if (!neighbor || neighbor.retired || visited.has(neighbor)) continue;
      const joint = neighbor === part.parent ? part.physics.joint : neighbor.physics.joint;
      if (!joint?.isValid()) continue;
      visited.add(neighbor);
      const span = neighbor.offset.clone().sub(part.offset);
      const distance = span.length();
      const loadDirection = span.normalize().applyQuaternion(orientation(part.physics.body));
      const axial = Math.abs(loadDirection.dot(hit.normal));
      const fuselage = part.role === 'body' && neighbor.role === 'body';
      const transmission = fuselage ? .43 + axial * .39 : .31 + axial * .24;
      const strength = shock * transmission;
      if (strength < 8) continue;
      const at = due + clamp(distance / (airframeLength * 7), .018, .09);
      const pending = neighbor.crashLoad;
      if (!pending || strength > pending.shock) {
        neighbor.crashLoad = { ...hit, shock: strength, due: pending ? Math.min(pending.due, at) : at,
          point: vec(part.physics.body.worldCom()), direct: false };
      }
      frontier.push({ part: neighbor, shock: strength, due: at });
    }
  }
}
