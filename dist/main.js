const get = (id) => document.getElementById(id);
const icon = (name) => '<svg aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
const maps = [
  { id: 'city', name: 'Glass District', description: 'Towers and river bridges', icon: 'city', position: '0%' },
  { id: 'coast', name: 'Harbor Point', description: 'Airport and cargo port', icon: 'runway', position: '50%' },
  { id: 'alpine', name: 'Coldfall Range', description: 'Snowfields and ravines', icon: 'mountain', position: '100%' },
  { id: 'basin', name: 'Cinder Basin', description: 'Desert mesas and a test airstrip', icon: 'runway' },
  { id: 'jaya', name: 'Jaya Heights', description: 'Tropical city and Crescent Spire', icon: 'city' },
];
const preferences = { aircraft: 'atlas', map: 'coast', weather: 'clear', sun: 'golden', quality: 'standard', failures: 'free', autoCamera: true, sound: true };
try {
  const saved = JSON.parse(localStorage.getItem('faultline-flight') || '{}');
  for (const key of Object.keys(preferences)) {
    if (typeof saved[key] === typeof preferences[key]) preferences[key] = saved[key];
  }
} catch {
  // Flight setup is usable even when private browsing blocks storage.
}
const save = () => {
  try { localStorage.setItem('faultline-flight', JSON.stringify(preferences)); } catch { /* storage is optional */ }
};
const message = (text) => {
  get('launch-state').textContent = text;
  get('launch-state').hidden = !text;
};
let roster = [];
let simulation;
let tiltEnabled = false;

for (const [key, id] of [['weather', 'weather'], ['sun', 'sun'], ['quality', 'quality'], ['failures', 'failure-mode'], ['autoCamera', 'auto-camera'], ['sound', 'sound']]) {
  const control = get(id);
  const property = control.type === 'checkbox' ? 'checked' : 'value';
  control[property] = preferences[key];
  control.addEventListener('change', () => {
    preferences[key] = control[property];
    updateFlightPlan();
    save();
  });
}

function updateFlightPlan() {
  const map = maps.find((item) => item.id === preferences.map);
  const plane = roster.find((item) => item.id === preferences.aircraft);
  get('hero-location').textContent = map?.name ?? '';
  get('plan-weather').textContent = get('weather').selectedOptions[0]?.text ?? '';
  get('plan-quality').textContent = get('quality').selectedOptions[0]?.text ?? '';
  get('plan-failures').textContent = get('failure-mode').selectedOptions[0]?.text ?? '';
  if (!plane) return;
  get('plan-image').src = './assets/' + plane.id + '.png';
  get('plan-image').hidden = false;
  get('plan-plane').textContent = plane.name;
  const seats = Object.values(plane.seats).reduce((sum, count) => sum + count, 0);
  get('plan-type').textContent = plane.type + ' · ' + seats + ' aboard';
}

function attachChoices(container, items, preference, html) {
  if (!items.some((item) => item.id === preferences[preference])) preferences[preference] = items[0].id;
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = preference === 'map' ? 'map-card' : 'aircraft-card';
    button.dataset.id = item.id;
    if (item.position) button.style.setProperty('--map-x', item.position);
    button.innerHTML = html(item) + '<span class="item-check">' + icon('check') + '</span>';
    button.setAttribute('aria-pressed', String(item.id === preferences[preference]));
    button.addEventListener('click', () => {
      preferences[preference] = item.id;
      for (const sibling of container.children) sibling.setAttribute('aria-pressed', String(sibling === button));
      updateFlightPlan();
      save();
    });
    container.append(button);
  }
}

attachChoices(get('map-options'), maps, 'map', (map) => '<span class="map-copy">' + icon(map.icon)
  + '<strong>' + map.name + '</strong><small>' + map.description + '</small></span>');
updateFlightPlan();
get('launch').disabled = true;
const rosterReady = fetch(new URL('./assets/airframes.json', import.meta.url)).then((response) => {
  if (!response.ok) throw new Error('The aircraft catalog could not be loaded.');
  return response.json();
}).then((aircraft) => {
  roster = aircraft;
  attachChoices(get('aircraft-options'), roster, 'aircraft', (plane) => '<span class="aircraft-thumb"><img alt="" src="./assets/'
    + plane.id + '.png"></span><span class="aircraft-copy"><strong>' + plane.name
    + '</strong><small>' + plane.type + '</small></span>');
  get('fleet-count').textContent = roster.length + ' airframes';
  updateFlightPlan();
  get('launch').disabled = false;
}).catch((error) => message(error.message));

for (const id of ['nav-controls', 'footer-controls']) {
  get(id).addEventListener('click', () => get('controls-dialog').showModal());
}
get('nav-settings').addEventListener('click', () => get('settings-dialog').showModal());
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}
for (const id of ['home', 'nav-flight']) get(id).addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
get('nav-hangar').addEventListener('click', () => {
  get('hangar').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  get('aircraft-options').querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
});
get('tilt').addEventListener('click', async () => {
  const status = get('tilt-status');
  if (!window.DeviceOrientationEvent) {
    status.textContent = 'This browser did not expose motion sensors.';
    return;
  }
  if (tiltEnabled) {
    tiltEnabled = false;
    get('tilt').textContent = 'Enable tilt';
    status.textContent = '';
    return;
  }
  try {
    if (typeof DeviceOrientationEvent.requestPermission === 'function'
      && await DeviceOrientationEvent.requestPermission() !== 'granted') {
      status.textContent = 'Motion permission was declined.';
      return;
    }
    tiltEnabled = true;
    get('tilt').textContent = 'Disable tilt';
    status.textContent = 'Tilt will calibrate to the way you hold the tablet at launch.';
  } catch {
    status.textContent = 'Motion access needs a secure browser context.';
  }
});

function returnToDeck() {
  simulation?.dispose();
  simulation = undefined;
  get('flight').hidden = true;
  get('deck').hidden = false;
  get('launch').focus({ preventScroll: true });
}
get('flight-back').addEventListener('click', returnToDeck);
get('launch').addEventListener('click', async () => {
  await rosterReady;
  if (!roster.length || simulation) return;
  const launch = get('launch');
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  let context;
  if (preferences.sound && AudioContext) {
    try {
      context = new AudioContext();
      void context.resume().catch(() => {});
    } catch { /* graphics and physics are independent of audio */ }
  }
  launch.disabled = true;
  message('Loading aircraft, terrain and physics…');
  try {
    const { startSimulation } = await import('./simulator.js');
    simulation = await startSimulation({
      aircraft: roster.find((plane) => plane.id === preferences.aircraft),
      map: maps.find((map) => map.id === preferences.map),
      options: { ...preferences, tilt: tiltEnabled },
      context,
      returnToDeck,
    });
    get('deck').hidden = true;
    get('flight').hidden = false;
    get('surface').focus({ preventScroll: true });
    message('');
  } catch (error) {
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    console.error(error);
    message('Flight could not start. ' + error.message);
  } finally {
    launch.disabled = false;
  }
});
