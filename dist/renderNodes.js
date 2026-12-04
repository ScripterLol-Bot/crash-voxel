import { MeshBasicNodeMaterial, PostProcessing, Vector2 } from 'three';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { cameraPosition, color, float, mix, normalWorld, pass, positionGeometry, positionWorld,
  smoothstep, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';

// Triplanar projection keeps cliff textures from stretching along the terrain grid.
export function terrainColor(map) {
  const surface = positionWorld.div(152);
  const slopes = normalWorld.abs().pow(5);
  const sum = slopes.x.add(slopes.y, slopes.z).max(.001);
  return texture(map, surface.zy).mul(slopes.x).add(texture(map, surface.xz).mul(slopes.y),
    texture(map, surface.xy).mul(slopes.z)).div(sum);
}

function hash(point) {
  return point.dot(vec2(127.1, 311.7)).sin().mul(43758.5453).fract();
}

function noise(point) {
  const cell = point.floor();
  const part = point.fract();
  const blend = part.mul(part).mul(vec2(3).sub(part.mul(2)));
  return mix(mix(hash(cell), hash(cell.add(vec2(1, 0))), blend.x),
    mix(hash(cell.add(vec2(0, 1))), hash(cell.add(vec2(1))), blend.x), blend.y);
}

export function cloudMaterial(seed, time, dusk) {
  const coords = uv();
  const p = coords.mul(2).sub(1);
  const domain = coords.mul(vec2(5.1, 3.1)).add(vec2(time.mul(.003).add(seed * 19.2), seed * 3.7));
  const detail = noise(domain).mul(.56).add(noise(domain.mul(2.1).add(vec2(17.1, 42))).mul(.26),
    noise(domain.mul(4.2).add(23.15)).mul(.13), noise(domain.mul(8.65).add(1.67)).mul(.05));
  const envelope = float(1).sub(smoothstep(.17, 1.03, p.mul(vec2(.95, 1.02)).length()));
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  material.colorNode = mix(color(dusk ? '#605d76' : '#8e9cb2'), color(dusk ? '#b5a6a6' : '#f3e6df'),
    smoothstep(.08, .83, coords.y.add(detail.mul(.26))));
  material.opacityNode = smoothstep(.40, .70, detail.add(envelope.mul(.31))).mul(envelope, .82);
  return material;
}

export function waterMaterial(clock, sun, tint, haze, lowQuality) {
  const position = positionGeometry;
  const wave = position.x.mul(.055).add(position.z.mul(.025), clock.mul(1.65)).sin().mul(.54)
    .add(position.z.mul(.13).sub(position.x.mul(.021), clock.mul(2.6)).sin().mul(.18));
  const surface = positionWorld;
  const eye = cameraPosition.sub(surface).normalize();
  const domain = surface.xz.mul(.018).add(vec2(clock.mul(.06), 0));
  const bands = noise(domain);
  const a = surface.x.mul(.073).add(surface.z.mul(.047), clock.mul(1.6), bands.mul(4.2));
  const b = surface.z.mul(.156).sub(surface.x.mul(.069), clock.mul(2.1)).add(bands.mul(3));
  const c = surface.x.mul(.72).add(surface.z.mul(.37), clock.mul(3.2));
  const d = surface.x.mul(.35).sub(surface.z.mul(.84), clock.mul(2.8));
  const normal = lowQuality ? vec3(0, 1, 0) : vec3(a.cos().mul(-.051).sub(c.cos().mul(.029), d.cos().mul(.013)), 1,
    b.cos().mul(-.038).sub(c.cos().mul(.018)).add(d.cos().mul(.043))).normalize();
  const fresnel = float(1).sub(normal.dot(eye).max(0)).pow(lowQuality ? 2 : 4);
  const highlight = vec3(sun).negate().reflect(normal).dot(eye).max(0).pow(84);
  const ripple = lowQuality ? surface.x.mul(.16).add(surface.z.mul(.12), clock.mul(1.8)).cos()
    .mul(surface.z.mul(.28).sub(clock.mul(1.4)).sin(), .018)
    : bands.sub(.5).mul(.014).add(b.sin().mul(a.mul(.88).sin(), .012), noise(surface.xz.mul(.16)).sub(.5).mul(.011));
  const water = mix(uniform(tint).mul(.8), vec3(.17, .32, .44), fresnel.mul(.66)).add(ripple, vec3(1.34, .88, .53).mul(highlight));
  const distance = cameraPosition.sub(surface).length().mul(.000155);
  const material = new MeshBasicNodeMaterial({ fog: false });
  material.positionNode = position.add(vec3(0, wave, 0));
  material.colorNode = mix(water, uniform(haze), float(1).sub(distance.mul(distance).negate().exp()));
  return material;
}

export function flightPost(renderer, scene, camera) {
  const process = new PostProcessing(renderer);
  const input = pass(scene, camera);
  const color = input.getTextureNode('output');
  const lights = bloom(color, .31, .27, 1.35);
  const drift = uniform(new Vector2());
  const coords = uv();
  const motion = color.sample(coords).rgb.mul(.58).add(color.sample(coords.sub(drift.mul(.45))).rgb.mul(.25),
    color.sample(coords.sub(drift)).rgb.mul(.17));
  const vignette = float(1).sub(smoothstep(.18, .72, coords.sub(.5).mul(vec2(1, .91)).length()).mul(.19));
  process.outputNode = vec4(motion.add(lights.rgb).mul(vignette), 1);
  return { process, drift, dispose() { process.dispose(); input.dispose(); lights.dispose(); } };
}
