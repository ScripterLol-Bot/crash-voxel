const labels = { controls: 'Reduced control authority', gear: 'Landing gear jammed' };

export class FlightFailures {
  constructor(craft, mode, onFailure, random = Math.random) {
    this.craft = craft;
    this.onFailure = onFailure;
    this.random = random;
    this.randomAt = mode === 'random' ? 25 + random() * 30 : Infinity;
    this.history = [];
  }

  available(kind) {
    const craft = this.craft;
    if (craft.wrecked) return false;
    if (kind === 'engine') return craft.parts.some((part) => part.role === 'engine' && part.attached && !part.failed);
    if (kind === 'controls') return !craft.controlsFailed;
    if (kind === 'gear') return !craft.gearJammed && craft.parts.some((part) => part.role === 'gear' && part.attached);
    return false;
  }

  trigger(kind, randomEngine = false) {
    if (!this.available(kind)) return;
    let message = labels[kind];
    if (kind === 'engine') {
      const engines = this.craft.parts.filter((part) => part.role === 'engine' && part.attached && !part.failed);
      const index = randomEngine ? Math.floor(this.random() * engines.length) : 0;
      const engine = engines[index];
      engine.failed = true;
      message = engine.name + ' lost power';
    } else if (kind === 'controls') {
      this.craft.controlsFailed = true;
    } else {
      this.craft.gearJammed = true;
      this.craft.gearGoal = this.craft.gear;
    }
    this.history.push(message);
    this.onFailure(message);
  }

  tick(time) {
    if (time < this.randomAt) return;
    this.randomAt = Infinity;
    const available = ['engine', 'controls', 'gear'].filter((kind) => this.available(kind));
    if (available.length) this.trigger(available[Math.floor(this.random() * available.length)], true);
  }
}
