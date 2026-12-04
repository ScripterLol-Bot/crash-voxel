import { OccupantRecorder } from './occupants.js';
import { CRUMPLED_THRESHOLD } from './airframeDamage.js';

const get = (id) => document.getElementById(id);
const RECORD_SECONDS = 4;
const CONTACT_INTERVAL = .18;
const MAX_TIMELINE_EVENTS = 64;
const DECELERATION_SAMPLES = 6;
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const knots = (speed) => Math.round(speed * 1.943844) + ' kt';
const impulse = (value) => number.format(value / 1000) + ' kN·s';

export function reportSnapshot(craft) {
  let weighted = 0, separated = 0, crushed = 0;
  for (const part of craft.parts) {
    if (part.attached) weighted += part.health * part.mass;
    else separated++;
    if (part.crush >= CRUMPLED_THRESHOLD) crushed++;
  }
  return { integrity: Math.round(100 * weighted / craft.spec.mass), separated, crushed };
}

function describe(event) {
  if (event.type === 'contact') return event.surface + ' · ' + event.section + ' · ' + impulse(event.impulse);
  if (event.type === 'explosion') return 'Fireball inside the tower';
  if (event.type === 'tower-vent') return 'Dust and debris vented through the far side';
  if (event.type === 'ground-explosion') return 'Ground impact fireball and crater';
  if (event.type === 'fragmentation') return 'Catastrophic airframe breakup';
  if (event.type === 'breach') return event.section + ' broke through the façade';
  if (event.type === 'yield') return event.section + ' joint began to compress';
  if (event.type === 'fire') return event.section + ' caught fire';
  if (event.type === 'separation') return event.section + ' separated';
  return event.section + ' crumpled';
}

export class ImpactReport {
  constructor(aircraft, map, signal, onRestart) {
    this.aircraft = aircraft;
    this.map = map;
    this.dialog = get('impact-dialog');
    this.status = get('report-status');
    this.reopen = get('report-reopen');
    this.timeline = get('impact-timeline');
    this.zones = get('outcome-zones');
    this.deceleration = new Float32Array(DECELERATION_SAMPLES);
    for (const id of ['impact-close', 'impact-inspect']) {
      get(id).addEventListener('click', () => this.dialog.close(), { signal });
    }
    get('impact-restart').addEventListener('click', () => {
      this.reset();
      onRestart();
    }, { signal });
    this.reopen.addEventListener('click', () => this.show(), { signal });
    this.dialog.addEventListener('close', () => get('surface').focus({ preventScroll: true }), { signal });
    this.reset();
  }

  begin(details, craft) {
    if (this.first) return;
    this.first = details;
    this.craft = craft;
    this.occupants = new OccupantRecorder(craft);
    this.elapsed = 0;
    this.contacts = 0;
    this.maxDeceleration = this.decelerationSum = this.decelerationIndex = 0;
    this.deceleration.fill(0);
    this.nextDraw = 0;
    this.lastContact = -Infinity;
    this.lastBreach = new Map();
    this.status.textContent = details.section + ' · ' + details.surface;
    this.status.hidden = this.reopen.hidden = false;
  }

  record(event) {
    if (!this.first || this.snapshot || event.time - this.first.time > RECORD_SECONDS) return;
    if (event.type === 'contact') {
      this.contacts++;
      if (!this.strongest || event.impulse > this.strongest.impulse) this.strongest = event;
      if (event.time - this.lastContact < CONTACT_INTERVAL) return;
      this.lastContact = event.time;
    }
    if (event.type === 'breach') {
      if (event.time - (this.lastBreach.get(event.section) ?? -Infinity) < .35) return;
      this.lastBreach.set(event.section, event.time);
    }
    if (this.events.length < MAX_TIMELINE_EVENTS) this.events.push(event);
  }

  sample(time, deceleration) {
    if (!this.first || this.snapshot || time - this.first.time > RECORD_SECONDS) return;
    const index = this.decelerationIndex;
    this.decelerationSum += deceleration - this.deceleration[index];
    this.deceleration[index] = deceleration;
    this.decelerationIndex = (index + 1) % DECELERATION_SAMPLES;
    this.maxDeceleration = Math.max(this.maxDeceleration, this.decelerationSum / DECELERATION_SAMPLES);
  }

  sampleOccupants(time, environment) {
    if (!this.first || this.snapshot || time - this.first.time >= RECORD_SECONDS) return;
    this.occupants.sample(this.craft, environment);
  }

  tick(time) {
    if (!this.first || this.snapshot) return;
    this.elapsed = Math.max(0, time - this.first.time);
    if (this.elapsed >= RECORD_SECONDS) {
      this.snapshot = { ...reportSnapshot(this.craft), ...this.occupants.outcome() };
      this.status.textContent = 'Impact analysis ready';
      if (this.dialog.open) this.render();
    } else if (this.dialog.open && time >= this.nextDraw) {
      this.nextDraw = time + .2;
      this.render();
    }
  }

  show() {
    if (!this.first) return;
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  render() {
    const snapshot = this.snapshot ?? { ...reportSnapshot(this.craft), ...this.occupants.outcome() };
    const first = this.first;
    const strongest = this.strongest ?? first;
    const text = {
      'impact-flight': this.aircraft.name + ' · ' + this.map.name,
      'impact-window': this.snapshot ? 'First 4 seconds after impact' : 'Recording · ' + this.elapsed.toFixed(1) + ' / 4 s',
      'impact-contact': first.surface + ' · ' + first.section,
      'impact-speed': knots(first.speed),
      'impact-normal-speed': knots(first.inward),
      'impact-pitch': number.format(first.pitch) + '°',
      'impact-impulse': impulse(strongest.impulse) + ' · ' + strongest.section,
      'impact-deceleration': number.format(this.maxDeceleration) + ' g',
      'impact-integrity': snapshot.integrity + '%',
      'impact-separated': snapshot.separated,
      'impact-crushed': snapshot.crushed,
      'impact-contacts': this.contacts,
      'outcome-aboard': snapshot.aboard,
      'outcome-survived': snapshot.survived,
      'outcome-uninjured': snapshot.uninjured,
      'outcome-injured': snapshot.injured,
      'outcome-deceased': snapshot.deceased,
    };
    for (const [id, value] of Object.entries(text)) get(id).textContent = String(value);
    this.zones.replaceChildren(...snapshot.zones.map((zone) => {
      const row = document.createElement('tr');
      const name = document.createElement('th');
      name.scope = 'row';
      name.textContent = zone.name;
      row.append(name);
      for (const value of [zone.survived, zone.injured, zone.deceased]) {
        const field = document.createElement('td');
        field.textContent = value;
        row.append(field);
      }
      return row;
    }));
    while (this.timeline.childElementCount < this.events.length) {
      const event = this.events[this.timeline.childElementCount];
      const row = document.createElement('li');
      const time = document.createElement('time');
      time.textContent = '+' + (event.time - first.time).toFixed(2) + ' s';
      row.append(time, document.createTextNode(describe(event)));
      this.timeline.append(row);
    }
  }

  reset() {
    this.first = this.strongest = this.snapshot = this.craft = this.occupants = null;
    this.events = [];
    this.timeline.replaceChildren();
    this.zones.replaceChildren();
    this.status.hidden = this.reopen.hidden = true;
    if (this.dialog.open) this.dialog.close();
  }
}
