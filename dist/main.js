import { cleanGraphics, getGraphics, graphicsControls, isTouchDisplay, qualityLevels } from './graphicsSettings.js';

const get = (id) => document.getElementById(id);
const icon = (name) => '<svg aria-hidden="true"><use href="#i-' + name + '"></use></svg>';
const maps = [
  { id: 'city', name: 'Glass District', description: 'Towers and river bridges', icon: 'city', position: '0%' },
  { id: 'coast', name: 'Harbor Point', description: 'Airport and cargo port', icon: 'runway', position: '50%' },
  { id: 'alpine', name: 'Coldfall Range', description: 'Snowfields and ravines', icon: 'mountain', position: '100%' },
  { id: 'basin', name: 'Cinder Basin', description: 'Desert mesas and a test airstrip', icon: 'runway' },
  { id: 'jaya', name: 'Jaya Heights', description: 'Tropical city and Crescent Spire', icon: 'city' },
];
const preferences = { aircraft: 'atlas', map: 'coast', weather: 'clear', sun: 'golden', quality: 'standard',
  graphics: {}, failures: 'free', autoCamera: true, sound: true };
try {
  const saved = JSON.parse(localStorage.getItem('faultline-flight') || '{}');
  for (const key of Object.keys(preferences)) {
    if (typeof saved[key] === typeof preferences[key]) preferences[key] = saved[key];
  }
  preferences.graphics = cleanGraphics(preferences.graphics);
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
const loadingScreen = get('loading-screen');
loadingScreen.addEventListener('cancel', (event) => event.preventDefault());
function loadingProgress(percent, stage) {
  get('loading-progress').value = percent;
  get('loading-percent').value = percent + '%';
  get('loading-message').textContent = stage;
}
const graphicsResult = get('graphics-result');

for (const [key, id] of [['weather', 'weather'], ['sun', 'sun'], ['quality', 'quality'], ['failures', 'failure-mode'], ['autoCamera', 'auto-camera'], ['sound', 'sound']]) {
  const control = get(id);
  const property = control.type === 'checkbox' ? 'checked' : 'value';
  control[property] = preferences[key];
  if (key === 'quality' && !control.value) control.value = preferences.quality = 'standard';
  control.addEventListener('change', () => {
    preferences[key] = control[property];
    if (key === 'quality') syncGraphicsOptions();
    updateFlightPlan();
    save();
  });
}

const graphicsOptions = new Map();
for (const { key, label, options = qualityLevels } of graphicsControls) {
  const row = document.createElement('label');
  const select = document.createElement('select');
  const inherited = new Option('Use preset', 'preset');
  select.append(inherited, ...options.map((name, level) => new Option(name, level)));
  row.append(document.createTextNode(label), select);
  get('graphics-options').append(row);
  graphicsOptions.set(key, { select, inherited, options });
  select.addEventListener('change', () => {
    if (select.value === 'preset') delete preferences.graphics[key];
    else preferences.graphics[key] = Number(select.value);
    syncGraphicsOptions();
    updateFlightPlan();
    save();
  });
}

function syncGraphicsOptions() {
  const preset = getGraphics(preferences.quality, undefined, isTouchDisplay());
  for (const [key, { select, inherited, options }] of graphicsOptions) {
    const name = key === 'msaa' || key === 'blur' || key === 'motionBlur'
      ? sampleLabel(preset[key]) : options[preset[key]] ?? 'Off';
    inherited.textContent = 'Use preset (' + name + ')';
    select.value = preferences.graphics[key] ?? 'preset';
  }
  const { msaa, requestedMsaa, graphicsBackend } = get('surface').dataset;
  graphicsResult.hidden = requestedMsaa === undefined;
  if (requestedMsaa !== undefined) {
    graphicsResult.textContent = 'Last flight used ' + sampleLabel(Number(msaa)) + ' MSAA on ' + graphicsBackend
      + (msaa === requestedMsaa ? '.' : ' with ' + sampleLabel(Number(requestedMsaa)) + ' requested.');
  }
}

function sampleLabel(samples) {
  return samples ? samples + 'x' : 'Off';
}

get('open-graphics').addEventListener('click', () => {
  syncGraphicsOptions();
  get('graphics-dialog').showModal();
});
get('reset-graphics').addEventListener('click', () => {
  preferences.graphics = {};
  syncGraphicsOptions();
  updateFlightPlan();
  save();
});

function updateFlightPlan() {
  const map = maps.find((item) => item.id === preferences.map);
  const plane = roster.find((item) => item.id === preferences.aircraft);
  get('hero-location').textContent = map?.name ?? '';
  get('plan-weather').textContent = get('weather').selectedOptions[0]?.text ?? '';
  get('plan-quality').textContent = (get('quality').selectedOptions[0]?.text ?? '')
    + (Object.keys(preferences.graphics).length ? ' · Custom' : '');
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
  const aircraft = roster.find((plane) => plane.id === preferences.aircraft);
  const map = maps.find((item) => item.id === preferences.map);
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  let context;
  if (preferences.sound && AudioContext) {
    try {
      context = new AudioContext();
      void context.resume().catch(() => {});
    } catch { /* graphics and physics are independent of audio */ }
  }
  launch.disabled = true;
  message('');
  get('loading-sortie').textContent = aircraft.name + ' · ' + map.name;
  loadingProgress(8, 'Starting the simulator');
  loadingScreen.showModal();
  const started = performance.now();
  try {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { startSimulation } = await import('./simulator.js');
    simulation = await startSimulation({
      aircraft, map,
      options: { ...preferences, tilt: tiltEnabled },
      context,
      returnToDeck, onProgress: loadingProgress,
    });
    get('deck').hidden = true;
    get('flight').hidden = false;
    const renderError = await simulation.ready;
    if (renderError) throw renderError;
    get('surface').dataset.loadMs = String(Math.round(performance.now() - started));
    loadingProgress(100, 'Ready for flight');
    loadingScreen.close();
    get('surface').focus({ preventScroll: true });
    message('');
  } catch (error) {
    loadingScreen.close();
    if (simulation) returnToDeck();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    console.error(error);
    message('Flight could not start. ' + error.message);
  } finally {
    launch.disabled = false;
  }
});
