import { CustomBlending, DataArrayTexture, GLSL3, LinearFilter, MathUtils, OneFactor,
  OneMinusSrcAlphaFactor, ShaderMaterial } from 'three';

// Direct GLSL versions of the lightweight water and particle materials.
// Advanced presets continue through Three's node renderer.
export function tabletWater(clock, sun, tint, haze, crater) {
  return new ShaderMaterial({
    uniforms: { clock, sun: { value: sun }, tint: { value: tint }, haze: { value: haze },
      cut: crater.cut, heading: crater.direction },
    vertexShader: `
      uniform float clock;
      varying vec3 surface;
      void main() {
        vec3 p = position;
        p.y += sin(p.x * .055 + p.z * .025 + clock * 1.65) * .54
             + sin(p.z * .13 - p.x * .021 + clock * 2.6) * .18;
        vec4 world = modelMatrix * vec4(p, 1.);
        surface = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: `
      uniform float clock;
      uniform vec3 sun, tint, haze;
      uniform vec4 cut, heading;
      varying vec3 surface;
      void main() {
        vec2 delta = (surface.xz - cut.xy) / max(.001, cut.z);
        vec2 craterPosition = vec2(dot(delta, heading.xy) / heading.z, dot(delta, vec2(-heading.y, heading.x)));
        if (cut.z > 0. && cut.w > 2. && dot(craterPosition, craterPosition) < 1.) discard;
        vec3 direction = cameraPosition - surface;
        float range = length(direction);
        vec3 eye = direction / max(.001, range);
        float edge = 1. - max(0., eye.y);
        float highlight = pow(max(0., dot(reflect(-sun, vec3(0., 1., 0.)), eye)), 84.);
        float ripple = cos(surface.x * .16 + surface.z * .12 + clock * 1.8)
                     * sin(surface.z * .28 - clock * 1.4) * .018;
        vec3 water = mix(tint * .8, vec3(.17, .32, .44), edge * edge * .66)
                   + ripple + vec3(1.34, .88, .53) * highlight;
        float fog = range * .000155;
        gl_FragColor = vec4(mix(water, haze, 1. - exp(-fog * fog)), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

const masksPerTurn = 32;
const maskSize = 48;
let bakedMasks;

function particleMask() {
  if (!bakedMasks) {
    // Pack turbulence, rolling dust, and round opacity into one sample per fragment.
    const { smoothstep } = MathUtils;
    bakedMasks = new Uint8Array(maskSize ** 2 * masksPerTurn * 4);
    for (let layer = 0; layer < masksPerTurn; layer++) {
      const angle = layer / masksPerTurn * 6.283;
      const dx = Math.cos(angle) * .28, dy = Math.sin(angle) * .28;
      for (let row = 0; row < maskSize; row++) for (let column = 0; column < maskSize; column++) {
        const x = column / (maskSize - 1) * 2 - 1, y = row / (maskSize - 1) * 2 - 1;
        const edge = x * x + y * y;
        const wave = Math.sin(x * 8 + angle) * Math.sin(y * 7 - angle);
        const lobes = Math.min(Math.hypot(x - dx, y - dy), Math.hypot(x + dx, y + dy) * 1.14);
        const rolling = (1 - smoothstep(lobes + wave * .07, .32, .82)) * (1 - smoothstep(edge, .73, 1));
        const offset = (layer * maskSize ** 2 + row * maskSize + column) * 4;
        bakedMasks[offset] = Math.round(127.5 * (wave + 1));
        bakedMasks[offset + 1] = Math.round(255 * rolling);
        bakedMasks[offset + 2] = Math.round(255 * (1 - smoothstep(edge, .03, .99)));
        bakedMasks[offset + 3] = 255;
      }
    }
  }
  const texture = new DataArrayTexture(bakedMasks, maskSize, maskSize, masksPerTurn);
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export function tabletParticles() {
  const mask = particleMask();
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false, blending: CustomBlending,
    blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    glslVersion: GLSL3,
    uniforms: { mask: { value: mask } },
    vertexShader: `
      attribute vec3 center, plumeColor;
      attribute vec4 plume;
      varying vec3 pigment, data;
      varying vec2 quadUV;
      void main() {
        quadUV = uv;
        data = plume.yzw;
        pigment = plumeColor;
        vec4 view = viewMatrix * vec4(center, 1.);
        float s = sin(plume.z), c = cos(plume.z);
        vec2 rotated = vec2(c * position.x + s * position.y, c * position.y - s * position.x);
        gl_Position = projectionMatrix * vec4(view.xy + rotated * plume.x, view.zw);
      }`,
    fragmentShader: `
      precision highp sampler2DArray;
      uniform sampler2DArray mask;
      varying vec3 pigment, data;
      varying vec2 quadUV;
      out vec4 fragmentColor;
      #define gl_FragColor fragmentColor
      void main() {
        float layer = floor(fract(fract(abs(data.z)) + .5 / ${masksPerTurn}.) * ${masksPerTurn}.);
        vec2 sampleUV = (quadUV * ${maskSize - 1}. + .5) / ${maskSize}.;
        vec3 shape = texture(mask, vec3(sampleUV, layer)).rgb;
        float waves = shape.r * 2. - 1.;
        float soft = abs(data.z) > 1. ? shape.g : shape.b;
        float opacity = soft * smoothstep(.02, .65, soft + waves * .24) * data.x;
        if (opacity < .001) discard;
        gl_FragColor = vec4(pigment * (.78 + waves * .15 + quadUV.y * .14), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor = vec4(gl_FragColor.rgb * opacity, data.z < 0. ? 0. : opacity);
      }`,
  });
  material.addEventListener('dispose', () => mask.dispose());
  return material;
}

export function tabletFacade(material) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `
      attribute vec3 floorExtent;
      varying vec2 facadeUV;
      varying float facadeCap;
    ` + shader.vertexShader.replace('#include <uv_vertex>', `
      #include <uv_vertex>
      vec3 axis = abs(normal);
      vec2 span = vec2(axis.x > .5 ? floorExtent.z : floorExtent.x, floorExtent.y);
      facadeUV = (uv - .5) * span / vec2(12.7, 11.7) + .5;
      facadeCap = axis.y > .5 ? 1. : 0.;
    `);
    shader.fragmentShader = `
      varying vec2 facadeUV;
      varying float facadeCap;
    ` + shader.fragmentShader.replace('#include <map_fragment>', `
      diffuseColor.rgb *= mix(texture2D(map, facadeUV).rgb, vec3(.56, .57, .59), facadeCap);
    `);
  };
  material.customProgramCacheKey = () => 'tablet-facade';
}
