import * as THREE from 'three'

// Stand-ins for the custom Unity shaders a Sindri .glb names in
// EXT_dapper_data. Each material carries {shader, params, textures,
// textureTransforms}; the params include the shader's own expressions
// (e.g. holo foil's rampIndexExpression), which is what these follow.
// Written for three.js from that description, not ported from Top Shot's
// viewer.
//
// Every builder returns a material plus an `apply(params)` that pushes the
// (possibly animated) params into uniforms, so KHR_animation_pointer channels
// can drive them each frame.

export interface DapperData {
  shader?: string
  params?: Record<string, unknown>
  textures?: Record<string, number>
  textureTransforms?: Record<string, { offset?: number[]; scale?: number[] }>
}
export type Params = Record<string, unknown>
export interface Built {
  material: THREE.Material
  apply(p: Params, ctx: FrameCtx): void
  /** Show this image as the face's artwork (Builder), or restore with null. `glow`: light it like an LED panel. */
  /** `glow`: the art lights itself, at this strength (0 = lit by the scene). */
  override?(tex: THREE.Texture | null, glow?: number): void
  /** Builder foil over custom art: a colour ramp (null keeps the authored one), strength 0–1, speed ×. */
  foil?(o: FoilOpts): void
}
export interface FoilOpts { ramp: THREE.Texture | null; amount: number; speed: number }
export interface FrameCtx {
  time: number
  videoAlpha: number
  glass: { from: THREE.Texture | null; to: THREE.Texture | null; lerp: number }
}

const num = (p: Params, k: string, d: number) => (typeof p[k] === 'number' ? (p[k] as number) : d)
const vec = (p: Params, k: string, d: number[]) => (Array.isArray(p[k]) ? (p[k] as number[]) : d)
const v2 = (a: number[]) => new THREE.Vector2(a[0], a[1])
const c3 = (a: number[]) => new THREE.Color(a[0], a[1], a[2])

/** Overall emission scale: HDRP runs physical exposure, three doesn't. */
const EMISSIVE_EXPOSURE = 0.45

const srgb = (t: THREE.Texture | null) => { if (t) t.colorSpace = THREE.SRGBColorSpace; return t }
const tiled = (t: THREE.Texture | null) => { if (t) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.needsUpdate = true } return t }

const COMMON_VERT = /* glsl */`
  varying vec2 vUv;
  varying vec3 vViewNormal;
  varying vec3 vViewPos;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  #include <common>
  #include <skinning_pars_vertex>
  void main() {
    vUv = uv;
    #include <beginnormal_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <begin_vertex>
    #include <skinning_vertex>
    vec4 world = modelMatrix * vec4(transformed, 1.0);
    vWorldPos = world.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
    vec4 mv = viewMatrix * world;
    vViewPos = mv.xyz;
    vViewNormal = normalize(normalMatrix * objectNormal);
    gl_Position = projectionMatrix * mv;
  }`
const OUT = /* glsl */`
  #include <tonemapping_fragment>
  #include <colorspace_fragment>`

// ── NBA_Holo_Foil ──────────────────────────────────────────────────────────
// Art (or the video, faded in by the viewer) plus a foil layer: a colour ramp
// indexed by the view-space normal perturbed with a tiled foil normal map,
// shifted over time by sin(manualTime), lit by a matcap and masked by the
// colour mask × detail. Unlit, as the source is.
function holoFoil(d: DapperData, tex: (k: string) => THREE.Texture | null, video: THREE.Texture | null): Built {
  const p = d.params || {}
  const u = {
    mainTex: { value: srgb(tex('mainTex')) },
    // Layered art: background (mainTex), midground (the player cutout on the
    // front face), foreground, composited by alpha.
    mgLayer: { value: srgb(tex('mgLayer')) },
    fgLayer: { value: srgb(tex('fgLayer')) },
    hasMg: { value: tex('mgLayer') ? 1 : 0 },
    hasFg: { value: tex('fgLayer') ? 1 : 0 },
    matcap: { value: srgb(tex('matcapLighting')) },
    foilNormal: { value: tiled(tex('foilNormalMap')) },
    ramp: { value: srgb(tiled(tex('colorRamp'))) },
    mask: { value: tex('colorMask') },
    maskDetail: { value: tiled(tex('colorMaskDetail')) },
    videoTex: { value: video },
    hasVideo: { value: video ? 1 : 0 },
    videoAlpha: { value: 0 },
    foilNormalST: { value: v2(vec(p, 'foilNormalST', [1, 1])) },
    maskDetailST: { value: v2(vec(p, 'colorMaskDetailST', [1, 1])) },
    foilNormalIntensity: { value: num(p, 'foilNormalIntensity', 1) },
    rampScale: { value: num(p, 'colorRampScale', 2) },
    amplitude: { value: num(p, 'animationAmplitude', 1) },
    phase: { value: num(p, 'manualTime', 0) },
    foilStrength: { value: Math.min(1.4, num(p, 'emissionIntensity', 5) / 15) },
    // 1 = the authored colour mask; 0 = no foil (custom art, where the mask
    // would trace the donor's shapes and an even sheen crosses the subject).
    useMask: { value: 1 },
    artGain: { value: 1 },
    // Builder foil on custom art: strongest at the face's edges, a light
    // sheen across the middle, so it frames the image instead of crossing it.
    customFoil: { value: 0 },
  }
  const material = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: COMMON_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D mainTex, mgLayer, fgLayer, matcap, foilNormal, ramp, mask, maskDetail, videoTex;
      uniform float hasMg, hasFg, hasVideo, videoAlpha, foilNormalIntensity, rampScale, amplitude, phase, foilStrength, useMask, artGain, customFoil;
      uniform vec2 foilNormalST, maskDetailST;
      varying vec2 vUv;
      varying vec3 vViewNormal;
      void main() {
        vec3 art = texture2D(mainTex, vUv).rgb;
        if (hasMg > 0.5) { vec4 l = texture2D(mgLayer, vUv); art = mix(art, l.rgb, l.a); }
        if (hasFg > 0.5) { vec4 l = texture2D(fgLayer, vUv); art = mix(art, l.rgb, l.a); }
        if (hasVideo > 0.5) art = mix(art, texture2D(videoTex, vUv).rgb, videoAlpha);
        // LED art: lift the bright dots well over 1 so bloom catches them.
        art *= mix(1.0, artGain, smoothstep(0.25, 0.9, max(art.r, max(art.g, art.b))));
        vec3 fn = texture2D(foilNormal, vUv * foilNormalST).xyz * 2.0 - 1.0;
        vec3 n = normalize(vec3(vViewNormal.xy + fn.xy * foilNormalIntensity * 0.35, vViewNormal.z));
        float idx = n.z * rampScale + sin(phase) * amplitude;
        vec3 foil = texture2D(ramp, vec2(fract(idx), 0.5)).rgb;
        vec3 lit = texture2D(matcap, n.xy * 0.5 + 0.5).rgb;
        // Custom art has no mask saying where the subject is, so the foil
        // (swirls, ramps) stays off it entirely rather than crossing the image.
        float m = useMask * texture2D(mask, vUv).r * texture2D(maskDetail, vUv * maskDetailST).r;
        // The foil sits over the art and thins out while the video plays.
        vec3 col = art + foil * lit * m * foilStrength * (1.0 - 0.75 * videoAlpha);
        // Builder foil on custom art: a smooth band in from the edges (frames
        // can cover the outermost strip) and a light sheen across the middle.
        vec2 e2 = abs(vUv - 0.5);
        float edge = smoothstep(0.3, 0.46, max(e2.x, e2.y));
        float fm = (1.0 - useMask) * min(1.0, customFoil * (0.1 + 0.9 * edge));
        col = mix(col, col * 0.7 + foil * (0.55 + 0.6 * lit), fm);
        gl_FragColor = vec4(col, 1.0);
        ${OUT}
      }`,
  })
  const base = num(p, 'manualTime', 0), speed = num(p, 'animationSpeed', 0.5)
  const orig = { main: u.mainTex.value, mg: u.hasMg.value, fg: u.hasFg.value, ramp: u.ramp.value }
  let speedMul = 1
  return {
    material,
    foil(o) {
      u.ramp.value = o.ramp ? srgb(o.ramp) : orig.ramp
      u.customFoil.value = o.amount
      speedMul = o.speed
    },
    override(t, glow) {
      u.mainTex.value = t ? srgb(t) : orig.main
      u.hasMg.value = t ? 0 : orig.mg
      u.hasFg.value = t ? 0 : orig.fg
      u.useMask.value = t ? 0 : 1
      u.artGain.value = t && glow ? glow : 1
    },
    apply(q, ctx) {
      // manualTime is keyed on most clips; a slow drift keeps the foil alive
      // on the interactive clips, which don't key it.
      u.phase.value = num(q, 'manualTime', base) + ctx.time * speed * 0.2 * speedMul
      u.videoAlpha.value = ctx.videoAlpha
    },
  }
}

// ── NBA_Ellipse / NBA_EllipseAnimated ──────────────────────────────────────
// A lit metal surface tiled with dots: base colour where there is no dot,
// HDR emission inside each dot (Ellipse(frac(dotTiling * uv0), dotSize)).
// The animated variant multiplies the emission by a scrolling arrow map.
function ellipse(d: DapperData, tex: (k: string) => THREE.Texture | null): Built {
  const p = d.params || {}
  const animated = d.shader === 'NBA_EllipseAnimated'
  const arrow = tiled(tex('emissiveMap'))
  const tt = d.textureTransforms?.emissiveMap
  const material = new THREE.MeshStandardMaterial({
    color: c3(vec(p, 'color', [1, 1, 1])),
    metalness: num(p, 'metallic', 0),
    roughness: 1 - num(p, 'smoothness', 0.5),
  })
  material.defines = { USE_UV: '' }
  const u = {
    dotTiling: { value: v2(vec(p, 'dotTiling', [40, 40])) },
    dotSize: { value: v2(vec(p, 'dotSize', [0.75, 0.75])) },
    hdrColor: { value: c3(vec(p, 'hdrColor', [1, 1, 1])) },
    exposureWeight: { value: num(p, 'exposureWeight', 1) },
    arrowMap: { value: arrow },
    hasArrow: { value: animated && arrow ? 1 : 0 },
    arrowST: { value: v2(tt?.scale || [1, 1]) },
    speed: { value: v2(vec(p, 'speed', [0, 0])) },
    gap: { value: v2(vec(p, 'gap', [0, 0])) },
    animTime: { value: 0 },
    arrowStrength: { value: num(p, 'emissiveMapStrength', 1) },
    emissiveExposure: { value: EMISSIVE_EXPOSURE },
    // Builder: a team palette lights the dots as a mixed LED strip.
    palette: { value: [new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()] },
    palCount: { value: 0 },
  }
  // The dot colour is the team colour; the Builder recolours it through here.
  material.userData.teamGlow = u.hdrColor
  material.userData.palette = u
  material.onBeforeCompile = s => {
    Object.assign(s.uniforms, u)
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', /* glsl */`#include <common>
        uniform vec2 dotTiling, dotSize, arrowST, speed, gap;
        uniform vec3 hdrColor;
        uniform float exposureWeight, hasArrow, animTime, arrowStrength, emissiveExposure, palCount;
        uniform vec3 palette[5];
        uniform sampler2D arrowMap;
        float nbaHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        // Mixed LED strip: ~55% of dots in the lead colour, the rest spread
        // over the others, fixed per dot so the strip doesn't flicker.
        vec3 nbaDotColour(vec2 uv) {
          if (palCount < 0.5) return hdrColor;
          float h = nbaHash(floor(dotTiling * uv));
          int i = h < 0.55 || palCount < 1.5 ? 0 : 1 + int(floor((h - 0.55) / 0.45 * (palCount - 1.0)));
          vec3 c = palette[0];
          for (int k = 1; k < 5; k++) if (k == i) c = palette[k];
          return c;
        }
        float nbaDot(vec2 uv) {
          vec2 f = (fract(dotTiling * uv) - 0.5) / max(dotSize * 0.5, vec2(1e-3));
          return 1.0 - smoothstep(0.85, 1.0, length(f));
        }`)
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        float nbaD = nbaDot(vUv);
        diffuseColor.rgb *= 1.0 - nbaD;`)
      .replace('#include <emissivemap_fragment>', /* glsl */`#include <emissivemap_fragment>
        float nbaE = nbaD;
        if (hasArrow > 0.5) {
          vec2 a = vUv * arrowST + speed * animTime * (1.0 + gap);
          nbaE *= texture2D(arrowMap, fract(a)).r * arrowStrength;
        }
        totalEmissiveRadiance += nbaDotColour(vUv) * nbaE * exposureWeight * emissiveExposure;`)
  }
  return {
    material,
    apply(q, ctx) {
      u.exposureWeight.value = num(q, 'exposureWeight', u.exposureWeight.value)
      const at = num(q, 'animationTime', -1)
      u.animTime.value = at >= 0 ? at : ctx.time * 0.25
    },
  }
}

// ── NBA_Pearlescent ────────────────────────────────────────────────────────
// The team-logo chrome: a 2D environment image looked up by the reflected
// view direction (rotated about the view axis), its channels split into three
// team colours — env.rgb × rowMatrix(colorRed, colorGreen, colorBlue).
function pearlescent(d: DapperData, tex: (k: string) => THREE.Texture | null): Built {
  const p = d.params || {}
  const tt = d.textureTransforms?.environmentTexture
  const u = {
    env: { value: srgb(tiled(tex('environmentTexture'))) },
    envOffset: { value: v2(tt?.offset || [0, 0]) },
    envScale: { value: v2(tt?.scale || [1, 1]) },
    colorR: { value: c3(vec(p, 'colorRed', [1, 0, 0])) },
    colorG: { value: c3(vec(p, 'colorGreen', [0, 1, 0])) },
    colorB: { value: c3(vec(p, 'colorBlue', [0, 0, 1])) },
    strength: { value: num(p, 'environmentStrength', 1) },
    exposureWeight: { value: num(p, 'exposureWeight', 1) },
    brightness: { value: num(p, 'brightnessModifier', 1) },
    rotation: { value: THREE.MathUtils.degToRad(num(p, 'rotation', 0)) },
  }
  const material = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: COMMON_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D env;
      uniform vec2 envOffset, envScale;
      uniform vec3 colorR, colorG, colorB;
      uniform float strength, exposureWeight, brightness, rotation;
      varying vec3 vViewNormal, vViewPos;
      void main() {
        vec3 n = normalize(vViewNormal);
        vec3 v = normalize(-vViewPos);
        vec3 r = reflect(-v, n);
        float c = cos(rotation), s = sin(rotation);
        r.xy = mat2(c, -s, s, c) * r.xy;
        vec2 uv = vec2(atan(r.x, -r.z) / 6.2831853 + 0.5, asin(clamp(r.y, -1.0, 1.0)) / 3.1415927 + 0.5);
        vec3 e = texture2D(env, uv * envScale + envOffset).rgb;
        vec3 col = e.r * colorR + e.g * colorG + e.b * colorB;
        float fres = pow(1.0 - max(dot(n, v), 0.0), 3.0);
        col *= strength * exposureWeight * brightness * 0.12;
        col += fres * 0.25 * (colorR + colorG) ;
        gl_FragColor = vec4(col, 1.0);
        ${OUT}
      }`,
  })
  return {
    material,
    apply(q) {
      u.strength.value = num(q, 'environmentStrength', u.strength.value)
      const tr = (q.__tt as Record<string, { offset?: number[]; scale?: number[] }> | undefined)?.environmentTexture
      if (tr?.offset) u.envOffset.value.set(tr.offset[0], tr.offset[1])
      if (tr?.scale) u.envScale.value.set(tr.scale[0], tr.scale[1])
    },
  }
}

// ── NBA_Glass_UI_Transition ────────────────────────────────────────────────
// The glass face's printed panel (player name, score, category, legal). Swaps
// faces with a top-down wipe across UVLerpRange, RGB-split by the Offset*
// params and scanlined, the way the Unity shader's parameters describe.
function glassTransition(d: DapperData): Built {
  const p = d.params || {}
  const u = {
    faceA: { value: null as THREE.Texture | null },
    faceB: { value: null as THREE.Texture | null },
    lerp: { value: 1 },
    range: { value: num(p, 'UVLerpRange', 0.5) },
    scan: { value: num(p, 'ScanlineCount', 150) },
    offR: { value: new THREE.Vector2(num(p, 'OffsetRedX', 0), num(p, 'OffsetRedY', 0)) },
    offG: { value: new THREE.Vector2(num(p, 'OffsetGreenX', 0), num(p, 'OffsetGreenY', 0)) },
    offB: { value: new THREE.Vector2(num(p, 'OffsetBlueX', 0), num(p, 'OffsetBlueY', 0)) },
  }
  const material = new THREE.ShaderMaterial({
    uniforms: u,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: COMMON_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D faceA, faceB;
      uniform float lerp, range, scan;
      uniform vec2 offR, offG, offB;
      varying vec2 vUv;
      vec4 face(sampler2D t, vec2 uv, float k) {
        float r = texture2D(t, uv + offR * k).r;
        vec4 g = texture2D(t, uv + offG * k);
        float b = texture2D(t, uv + offB * k).b;
        return vec4(r, g.g, b, g.a);
      }
      void main() {
        // Wipe position runs 0 → 1 + range so the band clears the panel.
        float w = lerp * (1.0 + range);
        float band = smoothstep(w - range, w, 1.0 - vUv.y);
        float k = (1.0 - abs(2.0 * lerp - 1.0)); // glitch peaks mid-transition
        vec4 a = face(faceA, vUv, k);
        vec4 b = face(faceB, vUv, k);
        vec4 c = mix(b, a, band);
        c.rgb *= 1.0 - 0.25 * k * (0.5 + 0.5 * sin(vUv.y * scan * 6.2831853));
        gl_FragColor = vec4(c.rgb, c.a * 0.92);
        ${OUT}
      }`,
  })
  return {
    material,
    apply(_q, ctx) {
      u.faceA.value = ctx.glass.from || ctx.glass.to
      u.faceB.value = ctx.glass.to
      u.lerp.value = ctx.glass.lerp
    },
  }
}

// ── NBA_Lit (greyscale photo panels) ───────────────────────────────────────
function lit(src: THREE.MeshStandardMaterial, d: DapperData): Built {
  const p = d.params || {}
  const m = src.clone()
  const u = { saturation: { value: num(p, 'saturation', 1) } }
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, u)
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float saturation;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float nbaL = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        diffuseColor.rgb = mix(vec3(nbaL), diffuseColor.rgb, saturation);`)
  }
  return { material: m, apply() {} }
}

// ── BloomColour (the neon cage) ────────────────────────────────────────────
function bloomColour(d: DapperData): Built {
  const c = c3(vec(d.params || {}, 'hdrColor', [1, 1, 1])).multiplyScalar(EMISSIVE_EXPOSURE * 0.9)
  return { material: new THREE.MeshBasicMaterial({ color: c, toneMapped: false }), apply() {} }
}

// ── Moment_PhotoVideoPanel (Rare and below: the player face) ──────────────
// Photo (saturation-adjusted), the overlay composited by its alpha, and the
// video revealed through screen-space scanlines as videoBlendAlpha rises:
// frac(screenUV.y * scanlineCount) < videoBlendAlpha ? video : photo.
// A soft bottom gradient darkens the last eighth. Unlit.
function photoVideoPanel(d: DapperData, tex: (k: string) => THREE.Texture | null, video: THREE.Texture | null): Built {
  const p = d.params || {}
  const u = {
    mainTex: { value: srgb(tex('mainTex')) },
    overlayTex: { value: srgb(tex('overlayTex')) },
    hasOverlay: { value: tex('overlayTex') ? 1 : 0 },
    videoTex: { value: video },
    hasVideo: { value: video ? 1 : 0 },
    videoAlpha: { value: 0 },
    saturation: { value: num(p, 'saturation', 1) },
    tint: { value: c3(vec(p, 'color', [1, 1, 1])) },
    scan: { value: num(p, 'scanlineCount', 150) },
    resolution: { value: new THREE.Vector2(1, 1) },
  }
  const material = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: COMMON_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D mainTex, overlayTex, videoTex;
      uniform float hasOverlay, hasVideo, videoAlpha, saturation, scan;
      uniform vec3 tint;
      varying vec2 vUv;
      void main() {
        vec3 photo = texture2D(mainTex, vUv).rgb;
        float l = dot(photo, vec3(0.299, 0.587, 0.114));
        photo = mix(vec3(l), photo, saturation) * tint;
        if (hasOverlay > 0.5) { vec4 o = texture2D(overlayTex, vUv); photo = mix(photo, o.rgb, o.a); }
        vec3 col = photo;
        if (hasVideo > 0.5 && videoAlpha > 0.001) {
          vec3 vid = texture2D(videoTex, vUv).rgb;
          float line = fract(gl_FragCoord.y / 4.0 * (scan / 150.0));
          col = line < videoAlpha ? vid : photo;
        }
        col *= clamp(clamp(vUv.y / 0.125, 0.0, 1.0) + 0.125, 0.0, 1.0);
        gl_FragColor = vec4(col, 1.0);
        ${OUT}
      }`,
  })
  const orig = { main: u.mainTex.value, ov: u.hasOverlay.value }
  return {
    material,
    apply(_q, ctx) { u.videoAlpha.value = ctx.videoAlpha },
    override(t) { u.mainTex.value = t ? srgb(t) : orig.main; u.hasOverlay.value = t ? 0 : orig.ov },
  }
}

// ── NBA_VertexColor_PanelUI (the set-art and legal panels) ─────────────────
// Base colour lerped to the panel art by the art's alpha. The art is scaled
// by texMult against a near-black base (0.0046 × 200 ≈ 0.9), then contrast
// and saturation are applied — skipping that is what left the cover muted.
// texMult is keyed by the intro to fade the art in.
function panelUI(d: DapperData, tex: (k: string) => THREE.Texture | null): Built {
  const p = d.params || {}
  const baseCol = vec(p, 'baseColor', [0, 0, 0, 1])
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: num(p, 'metallic', 0.5) * 0.4,
    roughness: 1 - num(p, 'smoothness', 0.5),
    map: srgb(tex('baseMap')),
  })
  const u = {
    baseCol: { value: c3(baseCol) },
    texMult: { value: num(p, 'texMult', 1) },
    contrast: { value: num(p, 'contrast', 1) },
    saturation: { value: num(p, 'saturation', 1) },
  }
  material.onBeforeCompile = s => {
    Object.assign(s.uniforms, u)
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 baseCol;\nuniform float texMult, contrast, saturation;')
      .replace('#include <map_fragment>', `#ifdef USE_MAP
        vec4 nbaT = texture2D(map, vMapUv);
        vec3 art = nbaT.rgb * baseCol * texMult;
        art = (art - 0.5) * contrast + 0.5;
        float nbaL = dot(art, vec3(0.2126, 0.7152, 0.0722));
        art = max(mix(vec3(nbaL), art, saturation), 0.0);
        diffuseColor.rgb = mix(baseCol, art, nbaT.a);
      #endif`)
  }
  const origMap = material.map
  return {
    material,
    apply(q) { u.texMult.value = num(q, 'texMult', u.texMult.value) },
    // A custom cover is shown as authored, not through texMult's scaling.
    override(t, glow) {
      material.map = t ? srgb(t) : origMap
      u.texMult.value = t ? 1 / Math.max(u.baseCol.value.r, 1e-3) : num(p, 'texMult', 1)
      // LED art emits: the dots light themselves and bloom.
      material.emissiveMap = t && glow ? t : null
      material.emissive.set(t && glow ? 0xffffff : 0x000000)
      material.emissiveIntensity = t && glow ? 0.85 * glow : 1
      material.needsUpdate = true
    },
  }
}

// ── NBA_Environment2D (Rare gold logo) ─────────────────────────────────────
// Metal whose reflection comes from a 2D environment image looked up by
// world-space view and normal, desaturated by environmentSaturation and
// tinted by the base colour.
function environment2D(d: DapperData, tex: (k: string) => THREE.Texture | null): Built {
  const p = d.params || {}
  const tt = d.textureTransforms?.environmentTexture
  const u = {
    env: { value: srgb(tiled(tex('environmentTexture'))) },
    envScale: { value: v2(tt?.scale || [1, 1]) },
    envOffset: { value: v2(tt?.offset || [0, 0]) },
    tint: { value: c3(vec(p, 'color', [1, 1, 1])) },
    strength: { value: num(p, 'environmentStrength', 1) * num(p, 'exposureWeight', 1) },
    envSat: { value: num(p, 'environmentSaturation', 1) },
    envContrast: { value: num(p, 'environmentContrast', 1) },
    envColor: { value: c3(vec(p, 'environmentColor', [1, 1, 1])) },
    metallic: { value: num(p, 'metallic', 1) },
  }
  const material = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: COMMON_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D env;
      uniform vec2 envScale, envOffset;
      uniform vec3 tint, envColor;
      uniform float strength, envSat, envContrast, metallic;
      varying vec3 vWorldNormal, vWorldPos;
      void main() {
        vec3 n = normalize(vWorldNormal);
        vec3 v = normalize(cameraPosition - vWorldPos);
        vec3 r = reflect(-v, n);
        vec2 uv = vec2(atan(r.x, -r.z) / 6.2831853 + 0.5, asin(clamp(r.y, -1.0, 1.0)) / 3.1415927 + 0.5);
        vec3 e = texture2D(env, uv * envScale + envOffset).rgb;
        float l = dot(e, vec3(0.299, 0.587, 0.114));
        e = mix(vec3(l), e, envSat);
        e = max((e - 0.5) * envContrast + 0.5, 0.0);
        // Metal tints its reflection by the base colour (Rare gold); a
        // dielectric adds an untinted reflection over a dark base (Ultimate).
        vec3 refl = mix(envColor * e * 0.35, tint * e, metallic);
        vec3 col = mix(tint, vec3(0.0), metallic) + refl * strength * mix(0.35, 0.15, metallic);
        gl_FragColor = vec4(col, 1.0);
        ${OUT}
      }`,
  })
  return { material, apply() {} }
}

// ── Collectible_Rare_Gold (3D numbers) ─────────────────────────────────────
// Metal lerped from a dark base to gold by vertex colour alpha, smoothness
// scaled by vertex red, a touch of noise. Emissive keeps it lit in the glow.
function rareGold(src: THREE.Material, d: DapperData): Built {
  const p = d.params || {}
  const gold = c3(vec(p, 'secondaryColor', [0.32, 0.17, 0.05]))
  const material = new THREE.MeshStandardMaterial({
    color: gold,
    metalness: num(p, 'metalness', 1),
    roughness: 1 - num(p, 'smoothness', 0.7),
    emissive: gold.clone().multiplyScalar(num(p, 'emissive', 0) * 0.08),
    vertexColors: (src as THREE.MeshStandardMaterial).vertexColors,
  })
  return { material, apply() {} }
}

// ── NBA_Unlit (parallel frame faces and glows) ────────────────────────────
// Texture × colour, saturation-adjusted; a large `emissive` (the Jukebox
// glow runs at 155) makes it a bloom source.
function unlit(d: DapperData, tex: (k: string) => THREE.Texture | null): Built {
  const p = d.params || {}
  const glow = Math.max(...vec(p, 'emissive', [0, 0, 0]).slice(0, 3))
  const u = {
    map: { value: srgb(tex('mainTex')) },
    hasMap: { value: tex('mainTex') ? 1 : 0 },
    tint: { value: c3(vec(p, 'color', [1, 1, 1])) },
    saturation: { value: Math.min(3, num(p, 'saturation', 1)) },
    gain: { value: glow > 1 ? Math.min(2.2, 1 + Math.log10(glow) * 0.5) : 1 },
  }
  const material = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: COMMON_VERT,
    toneMapped: glow <= 1,
    fragmentShader: /* glsl */`
      uniform sampler2D map;
      uniform float hasMap, saturation, gain;
      uniform vec3 tint;
      varying vec2 vUv;
      void main() {
        vec3 c = (hasMap > 0.5 ? texture2D(map, vUv).rgb : vec3(1.0)) * tint;
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = max(mix(vec3(l), c, saturation), 0.0) * gain;
        gl_FragColor = vec4(c, 1.0);
        ${OUT}
      }`,
  })
  return { material, apply() {} }
}

// ── NBA_EnergyFlow (frame warp planes) ─────────────────────────────────────
// Additive scrolling energy: uv0 * tile + speed * (time mod loopPeriod),
// tinted, faded at the edges by the edgeFade smoothsteps.
function energyFlow(d: DapperData, tex: (k: string) => THREE.Texture | null): Built {
  const p = d.params || {}
  const fx = vec(p, 'edgeFadeX', [0, 0.9, 0.05, 0.3]), fy = vec(p, 'edgeFadeY', [0, 0.05, 0, 0.04])
  const u = {
    map: { value: srgb(tiled(tex('mainTex'))) },
    tint: { value: c3(vec(p, 'tint', [1, 1, 1])).multiplyScalar(EMISSIVE_EXPOSURE * 4) },
    tile: { value: new THREE.Vector2(num(p, 'tileX', 1), num(p, 'tileY', 1)) },
    speed: { value: new THREE.Vector2(num(p, 'speedX', 0), num(p, 'speedY', 0)) },
    period: { value: num(p, 'scrollLoopPeriod', 1000) },
    fadeX: { value: new THREE.Vector4(fx[0], fx[1], fx[2], fx[3]) },
    fadeY: { value: new THREE.Vector4(fy[0], fy[1], fy[2], fy[3]) },
    time: { value: 0 },
  }
  const material = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: COMMON_VERT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
    fragmentShader: /* glsl */`
      uniform sampler2D map;
      uniform vec3 tint;
      uniform vec2 tile, speed;
      uniform vec4 fadeX, fadeY;
      uniform float period, time;
      varying vec2 vUv;
      void main() {
        vec2 uv = vUv * tile + speed * mod(time, period);
        float e = texture2D(map, fract(uv)).r;
        float fade = smoothstep(fadeX.x, fadeX.y, 1.0 - vUv.x) * smoothstep(fadeX.z, fadeX.w, vUv.x)
                   * smoothstep(fadeY.x, fadeY.y, vUv.y) * smoothstep(fadeY.z, fadeY.w, 1.0 - vUv.y);
        gl_FragColor = vec4(tint * e * fade, 1.0);
        ${OUT}
      }`,
  })
  return { material, apply(_q, ctx) { u.time.value = ctx.time } }
}

// ── NBA_AnimatedEmission (Galactic / Omega frame metal) ────────────────────
// Lit metal (base texture × tint, normal map) whose emission is a scrolling
// energy texture through a fixed mask — uv0 + speed * ((time + manualTime)
// mod 1) — plus a fresnel rim in fresnelTint.
function animatedEmission(src: THREE.Material, d: DapperData, tex: (k: string) => THREE.Texture | null): Built {
  const p = d.params || {}
  const s0 = src as THREE.MeshStandardMaterial
  const material = new THREE.MeshStandardMaterial({
    map: srgb(tex('baseColorTex')) || s0.map || null,
    normalMap: s0.normalMap || null,
    color: c3(vec(p, 'baseTint', [1, 1, 1])),
    metalness: num(p, 'metallicity', 1),
    roughness: num(p, 'roughness', 0.3),
  })
  material.defines = { USE_UV: '' }
  const u = {
    emisTex: { value: tiled(tex('emissionTex')) },
    emisMask: { value: tex('emissionMaskTex') },
    speed: { value: new THREE.Vector2(num(p, 'emissionAnimSpeedX', 0), num(p, 'emissionAnimSpeedY', 0)) },
    intensity: { value: num(p, 'emissionIntensity', 1) * EMISSIVE_EXPOSURE * 0.12 },
    fresnelTint: { value: c3(vec(p, 'fresnelTint', [0, 0, 0])) },
    fresnelPower: { value: num(p, 'fresnelPower', 3) },
    time: { value: 0 },
  }
  material.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, u)
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D emisTex, emisMask;
        uniform vec2 speed;
        uniform vec3 fresnelTint;
        uniform float intensity, fresnelPower, time;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        vec3 nbaE = texture2D(emisTex, fract(vUv + speed * mod(time, 1.0))).rgb * texture2D(emisMask, vUv).r;
        float nbaF = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), fresnelPower);
        totalEmissiveRadiance += nbaE * intensity + fresnelTint * nbaF * 0.6;`)
  }
  return { material, apply(_q, ctx) { u.time.value = ctx.time } }
}

// ── NBA_Rectangle (metal trims with a lit band) ────────────────────────────
// Like the Ellipse family with a rectangle mask: Rectangle(frac(tiling * uv0),
// size); both base colour and emission follow the mask.
function rectangle(d: DapperData): Built {
  const p = d.params || {}
  const material = new THREE.MeshStandardMaterial({
    color: c3(vec(p, 'color', [1, 1, 1])),
    metalness: num(p, 'metallic', 0),
    roughness: 1 - num(p, 'smoothness', 0.5),
  })
  material.defines = { USE_UV: '' }
  const u = {
    tiling: { value: v2(vec(p, 'rectangleTiling', [1, 1])) },
    size: { value: v2(vec(p, 'rectangleSize', [1, 1])) },
    invert: { value: p.invert ? 1 : 0 },
    hdrColor: { value: c3(vec(p, 'hdrColor', [1, 1, 1])) },
    exposureWeight: { value: num(p, 'exposureWeight', 1) },
    emissiveExposure: { value: EMISSIVE_EXPOSURE },
    palette: { value: [new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()] },
    palCount: { value: 0 },
  }
  // Builder: team palette as LED segments along the band.
  material.userData.teamGlow = u.hdrColor
  material.userData.palette = u
  material.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, u)
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec2 tiling, size;
        uniform float invert, exposureWeight, emissiveExposure, palCount;
        uniform vec3 hdrColor;
        uniform vec3 palette[5];
        vec3 nbaSegColour(vec2 uv) {
          if (palCount < 0.5) return hdrColor;
          float h = fract(sin(dot(floor(uv * vec2(48.0, 1.0)), vec2(127.1, 311.7))) * 43758.5453);
          int i = h < 0.55 || palCount < 1.5 ? 0 : 1 + int(floor((h - 0.55) / 0.45 * (palCount - 1.0)));
          vec3 c = palette[0];
          for (int k = 1; k < 5; k++) if (k == i) c = palette[k];
          return c;
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        vec2 nbaR = abs(fract(tiling * vUv) - 0.5) * 2.0;
        float nbaM = step(nbaR.x, size.x) * step(nbaR.y, size.y);
        if (invert > 0.5) nbaM = 1.0 - nbaM;
        totalEmissiveRadiance += nbaSegColour(vUv) * nbaM * exposureWeight * emissiveExposure;`)
  }
  return {
    material,
    apply(q) { u.exposureWeight.value = num(q, 'exposureWeight', u.exposureWeight.value) },
  }
}

// ── NBA_TeamColor (number wires and glows in the team colour) ──────────────
function teamColor(d: DapperData): Built {
  const p = d.params || {}
  const h = c3(vec(p, 'hdrColor', vec(p, 'color', [1, 1, 1])))
  const m = Math.max(h.r, h.g, h.b, 1)
  // Normalise the HDR value, keep enough over 1 to bloom.
  h.multiplyScalar(Math.min(2.4, 1 + Math.log10(m) * 0.6) / m)
  return { material: new THREE.MeshBasicMaterial({ color: h, toneMapped: false }), apply() {} }
}

// ── NBA_Player_Holo_Video (Ultimate front face) ────────────────────────────
// The player photo (shipped as `mask`) with a crystal holo sheen: a 2D
// environment looked up by the crystal normal map, plus the video faded in.
function playerHoloVideo(_d: DapperData, tex: (k: string) => THREE.Texture | null, video: THREE.Texture | null): Built {
  const u = {
    photo: { value: srgb(tex('mask')) },
    env: { value: srgb(tex('cubemap2d')) },
    nrm: { value: tiled(tex('holoNormalMap')) },
    videoTex: { value: video },
    hasVideo: { value: video ? 1 : 0 },
    videoAlpha: { value: 0 },
    time: { value: 0 },
    gain: { value: 1 },
    sheen: { value: 0.18 },
    sheenLift: { value: 1 },
  }
  const material = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: COMMON_VERT,
    fragmentShader: /* glsl */`
      uniform sampler2D photo, env, nrm, videoTex;
      uniform float hasVideo, videoAlpha, time, gain, sheen, sheenLift;
      varying vec2 vUv;
      varying vec3 vViewNormal;
      void main() {
        vec3 col = texture2D(photo, vUv).rgb * gain;
        if (hasVideo > 0.5) col = mix(col, texture2D(videoTex, vUv).rgb, videoAlpha);
        vec3 n = texture2D(nrm, vUv * 2.0).xyz * 2.0 - 1.0;
        vec2 e = (normalize(vViewNormal).xy + n.xy * 0.25) * 0.5 + 0.5 + vec2(sin(time * 0.3) * 0.05, 0.0);
        // sheenLift < 1 rides the sheen on the art's own light, so a dimmed
        // image dims with it instead of sitting under a flat haze.
        float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col += texture2D(env, e).rgb * sheen * mix(l, 1.0, sheenLift) * (1.0 - 0.7 * videoAlpha);
        gl_FragColor = vec4(col, 1.0);
        ${OUT}
      }`,
  })
  const orig = u.photo.value
  return {
    material,
    apply(_q, ctx) { u.videoAlpha.value = ctx.videoAlpha; u.time.value = ctx.time },
    // Your art is shown unlit, like the donor's photo; Top Shot's photos are
    // graded dark for it, so a normal image is pulled down to match and the
    // holo sheen follows the art's own light.
    override(t) {
      u.photo.value = t ? srgb(t) : orig
      u.gain.value = t ? 0.62 : 1
      u.sheen.value = t ? 0.14 : 0.18
      u.sheenLift.value = t ? 0.15 : 1
    },
  }
}

/** Build a replacement for a glTF material from its EXT_dapper_data, or null to keep the loader's. */
export function buildDapperMaterial(
  src: THREE.Material,
  d: DapperData | undefined,
  tex: (k: string) => THREE.Texture | null,
  video: THREE.Texture | null,
): Built | null {
  if (!d?.shader) return null
  switch (d.shader) {
    case 'NBA_Holo_Foil': return holoFoil(d, tex, video)
    case 'NBA_Ellipse':
    case 'NBA_EllipseAnimated': return ellipse(d, tex)
    case 'NBA_Pearlescent': return pearlescent(d, tex)
    case 'NBA_Glass_UI_Transition': return glassTransition(d)
    case 'NBA_Lit': return src instanceof THREE.MeshStandardMaterial ? lit(src, d) : null
    case 'BloomColour': return bloomColour(d)
    case 'Moment_PhotoVideoPanel': return photoVideoPanel(d, tex, video)
    case 'NBA_Player_Holo_Video': return playerHoloVideo(d, tex, video)
    case 'NBA_VertexColor_PanelUI': return panelUI(d, tex)
    case 'NBA_Environment2D':
    case 'NBA_Environment2D_Historic': return environment2D(d, tex)
    case 'NBA_Unlit': return unlit(d, tex)
    case 'NBA_EnergyFlow': return energyFlow(d, tex)
    case 'NBA_AnimatedEmission': return animatedEmission(src, d, tex)
    case 'NBA_Rectangle': return rectangle(d)
    case 'NBA_TeamColor': return teamColor(d)
    case 'Collectible_Rare_Gold': return rareGold(src, d)
    default: return null
  }
}
