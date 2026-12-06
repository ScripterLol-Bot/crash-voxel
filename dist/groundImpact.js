import { BufferAttribute, BufferGeometry, DynamicDrawUsage, MathUtils, Mesh, MeshBasicMaterial, MeshBasicNodeMaterial } from 'three';

const { clamp } = MathUtils;
const CONTACT_GAP = 1.15;

export class GroundImpact {
  constructor(spec) {
    this.speedScale = spec.trimSpeed;
    this.brush = null;
  }

  sample(part, load, point, normal, relative, time, contact) {
    if (part.role === 'gear' || normal.y < .30 || !part.attached) return;
    if (!contact.crush && (load.shock < 1.2 || load.speed < this.speedScale * .27
        || load.shock < 5.5 && load.slideSpeed < this.speedScale * .53)) return;
    const shell = part.role === 'body';
    if (!this.brush || time - this.brush.last > CONTACT_GAP) {
      this.brush = { start: time, last: time, speed: 0, shellLoad: 0, edgeLoad: 0, shellPeak: 0, edgePeak: 0,
        lastPoint: point.clone(), distance: 0, sections: new Set() };
    }
    const skid = this.brush;
    if (time - (part.groundSampleAt ?? -1) < .024) return;
    part.groundSampleAt = time;
    const age = time - skid.last;
    if (age > 0) {
      const carry = Math.exp(-age * .31);
      skid.edgeLoad *= carry;
      skid.shellLoad *= carry;
      skid.distance += Math.min(skid.lastPoint.distanceTo(point), load.slideSpeed * age);
      skid.lastPoint.copy(point);
    }
    skid.last = time;
    skid.speed = Math.max(skid.speed, contact.velocity?.length() ?? load.speed);
    skid.sections.add(part);
    const excess = Math.max(0, load.shock - (shell ? 4.5 : 3.4));
    const slide = clamp(load.slideSpeed / this.speedScale, 0, 1.7);
    const amount = Math.min(31, excess) * (.22 + slide * .29);
    if (shell) {
      skid.shellLoad += amount;
      const peak = Math.max(load.shock, (contact.crush?.closing ?? 0) * .54);
      if (peak >= skid.shellPeak) {
        skid.shellPeak = peak;
        skid.contact = { part, point: point.clone(), normal: normal.clone(), incoming: relative.clone(),
          normalSpeed: Math.max(load.normalSpeed, contact.crush?.entryClosing ?? 0, contact.crush?.closing ?? 0),
          terrain: contact.terrain, paved: contact.paved, pitch: contact.pitch };
      }
      skid.compressed ||= contact.crush?.progress > .03 && peak > 15;
    } else {
      skid.edgeLoad += amount;
      skid.edgePeak = Math.max(skid.edgePeak, load.shock);
    }
  }

  take(time) {
    const skid = this.brush;
    if (!skid?.contact || time - skid.last > CONTACT_GAP) return;
    const heavyArrival = skid.shellPeak > 21 && skid.speed > this.speedScale * .64;
    const carriedSkid = skid.sections.size > 1 && skid.edgePeak > 8 && skid.shellPeak > 8 && skid.shellLoad > 3
      && skid.shellLoad + skid.edgeLoad > (skid.distance > 3 ? 11 : 13) && skid.speed > this.speedScale * .61;
    const shellRoll = skid.shellPeak > 10.5 && skid.shellLoad > 15
      && skid.speed > this.speedScale * .66;
    if (time - skid.start < .045 || !(heavyArrival || carriedSkid || shellRoll || skid.compressed)) return;
    this.brush = null;
    return { ...skid.contact, severity: clamp((skid.shellLoad + skid.edgeLoad) / 24, .36, 1.6) };
  }

  trace(part, load, point, time) {
    if (part.role === 'gear' || load.slideSpeed < 7 || (load.shock < .75 && !part.remnant && part.crush < .16)) return;
    const previous = part.groundTrace;
    const spacing = Math.max(2, part.contactRadius * .36);
    if (previous && (time - previous.time < .075 || previous.point.distanceToSquared(point) < spacing * spacing)) return;
    part.groundTrace = { time, point: point.clone() };
    return {
      strength: clamp(load.slideSpeed / Math.max(18, this.speedScale) + load.shock / 32, .24, 1.55),
      from: previous && time - previous.time < .32 ? previous.point : undefined,
    };
  }
}

export class SkidMarks {
  constructor(environment) {
    this.environment = environment;
    this.limit = environment.lowQuality ? 75 : 160;
    this.count = 0;
  }

  add(from, to, width) {
    const dx = to.x - from.x, dz = to.z - from.z;
    const distance = Math.hypot(dx, dz);
    if (distance < .6 || distance > 23 || Math.abs(to.y - from.y) > distance * .43 + .5) return;
    const side = Math.min(width, distance * .27) * .5 / distance;
    const steps = Math.ceil(distance / 3);
    if (this.count + steps >= this.limit) return;
    const env = this.environment;
    if (!this.mesh) {
      this.positions = new BufferAttribute(new Float32Array(this.limit * 18), 3).setUsage(DynamicDrawUsage);
      const geometry = new BufferGeometry().setAttribute('position', this.positions);
      const Material = env.directGL ? MeshBasicMaterial : MeshBasicNodeMaterial;
      const material = new Material({ color: '#42332a', transparent: true, opacity: .55, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
      env.crater.mask(material);
      this.mesh = new Mesh(geometry, material);
      this.mesh.name = 'Ground scrape marks';
      this.mesh.frustumCulled = false;
      env.scene.add(this.mesh);
    }
    const vertex = (index, u, edge) => {
      const x = from.x + dx * u - dz * side * edge, z = from.z + dz * u + dx * side * edge;
      const ground = Math.max(env.surfaceHeight(x, z), from.y + (to.y - from.y) * u);
      this.positions.setXYZ(index, x, ground + .045, z);
    };
    const offset = this.count * 18;
    for (let i = 0; i < steps; i++) {
      const n = this.count++ * 6;
      const a = i / steps, b = (i + 1) / steps;
      vertex(n, a, -1); vertex(n + 1, a, 1); vertex(n + 2, b, -1);
      vertex(n + 3, b, -1); vertex(n + 4, a, 1); vertex(n + 5, b, 1);
    }
    this.positions.addUpdateRange(offset, steps * 18);
    this.positions.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, this.count * 6);
  }
}
