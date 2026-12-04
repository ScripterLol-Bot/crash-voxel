const clamp = (value, min = -1, max = 1) => Math.max(min, Math.min(max, value));
const deadZone = (value) => Math.abs(value) <= .11 ? 0 : Math.sign(value) * ((Math.abs(value) - .11) / .89) ** 1.27;
const pressedKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'KeyQ', 'KeyE', 'Space', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight']);
const actions = new Map([['KeyF', 'flaps'], ['KeyG', 'gear'], ['KeyB', 'brake'], ['KeyC', 'camera'],
  ['KeyT', 'slow'], ['KeyM', 'failures'], ['KeyP', 'pause'], ['KeyR', 'restart'], ['Escape', 'back'], ['KeyJ', 'special']]);
const padActions = new Map([[0, 'camera'], [2, 'brake'], [3, 'slow'], [4, 'flaps'], [5, 'gear'], [9, 'pause']]);

export class InputControls {
  constructor({ canvas, actions: dispatch, tilt }) {
    this.abort = new AbortController();
    const listen = (node, event, callback, options) => node.addEventListener(event, callback, {
      ...options, signal: this.abort.signal,
    });
    this.keys = new Set();
    this.heldTouch = new Set();
    this.touch = { x: 0, y: 0 };
    this.mouse = { x: 0, y: 0 };
    this.orbit = { yaw: .5, pitch: .21, distance: 1.6 };
    this.device = { pitch: 0, roll: 0 };
    this.padButtons = [];
    this.throttle = .64;
    this.slider = document.getElementById('touch-throttle');
    this.overlay = document.getElementById('touch-controls');
    this.orbiting = false;
    this.canvas = canvas;
    this.dispatch = dispatch;
    listen(window, 'keydown', (event) => {
      if (event.target instanceof Element && event.target.closest('dialog[open]')) return;
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
      if (event.code === 'Space' && event.target instanceof HTMLButtonElement) return;
      if (pressedKeys.has(event.code)) {
        event.preventDefault();
        this.keys.add(event.code);
      }
      if (actions.has(event.code) && !event.repeat) {
        event.preventDefault();
        dispatch(actions.get(event.code));
      }
    });
    listen(window, 'keyup', (event) => this.keys.delete(event.code));
    listen(window, 'blur', () => {
      this.keys.clear();
      this.heldTouch.clear();
      this.mouse.x = this.mouse.y = this.touch.x = this.touch.y = 0;
    });
    listen(canvas, 'pointerdown', (event) => {
      if (event.button !== 0 || (event.pointerType === 'touch' && !this.orbiting)) return;
      canvas.setPointerCapture(event.pointerId);
      this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    });
    listen(canvas, 'pointermove', (event) => {
      if (!this.drag || this.drag.id !== event.pointerId) return;
      if (this.orbiting) {
        this.orbit.yaw += (event.clientX - this.drag.x) * -.009;
        this.orbit.pitch = clamp(this.orbit.pitch + (event.clientY - this.drag.y) * .008, -.34, 1.42);
        this.drag.x = event.clientX;
        this.drag.y = event.clientY;
      } else {
        this.mouse.x = clamp((event.clientX - this.drag.x) / 130);
        this.mouse.y = clamp((event.clientY - this.drag.y) / 110);
      }
    });
    const clearDrag = () => { this.drag = undefined; this.mouse.x = this.mouse.y = 0; };
    listen(canvas, 'lostpointercapture', clearDrag);
    listen(canvas, 'pointercancel', clearDrag);
    listen(canvas, 'wheel', (event) => {
      if (!this.orbiting) return;
      event.preventDefault();
      this.orbit.distance = clamp(this.orbit.distance * Math.exp(event.deltaY * .0012), .58, 8);
    }, { passive: false });

    const stick = document.getElementById('touch-stick');
    const knob = stick.firstElementChild;
    let stickPointer;
    const moveStick = (event) => {
      const rect = stick.getBoundingClientRect();
      const radius = rect.width / 2;
      const x = (event.clientX - rect.x - radius) / (radius * .65);
      const y = (event.clientY - rect.y - radius) / (radius * .65);
      const limit = Math.max(1, Math.hypot(x, y));
      this.touch.x = x / limit;
      this.touch.y = y / limit;
      knob.style.transform = 'translate(' + this.touch.x * radius * .62 + 'px,' + this.touch.y * radius * .62 + 'px)';
    };
    listen(stick, 'pointerdown', (event) => {
      if (stickPointer !== undefined) return;
      stickPointer = event.pointerId;
      stick.setPointerCapture(stickPointer);
      moveStick(event);
    });
    listen(stick, 'pointermove', (event) => { if (event.pointerId === stickPointer) moveStick(event); });
    listen(stick, 'lostpointercapture', (event) => {
      if (event.pointerId !== stickPointer) return;
      stickPointer = undefined;
      this.touch.x = this.touch.y = 0;
      knob.style.transform = '';
    });
    listen(this.slider, 'input', () => { this.throttle = this.slider.valueAsNumber / 100; });
    for (const button of this.overlay.querySelectorAll('[data-flight-action]')) {
      listen(button, 'click', () => dispatch(button.dataset.flightAction));
    }
    for (const button of this.overlay.querySelectorAll('[data-hold]')) {
      listen(button, 'pointerdown', (event) => {
        button.setPointerCapture(event.pointerId);
        this.heldTouch.add(button.dataset.hold);
      });
      listen(button, 'lostpointercapture', () => this.heldTouch.delete(button.dataset.hold));
    }
    this.enableTouch(matchMedia('(pointer: coarse)').matches);
    if (tilt) {
      let neutral;
      listen(window, 'deviceorientation', (event) => {
        if (event.beta === null || event.gamma === null) return;
        const angle = (screen.orientation?.angle ?? window.orientation ?? 0) * Math.PI / 180;
        neutral ??= { beta: event.beta, gamma: event.gamma };
        const b = event.beta - neutral.beta;
        const g = event.gamma - neutral.gamma;
        this.device.roll = deadZone(clamp((g * Math.cos(angle) + b * Math.sin(angle)) / 26));
        this.device.pitch = deadZone(clamp((b * Math.cos(angle) - g * Math.sin(angle)) / 26));
      });
    }
  }

  enableTouch(visible) {
    this.overlay.hidden = !visible;
    if (!visible) {
      this.touch.x = this.touch.y = 0;
      this.heldTouch.clear();
    }
    document.getElementById('touch-btn').setAttribute('aria-pressed', String(visible));
  }

  sample(dt) {
    const is = (...keys) => keys.some((key) => this.keys.has(key)) ? 1 : 0;
    const pad = Array.from(navigator.getGamepads?.() || []).find((item) => item?.connected);
    const axis = (index) => deadZone(pad?.axes[index] ?? 0);
    const button = (index) => pad?.buttons[index]?.value || 0;
    for (const [index, name] of padActions) {
      const active = button(index) > .6;
      if (active && !this.padButtons[index]) this.dispatch(name);
      this.padButtons[index] = active;
    }
    const throttleDelta = is('ShiftLeft', 'ShiftRight') - is('ControlLeft', 'ControlRight') + button(7) - button(6);
    if (throttleDelta) {
      this.throttle = clamp(this.throttle + throttleDelta * dt * .48, 0, 1);
      this.slider.value = String(Math.round(this.throttle * 100));
    }
    return {
      pitch: clamp(is('KeyW', 'ArrowUp') - is('KeyS', 'ArrowDown') + this.mouse.y + this.touch.y + axis(1) + this.device.pitch),
      roll: clamp(is('KeyD', 'ArrowRight') - is('KeyA', 'ArrowLeft') + this.mouse.x + this.touch.x + axis(0) + this.device.roll),
      yaw: clamp(is('KeyE') - is('KeyQ') + Number(this.heldTouch.has('yawRight')) - Number(this.heldTouch.has('yawLeft')) + axis(2)),
      throttle: this.throttle,
      wheelBrake: !!is('Space') || button(1) > .6 || this.heldTouch.has('wheelBrake'),
    };
  }

  dispose() { this.abort.abort(); }
}
