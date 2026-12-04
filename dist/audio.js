const envelope = (param, value, at, duration) => param.setTargetAtTime(value, at, duration);

function noise(context, length) {
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * length), context.sampleRate);
  const values = buffer.getChannelData(0);
  let drift = 0;
  for (let i = 0; i < values.length; i++) {
    const white = Math.random() * 2 - 1;
    drift = .986 * drift + white * .014;
    values[i] = white * .82 + drift * 1.8;
  }
  return buffer;
}

export class FlightAudio {
  constructor(context, spec) {
    this.context = context;
    this.prop = !!spec.prop;
    this.lastWarning = -10;
    this.pending = { blast: null, contact: null, scrape: null };
    this.last = { blast: -10, contact: -10, scrape: -10 };
    if (!context) return;
    this.output = context.createGain();
    this.output.gain.value = .40;
    const compressor = context.createDynamicsCompressor();
    this.output.connect(compressor).connect(context.destination);
    this.noise = noise(context, 3);
    this.wash = this.loop('lowpass', 890, .1);
    this.wind = this.loop('bandpass', 690, .55);
    this.tones = [this.oscillator(this.prop ? 'triangle' : 'sine'), this.oscillator(this.prop ? 'sawtooth' : 'triangle')];
  }

  loop(type, frequency, q) {
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    const filter = this.context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = this.context.createGain();
    gain.gain.value = 0;
    source.connect(filter).connect(gain).connect(this.output);
    source.start();
    return { gain, filter };
  }

  oscillator(type) {
    const source = this.context.createOscillator();
    const gain = this.context.createGain();
    source.type = type;
    gain.gain.value = 0;
    source.connect(gain).connect(this.output);
    source.start();
    return { source, gain };
  }

  update({ rpm, speed, cockpit, health, paused, slowed }) {
    if (!this.context) return;
    const at = this.context.currentTime;
    const rate = slowed ? .72 : 1;
    const volume = paused ? 0 : 1;
    envelope(this.output.gain, volume * (cockpit ? .32 : .46), at, .06);
    envelope(this.tones[0].source.frequency, (this.prop ? 25 + 80 * rpm : 42 + 72 * rpm) * rate, at, .09);
    envelope(this.tones[1].source.frequency, (this.prop ? 52 + 147 * rpm : 129 + 385 * rpm) * rate, at, .11);
    envelope(this.tones[0].gain.gain, health * (.025 + rpm * .12), at, .07);
    envelope(this.tones[1].gain.gain, health * rpm * (this.prop ? .024 : .076), at, .07);
    envelope(this.wash.gain.gain, health * (cockpit ? .23 : .43) * rpm, at, .10);
    envelope(this.wash.filter.frequency, (305 + rpm * 1070) * rate, at, .12);
    envelope(this.wind.gain.gain, Math.min(.29, speed * .00143) * (cockpit ? .7 : 1), at, .13);
    envelope(this.wind.filter.frequency, (485 + speed * 4) * rate, at, .18);
  }

  impact(strength, type) {
    if (!this.context) return;
    const group = type === 'blast' ? 'blast' : type === 'scrape' ? 'scrape' : 'contact';
    const current = this.pending[group];
    const priority = strength * (type === 'break' ? 1.4 : 1);
    if (!current || priority > current.priority) this.pending[group] = { strength, type, priority };
  }

  flushImpacts() {
    if (!this.context) return;
    const at = this.context.currentTime;
    for (const group in this.pending) {
      const event = this.pending[group];
      this.pending[group] = null;
      if (!event || at - this.last[group] < (group === 'blast' ? .15 : .075)) continue;
      this.last[group] = at;
      this.playImpact(event.strength, event.type, at);
    }
  }

  playImpact(strength, type, at) {
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    const filter = this.context.createBiquadFilter();
    const gain = this.context.createGain();
    const blast = type === 'blast';
    const metallic = type === 'metal' || type === 'scrape' || type === 'break';
    const duration = blast ? .80 + strength * .30 : type === 'water' ? .66 : metallic ? .16 + Math.min(.36, strength * .18) : .45;
    filter.type = metallic ? 'bandpass' : 'lowpass';
    filter.Q.value = metallic ? (type === 'scrape' ? 4.7 : 1.68) : 0;
    filter.frequency.setValueAtTime(blast ? 200 : type === 'water' ? 1120 : type === 'break' ? 1750 + strength * 420 : metallic ? 2770 : 720, at);
    filter.frequency.exponentialRampToValueAtTime(blast ? 37 : metallic ? 220 : 85, at + duration * .83);
    gain.gain.setValueAtTime(.005, at);
    gain.gain.linearRampToValueAtTime(Math.min(1.7, strength * (blast ? 1.7 : .91)), at + .014);
    gain.gain.exponentialRampToValueAtTime(.005, at + duration);
    source.connect(filter).connect(gain).connect(this.output);
    source.start(at);
    source.stop(at + duration + .035);
    if (!blast) return;
    const pulse = this.context.createOscillator();
    const bass = this.context.createGain();
    pulse.frequency.setValueAtTime(85, at);
    pulse.frequency.exponentialRampToValueAtTime(25, at + .50);
    bass.gain.setValueAtTime(.75 * strength, at);
    bass.gain.exponentialRampToValueAtTime(.001, at + .67);
    pulse.connect(bass).connect(this.output);
    pulse.start(at);
    pulse.stop(at + .70);
  }

  warning(type) {
    if (!this.context || !type) return;
    const at = this.context.currentTime;
    if (at - this.lastWarning < 3.2) return;
    this.lastWarning = at;
    const beep = this.context.createOscillator();
    const gain = this.context.createGain();
    beep.frequency.value = type === 'PULL UP' ? 770 : 590;
    gain.gain.setValueAtTime(.15, at);
    gain.gain.linearRampToValueAtTime(.001, at + .23);
    beep.connect(gain).connect(this.output);
    beep.start(at);
    beep.stop(at + .24);
    if ('speechSynthesis' in window) {
      const speech = new SpeechSynthesisUtterance(type === 'PULL UP' ? 'Terrain. Pull up.' : 'Stall.');
      speech.lang = 'en-US';
      speech.rate = .95;
      speech.volume = .53;
      window.speechSynthesis.speak(speech);
    }
  }

  dispose() {
    if (!this.context) return;
    window.speechSynthesis?.cancel();
    void this.context.close().catch(() => {});
  }
}
