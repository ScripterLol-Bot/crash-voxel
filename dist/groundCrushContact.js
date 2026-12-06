import { MathUtils, Quaternion, Vector3 } from 'three';

const { clamp } = MathUtils;
const down = new Vector3(0, -1, 0);
const forward = new Vector3(0, 0, -1);

export class GroundCrushContact {
  constructor(physics, rapier, step, terrainQuery, craterQuery) {
    this.physics = physics;
    this.rapier = rapier;
    this.dt = step;
    this.active = new Map();
    this.connected = [];
    this.terrainQuery = terrainQuery;
    this.craterQuery = craterQuery;
    this.impulse = new Vector3();
    this.shift = new Vector3();
  }

  refresh(craft, terrain, time) {
    const { world } = this.physics;
    for (const [part, state] of this.active) {
      if (craft.towerEntry || part.retired || !part.physics.body.isEnabled()) this.release(part);
      else if (state.surface.type === 'terrain' && craft.groundEntry?.crater?.contains(state.point, 1.02)) this.release(part);
      else if (time - state.lastStroke > .20 && state.lifted) this.release(part);
    }
    if (craft.towerEntry) return;
    const root = craft.root.physics.body.translation();
    if (!this.active.size && root.y - terrain.height(root.x, root.z) > Math.max(craft.spec.length, craft.spec.span) * .64 + 8) return;
    for (const part of craft.parts) {
      if (part.retired || part.remnant || part.role !== 'body' || this.active.has(part)) continue;
      if (!part.attached && !craft.groundEntry) continue;
      const { body, collider } = part.physics;
      if (body.isSleeping()) continue;
      const velocity = new Vector3().copy(body.linvel());
      const speed = Math.max(11, craft.spec.trimSpeed * .225);
      const pitch = craft.entryForward?.y ?? 0;
      if (velocity.y > -speed * .72 || (!craft.groundEntry && !this.active.size && pitch > -.29)) continue;
      const rotation = collider.rotation();
      const start = collider.translation();
      const craterOnly = craft.groundEntry?.crater?.contains(start, 1.05);
      const query = craterOnly ? this.craterQuery : this.terrainQuery;
      const candidate = world.castShape(start, rotation, velocity, collider.shape, .015, this.dt * 1.12, true,
        this.rapier.QueryFilterFlags.ONLY_FIXED, query, collider, body);
      if (!candidate) continue;
      const normal = new Vector3().copy(candidate.normal1);
      const closing = -velocity.dot(normal);
      const point = new Vector3().copy(candidate.witness1);
      if (normal.y < .48 || closing < speed || terrain.isSubmerged(point)) continue;
      const pose = new Quaternion().copy(rotation).invert();
      const anchor = point.clone().sub(start).addScaledVector(velocity, -candidate.time_of_impact).applyQuaternion(pose);
      const clearance = new Vector3().copy(body.worldCom()).addScaledVector(velocity, candidate.time_of_impact).sub(point).dot(normal);
      const designStroke = clamp(part.size.z * (part.id === 'nose' ? .55 : .27), .56, 6.8);
      const stroke = Math.min(designStroke, Math.max(.36, clearance * .69));
      const attitude = forward.clone().applyQuaternion(rotation);
      const plow = part.id === 'nose' && -attitude.dot(normal) > .43 && closing / velocity.length() > .44;
      const state = { point, normal, anchor, stroke, closing, compressed: 0, work: 0, lastStroke: time, started: time,
        surface: this.physics.objects.get(candidate.collider.handle), query, plow, lifted: false };
      this.active.set(part, state);
      this.physics.setCompliantGround(part.physics, true);
    }
  }

  step(craft, terrain, time) {
    const contacts = [];
    let correctionBudget = .17;
    this.refresh(craft, terrain, time);
    if (!this.active.size) return contacts;
    // Joint and part bookkeeping runs after the contact solve. The membership
    // stays fixed during this step, while each contact still reads live velocity.
    this.connected.length = 0;
    for (const part of craft.parts) {
      if (part.attached && !part.retired) this.connected.push(part);
    }
    for (const [part, state] of this.active) {
      const { body, collider } = part.physics;
      const pose = new Quaternion().copy(collider.rotation());
      const anchor = state.anchor.clone().applyQuaternion(pose).add(collider.translation());
      const origin = anchor.clone().addScaledVector(down, -state.stroke - 3.5);
      const ray = new this.rapier.Ray(origin, down);
      const hit = this.physics.world.castRayAndGetNormal(ray, state.stroke * 2 + 9, false,
        this.rapier.QueryFilterFlags.ONLY_FIXED, state.query, collider, body);
      if (!hit) {
        this.release(part);
        continue;
      }
      state.point.copy(origin).addScaledVector(down, hit.timeOfImpact);
      const normal = state.normal.lerp(hit.normal, .67).normalize();
      if (terrain.isSubmerged(state.point)) {
        this.release(part);
        continue;
      }
      const gap = anchor.clone().sub(state.point).dot(normal);
      const depth = Math.max(0, -gap);
      state.lifted = gap > .25;
      if (gap > .12 && time > state.lastStroke) {
        state.members = undefined;
        continue;
      }
      const members = part.attached ? this.connected : (state.detached ??= [part]);
      const momentum = new Vector3();
      let mass = 0;
      for (const member of members) {
        const weight = member.physics.mass;
        mass += weight;
        momentum.addScaledVector(member.physics.body.linvel(), weight);
      }
      const normalSpeed = -momentum.dot(normal) / mass;
      const localSpeed = -new Vector3().copy(body.velocityAtPoint(anchor)).dot(normal);
      const shellGap = gap + state.compressed;
      const arresting = time - state.started < .20 && normalSpeed > 4.5 && state.compressed < state.stroke * .98;
      if (!arresting && time - state.started > .075) {
        // Prefer the rebuilt hull as soon as it can make contact without an
        // overlap correction. Until then the folded contact carries a local
        // reaction and can lever the fuselage down instead of suspending it.
        const probe = this.physics.world.castShape(collider.translation(), pose, down, collider.shape, .012, .17, true,
          this.rapier.QueryFilterFlags.ONLY_FIXED, state.query, collider, body);
        if (!probe || probe.time_of_impact > .014) {
          this.release(part);
          continue;
        }
        if (shellGap < .08) {
          const supportSpeed = clamp(localSpeed + Math.max(0, -shellGap) * 12, 0, 9);
          const effectiveMass = Math.min(part.physics.mass * 1.35, mass * .26);
          if (supportSpeed > 0) {
            const contactVelocity = new Vector3().copy(body.velocityAtPoint(state.point));
            const tangent = contactVelocity.addScaledVector(normal, -contactVelocity.dot(normal));
            const liftBudget = part.physics.mass * Math.max(0, .74 - normal.dot(body.linvel()));
            const support = Math.min(liftBudget, supportSpeed * effectiveMass);
            const force = normal.clone().multiplyScalar(support);
            const frictionSpeed = Math.min(tangent.length(), support / effectiveMass * (state.plow ? .82 : .26));
            if (frictionSpeed > .003) force.addScaledVector(tangent.normalize(), -frictionSpeed * effectiveMass);
            body.applyImpulseAtPoint(force, state.point, true);
          }
          const correction = Math.min(correctionBudget, .024, Math.max(0, -shellGap - .045));
          if (correction > 0) {
            body.setTranslation(new Vector3().copy(body.translation()).addScaledVector(normal, correction), true);
            correctionBudget -= correction;
          }
        }
        state.members = undefined;
        continue;
      }
      // The design stroke is plastic. More work accumulates as the shell folds,
      // and stored compression never creates a spring force on release.
      const closing = clamp(Math.max(normalSpeed, localSpeed * .82), 0, state.closing * 1.2);
      const travel = Math.min(state.stroke - state.compressed, Math.max(0, Math.max(depth - state.compressed, closing * this.dt)));
      const before = state.compressed;
      state.compressed += travel;
      const progress = state.compressed / state.stroke;
      const ramp = (.76 + progress * .48) * state.closing ** 2 / (2 * state.stroke);
      const dv = Math.min(Math.max(0, normalSpeed), ramp * this.dt + (progress > .87 ? Math.max(0, normalSpeed) * .42 : 0));
      const impulse = dv * mass;
      let workDelta = impulse * Math.max(0, normalSpeed - dv * .5);
      if (impulse > 0) {
        // The contact work is carried by the currently connected structure. Apply
        // mostly normal work during the stroke and limited drag after compaction.
        const tangent = momentum.divideScalar(mass).addScaledVector(normal, normalSpeed);
        const tangentSpeed = tangent.length();
        const drag = Math.min(tangentSpeed, dv * (state.plow ? .27 : normalSpeed > 3 ? .075 : .40));
        const change = normal.clone().multiplyScalar(dv);
        if (tangentSpeed > 0) change.addScaledVector(tangent, -drag / tangentSpeed);
        for (const member of members) member.physics.body.applyImpulse(this.impulse.copy(change).multiplyScalar(member.physics.mass), true);
        if (state.plow) {
          // Spend extra tangential work at the nose; the rest of the airframe
          // can still carry forward into the shortening joints.
          const slip = new Vector3().copy(body.linvel());
          slip.addScaledVector(normal, -slip.dot(normal));
          const speed = slip.length();
          const bite = Math.min(speed * .75, dv * (1.05 + progress * .48));
          if (speed > .02) body.applyImpulse(slip.multiplyScalar(-bite * part.physics.mass / speed), true);
          workDelta += part.physics.mass * bite * (speed - bite * .5);
        }
        state.work += workDelta;
      }
      const correction = Math.min(correctionBudget, Math.max(0, depth - state.compressed - .075));
      if (correction > 0) {
        // Move the linked mass together when a compacted shell reaches its stop.
        // A positional overlap correction does not turn into upward momentum.
        for (const member of members) {
          const other = member.physics.body;
          other.setTranslation(this.shift.copy(other.translation()).addScaledVector(normal, correction), true);
        }
        correctionBudget -= correction;
      }
      const strokeDelta = state.compressed - before;
      if ((normalSpeed > .8 && impulse > 0) || strokeDelta > .001) state.lastStroke = time;
      state.reboundLimit = Math.max(.22, -normalSpeed);
      state.members = members;
      if (strokeDelta > .0015 || impulse > mass * .15) {
        contacts.push({ a: part.physics, b: state.surface, point: state.point.clone(), normal: normal.clone().negate(),
          impulse, normalImpulse: impulse, crush: { progress, work: state.work, workDelta, stroke: state.stroke,
            delta: strokeDelta, depth, closing, entryClosing: state.closing } });
      }
    }
    return contacts;
  }

  settle() {
    for (const { lifted, members, normal, reboundLimit } of this.active.values()) {
      if (lifted || !members) continue;
      let response = 0, mass = 0;
      for (const member of members) {
        mass += member.physics.mass;
        response += normal.dot(member.physics.body.linvel()) * member.physics.mass;
      }
      const rebound = response / mass - reboundLimit;
      if (rebound <= 0) continue;
      for (const member of members) {
        member.physics.body.applyImpulse(this.impulse.copy(normal).multiplyScalar(-rebound * member.physics.mass), true);
      }
    }
  }

  dissipateWreckRebound(contacts) {
    for (const { a, b, normal, crush } of contacts) {
      if (crush || !normal) continue;
      const groundIsB = b.type === 'terrain' || b.type === 'crater';
      if (!groundIsB && a.type !== 'terrain' && a.type !== 'crater') continue;
      const part = (groundIsB ? a : b).part;
      if (!part?.groundStrain || part.role !== 'body' || part.retired) continue;
      const outward = normal.clone().multiplyScalar(groundIsB ? -1 : 1);
      if (outward.y < .40) continue;
      const { body, mass } = part.physics;
      const before = part.entryVelocity.dot(outward);
      const after = outward.dot(body.linvel());
      const excess = after - Math.max(.45, before + .28);
      if (excess > .05) body.applyImpulse(outward.multiplyScalar(-mass * excess), true);
    }
  }

  release(part) {
    this.physics.setCompliantGround(part.physics, false);
    this.active.delete(part);
  }
}
