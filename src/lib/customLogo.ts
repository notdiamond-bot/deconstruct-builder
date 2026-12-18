import * as THREE from 'three'
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js'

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

function svgShapes(text: string) {
  const data = new SVGLoader().parse(text)
  const shapes: THREE.Shape[] = []
  for (const p of data.paths) {
    const fill = (p.userData as { style?: { fill?: string } } | undefined)?.style?.fill
    if (fill === 'none' || fill === 'transparent') continue
    shapes.push(...SVGLoader.createShapes(p))
  }
  return shapes
}

/** Geometry (and, for a PNG, its own material) in a unit-free space, facing +z. */
export function buildLogo(f: CustomLogoFile): { geometry: THREE.BufferGeometry; material?: THREE.Material } {
  if (f.kind === 'svg') {
    const shapes = svgShapes(f.text)
    const box = new THREE.Box2()
    for (const s of shapes) for (const pt of s.getPoints()) box.expandByPoint(pt)
    const size = box.getSize(new THREE.Vector2())
    const depth = Math.max(size.x, size.y) * 0.1
    const g = new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: true, bevelThickness: depth * 0.25, bevelSize: depth * 0.15, bevelSegments: 2, curveSegments: 10 })
    // SVG y runs down: a half turn about x makes it upright, read from +z.
    g.rotateX(Math.PI)
    g.computeVertexNormals()
    return { geometry: g }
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
export function fitInto(geometry: THREE.BufferGeometry, ref: THREE.Box3, flat: boolean) {
  const g = geometry.clone()
  g.computeBoundingBox()
  const b = g.boundingBox!, size = b.getSize(new THREE.Vector3()), mid = b.getCenter(new THREE.Vector3())
  const want = ref.getSize(new THREE.Vector3()), at = ref.getCenter(new THREE.Vector3())
  const k = Math.min(want.x / Math.max(size.x, 1e-6), want.y / Math.max(size.y, 1e-6))
  const kz = flat ? 1 : want.z / Math.max(size.z, 1e-6)
  g.translate(-mid.x, -mid.y, -mid.z)
  g.scale(k, k, kz)
  g.translate(at.x, at.y, flat ? ref.max.z + 1e-4 : at.z)
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}
