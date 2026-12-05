export const qualityLevels = ['Low', 'Medium', 'High', 'Extra High'];
export const sampleLevels = ['Off', '2x', '4x', '8x', '16x'];
const samples = [0, 2, 4, 8, 16];

export const graphicsControls = [
  { key: 'resolution', label: 'Render resolution' },
  { key: 'msaa', label: 'Multisample antialiasing (MSAA)', options: sampleLevels },
  { key: 'shadows', label: 'Shadows' },
  { key: 'distance', label: 'Draw distance' },
  { key: 'terrain', label: 'Terrain shading' },
  { key: 'water', label: 'Water shading' },
  { key: 'clouds', label: 'Sky and clouds' },
  { key: 'reflections', label: 'Material reflections' },
  { key: 'bloom', label: 'Bloom' },
  { key: 'grading', label: 'Color grading and vignette' },
  { key: 'blur', label: 'Image blur', options: sampleLevels },
  { key: 'motionBlur', label: 'Camera motion blur', options: sampleLevels },
];

const profiles = {
  low:      { resolution: 0, msaa: 0, shadows: -1, distance: 0, terrain: 0, water: 0, clouds: -1, reflections: -1, bloom: -1, grading: -1, blur: 0, motionBlur: 0 },
  tablet:   { resolution: 1, msaa: 0, shadows: -1, distance: 2, terrain: 0, water: 0, clouds: -1, reflections: -1, bloom: -1, grading: -1, blur: 0, motionBlur: 0 },
  medium:   { resolution: 1, msaa: 0, shadows: 1,  distance: 1, terrain: 1, water: 1, clouds: 1,  reflections: 1,  bloom: 1,  grading: 1,  blur: 0, motionBlur: 0 },
  standard: { resolution: 2, msaa: 0, shadows: 2,  distance: 2, terrain: 2, water: 2, clouds: 2,  reflections: 2,  bloom: 2,  grading: 1,  blur: 0, motionBlur: 2 },
  high:     { resolution: 2, msaa: 0, shadows: 3,  distance: 2, terrain: 3, water: 3, clouds: 3,  reflections: 2,  bloom: 3,  grading: 2,  blur: 0, motionBlur: 2 },
};
const presetResolution = {
  low: { scale: 1, ceiling: .67, pixels: 880000 },
  tablet: { scale: 1, ceiling: 1, pixels: 880000 },
  medium: { scale: 1, ceiling: 1.25, pixels: 1800000 },
  standard: { scale: 1, ceiling: 1.6, pixels: 2700000 },
  high: { scale: 1, ceiling: 2, pixels: 3700000 },
};
const customResolution = [
  { scale: .65, ceiling: 1, pixels: 900000 },
  { scale: .85, ceiling: 1.4, pixels: 1800000 },
  { scale: 1, ceiling: 2, pixels: 3700000 },
  { scale: 1.25, ceiling: 2.5, pixels: 5200000 },
];

export function cleanGraphics(value) {
  const overrides = {};
  for (const { key, options = qualityLevels } of graphicsControls) {
    const level = value?.[key];
    if (Number.isInteger(level) && level >= 0 && level < options.length) overrides[key] = level;
  }
  return overrides;
}

export function getGraphics(preset, overrides, touchDevice) {
  const selected = Object.hasOwn(profiles, preset) ? preset : 'standard';
  const profile = selected === 'standard' && touchDevice ? 'tablet' : selected;
  const custom = cleanGraphics(overrides);
  const levels = { ...profiles[profile], ...custom };
  return {
    ...levels, profile,
    resolutionConfig: customResolution[custom.resolution] ?? presetResolution[profile],
    adaptive: profile === 'tablet' && custom.resolution === undefined,
    economy: profile === 'tablet' || profile === 'low',
    msaa: samples[levels.msaa],
    blur: samples[levels.blur],
    motionBlur: samples[levels.motionBlur],
  };
}

export function isTouchDisplay() {
  return window.matchMedia('(pointer: coarse)').matches
    || (navigator.maxTouchPoints > 1 && /iPad|Macintosh/.test(navigator.userAgent));
}

export function availableMSAA(renderer, requested) {
  if (!requested) return 0;
  // WebGPU accepts one sample (disabled) or four samples per attachment.
  if (renderer.backend.isWebGPUBackend) return requested >= 4 ? 4 : 0;
  const gl = renderer.backend.getContext();
  // The HDR scene pass resolves an RGBA16F color buffer and a DEPTH_COMPONENT24 texture.
  const color = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
  const depth = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, gl.SAMPLES);
  return [16, 8, 4, 2].find((count) => count <= requested && color?.includes(count) && depth?.includes(count)) ?? 0;
}
