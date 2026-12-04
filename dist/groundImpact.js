import { MathUtils } from 'three';

const { clamp } = MathUtils;
const CONTACT_GAP = 1.05;
const SKID_WINDOW = 2.4;

export class GroundImpact {
  constructor(spec) {
    this.speedScale = spec.trimSpeed;
    this.brush = null;
  }

  sample(part, load, point, normal, relative, time, contact) {
    if (part.role === 'gear' || normal.y < .30 || !part.attached) return;
    if (load.shock < 5.5 && load.slideSpeed < this.speedScale * .53) return;
    if (load.shock < 1.2 || load.speed < this.speedScale * .27) return;
    const shell = part.role === 'body';
    if (!this.brush || time - this.brush.last > CONTACT_GAP || time - this.brush.start > SKID_WINDOW) {
      this.brush = { start: time, last: time, speed: 0, shellLoad: 0, edgeLoad: 0, shellPeak: 0, edgePeak: 0 };
    }
    const skid = this.brush;
    const gap = time - (part.groundSampleAt ?? (time - 1 / 120));
    if (gap < .017 && part.groundSampleAt !== undefined) return;
    part.groundSampleAt = time;
    part.groundStrike = time;
    skid.last = time;
    skid.speed = Math.max(skid.speed, contact.velocity?.length() ?? load.speed);
    const excess = Math.max(0, load.shock - (shell ? 4.5 : 3.4));
    const slide = clamp(load.slideSpeed / this.speedScale, 0, 1.7);
    const amount = Math.min(31, excess) * (.22 + slide * .29);
    if (shell) {
      skid.shellLoad += amount;
      if (load.shock >= skid.shellPeak) {
        skid.shellPeak = load.shock;
        skid.contact = { part, point: point.clone(), normal: normal.clone(), incoming: relative.clone(),
          normalSpeed: load.normalSpeed, terrain: contact.terrain, paved: contact.paved };
      }
    } else {
      skid.edgeLoad += amount;
      skid.edgePeak = Math.max(skid.edgePeak, load.shock);
    }
  }

  take(time) {
    const skid = this.brush;
    if (!skid?.contact || time - skid.last > CONTACT_GAP) return;
    const heavyArrival = skid.shellPeak > 21 && skid.speed > this.speedScale * .64;
    const carriedSkid = skid.edgePeak > 9 && skid.shellPeak > 8 && skid.shellLoad > 3
      && skid.shellLoad + skid.edgeLoad > 13 && skid.speed > this.speedScale * .61;
    const shellRoll = skid.shellPeak > 10.5 && skid.shellLoad > 17
      && skid.speed > this.speedScale * .66;
    if (time - skid.start < .095 || !(heavyArrival || carriedSkid || shellRoll)) return;
    this.brush = null;
    return skid.contact;
  }
}
