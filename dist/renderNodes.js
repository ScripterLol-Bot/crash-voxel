import { HalfFloatType, MeshBasicNodeMaterial, PostProcessing, UnsignedByteType, Vector2 } from 'three';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { cameraPosition, color, float, mix, normalWorld, pass, positionGeometry, positionWorld,
  smoothstep, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';

// Triplanar projection keeps cliff textures from stretching along the terrain grid.
export function terrainColor(map, quality) {
  const surface = positionWorld.div(152);
  const ground = texture(map, surface.xz);
  if (quality === 1) return ground;
  const slopes = normalWorld.abs().pow(5);
  const sum = slopes.x.add(slopes.y, slopes.z).max(.001);
  const triplanar = texture(map, surface.zy).mul(slopes.x).add(ground.mul(slopes.y),
    texture(map, surface.xy).mul(slopes.z)).div(sum);
  return quality === 3 ? triplanar.mul(noise(surface.xz.mul(7.4)).mul(.25).add(.83)) : triplanar;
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

export function cloudMaterial(seed, time, dusk, highQuality = false) {
  const coords = uv();
  const p = coords.mul(2).sub(1);
  const domain = coords.mul(vec2(5.1, 3.1)).add(vec2(time.mul(.003).add(seed * 19.2), seed * 3.7));
  const detail = noise(domain).mul(.56).add(noise(domain.mul(2.1).add(vec2(17.1, 42))).mul(.26),
    noise(domain.mul(4.2).add(23.15)).mul(.13), noise(domain.mul(8.65).add(1.67)).mul(.05));
  const envelope = float(1).sub(smoothstep(.17, 1.03, p.mul(vec2(.95, 1.02)).length()));
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  const shade = smoothstep(.08, .83, coords.y.add(detail.mul(.26)));
  const volume = highQuality ? shade.mul(.73).add(smoothstep(.27, .75, detail).mul(.27)) : shade;
  material.colorNode = mix(color(dusk ? '#605d76' : '#8e9cb2'), color(dusk ? '#b5a6a6' : '#f3e6df'), volume);
  if (highQuality) {
    const rim = smoothstep(.38, .52, detail).mul(float(1).sub(smoothstep(.55, .72, detail)));
    material.colorNode = material.colorNode.add(color(dusk ? '#ff9863' : '#fff4d3').mul(rim, shade, .54));
  }
  material.opacityNode = smoothstep(.40, .70, detail.add(envelope.mul(.31))).mul(envelope, .82);
  return material;
}

export function waterMaterial(clock, sun, tint, haze, lowQuality, highQuality = false) {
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
  let water = mix(uniform(tint).mul(.8), vec3(.17, .32, .44), fresnel.mul(.66)).add(ripple, vec3(1.34, .88, .53).mul(highlight));
  if (highQuality) {
    const sparkle = vec3(sun).negate().reflect(normal).dot(eye).max(0).pow(180);
    const crest = smoothstep(.72, 1.48, a.sin().add(b.sin().mul(.64))).mul(smoothstep(.53, .78, bands));
    water = water.add(vec3(1.25, 1.08, .82).mul(sparkle), vec3(.41, .53, .54).mul(crest, .52));
  }
  const distance = cameraPosition.sub(surface).length().mul(.000155);
  const material = new MeshBasicNodeMaterial({ fog: false });
  material.positionNode = position.add(vec3(0, wave, 0));
  material.colorNode = mix(water, uniform(haze), float(1).sub(distance.mul(distance).negate().exp()));
  return material;
}

export function flightPost(renderer, scene, camera, graphics, msaa, hdr = true) {
  const { bloom: bloomQuality, grading, blur, motionBlur } = graphics;
  if (!msaa && bloomQuality < 0 && grading < 0 && !blur && !motionBlur) return null;
  const process = new PostProcessing(renderer);
  const input = pass(scene, camera, { samples: msaa, type: hdr ? HalfFloatType : UnsignedByteType });
  const sceneColor = input.getTextureNode('output');
  const lights = bloomQuality < 0 ? null : bloom(sceneColor, [.12, .23, .31, .40][bloomQuality],
    [.18, .23, .27, .36][bloomQuality], [1.7, 1.5, 1.35, 1.2][bloomQuality]);
  const drift = uniform(new Vector2());
  const pixel = uniform(new Vector2(1, 1));
  const coords = uv();
  const source = sceneColor.sample(coords).rgb;
  let image = source;
  if (blur) {
    const radius = 1 + Math.log2(blur);
    let sum = vec3(0);
    const pairs = blur / 2;
    for (let i = 0; i < pairs; i++) {
      const angle = i * Math.PI * (3 - Math.sqrt(5));
      const spread = radius * Math.sqrt((i + .5) / pairs);
      const offset = vec2(Math.cos(angle) * spread, Math.sin(angle) * spread).mul(pixel);
      sum = sum.add(sceneColor.sample(coords.add(offset)).rgb, sceneColor.sample(coords.sub(offset)).rgb);
    }
    image = sum.div(blur);
  }
  if (motionBlur) {
    let trail = source.mul(motionBlur);
    for (let i = 1; i < motionBlur; i++) {
      const offset = drift.mul(i / (motionBlur - 1));
      trail = trail.add(sceneColor.sample(coords.sub(offset)).rgb.mul(motionBlur - i));
    }
    image = mix(image, trail.div(motionBlur * (motionBlur + 1) / 2), blur ? .55 : 1);
  }
  if (lights) image = image.add(lights.rgb);
  if (grading >= 0) {
    const luminance = image.dot(vec3(.2126, .7152, .0722));
    const shadows = float(1).sub(smoothstep(.035, .38, luminance));
    const highlights = smoothstep(.45, 1.25, luminance);
    const strength = [.35, .62, 1, 1.32][grading];
    const grade = vec3(1).add(vec3(-.065, .015, .1).mul(shadows, strength),
      vec3(.10, .015, -.09).mul(highlights, strength));
    const vignette = float(1).sub(smoothstep(.18, .72, coords.sub(.5).mul(vec2(1, .91)).length())
      .mul([.07, .12, .19, .24][grading]));
    image = mix(vec3(luminance), image, 1 + .08 * strength).mul(grade, vignette).max(0);
  }
  process.outputNode = vec4(image, 1);
  return {
    process, drift,
    setSize(width, height) { pixel.value.set(1 / Math.max(1, width), 1 / Math.max(1, height)); },
    dispose() { process.dispose(); input.dispose(); lights?.dispose(); },
  };
}
