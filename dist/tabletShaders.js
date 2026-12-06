import { CustomBlending, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial } from 'three';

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

export function tabletParticles() {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, blending: CustomBlending,
    blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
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
      varying vec3 pigment, data;
      varying vec2 quadUV;
      void main() {
        vec2 p = quadUV * 2. - 1.;
        float edge = dot(p, p);
        float seed = fract(abs(data.z)) * 6.283;
        float waves = sin(p.x * 8. + seed) * sin(p.y * 7. - seed);
        vec2 lobe = vec2(cos(seed), sin(seed)) * .28;
        float lobes = min(length(p - lobe), length(p + lobe) * 1.14);
        float roundPlume = 1. - smoothstep(.03, .99, edge);
        float rolling = (1. - smoothstep(.32, .82, lobes + waves * .07)) * (1. - smoothstep(.73, 1., edge));
        float soft = abs(data.z) > 1. ? rolling : roundPlume;
        float opacity = soft * smoothstep(.02, .65, soft + waves * .24) * data.x;
        if (opacity < .001) discard;
        gl_FragColor = vec4(pigment * (.85 + waves * .15 + p.y * .07), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor = vec4(gl_FragColor.rgb * opacity, data.z < 0. ? 0. : opacity);
      }`,
  });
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
