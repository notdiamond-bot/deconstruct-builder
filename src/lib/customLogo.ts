import * as THREE from 'three'
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

// A logo the user uploads, standing in for the team's 3D logo wherever the
// Builder seats one (center, side, numberless). An SVG becomes a raised 3D
// shape, so it takes the logo finishes like a team logo; a PNG is a flat
// print on a card the logo's size.
export type CustomLogoFile = { kind: 'svg'; text: string } | { kind: 'png'; image: HTMLImageElement | HTMLCanvasElement }

/** Read an uploaded .svg or image file. Rejects an SVG with nothing to draw. */
export async function readLogoFile(file: File): Promise<CustomLogoFile> {
  if (/svg/i.test(file.type) || /\.svg$/i.test(file.name)) {
    const text = await file.text()
    if (!svgShapes(text).length) throw new Error('This SVG has no filled shapes to raise.')
    return { kind: 'svg', text }
  }
  const url = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url })
    return { kind: 'png', image }
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

type Layer = { shapes: THREE.Shape[]; order: number }

/** Filled shapes grouped by colour, background dropped. */
function svgLayers(text: string): Layer[] {
  const data = new SVGLoader().parse(text)
  const items = data.paths.flatMap((p, order) => {
    const fill = (p.userData as { style?: { fill?: string } } | undefined)?.style?.fill
    if (!fill || fill === 'none' || fill === 'transparent') return []
    const c = new THREE.Color()
    try { c.setStyle(fill) } catch { c.set(0x000000) }
    return [{ shapes: SVGLoader.createShapes(p), col: c.getHexString(), order }]
  })
  const bounds = (shapes: THREE.Shape[]) => {
    const b = new THREE.Box2()
    for (const s of shapes) for (const pt of s.getPoints()) b.expandByPoint(pt)
    return b
  }
  const whole = bounds(items.flatMap(a => a.shapes))
  const area = (b: THREE.Box2) => { const s = b.getSize(new THREE.Vector2()); return s.x * s.y }
  // Exports from design tools often lay a background (a white or solid
  // artboard rectangle) under the art. Raised, it would bury the logo in a
  // slab: a plain rectangle covering nearly the whole drawing is dropped.
  const kept = items.filter(({ shapes }) => {
    if (items.length < 2 || shapes.length !== 1 || shapes[0].holes.length) return true
    const pts = shapes[0].getPoints()
    const b = bounds(shapes)
    const rectish = pts.length <= 6 || Math.abs(THREE.ShapeUtils.area(pts)) > area(b) * 0.98
    return !(rectish && area(b) >= area(whole) * 0.9)
  })
  const byCol = new Map<string, Layer>()
  for (const k of kept) {
    const l = byCol.get(k.col) || { shapes: [], order: k.order }
    l.shapes.push(...k.shapes)
    l.order = Math.max(l.order, k.order)
    byCol.set(k.col, l)
  }
  // Stacked as the artist drew them: what's painted later stands taller.
  return [...byCol.values()].sort((a, b) => a.order - b.order)
}

function svgShapes(text: string) { return svgLayers(text).flatMap(l => l.shapes) }

/** Geometry (and, for a PNG, its own material) in a unit-free space, facing +z. */
/** `weight`: line weight (1 = as drawn; each step grows every outline by ~0.12% of the logo's size). */
export function buildLogo(f: CustomLogoFile, weight = 1): { geometry: THREE.BufferGeometry; material?: THREE.Material } {
  if (f.kind === 'svg') {
    // Layered art (a moon behind a wolf, say) is built as a relief: each
    // colour its own layer, stepped up in the order it was drawn, so the
    // parts don't melt into one shape.
    const layers = svgLayers(f.text)
    const box = new THREE.Box2()
    for (const l of layers) for (const s of l.shapes) for (const pt of s.getPoints()) box.expandByPoint(pt)
    const size = box.getSize(new THREE.Vector2())
    const full = Math.max(size.x, size.y) * 0.1
    const n = layers.length
    const parts = layers.map((l, i) => {
      // First drawn: lowest. Last drawn: full height.
      const depth = full * (n === 1 ? 1 : 0.35 + 0.65 * (i / (n - 1)))
      const g = new THREE.ExtrudeGeometry(l.shapes, { depth, bevelEnabled: true, bevelThickness: depth * 0.2, bevelSize: full * 0.012 * Math.max(0.05, weight), bevelSegments: 2, curveSegments: 10 })
      // SVG y runs down: a half turn about x makes it upright, read from +z.
      g.rotateX(Math.PI)
      // Backs level, fronts stepped toward the viewer.
      g.translate(0, 0, depth - full)
      return g.index ? g.toNonIndexed() : g
    })
    const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts)!
    geometry.computeVertexNormals()
    return { geometry }
  }
  const im = f.image
  const w = im.width || 1, h = im.height || 1
  const geometry = new THREE.PlaneGeometry(w / Math.max(w, h), h / Math.max(w, h))
  const map = new THREE.Texture(im)
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 8
  map.needsUpdate = true
  const material = new THREE.MeshStandardMaterial({ map, transparent: true, alphaTest: 0.02, metalness: 0, roughness: 0.7, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.06 })
  return { geometry, material }
}

/**
 * The logo's geometry baked to fit inside `ref` (a team logo's own bounds):
 * as large as fits in x/y, centred; a raised SVG fills the depth, a flat PNG
 * sits on the front.
 */
/** `depth`: how far a raised logo stands out, × the team logo's depth. */
export function fitInto(geometry: THREE.BufferGeometry, ref: THREE.Box3, flat: boolean, depth = 1) {
  const g = geometry.clone()
  g.computeBoundingBox()
  const b = g.boundingBox!, size = b.getSize(new THREE.Vector3()), mid = b.getCenter(new THREE.Vector3())
  const want = ref.getSize(new THREE.Vector3()), at = ref.getCenter(new THREE.Vector3())
  const k = Math.min(want.x / Math.max(size.x, 1e-6), want.y / Math.max(size.y, 1e-6))
  const kz = flat ? 1 : (want.z / Math.max(size.z, 1e-6)) * depth
  g.translate(-mid.x, -mid.y, -mid.z)
  g.scale(k, k, kz)
  // Its back stays on the team logo's back, so more depth stands out further.
  g.translate(at.x, at.y, flat ? ref.max.z + 1e-4 : ref.min.z + (size.z * kz) / 2)
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}
