import { MathUtils, Vector3 } from 'three';
import { GRAVITY, STEP } from './physics.js';

const { clamp, smoothstep } = MathUtils;
const WINDOW = Math.round(.05 / STEP);
const zoneNames = { cockpit: 'Cockpit', forward: 'Forward cabin', center: 'Center cabin', aft: 'Rear cabin' };

export class OccupantRecorder {
  constructor(craft) {
    this.zones = [];
    this.velocity = new Vector3();
    this.spin = new Vector3();
    this.center = new Vector3();
    this.fireCenter = new Vector3();
    for (const [id, count] of Object.entries(craft.spec.seats ?? {})) {
      if (!count) continue;
      const part = id === 'cockpit' ? craft.byId.get('seat') ?? craft.byId.get('nose') : craft.byId.get(id);
      if (!part) continue;
      this.zones.push({ part, count, name: zoneNames[id] ?? part.name, samples: new Float32Array(WINDOW), index: 0,
        sum: 0, peak: 0, crush: 0, damage: 0, fire: 0, water: 0 });
    }
  }

  sample(craft, environment) {
    for (const zone of this.zones) {
      const { part, samples, index } = zone;
      const { body } = part.physics;
      const linear = part.retired ? 0 : this.velocity.copy(body.linvel()).sub(part.entryVelocity).length();
      const angular = part.retired ? 0 : this.spin.copy(body.angvel()).sub(part.entrySpin).length();
      const load = Math.max(0, (linear + angular * Math.min(.6, part.size.x * .16)) / (STEP * GRAVITY) - 2);
      zone.sum += load - samples[index];
      samples[index] = load;
      zone.index = (index + 1) % WINDOW;
      zone.peak = Math.max(zone.peak, zone.sum / WINDOW);
      zone.crush = Math.max(zone.crush, part.crush);
      zone.damage = Math.max(zone.damage, 1 - part.health);
      if (part.retired) continue;
      this.center.copy(body.worldCom());
      if (environment.isSubmerged(this.center)) zone.water += STEP;
      const reach = Math.max(2, craft.spec.radius * 2 + part.size.z * .25);
      for (const nearby of craft.parts) {
        if (!nearby.burning) continue;
        this.fireCenter.copy(nearby.physics.body.worldCom());
        if (this.center.distanceToSquared(this.fireCenter) > reach ** 2) continue;
        zone.fire += STEP;
        break;
      }
    }
  }

  outcome() {
    const totals = { aboard: 0, deceased: 0, injured: 0, survived: 0, uninjured: 0, zones: [] };
    for (const zone of this.zones) {
      const load = smoothstep(zone.peak, 5, 94);
      const intrusion = clamp(zone.crush * .9 + zone.damage * .22, 0, 1);
      const environment = Math.min(.24, zone.fire * .063 + zone.water * .037);
      const exposure = Math.min(1, .63 * load + .42 * intrusion + environment);
      const harm = smoothstep(exposure, .08, .76);
      const fatal = smoothstep(exposure, .38, .98) * harm;
      let deceased = 0, injured = 0;
      // Fixed per-seat variation gives repeatable outcomes for the same flight data.
      for (let seat = 0; seat < zone.count; seat++) {
        const tolerance = (seat + .5) / zone.count;
        if (tolerance <= fatal) deceased++;
        else if (tolerance <= harm) injured++;
      }
      const survived = zone.count - deceased;
      totals.aboard += zone.count;
      totals.deceased += deceased;
      totals.injured += injured;
      totals.survived += survived;
      totals.uninjured += survived - injured;
      totals.zones.push({ name: zone.part.ejected ? 'Ejected seat' : zone.name, survived, injured, deceased });
    }
    return totals;
  }
}
