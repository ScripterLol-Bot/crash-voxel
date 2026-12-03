const get = (id) => document.getElementById(id);
const DELAY_MS = 10000;
const manifest = { atlas: 146, vortex: 1, kestrel: 8, titan: 44 };

export function reportSnapshot(craft) {
  const damaged = craft.parts.filter((part) => !part.attached || part.health < .35).length;
  const integrity = craft.parts.reduce((sum, part) => sum + (part.attached ? part.health * part.mass : 0), 0) / craft.spec.mass;
  const separated = craft.parts.filter((part) => !part.attached).length;
  const people = manifest[craft.spec.id] ?? 1;
  const ejected = craft.spec.id === 'vortex' && craft.byId.get('seat')?.ejected;
  // Fixed story outcomes vary only by broad in-game event state.
  const story = ejected ? [0, 0] : craft.wrecked ? [.23, .31] : damaged > 3 ? [.24, .06] : [.12, 0];
  const deceased = Math.min(people, Math.round(people * story[1]));
  const injured = Math.min(people - deceased, Math.round(people * story[0]));
  return { integrity: Math.round(100 * integrity), separated, people,
    survivors: people - deceased, uninjured: people - deceased - injured, injured, deceased };
}

export class ImpactReport {
  constructor(aircraft, map, signal, onRestart) {
    this.aircraft = aircraft;
    this.map = map;
    this.dialog = get('impact-dialog');
    this.status = get('report-status');
    this.reopen = get('report-reopen');
    this.onRestart = onRestart;
    for (const id of ['impact-close', 'impact-inspect']) {
      get(id).addEventListener('click', () => this.dialog.close(), { signal });
    }
    get('impact-restart').addEventListener('click', () => {
      this.reset();
      this.onRestart();
    }, { signal });
    this.reopen.addEventListener('click', () => this.show(), { signal });
    this.dialog.addEventListener('close', () => get('surface').focus({ preventScroll: true }), { signal });
    this.reset();
  }

  begin(details, start, craft) {
    if (!details || this.details) return;
    this.details = details;
    this.start = start;
    this.craft = craft;
    this.status.querySelector('b').textContent = '10';
    this.status.hidden = false;
    this.timer = setTimeout(() => this.finish(), Math.max(0, DELAY_MS - (performance.now() - start)));
  }

  tick(now) {
    if (!this.details || this.snapshot) return;
    const remaining = Math.max(0, DELAY_MS - (now - this.start));
    const number = String(Math.ceil(remaining / 1000));
    const count = this.status.querySelector('b');
    if (count.textContent !== number) count.textContent = number;
    if (!remaining) this.finish();
  }

  finish() {
    if (!this.details || this.snapshot) return;
    clearTimeout(this.timer);
    this.snapshot = reportSnapshot(this.craft);
    this.status.hidden = true;
    this.reopen.hidden = false;
    this.show();
  }

  show() {
    if (!this.snapshot || this.dialog.open) return;
    const snapshot = this.snapshot;
    const text = {
      'impact-flight': this.aircraft.name + ' · ' + this.map.name,
      'impact-survived': snapshot.survivors + ' of ' + snapshot.people + ' on board survived',
      'outcome-safe': snapshot.uninjured,
      'outcome-injured': snapshot.injured,
      'outcome-deceased': snapshot.deceased,
      'impact-contact': this.details.surface + ' · ' + this.details.section,
      'impact-speed': Math.round(this.details.speed * 1.943844) + ' kt',
      'impact-integrity': snapshot.integrity + '%',
      'impact-separated': snapshot.separated,
    };
    for (const [id, value] of Object.entries(text)) get(id).textContent = String(value);
    this.dialog.showModal();
  }

  reset() {
    clearTimeout(this.timer);
    this.details = this.snapshot = null;
    this.craft = null;
    this.status.hidden = this.reopen.hidden = true;
    if (this.dialog.open) this.dialog.close();
  }
}
