import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'
import type { MomentScene } from './types'
import { buildLogo, fitInto, type CustomLogoFile } from './customLogo'
import { buildDapperMaterial, type Built, type DapperData, type FoilOpts, type FrameCtx, type Params } from './sindriMaterials'

/** Colour per area; any left out follows the lead colour. */
export interface Zones { edges?: string | null; number?: string | null; court?: string | null; logo?: string | null }
export type Finish = 'original' | 'gold' | 'chrome' | 'team' | 'custom'

// Top Shot's own 3D moment. Their viewer ("Sindri", sindri-viewer.atlas.dapperlabs.com)
// loads a per-play document that sits beside the Unity recipe:
//
//   recipes/{setSlug}/{playUuid}/{playUuid}_sindri.json
//     { model: "@model", video: {square, portrait}, collectible: {tier, team_colour, glow_colour…},
//       assets: [{sourceId: "model", path: "{playUuid}-sindri.glb"}, {sourceId: "video.square", path: …}] }
//
// The .glb is the whole scene exported from Unity: Draco meshes, KTX2
// textures, materials (PBR fallbacks plus custom-shader params in
// EXT_dapper_data, see sindriMaterials.ts) and named clips. Public, CORS
// open. Exists from Series 2024-25 on; older editions fall back to the recipe
// rebuild in moment3d.ts.
//
// The camera is fixed; every view is a clip that turns the cube to face it:
//   Interactive_Intro → Interactive_Idle (loop)          the default
//   PlayerView / ScoreView / JerseyView / NFTView / LegalView   present a face, hold
//   EnterVideoSquare → HoldOnVideoSquare (loop) → ExitVideoSquare
//   EnterVideoPortrait → HoldOnVideoPortrait (loop) → ExitVideoPortrait
//   Turntable (loop), Complete (12 s cinematic), Interactive_Top/Bottom/Left/Right/Front
// Clip extras carry glassMarkers (which printed panel the glass shows, set or
// transitioned at a time) and initialGlassFace; KHR_animation_pointer channels
// key shader params (foil phase, court arrows, logo environment…), which
// three's loader skips, so they're evaluated here.

interface SindriAsset { sourceId: string; path: string; assetType?: string }
export interface SindriDoc {
  id: string
  model: string
  collectible?: { tier?: string; team_colour?: string; secondary_colour?: string }
  assets: SindriAsset[]
}

export interface ViewDef { id: string; label: string; group: 'view' | 'face' | 'motion' }
export interface InteractiveScene extends MomentScene {
  views: ViewDef[]
  view(): string
  /** `hard`: stop everything and start from the idle, front-facing pose. */
  setView(id: string, hard?: boolean): void
  onView(cb: (id: string) => void): void
  update(dt: number): void
  custom: Customizer
  /** The camera the views are composed for (face views square up to it). */
  attachCamera(camera: THREE.Camera): void
  /** Seconds of one pass of a view's looping clip (for recording a seamless loop). */
  loopSeconds(id: string): number
  /** Seconds until a one-shot view has settled and squared. */
  settleSeconds(id: string): number
  /** How far (world units, along the camera's right) to pan so the playing clip sits centred on average. */
  shift(): number
}

/** Live edits for the Builder: swap art, panels, team and number on a loaded scene. */
export interface Customizer {
  /** Front-facing photo (and the greyscale side panels that reuse it). null restores the original. */
  setFront(tex: THREE.Texture | null): void
  /** Set-art cover panel. */
  /** `gain`: how strongly the LED cover lights itself (panels.coverGain). */
  setCover(tex: THREE.Texture | null, gain?: number): void
  /** The cover takes the jersey panel's fabric; its board should be a glow map only (ledBoard onMesh). */
  coverOnMesh: boolean
  /** A printed glass panel: Player, Jersey, Score, Category, Legal, None. */
  setGlassFace(face: string, tex: THREE.Texture | null): void
  /** Logo mesh from the team's .glb; colours from `palette`, lead colour first. */
  setTeam(team: { glb: string; primary?: string | null; secondary?: string | null }, palette?: string[], zones?: Zones): Promise<void>
  setNumber(num: string, digits: Record<string, string>): Promise<void>
  /** The printed underside/legal face panel (it carries the donor team's mark). */
  setFacePanel(tex: THREE.Texture | null): void
  /** Glow strength (1 = authored) on the team-colour lights, and an optional slow breathing pulse. */
  setGlow(strength: number, pulse: boolean): void
  /** Foil over the custom front and cover art. */
  setFoil(o: FoilOpts): void
  /** Surface finish for the 3D team logo or the jersey digits. `color` tints the 'team' finish. */
  setFinish(part: 'logo' | 'number', finish: Finish, color?: string): void
  setVideo(url: string | null): void
  /** The glass panel Idle shows in place of its usual blank one ('None'), e.g. 'Player' for the name. */
  setIdleGlassFace(face: string): void
  /** Drop the donor's video entirely (the Builder has no video views). */
  clearVideo(): void
  /** Chassis whose center is a generic basketball (Common) rather than a team logo. */
  ballCenter: boolean
  /** On a ball-center chassis: show the team's 3D logo there instead (true) or the ball. */
  setCenterLogo(on: boolean, team: { glb: string }): Promise<void>
  /** The team's logo laid flat on the cover face (b_logoPanel), as Base Set does. */
  setSideLogo(on: boolean, team: { glb: string }): Promise<void>
  /** An uploaded logo (SVG raised in 3D, PNG flat) in place of the team's, everywhere it shows; null for the team's own. */
  setCustomLogo(f: CustomLogoFile | null, opts?: { weight?: number; depth?: number }): Promise<void>
  /** Recolour the parallel's frame (its glows, energy streaks and metal) from these colours; null restores its own. */
  setParallelColor(cols: string[] | null): void
  /** Whether this chassis has a parallel frame to recolour. */
  hasFrame: boolean
  /** Whether the front takes the Builder foil (its shader has a foil layer). */
  foilable: boolean
  /** Whether this chassis has both jersey-number slots. */
  twoDigit: boolean
  /** A design with the team logo in the number's place (Ultimate Skyline). */
  numberless: boolean
}

// Parts pulled from other plays' .glbs (team logos, digits), loaded once each.
const partCache = new Map<string, Promise<GLTF>>()
function parts(url: string, renderer: THREE.WebGLRenderer) {
  if (!partCache.has(url)) partCache.set(url, loadGlb(url, renderer))
  return partCache.get(url)!
}

const cache = new Map<string, Promise<SindriDoc | null>>()

/** The play's Sindri document, or null when Top Shot hasn't made one. */
export function fetchSindri(recipeUrl: string): Promise<SindriDoc | null> {
  const play = recipeUrl.split('/').slice(-2, -1)[0]
  const url = recipeUrl.replace(/recipe_default\.json$/, `${play}_sindri.json`)
  if (!cache.has(url)) {
    cache.set(url, fetch(url)
      .then(r => (r.ok ? r.json() : null))
      .then(d => (d && Array.isArray(d.assets) ? { ...d, _base: url.replace(/[^/]+$/, '') } : null))
      .catch(() => null))
  }
  return cache.get(url)!
}

/** A Sindri document by its own URL (the Builder's donors). */
export function fetchSindriAt(url: string): Promise<SindriDoc | null> {
  if (!cache.has(url)) {
    cache.set(url, fetch(url)
      .then(r => (r.ok ? r.json() : null))
      .then(d => (d && Array.isArray(d.assets) ? { ...d, _base: url.replace(/[^/]+$/, '') } : null))
      .catch(() => null))
  }
  return cache.get(url)!
}

const ref = (doc: SindriDoc, at: string) => doc.assets.find(a => a.sourceId === at.replace(/^@/, ''))
const resolve = (doc: SindriDoc, p: string) =>
  /^(https?:|blob:)/.test(p) ? p : (doc as SindriDoc & { _base: string })._base + p

let loader: GLTFLoader | null = null
function gltfLoader(renderer: THREE.WebGLRenderer) {
  if (!loader) {
    const draco = new DRACOLoader().setDecoderPath('/decoders/draco/')
    const ktx2 = new KTX2Loader().setTranscoderPath('/decoders/basis/').detectSupport(renderer)
    loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2)
  }
  return loader
}

// Some exports carry an image entry with neither a uri nor a bufferView (a
// texture slot Unity left empty). GLTFLoader rejects the whole file over it,
// so the header is patched before parsing: such images become a 1×1 clear
// PNG and their textures drop the KTX2 extension that would try to decode it.
const BLANK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

async function loadGlb(url: string, renderer: THREE.WebGLRenderer): Promise<GLTF> {
  const buf = await (await fetch(url)).arrayBuffer()
  const dv = new DataView(buf)
  if (dv.getUint32(0, true) !== 0x46546c67) return gltfLoader(renderer).parseAsync(buf, url.replace(/[^/]+$/, ''))
  const jsonLen = dv.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen))) as {
    images?: { uri?: string; bufferView?: number; mimeType?: string }[]
    textures?: { source?: number; extensions?: Record<string, { source?: number }> }[]
  }
  const bad = new Set<number>()
  json.images?.forEach((im, i) => { if (im.uri === undefined && im.bufferView === undefined) bad.add(i) })
  if (!bad.size) return gltfLoader(renderer).parseAsync(buf, url.replace(/[^/]+$/, ''))
  for (const i of bad) json.images![i] = { uri: BLANK_PNG, mimeType: 'image/png' }
  for (const t of json.textures || []) {
    const ext = t.extensions?.KHR_texture_basisu
    if (ext?.source !== undefined && bad.has(ext.source)) { t.source = ext.source; delete t.extensions!.KHR_texture_basisu }
  }
  // Re-pack: new JSON chunk (space-padded to 4 bytes) + the original BIN chunk.
  let text = JSON.stringify(json)
  while (new TextEncoder().encode(text).length % 4) text += ' '
  const jsonBytes = new TextEncoder().encode(text)
  const rest = new Uint8Array(buf, 20 + jsonLen)
  const out = new Uint8Array(20 + jsonBytes.length + rest.length)
  const ov = new DataView(out.buffer)
  ov.setUint32(0, 0x46546c67, true); ov.setUint32(4, 2, true); ov.setUint32(8, out.length, true)
  ov.setUint32(12, jsonBytes.length, true); ov.setUint32(16, 0x4e4f534a, true)
  out.set(jsonBytes, 20)
  out.set(rest, 20 + jsonBytes.length)
  return gltfLoader(renderer).parseAsync(out.buffer, url.replace(/[^/]+$/, ''))
}

interface GJson {
  nodes?: { name?: string; extensions?: { KHR_node_visibility?: { visible?: boolean } } }[]
  materials?: { name?: string; extensions?: { EXT_dapper_data?: DapperData } }[]
  animations?: {
    name: string
    extras?: { glassMarkers?: { time: number; face: string; mode: string }[]; initialGlassFace?: string }
    channels: { sampler: number; target: { path?: string; extensions?: { KHR_animation_pointer?: { pointer: string } } } }[]
    samplers: { input: number; output: number; interpolation?: string }[]
  }[]
}

interface PointerTrack { mat: number; key: string[]; times: ArrayLike<number>; values: ArrayLike<number>; size: number; step: boolean }

function videoEl(src: string) {
  const v = document.createElement('video')
  // No src until a video view plays it: the Builder never shows the donor's
  // video, so switching templates shouldn't fetch (or fail on) its .mp4.
  Object.assign(v, { crossOrigin: 'anonymous', muted: true, loop: true, playsInline: true, preload: 'auto' })
  v.dataset.lazy = src
  return v
}

export async function buildSindriScene(doc: SindriDoc, renderer: THREE.WebGLRenderer): Promise<InteractiveScene> {
  const model = ref(doc, doc.model)
  if (!model) throw new Error('no model in sindri doc')
  const gltf: GLTF = await loadGlb(resolve(doc, model.path), renderer)
  const root = gltf.scene
  const parser = gltf.parser
  const json = parser.json as GJson
  const disposables: { dispose(): void }[] = []

  const nodeIndex = (o: THREE.Object3D) => { const a = parser.associations.get(o); return a && 'nodes' in a ? a.nodes : undefined }
  const matIndex = (m: THREE.Material) => { const a = parser.associations.get(m); return a && 'materials' in a ? a.materials : undefined }

  // three ignores KHR_node_visibility; the export uses it to switch off the
  // frames Top Shot doesn't show and the alternate logo meshes.
  root.traverse(o => {
    const i = nodeIndex(o)
    if (i !== undefined && json.nodes?.[i]?.extensions?.KHR_node_visibility?.visible === false) o.visible = false
  })

  // The cage corners and tubes are skinned: their bones move them far from
  // the bind-pose bounds three culls by, so they vanished at some angles.
  root.traverse(o => { if (o instanceof THREE.SkinnedMesh) o.frustumCulled = false })

  // ── Video ────────────────────────────────────────────────────────────────
  const sqAsset = doc.assets.find(a => a.sourceId === 'video.square')
  const ptAsset = doc.assets.find(a => a.sourceId === 'video.portrait')
  const video = sqAsset ? videoEl(resolve(doc, sqAsset.path)) : null
  const portrait = ptAsset ? videoEl(resolve(doc, ptAsset.path)) : null
  const vtex = (v: HTMLVideoElement | null) => {
    if (!v) return null
    const t = new THREE.VideoTexture(v)
    t.colorSpace = THREE.SRGBColorSpace
    t.flipY = false
    disposables.push(t)
    return t
  }
  const squareTex = vtex(video), portraitTex = vtex(portrait)

  // ── Materials ────────────────────────────────────────────────────────────
  const texCache = new Map<number, Promise<THREE.Texture | null>>()
  const loadTex = (i: number) => {
    if (!texCache.has(i)) texCache.set(i, parser.getDependency('texture', i).then(t => t as THREE.Texture).catch(() => null))
    return texCache.get(i)!
  }
  const built = new Map<number, Built | null>()     // material index → custom material
  const holo: Built[] = []
  const pending: Promise<void>[] = []
  const swaps: { mesh: THREE.Mesh; slot: number; idx: number }[] = []
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    const list = Array.isArray(o.material) ? o.material : [o.material]
    list.forEach((m, slot) => {
      const idx = matIndex(m)
      if (idx === undefined) return
      swaps.push({ mesh: o, slot, idx })
      if (built.has(idx)) return
      const d = json.materials?.[idx]?.extensions?.EXT_dapper_data
      built.set(idx, null)
      if (!d?.shader) return
      pending.push((async () => {
        const loaded = new Map<string, THREE.Texture | null>()
        await Promise.all(Object.entries(d.textures || {}).map(async ([k, i]) => { loaded.set(k, await loadTex(i)) }))
        const b = buildDapperMaterial(m, d, k => loaded.get(k) || null, squareTex)
        if (!b) return
        b.material.name = m.name
        built.set(idx, b)
        disposables.push(b.material)
        if (d.shader === 'NBA_Holo_Foil' || d.shader === 'Moment_PhotoVideoPanel' || d.shader === 'NBA_Player_Holo_Video') holo.push(b)
      })())
    })
  })
  await Promise.all(pending)
  for (const { mesh, slot, idx } of swaps) {
    const b = built.get(idx)
    if (!b) continue
    if (Array.isArray(mesh.material)) mesh.material[slot] = b.material
    else mesh.material = b.material
  }
  // Materials left on standard shading still carry HDRP-strength emission
  // (glass edges at 30+, a whole-court glow) that HDRP's physical exposure
  // tames. Set each family to the strength it reads at there.
  const EMISSION: [RegExp, number][] = [
    [/CAGE_LIT/i, 0.5], [/EGDE_INTERNAL|EDGE_INTERNAL/i, 0.15], [/UI_GLASS_EDGE/i, 0.12],
    [/UI_GLASS/i, 0.02], [/COURT/i, 0.12],
  ]
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!(m instanceof THREE.MeshStandardMaterial)) continue
      const rule = EMISSION.find(([re]) => re.test(m.name))
      if (rule) m.emissiveIntensity = rule[1]
      // Anything else authored in HDRP nits (parallel frames run at 850)
      // gets log-compressed: still over 1 so it blooms, no longer a white-out.
      else if (m.emissiveIntensity > 2) m.emissiveIntensity = Math.min(2.5, 0.6 + Math.log10(m.emissiveIntensity) * 0.5)
    }
  })
  // Glass panel faces, for the transition shader.
  const glassFaces = new Map<string, THREE.Texture>()
  for (const [idx, b] of built) {
    const d = json.materials?.[idx]?.extensions?.EXT_dapper_data
    if (!b || d?.shader !== 'NBA_Glass_UI_Transition') continue
    await Promise.all(Object.entries(d.textures || {}).map(async ([k, i]) => {
      const t = await loadTex(i)
      if (t) { t.colorSpace = THREE.SRGBColorSpace; glassFaces.set(k.replace(/^face_/, ''), t) }
    }))
  }
  // The faces the Builder can re-art: the front (the photo/video material on
  // Player_MODEL) and the set-art cover (the first material on Game_MODEL).
  // Swapped per material, not per texture: Legendary faces share their
  // background texture, so a texture swap would repaint both.
  const dapper = (i: number) => json.materials?.[i]?.extensions?.EXT_dapper_data
  const gj = parser.json as { nodes: { name?: string; mesh?: number }[]; meshes: { primitives: { material?: number }[] }[] }
  const primsOf = (name: string) => {
    const n = gj.nodes.find(x => x.name === name)
    return n?.mesh !== undefined ? gj.meshes[n.mesh].primitives.map(p => p.material ?? -1) : []
  }
  const FRONT = /^(Moment_PhotoVideoPanel|NBA_Player_Holo_Video)$/
  const frontMat = primsOf('Player_MODEL').find(i => FRONT.test(dapper(i)?.shader || '') || (dapper(i)?.shader === 'NBA_Holo_Foil' && /VIDEO/i.test(json.materials?.[i]?.name || '')))
  const coverMat = primsOf('Game_MODEL')[0]
  // The textures those faces are printed with, by glTF texture index.
  const gm = parser.json as { materials: { pbrMetallicRoughness?: { baseColorTexture?: { index: number } } }[] }
  const texOf = (i: number | undefined) => {
    if (i === undefined || i < 0) return undefined
    const t = dapper(i)?.textures
    return t?.baseMap ?? t?.mainTex ?? t?.mask ?? gm.materials[i]?.pbrMetallicRoughness?.baseColorTexture?.index
  }
  const coverTexIdx = texOf(coverMat), frontTexIdx = texOf(frontMat)
  // Two texture slots can decode the same image (KTX2 makes one texture per
  // slot), so faces are matched by the image they print, not the texture.
  const tj = parser.json as { textures: { source?: number; extensions?: { KHR_texture_basisu?: { source: number } } }[] }
  const imageOfIdx = (i: number | undefined) => i === undefined ? undefined : (tj.textures[i]?.source ?? tj.textures[i]?.extensions?.KHR_texture_basisu?.source)
  // GLTFLoader clones textures that carry a transform, losing the
  // association; every texture keeps its image's name, so fall back to that.
  const images = (parser.json as { images: { name?: string }[] }).images
  const imageOf = (t: THREE.Texture | null) => {
    if (!t) return undefined
    const a = parser.associations.get(t)
    if (a && 'textures' in a) return imageOfIdx(a.textures)
    const i = images.findIndex(im => im.name && im.name === t.name)
    return i >= 0 ? i : undefined
  }
  const coverImage = imageOfIdx(coverTexIdx), frontImage = imageOfIdx(frontTexIdx)
  const overrideMat = (idx: number | undefined, tex: THREE.Texture | null, glow = 0) => {
    if (idx === undefined || idx < 0) return
    if (tex) { tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true }
    const b = built.get(idx)
    if (b?.override) { b.override(tex, glow); return }
    // Standard material: swap its base map on this material only.
    root.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (matIndex(m) !== idx || !(m instanceof THREE.MeshStandardMaterial)) continue
        m.userData.origMap ??= m.map
        m.map = tex || (m.userData.origMap as THREE.Texture | null)
        if (glow) { m.emissiveMap = tex; m.emissive.set(tex ? 0xffffff : 0x000000); m.emissiveIntensity = tex ? 0.85 * glow : 1 }
        m.needsUpdate = true
      }
    })
  }

  // Base params per material, which pointer channels override per frame.
  const baseParams = new Map<number, Params>()
  for (const [idx, b] of built) {
    if (!b) continue
    const d = json.materials?.[idx]?.extensions?.EXT_dapper_data
    baseParams.set(idx, { ...(d?.params || {}), __tt: structuredClone(d?.textureTransforms || {}) })
  }

  // ── Lights: Top Shot's rig marks its area lights as empty nodes ──────────
  const team = new THREE.Color(doc.collectible?.team_colour || '#ffffff')
  root.traverse(o => {
    if (!/^AreaLight_/.test(o.name)) return
    const isTeam = /TeamColour/i.test(o.name)
    o.add(new THREE.PointLight(isTeam ? team : 0xffffff, isTeam ? 0.8 : 0.25, 4, 2))
  })

  // ── Pointer channels (KHR_animation_pointer → shader params) ────────────
  const pointerTracks = new Map<string, PointerTrack[]>()
  await Promise.all((json.animations || []).map(async an => {
    const tracks: PointerTrack[] = []
    await Promise.all(an.channels.map(async c => {
      const ptr = c.target.extensions?.KHR_animation_pointer?.pointer
      const m = ptr?.match(/^\/materials\/(\d+)\/extensions\/EXT_dapper_data\/(.+)$/)
      if (!m) return
      const s = an.samplers[c.sampler]
      const [inp, out] = await Promise.all([parser.getDependency('accessor', s.input), parser.getDependency('accessor', s.output)]) as THREE.BufferAttribute[]
      tracks.push({ mat: +m[1], key: m[2].split('/'), times: inp.array, values: out.array, size: out.itemSize, step: s.interpolation === 'STEP' })
    }))
    pointerTracks.set(an.name, tracks)
  }))
  const sampleTrack = (t: PointerTrack, time: number): number[] => {
    const n = t.times.length
    let i = 0
    while (i < n - 1 && t.times[i + 1] <= time) i++
    const get = (k: number) => Array.from({ length: t.size }, (_, j) => t.values[k * t.size + j])
    if (time <= t.times[0]) return get(0)
    if (t.step || i >= n - 1) return get(i)
    const f = (time - t.times[i]) / Math.max(1e-6, t.times[i + 1] - t.times[i])
    const a = get(i), b = get(i + 1)
    return a.map((v, j) => v + (b[j] - v) * f)
  }

  // ── Clips and views ──────────────────────────────────────────────────────
  const mixer = new THREE.AnimationMixer(root)
  const clips = new Map(gltf.animations.map(a => [a.name, a]))
  const extras = new Map((json.animations || []).map(a => [a.name, a.extras || {}]))
  const action = (name: string) => { const c = clips.get(name); return c ? mixer.clipAction(c) : null }

  type Step = { clip: string; loop?: boolean; video?: 'square' | 'portrait' | null }
  const SEQ: Record<string, { label: string; group: ViewDef['group']; steps: Step[]; exit?: Step }> = {
    idle: { label: 'Idle', group: 'view', steps: [{ clip: 'Interactive_Idle', loop: true }] },
    intro: { label: 'Intro', group: 'motion', steps: [{ clip: 'Interactive_Intro' }, { clip: 'Interactive_Idle', loop: true }] },
    video: { label: 'Video', group: 'view', steps: [{ clip: 'EnterVideoSquare', video: 'square' }, { clip: 'HoldOnVideoSquare', loop: true, video: 'square' }], exit: { clip: 'ExitVideoSquare', video: null } },
    portrait: { label: 'Portrait', group: 'view', steps: [{ clip: 'EnterVideoPortrait', video: 'portrait' }, { clip: 'HoldOnVideoPortrait', loop: true, video: 'portrait' }], exit: { clip: 'ExitVideoPortrait', video: null } },
    turntable: { label: 'Turntable', group: 'view', steps: [{ clip: 'Turntable', loop: true }] },
    player: { label: 'Player', group: 'face', steps: [{ clip: 'PlayerView' }] },
    score: { label: 'Cover', group: 'face', steps: [{ clip: 'ScoreView' }] },
    jersey: { label: 'Logo', group: 'face', steps: [{ clip: 'JerseyView' }] },
    nft: { label: 'Number', group: 'face', steps: [{ clip: 'NFTView' }] },
    legal: { label: 'Legal', group: 'face', steps: [{ clip: 'LegalView' }] },
    cinematic: { label: 'Cinematic', group: 'motion', steps: [{ clip: 'Complete' }, { clip: 'Interactive_Idle', loop: true }] },
    top: { label: 'Reveal', group: 'motion', steps: [{ clip: 'Interactive_Top' }, { clip: 'Interactive_Idle', loop: true }] },
    front: { label: 'Open', group: 'motion', steps: [{ clip: 'Interactive_Front' }, { clip: 'Interactive_Idle', loop: true }] },
    left: { label: 'Left', group: 'motion', steps: [{ clip: 'Interactive_Left' }, { clip: 'Interactive_LeftExit' }, { clip: 'Interactive_Idle', loop: true }] },
    right: { label: 'Right', group: 'motion', steps: [{ clip: 'Interactive_Right' }, { clip: 'Interactive_Idle', loop: true }] },
    bottom: { label: 'Drop', group: 'motion', steps: [{ clip: 'Interactive_Bottom' }, { clip: 'Interactive_Idle', loop: true }] },
  }
  for (const k of Object.keys(SEQ)) if (!SEQ[k].steps.every(s => clips.has(s.clip))) delete SEQ[k]
  const views: ViewDef[] = Object.entries(SEQ).filter(([k]) => k !== 'intro').map(([id, v]) => ({ id, label: v.label, group: v.group }))

  // The glow cage (corner brackets and edge lights) belongs to the front.
  // Each face clip moves it round to frame that face; on the other face
  // views it's held where PlayerView leaves it, so it stays on the front
  // side while the cube turns. Blended in and out over a moment.
  const cagePin: { o: THREE.Object3D; pos?: THREE.Vector3; quat?: THREE.Quaternion; scl?: THREE.Vector3 }[] = []
  {
    const pv = clips.get('PlayerView')
    const byNode = new Map<string, (typeof cagePin)[number]>()
    for (const tr of pv?.tracks || []) {
      const dot = tr.name.lastIndexOf('.')
      const node = tr.name.slice(0, dot), prop = tr.name.slice(dot + 1)
      // The cage and the glass (which carries the name) stay on the front.
      if (!/^(s?b_cage|b_glass)/.test(node) || /^b_cageRoot$/.test(node)) continue
      const o = root.getObjectByName(node)
      if (!o) continue
      const v = (tr as unknown as { createInterpolant(): THREE.Interpolant }).createInterpolant().evaluate(pv!.duration)
      const e = byNode.get(node) || { o }
      if (prop === 'position') e.pos = new THREE.Vector3().fromArray(v)
      else if (prop === 'quaternion') e.quat = new THREE.Quaternion().fromArray(v)
      else if (prop === 'scale') e.scl = new THREE.Vector3().fromArray(v)
      byNode.set(node, e)
    }
    cagePin.push(...byNode.values())
  }
  let cageW = 0

  // Glass face state, driven by clip markers.
  const glass = { from: null as THREE.Texture | null, to: glassFaces.get('Player') || null, lerp: 1 }
  // Idle's clip asks for the blank 'None' panel; the Builder can swap in
  // another (the name) for Idle alone, leaving 'None' blank where the
  // number face uses it.
  let idleFace = 'None'
  const setFace = (face: string, mode: string, clip = currentClip) => {
    // Wherever the glass would go blank (Idle, the intro, Reveal, the
    // cinematic…) it shows idleFace instead; the number face (NFT) and the
    // video holds keep their blank panel.
    if (face === 'None' && !/NFT|Video/i.test(clip)) face = idleFace
    // On face views the glass is held on the front (see cagePin), so it
    // keeps the front's panel (the name) rather than the presented face's.
    if (idleFace !== 'None' && SEQ[viewId]?.group === 'face' && viewId !== 'player' && cagePin.length) face = idleFace
    const t = glassFaces.get(face) || null
    if (mode === 'set' || !glass.to) { glass.from = t; glass.to = t; glass.lerp = 1 }
    else if (t !== glass.to) { glass.from = glass.to; glass.to = t; glass.lerp = 0 }
  }

  // Video fade: the viewer, not the clip, fades the video in and out.
  let videoTarget = 0, videoAlpha = 0
  let videoMode: 'square' | 'portrait' | null = null
  const useVideo = (mode: 'square' | 'portrait' | null) => {
    if (mode) {
      const tex = mode === 'portrait' && portraitTex ? portraitTex : squareTex
      const el = mode === 'portrait' && portrait ? portrait : video
      if (el && !el.getAttribute('src') && el.dataset.lazy) el.src = el.dataset.lazy
      for (const h of holo) {
        const u = (h.material as THREE.ShaderMaterial).uniforms
        if (u.videoTex) { u.videoTex.value = tex; u.hasVideo.value = tex ? 1 : 0 }
      }
      if (mode !== videoMode) { el?.play().catch(() => {}); (el === video ? portrait : video)?.pause() }
      videoTarget = 1
    } else videoTarget = 0
    videoMode = mode
  }

  let current: THREE.AnimationAction | null = null
  let currentClip = ''
  let lastClipTime = 0
  let viewId = 'intro'
  let queue: Step[] = []
  let exitStep: Step | undefined
  const listeners: ((id: string) => void)[] = []

  const startStep = (s: Step, fade = 0.3) => {
    const a = action(s.clip)
    if (!a) return
    a.reset()
    a.setLoop(s.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity)
    a.clampWhenFinished = !s.loop
    a.setEffectiveWeight(1)
    a.play()
    if (current && current !== a) current.crossFadeTo(a, fade, false)
    current = a
    currentClip = s.clip
    lastClipTime = 0
    const ex = extras.get(s.clip)
    if (ex?.initialGlassFace) setFace(ex.initialGlassFace, 'transition', s.clip)
    if (s.video !== undefined) useVideo(s.video)
    // Idle holds the front face square to the camera (snapped on a hard reset).
    if (s.clip === 'Interactive_Idle' && s.loop && idleTarget) tweenTo(idleTarget, snapNext)
  }
  const advance = () => {
    const next = queue.shift()
    if (next) { startStep(next); return }
    // A face view has played out: square its face to the camera.
    if (SEQ[viewId]?.group === 'face') { const t = squareTarget(); if (t) tweenTo(t) }
  }
  mixer.addEventListener('finished', e => { if (e.action === current) advance() })

  // ── Squaring a face to the camera ───────────────────────────────────────
  // Top Shot's face clips leave the cube a little turned. After one settles,
  // the face most toward the camera (photo, number or set-art panel) is
  // turned about the cube's centre so it sits flat and upright on screen.
  const rootHome = { position: root.position.clone(), quaternion: root.quaternion.clone() }
  let cam: THREE.Camera | null = null
  let square: { from: THREE.Quaternion; to: THREE.Quaternion; fromPos: THREE.Vector3; toPos: THREE.Vector3; t: number } | null = null
  type Pose = { q: THREE.Quaternion; pos: THREE.Vector3 }
  let idleTarget: Pose | null = null
  let snapNext = false
  const tweenTo = (t: Pose, instant = false) => {
    if (instant) { root.quaternion.copy(t.q); root.position.copy(t.pos); square = null; return }
    square = { from: root.quaternion.clone(), to: t.q.clone(), fromPos: root.position.clone(), toPos: t.pos.clone(), t: 0 }
  }
  const FACES = ['Player_MODEL', 'NFT_MODEL', 'Game_MODEL']
  /** Where root must go for the face most toward the camera to sit square. */
  const squareTarget = (names = FACES): Pose | null => {
    if (!cam) return null
    root.updateMatrixWorld(true)
    const centre = focus().getCenter(new THREE.Vector3())
    const toCam = cam.position.clone().sub(centre).normalize()
    // The camera looks at the cube's centre (the orbit target).
    const look = new THREE.Matrix4().lookAt(cam.position, centre, cam.up)
    const camUp = new THREE.Vector3().setFromMatrixColumn(look, 1).normalize()
    let best: { n: THREE.Vector3; u: THREE.Vector3; score: number } | null = null
    for (const name of names) {
      const o = root.getObjectByName(name)
      const mesh = o && faceMesh(o)
      if (!mesh) continue
      let vis = true
      for (let p: THREE.Object3D | null = mesh; p; p = p.parent) if (!p.visible) vis = false
      if (!vis) continue
      mesh.geometry.computeBoundingBox()
      const size = mesh.geometry.boundingBox!.getSize(new THREE.Vector3())
      const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)]
      const dims = [size.x, size.y, size.z]
      const thin = dims.indexOf(Math.min(...dims))
      const m3 = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld)
      const n = axes[thin].clone().applyMatrix3(m3).normalize()
      if (n.dot(toCam) < 0) n.negate()
      const score = n.dot(toCam)
      // Of the face's two in-plane axes, the one nearest the camera's up is its up.
      const inPlane = axes.filter((_, i) => i !== thin).map(a => a.clone().applyMatrix3(m3).normalize())
      let u = Math.abs(inPlane[0].dot(camUp)) >= Math.abs(inPlane[1].dot(camUp)) ? inPlane[0] : inPlane[1]
      if (u.dot(camUp) < 0) u = u.clone().negate()
      if (!best || score > best.score) best = { n, u, score }
    }
    if (!best || best.score < 0.5) return null
    // The rotation taking the face's (right, up, normal) frame onto the camera's.
    const fr = new THREE.Vector3().crossVectors(best.u, best.n).normalize()
    const fu = new THREE.Vector3().crossVectors(best.n, fr).normalize()
    const tr = new THREE.Vector3().crossVectors(camUp, toCam).normalize()
    const tu = new THREE.Vector3().crossVectors(toCam, tr).normalize()
    const F = new THREE.Matrix4().makeBasis(fr, fu, best.n)
    const T = new THREE.Matrix4().makeBasis(tr, tu, toCam)
    const R = new THREE.Quaternion().setFromRotationMatrix(T.multiply(F.transpose()))
    // Turn about the cube's centre (root's parent is the untransformed scene).
    const toPos = root.position.clone().sub(centre).applyQuaternion(R).add(centre)
    return { q: R.multiply(root.quaternion.clone()), pos: toPos }
  }
  const faceMesh = (o: THREE.Object3D) => {
    if (o instanceof THREE.Mesh) return o
    let found: THREE.Mesh | null = null
    for (const c of o.children) if (!found && c instanceof THREE.Mesh) found = c
    return found
  }

  const setView = (id: string, hard = false) => {
    const seq = SEQ[id]
    if (!seq) return
    if (hard) {
      // Snap to the rest pose — idle at frame 0, cube facing the camera — so
      // the view plays from front-on instead of blending from wherever it was.
      root.position.copy(rootHome.position)
      root.quaternion.copy(rootHome.quaternion)
      square = null
      mixer.stopAllAction()
      const rest = action('Interactive_Idle')
      if (rest) { rest.reset().play(); mixer.update(0); rest.stop() }
      current = null
      exitStep = undefined
      useVideo(null)
    }
    else if (!root.quaternion.equals(rootHome.quaternion)) {
      // Ease a squared-up face back to the rig's own orientation.
      tweenTo({ q: rootHome.quaternion, pos: rootHome.position })
    }
    snapNext = hard
    const steps = [...seq.steps]
    // Leaving a video view plays its exit clip first.
    if (exitStep && id !== viewId) steps.unshift(exitStep)
    exitStep = seq.exit
    if (!seq.steps.some(s => s.video)) useVideo(null)
    queue = steps
    viewId = id
    listeners.forEach(f => f(id === 'intro' ? 'idle' : id))
    advance()
    snapNext = false
    // A hard start is a cut: frame the new clip straight away.
    if (hard) shiftNow = shiftFor.get(currentClip) ?? 0
  }

  // ── Centring clips that drift ────────────────────────────────────────────
  // The camera is framed on idle. Turntable sits the cube a little right of
  // that, and the Complete cinematic swings it left then further right, so
  // both read off-centre. Each is sampled once; while it plays the camera
  // pans so the cube body is centred on average (its moves are kept).
  const shiftFor = new Map<string, number>()
  let shiftNow = 0
  const measureShift = (camera: THREE.Camera) => {
    const body = root.getObjectByName('b_rotation')
    const saved: [THREE.Object3D, THREE.Vector3, THREE.Quaternion, THREE.Vector3, boolean][] = []
    root.traverse(o => saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone(), o.visible]))
    camera.updateMatrixWorld(true)
    const view = camera.matrixWorldInverse.clone()
    const probe = new THREE.AnimationMixer(root)
    const box = new THREE.Box3(), c = new THREE.Vector3()
    for (const name of ['Turntable', 'Complete']) {
      const clip = clips.get(name)
      if (!clip) continue
      const a = probe.clipAction(clip)
      a.reset().play()
      // A pan p moves a point at camera-space (x, z) to (x - p) / -z on
      // screen; the p that zeroes its mean is mean(x/-z) / mean(1/-z).
      let sx = 0, sw = 0
      for (let t = 0; t < clip.duration; t += 1 / 15) {
        probe.setTime(t)
        root.updateMatrixWorld(true)
        if (body) box.setFromObject(body); else box.copy(focus())
        box.getCenter(c).applyMatrix4(view)
        if (c.z >= -1e-3) continue
        sx += c.x / -c.z; sw += 1 / -c.z
      }
      a.stop()
      if (sw) shiftFor.set(name, sx / sw)
    }
    probe.stopAllAction()
    probe.uncacheRoot(root)
    for (const [o, p, q, sc, v] of saved) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(sc); o.visible = v }
    root.updateMatrixWorld(true)
  }

  // ── Foil sheen on the side panels and floor ───────────────────────────
  const sheen = { ramp: { value: null as THREE.Texture | null }, amount: { value: 0 }, phase: { value: 0 } }
  let sheenSpeed = 1
  const sheened = new WeakSet<THREE.Material>()
  const sheenPanels = () => {
    const skip = /^(Number_(Left|Right).*|Builder_.*|Team_Logo.*)$|Wire/i
    const nodes = [byName('NFT_MODEL'), byName('Game_MODEL'), byName('b_floorPanel')]
    for (const n of nodes) n?.traverse(o => {
      for (let p: THREE.Object3D | null = o; p && p !== n; p = p.parent) if (skip.test(p.name)) return
      if (!(o instanceof THREE.Mesh)) return
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!(m instanceof THREE.MeshStandardMaterial) || sheened.has(m)) continue
        sheened.add(m)
        const prev = m.onBeforeCompile
        m.onBeforeCompile = (sh, r) => {
          prev?.call(m, sh, r)
          sh.uniforms.sheenRamp = sheen.ramp
          sh.uniforms.sheenAmt = sheen.amount
          sh.uniforms.sheenPhase = sheen.phase
          sh.fragmentShader = 'uniform sampler2D sheenRamp; uniform float sheenAmt; uniform float sheenPhase;\n' + sh.fragmentShader.replace('#include <opaque_fragment>', `
            if (sheenAmt > 0.0) {
              vec3 vdir = normalize(vViewPosition);
              float facing = abs(dot(normal, vdir));
              // Indexed by view angle and a little by position, so a flat
              // panel bands and shifts as it turns.
              float idx = dot(normal.xy, vec2(0.9, 0.6)) + dot(vdir.xy, vec2(0.8, 0.5)) * 1.5 + sheenPhase;
              vec3 f = texture2D(sheenRamp, vec2(fract(idx), 0.5)).rgb;
              outgoingLight += f * sheenAmt * (0.25 + 0.75 * pow(1.0 - facing, 1.5));
            }
            #include <opaque_fragment>`)
        }
        const key = m.customProgramCacheKey.bind(m)
        m.customProgramCacheKey = () => key() + '|sheen'
        m.needsUpdate = true
      }
    })
  }

  let time = 0
  const ctx: FrameCtx = { time: 0, videoAlpha: 0, glass }
  const update = (dt: number) => {
    time += dt
    mixer.update(dt)
    const pinCage = SEQ[viewId]?.group === 'face' && viewId !== 'player'
    cageW = Math.max(0, Math.min(1, cageW + (pinCage ? 1 : -1) * dt / 0.35))
    if (cageW > 0) {
      const k = cageW * cageW * (3 - 2 * cageW)
      for (const c of cagePin) {
        if (c.pos) c.o.position.lerp(c.pos, k)
        if (c.quat) c.o.quaternion.slerp(c.quat, k)
        if (c.scl) c.o.scale.lerp(c.scl, k)
      }
    }
    if (glowPulse && teamPaints.length) {
      // A slow breath that never drops the lights out of the bloom: a
      // gentle range, eased at both ends so it loops in and out smoothly.
      const w = 0.5 - 0.5 * Math.cos(time * 2.2)
      const k = glowStrength * (0.82 + 0.3 * w * w * (3 - 2 * w))
      for (const p of teamPaints) p(k)
    }
    if (square) {
      square.t = Math.min(1, square.t + dt / 0.45)
      const k = 1 - (1 - square.t) ** 3
      root.quaternion.slerpQuaternions(square.from, square.to, k)
      root.position.lerpVectors(square.fromPos, square.toPos, k)
      if (square.t >= 1) square = null
    }
    if (current) {
      const t = current.time
      for (const m of extras.get(currentClip)?.glassMarkers || []) if (m.time > lastClipTime && m.time <= t) setFace(m.face, m.mode)
      lastClipTime = t
    }
    const want = shiftFor.get(currentClip) ?? 0
    shiftNow += (want - shiftNow) * Math.min(1, dt * 3)
    sheen.phase.value = time * 0.04 * sheenSpeed
    if (glass.lerp < 1) glass.lerp = Math.min(1, glass.lerp + dt * 2.5)
    videoAlpha += (videoTarget - videoAlpha) * Math.min(1, dt * 4)
    ctx.time = time
    ctx.videoAlpha = videoAlpha
    // Shader params: the material's own, overridden by this clip's pointer channels.
    const tracks = pointerTracks.get(currentClip) || []
    const tNow = current?.time ?? 0
    const frame = new Map<number, Params>()
    for (const [idx, base] of baseParams) frame.set(idx, { ...base, __tt: structuredClone(base.__tt) })
    for (const tr of tracks) {
      const p = frame.get(tr.mat)
      if (!p) continue
      const v = sampleTrack(tr, tNow)
      if (tr.key[0] === 'params') p[tr.key[1]] = v.length === 1 ? v[0] : v
      else if (tr.key[0] === 'textureTransforms') {
        const tt = p.__tt as Record<string, Record<string, number[]>>
        ;(tt[tr.key[1]] ||= {})[tr.key[2]] = v
      }
    }
    for (const [idx, b] of built) b?.apply(frame.get(idx) || {}, ctx)
  }

  const focus = () => {
    root.updateMatrixWorld(true)
    const box = new THREE.Box3()
    root.traverse(o => {
      if (!(o instanceof THREE.Mesh) || o instanceof THREE.SkinnedMesh || /floor|court/i.test(o.name)) return
      let p: THREE.Object3D | null = o, shown = true
      while (p) { if (!p.visible) { shown = false; break } p = p.parent }
      if (shown) box.expandByObject(o)
    })
    return box
  }

  // ── Builder edits ────────────────────────────────────────────────────────
  const origFaces = new Map(glassFaces)
  const byName = (n: string) => root.getObjectByName(n)
  const meshesOf = (o: THREE.Object3D | undefined) => {
    const out: THREE.Mesh[] = []
    o?.traverse(c => { if (c instanceof THREE.Mesh) out.push(c) })
    return out.filter(m => m.parent === o || m === o)
  }
  const swapGeometry = (target: THREE.Object3D | undefined, donor: THREE.Object3D | undefined) => {
    const t = meshesOf(target), d = meshesOf(donor)
    t.forEach((m, i) => { const g = d[i] || d[0]; if (g) m.geometry = g.geometry })
  }
  // A team's 3D logo (the meshes under its Team_Logo_Center_MODEL), in one
  // material, scaled into a box: width by the larger of x/y, depth by z,
  // centred on the box in x/y with its back on the box's back.
  const fittedLogo = (src: THREE.Object3D, look: THREE.Material | THREE.Material[] | undefined, into: THREE.Box3) => {
    const inner = new THREE.Group()
    for (const m of meshesOf(src)) {
      const mesh = new THREE.Mesh(m.geometry, m.userData.flat ? m.material : look || m.material)
      mesh.userData.flat = m.userData.flat
      if (m !== src) { mesh.position.copy(m.position); mesh.quaternion.copy(m.quaternion); mesh.scale.copy(m.scale) }
      inner.add(mesh)
    }
    inner.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(inner)
    const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3())
    const want = into.getSize(new THREE.Vector3()), at = into.getCenter(new THREE.Vector3())
    const k = Math.max(want.x, want.y) / Math.max(size.x, size.y, 1e-4), kz = want.z / Math.max(size.z, 1e-4)
    inner.scale.set(k, k, kz)
    inner.position.set(at.x - mid.x * k, at.y - mid.y * k, into.min.z - box.min.z * kz)
    return inner
  }
  // Base Set's side logo, in its node's space: 0.67 wide, 0.0115 deep.
  const SIDE_BOX = new THREE.Box3(new THREE.Vector3(-0.3355, -0.3364, -0.0002), new THREE.Vector3(0.3355, 0.3364, 0.0114))

  // The logo to seat: the team's from its .glb, or the uploaded one fitted
  // to the team logo's bounds and transform (so every placement fits it the same way).
  let userLogo: ReturnType<typeof buildLogo> | null = null
  let logoDepth = 1
  let lastTeam: { glb: string } | null = null
  let centerOn = false, sideOn = false
  const logoSrc = async (team: { glb: string }) => {
    const src = (await parts(team.glb, renderer)).scene.getObjectByName('Team_Logo_Center_MODEL')
    if (!userLogo || !src) return src
    const ref = meshesOf(src)[0]
    if (!ref) return src
    ref.geometry.computeBoundingBox()
    const geometry = fitInto(userLogo.geometry, ref.geometry.boundingBox!, !!userLogo.material, logoDepth)
    disposables.push(geometry)
    const mesh = new THREE.Mesh(geometry, userLogo.material || ref.material)
    mesh.name = 'Team_Logo_Center_MODEL'
    mesh.userData.flat = !!userLogo.material
    mesh.position.copy(src.position); mesh.quaternion.copy(src.quaternion); mesh.scale.copy(src.scale)
    return mesh
  }

  // The center logo (geometry swapped in) and, on numberless designs, the
  // logo standing where the number goes (Team_Logo_Side<n>_MODEL on
  // b_numberPanel), fitted to the original, in its pearlescent material.
  const placeLogos = async (team: { glb: string }, logoNode = byName('Team_Logo_Center_MODEL')) => {
    const donorLogo = await logoSrc(team)
    if (!donorLogo) return
    if (logoNode) {
      swapGeometry(logoNode, donorLogo)
      // A PNG prints flat in its own material; anything else keeps the chassis's.
      for (const m of meshesOf(logoNode)) {
        m.userData.chassisMat ??= m.userData.origMat || m.material
        m.userData.flat = !!donorLogo.userData.flat
        if (m.userData.flat) m.material = (donorLogo as THREE.Mesh).material
        else if (m.material === userLogo?.material || m.userData.wasFlat) m.material = m.userData.chassisMat
        m.userData.wasFlat = m.userData.flat
      }
      logoNode.visible = true
    }
    for (const n of numberLogos) {
      n.parent?.getObjectByName('Builder_Number_Logo')?.removeFromParent()
      const mesh = meshesOf(n)[0]
      if (!mesh || !n.parent) continue
      mesh.geometry.computeBoundingBox()
      const holder = new THREE.Group()
      holder.name = 'Builder_Number_Logo'
      holder.position.copy(n.position); holder.quaternion.copy(n.quaternion); holder.scale.copy(n.scale)
      holder.add(fittedLogo(donorLogo, (mesh.userData.origMat as THREE.Material) || mesh.material, mesh.geometry.boundingBox!))
      n.parent.add(holder)
    }
  }

  const numberLogos: THREE.Object3D[] = []
  root.traverse(o => { if (/^Team_Logo_Side\d*_MODEL$/.test(o.name) && o.parent?.name === 'b_numberPanel') numberLogos.push(o) })

  // The parallel's frame (Blockchain, Hardcourt, Hexwave, Jukebox, Galactic,
  // Omega): its materials are named NBA_FRAME_<parallel>_…
  const frameMats = () => {
    const out: THREE.Material[] = []
    root.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (/^NBA_FRAME_/i.test(m.name) && !out.includes(m)) out.push(m)
    })
    return out
  }

  // ── Glow, finishes ──────────────────────────────────────────────────────
  let teamPaints: ((k: number) => void)[] = []
  let sideSilver: THREE.MeshStandardMaterial | undefined
  let sideReq = 0
  let glowStrength = 1, glowPulse = false
  const finishes: Record<'logo' | 'number', Finish> = { logo: 'original', number: 'original' }
  // Team and custom finishes are tinted metal, one tint per part.
  const finishTint: Record<'logo' | 'number', string> = { logo: '#ffffff', number: '#ffffff' }
  const finishMats = new Map<string, THREE.MeshStandardMaterial>()
  const finishMat = (f: Finish, part: 'logo' | 'number') => {
    const tinted = f === 'team' || f === 'custom'
    // One tinted material per part, recoloured in place (a colour picker
    // fires on every drag step).
    const key = tinted ? `tint-${part}` : f
    const tint = new THREE.Color(finishTint[part])
    let m = finishMats.get(key)
    if (m && tinted) { m.color.copy(tint); m.emissive.copy(tint).multiplyScalar(0.12) }
    if (!m) {
      m = f === 'gold' ? new THREE.MeshStandardMaterial({ color: 0xffc35a, metalness: 1, roughness: 0.22 })
        : f === 'chrome' ? new THREE.MeshStandardMaterial({ color: 0xaeb6c2, metalness: 1, roughness: 0.16 })
        : new THREE.MeshStandardMaterial({ color: tint, metalness: 0.85, roughness: 0.25, emissive: tint.clone().multiplyScalar(0.12) })
      // The studio environment runs at 0.3; metal needs more of it to read.
      m.envMapIntensity = f === 'chrome' ? 1.6 : 2.4
      finishMats.set(key, m)
      disposables.push(m)
    }
    return m
  }
  const applyFinish = (part: 'logo' | 'number') => {
    const nodes = part === 'logo'
      ? [byName('Team_Logo_Center_MODEL'), byName('Builder_Center_Logo'), byName('Builder_Side_Logo'), byName('Builder_Number_Logo')]
      : [byName('Number_Left_Base_MODEL'), byName('Number_Right_Base_MODEL')]
    const f = finishes[part]
    for (const n of nodes) n?.traverse(o => {
      // The glowing wire hangs off the digit; it keeps its light.
      if (!(o instanceof THREE.Mesh) || /Wire/i.test(o.name) || o.userData.flat) return
      o.userData.origMat ??= o.material
      o.material = f === 'original' ? o.userData.origMat : finishMat(f, part)
    })
  }

  // The jersey-number panel's fabric (NBA_JERSEY on NFT_MODEL), which the
  // cover copies so the two faces match. Absent on some chassis.
  let jerseyMat = null as THREE.MeshStandardMaterial | null
  byName('NFT_MODEL')?.traverse(o => {
    if (!jerseyMat && o instanceof THREE.Mesh && !Array.isArray(o.material) && o.material instanceof THREE.MeshStandardMaterial && /JERSEY/i.test(o.material.name) && o.material.map) jerseyMat = o.material
  })
  // Without a jersey fabric, the number panel's own face (Ultimate's white
  // crystal, …): the largest plain-material mesh on NFT_MODEL that isn't a
  // digit, edge trim or logo. The cover copies it so both sides match 1:1.
  const jerseyFound = !!jerseyMat
  if (!jerseyMat) {
    let best = 0
    byName('NFT_MODEL')?.traverse(o => {
      if (!(o instanceof THREE.Mesh) || Array.isArray(o.material) || !(o.material instanceof THREE.MeshStandardMaterial)) return
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (/^(Number_(Left|Right)|Team_Logo|Builder_)/.test(p.name)) return
      if (/EDGE|NEON|WIRE|GLOW/i.test(o.material.name)) return
      o.geometry.computeBoundingBox()
      const sz = o.geometry.boundingBox!.getSize(new THREE.Vector3())
      const area = Math.max(sz.x * sz.y, sz.y * sz.z, sz.x * sz.z)
      if (area > best) { best = area; jerseyMat = o.material }
    })
  }
  let coverMesh: THREE.MeshStandardMaterial | null = null
  const coverBoard = { value: null as THREE.Texture | null }, coverGainU = { value: 1 }
  const coverTopU = { value: 0.94 }, coverFootU = { value: 0.65 }
  let coverBase: THREE.MeshStandardMaterial | null = null
  // Cover and number panels are built as matching stacks (face, backing,
  // edge trim). Pair them layer by layer so the cover can wear exactly the
  // number side's surfaces.
  const panelTwin = new Map<THREE.Object3D, THREE.Material>()
  {
    const layers = (n?: THREE.Object3D) => {
      const out: THREE.Mesh[] = []
      n?.traverse(o => {
        for (let p: THREE.Object3D | null = o; p && p !== n; p = p.parent) if (/^(Number_(Left|Right)|Team_Logo|Builder_)/.test(p.name)) return
        if (o instanceof THREE.Mesh && !Array.isArray(o.material)) out.push(o)
      })
      return out
    }
    const g = layers(byName('Game_MODEL')), nm = layers(byName('NFT_MODEL'))
    // Layers the two panels share keep their own material (paired by name);
    // the cover's face takes the one number-panel layer left over (on
    // Ultimate, the dark crystal outer face rather than the white inner one).
    if (!jerseyFound && g.length && g.length === nm.length) {
      const left = [...nm]
      const face: THREE.Mesh[] = []
      for (const m of g) {
        const i = left.findIndex(n => (n.material as THREE.Material).name === (m.material as THREE.Material).name)
        if (i >= 0) left.splice(i, 1); else face.push(m)
      }
      if (face.length === 1 && left.length === 1) panelTwin.set(face[0], left[0].material as THREE.Material)
    }
  }

  let dark: THREE.DataTexture | null = null
  const darkPanel = () => {
    if (!dark) {
      dark = new THREE.DataTexture(new Uint8Array([12, 13, 18, 255]), 1, 1)
      dark.colorSpace = THREE.SRGBColorSpace
      dark.needsUpdate = true
      disposables.push(dark)
    }
    return dark
  }

  const custom: Customizer = {
    twoDigit: !!byName('Number_Left_Base_MODEL'),
    numberless: numberLogos.length > 0,
    coverOnMesh: !!jerseyMat,
    setFront(tex) {
      overrideMat(frontMat, tex)
      // Side panels printed with the same image follow it: the greyscale
      // photo panels, Ultimate's crystal faces. The cover face never does,
      // even where it shares the image (Legendary backgrounds).
      if (frontImage === undefined) return
      root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (!(m instanceof THREE.MeshStandardMaterial) || matIndex(m) === coverMat || matIndex(m) === frontMat) continue
          // The art can sit in the base map or, on Ultimate's crystal, glow
          // from the emissive map; swap whichever slot prints it.
          for (const slot of ['map', 'emissiveMap'] as const) {
            const key = `front_${slot}`
            if (m.userData[key] === undefined && imageOf(m[slot]) !== frontImage) continue
            m.userData[key] ??= m[slot]
            m[slot] = tex || (m.userData[key] as THREE.Texture)
            m.needsUpdate = true
          }
        }
      })
    },
    setCover(tex, gain = 1.2) {
      if (jerseyMat) {
        // Dressed like the jersey-number panel: its mesh material (tiled
        // fabric and normal map, lit by the scene), with the cover's
        // lettering and light as the glow map on top.
        root.traverse(o => {
          // Once swapped the mesh carries our clone; its original says which face it is.
          if (!(o instanceof THREE.Mesh) || Array.isArray(o.material)) return
          const orig = (o.userData.coverOrig || o.material) as THREE.Material
          if (matIndex(orig) !== coverMat && orig !== (coverMat !== undefined ? built.get(coverMat)?.material : undefined)) return
          o.userData.coverOrig ??= o.material
          if (!tex) { o.material = o.userData.coverOrig; return }
          tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true
          if (!coverMesh) {
            // The surface it copies: this mesh's twin on the number panel
            // (same layer of the stack), else the jersey fabric.
            const twin = panelTwin.get(o)
            const base = twin instanceof THREE.MeshStandardMaterial ? twin : jerseyMat!
            coverBase = base
            coverMesh = base.clone()
            coverMesh.userData = {}
            // The lettering is its own glow on top of whatever the surface
            // already emits (Ultimate's crystal glows from its texture), so
            // the panel itself stays identical to the number side. Where the
            // letters light, the surface doesn't show through: they read
            // solid, and polished, catching the light like the numerals.
            coverMesh.onBeforeCompile = sh => {
              sh.uniforms.coverBoard = coverBoard
              sh.uniforms.coverGain = coverGainU
              sh.uniforms.coverTop = coverTopU
              sh.uniforms.coverFoot = coverFootU
              sh.vertexShader = 'varying vec2 vCoverUv;\n' + sh.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n  vCoverUv = uv;')
              sh.fragmentShader = 'uniform sampler2D coverBoard; uniform float coverGain; uniform float coverTop; uniform float coverFoot; varying vec2 vCoverUv;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
                vec3 board = texture2D(coverBoard, vCoverUv).rgb * coverGain;
                float letter = clamp(dot(board, vec3(0.3333)) * 1.6, 0.0, 1.0);
                // The cover face catches the studio lights harder than the
                // number face, most toward its foot; the fabric is drawn down
                // to read at the number panel's brightness.
                diffuseColor.rgb *= mix(coverTop, coverFoot, smoothstep(0.2, 1.0, vCoverUv.y));
                diffuseColor.rgb *= 1.0 - letter;
                normal = normalize(mix(normal, nonPerturbedNormal, letter));
                diffuseColor.rgb += clamp(board, 0.0, 1.0) * letter * 0.7;
                metalnessFactor = mix(metalnessFactor, 0.9, letter);
                roughnessFactor = mix(roughnessFactor, 0.34, letter);
                totalEmissiveRadiance = mix(totalEmissiveRadiance, vec3(0.0), letter) + board * mix(1.0, 0.62, letter);`)
            }
            coverMesh.customProgramCacheKey = () => 'cover-board-2'
            disposables.push(coverMesh)
          }
          coverBoard.value = tex
          coverGainU.value = 0.85 * gain
          o.material = coverMesh
        })
      } else {
        // The cover is an LED board: it lights itself.
        overrideMat(coverMat, tex, gain)
      }
      // Other faces printed with the same set art (Ultimate's crystal number
      // panel) follow it — unless that texture is also the front's, as on
      // Legendary, where faces share one background.
      if (coverImage !== undefined && coverImage !== frontImage) {
        root.traverse(o => {
          if (!(o instanceof THREE.Mesh)) return
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
            if (!(m instanceof THREE.MeshStandardMaterial) || matIndex(m) === coverMat || m === coverMesh) continue
            // Same image, possibly a separate glTF texture slot.
            // The art can sit in the base map or, on Ultimate's crystal, glow
            // from the emissive map; swap whichever slot prints it.
            for (const slot of ['map', 'emissiveMap'] as const) {
              const key = `cover_${slot}`
              if (m.userData[key] === undefined && imageOf(m[slot]) !== coverImage) continue
              m.userData[key] ??= m[slot]
              // These faces (Ultimate's crystal number panel) sit behind the
              // jersey digits: they go plain dark, not the cover and never
              // the donor's set art.
              m[slot] = tex ? darkPanel() : (m.userData[key] as THREE.Texture)
              m.needsUpdate = true
            }
          }
        })
      }
      // The cover wears the number panel's surface as it now stands.
      if (coverMesh && coverBase) {
        let changed = false
        for (const k of ['map', 'emissiveMap'] as const) if (coverMesh[k] !== coverBase[k]) { coverMesh[k] = coverBase[k]; changed = true }
        if (changed) coverMesh.needsUpdate = true
      }
    },
    setGlassFace(face, tex) {
      const prev = glassFaces.get(face)
      const next = tex || origFaces.get(face)
      if (!next) return
      if (tex) { tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true }
      glassFaces.set(face, next)
      if (glass.to === prev) glass.to = next
      if (glass.from === prev) glass.from = next
    },
    async setTeam(team, palette, zones) {
      // The donor's own logo never shows: hidden until the chosen team's
      // logo is in, and left hidden if that fails.
      const logoNode = byName('Team_Logo_Center_MODEL')
      if (logoNode) logoNode.visible = false
      // Some set designs (Base Set, Metallic Gold LE, Holo Icon, Skyline)
      // print the donor's logo on the cover face too: Team_Logo_Side_MODEL,
      // or Team_Logo_Side1/2/…_MODEL. That face carries our cover, so they go.
      root.traverse(o => { if (/^Team_Logo_Side\d*_MODEL$/.test(o.name)) o.visible = false })
      lastTeam = team
      await placeLogos(team, logoNode)
      const cols = (palette?.length ? palette : [team.primary, team.secondary].filter(Boolean) as string[]).map(h => new THREE.Color(h))
      if (!cols[0]) return
      const zone = (z: keyof Zones) => (zones?.[z] ? new THREE.Color(zones[z]!) : cols[0])
      const second = cols[1] || cols[0]
      // HDR glow from the lead colour, the way Sindri's glow_colour is built
      // (brightest channel at 4.5) — then lifted so dark hues still bloom:
      // bloom keys on luminance, and a saturated purple at 4.5 is a fifth as
      // bright as a yellow. Every lead colour lands near the same brightness.
      const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
      const boost = (c: THREE.Color) => Math.min(4, Math.max(1, 0.62 / Math.max(lum(c), 1e-3)))
      const light = (c: THREE.Color) => {
        const norm = c.clone().multiplyScalar(1 / Math.max(...c.toArray(), 1e-3))
        const lift = boost(norm)
        return { c, norm, lift, hdr: norm.clone().multiplyScalar(4.5 * lift) }
      }
      const E = light(zone('edges')), N = light(zone('number')), C = zone('court'), L = zone('logo')
      // Lights are painted through closures taking the glow strength k, so
      // the strength slider and the pulse re-run them without a traverse.
      const paints: ((k: number) => void)[] = []
      let frameSlot = 0
      root.traverse(o => {
        if (o instanceof THREE.PointLight && /TeamColour/i.test(o.parent?.name || '')) o.color.copy(E.c)
        if (!(o instanceof THREE.Mesh)) return
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          // Edges: neon cage and corners.
          if (m instanceof THREE.MeshBasicMaterial && /NEON/i.test(m.name)) {
            // Authored strength relative to Sindri's 4.5 HDR neon. Ultimate's
            // frame neon is authored near 1, which would leave its edges at a
            // fifth of the others; every cage gets at least 0.75.
            m.userData.base ??= Math.max(Math.max(...m.color.toArray()) / 4.5, 0.75)
            paints.push(k => m.color.copy(E.hdr).multiplyScalar((m.userData.base as number) * k))
          }
          if (m instanceof THREE.MeshStandardMaterial && /CAGE_LIT/i.test(m.name)) paints.push(k => m.emissive.copy(E.hdr).multiplyScalar(k / 4.5))
          // Club Collection's frame (NBA_FRAME_BASE99): two materials carrying
          // the donor team's two colours as a tint. Lead, then the second.
          const fu = (m as THREE.ShaderMaterial).uniforms
          if (/FRAME_BASE99/i.test(m.name) && fu?.tint) {
            m.userData.frameSlot ??= frameSlot++
            fu.tint.value.copy(m.userData.frameSlot ? second : cols[0])
          }
          // Court.
          if (m instanceof THREE.MeshStandardMaterial && /COURT/i.test(m.name)) { m.color.copy(C); m.emissive.copy(C) }
          // Logo: pearlescent reflections split across the logo colour and the team's second.
          const u = (m as THREE.ShaderMaterial).uniforms
          if (u?.colorR && u?.colorG) { u.colorR.value.copy(zones?.logo ? L.clone().multiplyScalar(0.6) : second); u.colorG.value.copy(L); u.colorB.value.copy(L).multiplyScalar(0.75) }
          if (/TEAM/i.test(m.name) && !/NUMBER/i.test(m.name) && m instanceof THREE.MeshBasicMaterial) {
            const T = light(L)
            paints.push(k => m.color.copy(T.norm).multiplyScalar(1.8 * T.lift * k))
          }
          // Number: wires and the digits' own emission, at the authored strength.
          if (/NUMBER_WIRE/i.test(m.name) && m instanceof THREE.MeshBasicMaterial) paints.push(k => m.color.copy(N.norm).multiplyScalar(1.8 * N.lift * k))
          if (/NUMBER/i.test(m.name) && m instanceof THREE.MeshStandardMaterial && !m.userData.palette) {
            m.userData.numEmis ??= Math.max(...m.emissive.toArray()) * Math.max(m.emissiveIntensity, 0.001)
            const e = m.userData.numEmis as number
            const s = e > 0.001 ? Math.max(e, 0.6) : 0.5
            paints.push(k => { m.emissive.copy(N.norm).multiplyScalar(s * N.lift * k); m.emissiveIntensity = 1 })
          }
          // Edge LED trims: one colour (the set cover carries the mix).
          const tg = m.userData.teamGlow as { value: THREE.Color } | undefined
          const pu = m.userData.palette as { palette: { value: THREE.Color[] }; palCount: { value: number } } | undefined
          if (tg && pu) {
            m.userData.teamGlowMag ??= Math.max(...tg.value.toArray(), 1e-3)
            pu.palCount.value = 1
            paints.push(k => pu.palette.value[0].copy(E.norm).multiplyScalar((m.userData.teamGlowMag as number) * E.lift * k))
          }
        }
      })
      teamPaints = paints
      for (const p of paints) p(glowStrength)
      if (finishes.logo !== 'original') applyFinish('logo')
    },
    async setNumber(num, digitGlbs) {
      const ds = num.replace(/\D/g, '').slice(-2)
      if (!ds) return
      const get = async (d: string) => {
        const url = digitGlbs[d]
        if (!url) return null
        const g = await parts(url, renderer)
        const pj = g.parser.json as { nodes: { name?: string; mesh?: number }[]; meshes: { name?: string }[] }
        const node = (re: RegExp) => pj.nodes.find(n => n.mesh !== undefined && re.test(pj.meshes[n.mesh!].name || ''))?.name
        const b = node(new RegExp(`^${d}_Base$`)), w = node(new RegExp(`^${d}_Wire$`))
        return { base: b ? g.scene.getObjectByName(b) : undefined, wire: w ? g.scene.getObjectByName(w) : undefined }
      }
      const right = await get(ds[ds.length - 1])
      const left = ds.length > 1 ? await get(ds[0]) : null
      // Rigs name the wires with or without a _MODEL suffix.
      const rb = byName('Number_Right_Base_MODEL'), rw = byName('Number_Right_Wire') || byName('Number_Right_Wire_MODEL')
      const lb = byName('Number_Left_Base_MODEL'), lw = byName('Number_Left_Wire') || byName('Number_Left_Wire_MODEL')
      if (right) { swapGeometry(rb, right.base); swapGeometry(rw, right.wire) }
      if (lb && lw) {
        lb.visible = lw.visible = !!left
        if (left) { swapGeometry(lb, left.base); swapGeometry(lw, left.wire) }
        // One digit sits centred, where the rig keeps Number_Single_Pos.
        const single = byName('Number_Single_Pos')
        if (rb && single) {
          rb.userData.home ??= rb.position.clone()
          rb.position.copy(left ? rb.userData.home : single.position)
        }
      }
    },
    setFacePanel(tex) {
      root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          const mm = m as THREE.MeshStandardMaterial
          if (!('map' in mm)) continue
          if (mm.userData.faceMap === undefined && !/Face_Panel_Texture/i.test(mm.map?.name || '')) continue
          mm.userData.faceMap ??= mm.map
          mm.map = tex || (mm.userData.faceMap as THREE.Texture)
          mm.needsUpdate = true
        }
      })
    },
    setGlow(strength, pulse) {
      glowStrength = strength
      glowPulse = pulse
      for (const p of teamPaints) p(strength)
    },
    setFoil(o) {
      // The front carries the foil in full. The other faces (cover, number
      // panel, floor) take it as a soft sheen that only shows as the cube
      // turns, so the set's design stays the star.
      if (frontMat !== undefined && frontMat >= 0) built.get(frontMat)?.foil?.(o)
      if (coverMat !== undefined && coverMat >= 0) built.get(coverMat)?.foil?.({ ...o, amount: o.amount * 0.3 })
      sheen.ramp.value = o.ramp
      sheen.amount.value = o.ramp ? o.amount * 0.3 : 0
      sheenSpeed = o.speed
      if (o.ramp) sheenPanels()
    },
    setFinish(part, finish, color) {
      finishes[part] = finish
      if (color) finishTint[part] = color
      applyFinish(part)
    },
    setIdleGlassFace(face) { idleFace = face; if (currentClip && !/NFT|Video/i.test(currentClip) && glass.to === (glassFaces.get('None') || null)) setFace('None', 'set') },
    clearVideo() {
      for (const v of [video, portrait]) { if (v) { v.pause(); delete v.dataset.lazy; if (v.getAttribute('src')) { v.removeAttribute('src'); v.load() } } }
      for (const h of holo) { const u = (h.material as THREE.ShaderMaterial).uniforms; if (u.hasVideo) u.hasVideo.value = 0; if (u.videoTex) u.videoTex.value = null }
    },
    ballCenter: !byName('Team_Logo_Center_MODEL') && !!byName('Ball'),
    hasFrame: frameMats().length > 0,
    setParallelColor(cols) {
      const mats = frameMats()
      // Glows want colour: near-white or washed-out team colours (an ice
      // blue, a silver) would bleach them, so they're left out (the lead
      // always stays).
      if (cols && cols.length > 1) {
        const vivid = cols.filter((c, i) => { if (!i) return true; const hsl = { h: 0, s: 0, l: 0 }; new THREE.Color(c).getHSL(hsl); return hsl.s > 0.3 && hsl.l < 0.85 && hsl.l > 0.12 })
        cols = vivid.length ? vivid : cols.slice(0, 1)
      }
      const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
      const peak = (c: THREE.Color) => Math.max(c.r, c.g, c.b, 1e-4)
      let gradTex: THREE.Texture | null = null
      if (cols?.length) {
        // A smooth strip through the colours and back, for gradient glows.
        const cv = document.createElement('canvas'); cv.width = 256; cv.height = 4
        const g = cv.getContext('2d')!, gr = g.createLinearGradient(0, 0, 256, 0)
        const list = [...cols, ...cols.slice(0, -1).reverse()]
        list.forEach((c, i) => gr.addColorStop(i / Math.max(1, list.length - 1), c))
        g.fillStyle = gr; g.fillRect(0, 0, 256, 4)
        gradTex = new THREE.CanvasTexture(cv)
        gradTex.colorSpace = THREE.SRGBColorSpace
        gradTex.wrapS = THREE.RepeatWrapping
        disposables.push(gradTex)
      }
      // Each kind counts its own: the first energy streak and the first metal
      // take the lead colour, the next ones the team's next colours.
      let nTint = 0, nMetal = 0
      mats.forEach(m => {
        const isTint = m instanceof THREE.ShaderMaterial && !(m.uniforms.map && m.uniforms.saturation)
        const k = isTint ? nTint++ : m instanceof THREE.MeshStandardMaterial ? nMetal++ : 0
        const want = cols?.length ? new THREE.Color(cols[k % cols.length]) : null
        const ud = m.userData as Record<string, unknown>
        if (m instanceof THREE.ShaderMaterial) {
          const u = m.uniforms
          // Gradient glow (Jukebox): its colours come from the map.
          if (u.map && u.saturation) {
            ud.origMap ??= u.map.value
            u.map.value = gradTex || ud.origMap
          } else if (u.tint?.value instanceof THREE.Color) {
            // Energy streaks: the new hue at the authored brightness.
            ud.origTint ??= (u.tint.value as THREE.Color).clone()
            const o = ud.origTint as THREE.Color
            ;(u.tint.value as THREE.Color).copy(want ? want.clone().multiplyScalar(peak(o) / peak(want)) : o)
          }
        } else if (m instanceof THREE.MeshStandardMaterial) {
          // Patterned metal: the new hue at the authored lightness; a glow
          // (Hexwave) takes it too.
          ud.origColor ??= m.color.clone()
          ud.origEmissive ??= m.emissive.clone()
          const oc = ud.origColor as THREE.Color, oe = ud.origEmissive as THREE.Color
          if (want) {
            const l = Math.max(lum(want), 1e-3)
            m.color.copy(want).multiplyScalar(Math.min(4, Math.max(0.6, lum(oc) / l)))
            if (peak(oe) > 0.01) m.emissive.copy(want).multiplyScalar(peak(oe) / peak(want))
          } else { m.color.copy(oc); m.emissive.copy(oe) }
        }
      })
    },
    foilable: frontMat !== undefined && frontMat >= 0 && !!built.get(frontMat)?.foil,
    async setCenterLogo(on, team) {
      const ball = byName('Ball')
      if (!ball?.parent) return
      // Remove a logo placed earlier.
      const prev = ball.parent.getObjectByName('Builder_Center_Logo')
      if (prev) prev.removeFromParent()
      // The ball comes with an arrow (b_logoArrowTransforms/Arrows) that
      // only makes sense with it: it goes when a team logo takes the center.
      const arrows = byName('b_logoArrowTransforms')
      ball.visible = !on
      if (arrows) arrows.visible = !on
      centerOn = on
      if (!on) return
      const src = await logoSrc(team)
      if (!src) { ball.visible = true; if (arrows) arrows.visible = true; return }
      // Seat the team logo where the rig holds the ball, with the logo's own
      // transform from its rig (both hang off b_logoSubTransforms), in the
      // ball's finish.
      const ballMesh = meshesOf(ball)[0]
      const holder = new THREE.Group()
      holder.name = 'Builder_Center_Logo'
      holder.position.copy(src.position); holder.quaternion.copy(src.quaternion); holder.scale.copy(src.scale)
      for (const m of meshesOf(src)) {
        const mesh = new THREE.Mesh(m.geometry, m.userData.flat ? m.material : ballMesh?.material || m.material)
        mesh.userData.flat = m.userData.flat
        mesh.position.copy(m === src ? new THREE.Vector3() : m.position)
        if (m !== src) { mesh.quaternion.copy(m.quaternion); mesh.scale.copy(m.scale) }
        holder.add(mesh)
      }
      ball.parent.add(holder)
      if (finishes.logo !== 'original') applyFinish('logo')
    },
    async setSideLogo(on, team) {
      const panel = byName('b_logoPanel')
      if (!panel) return
      // A later call wins: a slow logo load never lands after Off.
      const req = ++sideReq
      panel.getObjectByName('Builder_Side_Logo')?.removeFromParent()
      sideOn = on
      if (!on) return
      const src = await logoSrc(team)
      if (!src || req !== sideReq) return
      // Lay the team's 3D logo flat where Base Set seats its side logo: under
      // b_logoPanel, turned onto the cover face, in SIDE_BOX. It takes the chassis's own logo material, so
      // Rare reads gold and Legendary pearlescent, like the sets that ship one.
      // Common's graphite (Base Set's side material too) all but vanishes on
      // the dark fabric: there it takes a satin silver.
      // The center's own material, not a finish already laid over it.
      const own = (m?: THREE.Mesh) => (m?.userData.origMat as THREE.Material | undefined) || m?.material
      let look = own(meshesOf(byName('Team_Logo_Center_MODEL'))[0]) || own(meshesOf(byName('Ball'))[0])
      const nameOf = (m: unknown) => (Array.isArray(m) ? m[0]?.name : (m as THREE.Material | undefined)?.name) || ''
      if (/GRAPHITE/i.test(nameOf(look))) {
        if (!sideSilver) {
          sideSilver = new THREE.MeshStandardMaterial({ color: 0x7d838c, metalness: 0.9, roughness: 0.45 })
          sideSilver.envMapIntensity = 1.1
          disposables.push(sideSilver)
        }
        look = sideSilver
      }
      const inner = fittedLogo(src, look, SIDE_BOX)
      const holder = new THREE.Group()
      holder.name = 'Builder_Side_Logo'
      holder.position.set(0.04, 0, 0)
      holder.quaternion.set(0, Math.SQRT1_2, 0, Math.SQRT1_2)
      holder.add(inner)
      panel.add(holder)
      if (finishes.logo !== 'original') applyFinish('logo')
    },
    async setCustomLogo(f, opts = {}) {
      logoDepth = opts.depth ?? 1
      userLogo = f ? buildLogo(f, opts.weight ?? 1) : null
      if (userLogo) { disposables.push(userLogo.geometry); if (userLogo.material) disposables.push(userLogo.material) }
      if (!lastTeam) return
      const team = lastTeam
      await placeLogos(team)
      if (centerOn) await custom.setCenterLogo(true, team)
      if (sideOn) await custom.setSideLogo(true, team)
      if (finishes.logo !== 'original') applyFinish('logo')
    },
    setVideo(url) {
      for (const v of [video, portrait]) {
        if (!v) continue
        v.dataset.orig ??= v.getAttribute('src') || v.dataset.lazy || ''
        v.src = url || v.dataset.orig
        v.play().catch(() => {})
      }
    },
  }

  // Settle on the idle pose for camera framing; setView starts the real playback.
  const idleA = action('Interactive_Idle')
  if (idleA) { idleA.play(); mixer.update(0.01); idleA.stop() }
  update(0)

  return {
    root,
    duration: 0,
    video,
    views,
    view: () => (viewId === 'intro' ? 'idle' : viewId),
    setView,
    onView: cb => { listeners.push(cb) },
    update,
    custom,
    attachCamera: c => {
      cam = c
      measureShift(c)
      // Idle's square-front pose, measured once at idle frame 0 from home.
      const rest = action('Interactive_Idle')
      if (!rest) return
      root.position.copy(rootHome.position)
      root.quaternion.copy(rootHome.quaternion)
      rest.reset().play(); mixer.update(0)
      idleTarget = squareTarget(['Player_MODEL'])
      rest.stop()
      if (idleTarget) { root.position.copy(rootHome.position); root.quaternion.copy(rootHome.quaternion) }
    },
    loopSeconds: id => {
      const loop = SEQ[id]?.steps.find(s => s.loop)
      return (loop && clips.get(loop.clip)?.duration) || 0
    },
    settleSeconds: id => (SEQ[id]?.steps.filter(s => !s.loop).reduce((t, s) => t + (clips.get(s.clip)?.duration || 0), 0) || 0) + 0.5,
    shift: () => shiftNow,
    pose: () => {},
    focus,
    dispose() {
      mixer.stopAllAction()
      for (const v of [video, portrait]) { v?.pause(); if (v) v.src = '' }
      for (const d of disposables) d.dispose()
      root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return
        o.geometry.dispose()
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose()
          m.dispose()
        }
      })
    },
  }
}
