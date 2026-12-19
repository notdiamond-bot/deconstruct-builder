import * as THREE from 'three'

// Textures the Builder draws itself:
//   playerPanel  the name, printed on the front glass the way Top Shot's
//                Unity render textures (RenderTexture_Glass_Panel_*) print it
//   imageTexture the uploaded front image, cover-cropped to a square
//   ledBoard     the set cover: a live LED matrix in the team's colours
//   foilRamp     colour ramps for the holo foil over custom art
//   blankPanel   a clear glass face
// Our own lettering (Anton, Barlow Condensed); no Top Shot marks.

const S = 1024

function canvas(w = S, h = w) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function texture(c: HTMLCanvasElement) {
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.flipY = false
  t.anisotropy = 8
  return t
}

async function fonts() {
  try { await Promise.all([document.fonts.load('600 96px "Barlow Condensed"'), document.fonts.load('700 96px "Barlow Condensed"'), document.fonts.load('400 96px "Russo One"')]) } catch { /* fallback faces */ }
}

function fitText(g: CanvasRenderingContext2D, text: string, font: (px: number) => string, maxW: number, start: number) {
  let px = start
  g.font = font(px)
  while (px > 20 && g.measureText(text).width > maxW) { px -= 4; g.font = font(px) }
  return px
}

// Top Shot's name lettering: a condensed sans, semi-bold, tracked open, cap
// height ~8% of the panel, baseline ~94% down, ~3% in from the left.
/** Script faces for a typed signature: [key, label, CSS family, size scale]. */
export const SIG_FONTS = [
  ['dafoe', 'Brush', 'Mr Dafoe', 1],
  ['herr', 'Classic', 'Herr Von Muellerhoff', 1.1],
  ['delafield', 'Elegant', 'Mrs Saint Delafield', 1.05],
  ['apple', 'Pen', 'Homemade Apple', 0.62],
  ['zeyada', 'Quick', 'Zeyada', 0.95],
] as const
export type SigFont = typeof SIG_FONTS[number][0]

export interface Signature {
  /** Typed, set in a script face. */
  text?: string
  font?: SigFont
  /** Drawn (white strokes on transparent); used over text. */
  image?: HTMLCanvasElement | HTMLImageElement | null
  /** Ink colour, '#rrggbb'. White by default. */
  color?: string
  /** Where its centre sits on the glass, 0–1 across and down. Always kept wholly on the glass. */
  x?: number
  y?: number
  /** Size, × the default. */
  size?: number
}

// The signature is printed on the glass with the name, the way an autograph
// sits on top of a card: white ink, a slight upward slant, a soft glow,
// across the lower middle above the name.
export async function playerPanel(name: string, sig: Signature = {}) {
  await fonts()
  const c = canvas(), g = c.getContext('2d')!
  const gr = g.createLinearGradient(0, S * 0.6, 0, S)
  gr.addColorStop(0, 'rgba(0,0,0,0)')
  gr.addColorStop(1, 'rgba(0,0,0,0.55)')
  g.fillStyle = gr
  g.fillRect(0, S * 0.6, S, S * 0.4)
  const text = name.trim().toUpperCase()
  if (text) {
    g.fillStyle = '#fff'
    g.textBaseline = 'alphabetic'
    ;(g as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '6px'
    fitText(g, text, px => `600 ${px}px "Barlow Condensed", sans-serif`, S * 0.9, 118)
    g.fillText(text, S * 0.028, S * 0.938)
  }
  const sigText = sig.text?.trim()
  if (sig.image || sigText) {
    // Ink on its own layer, tinted, then laid on with a glow of the same colour.
    const ink = sig.color || '#ffffff'
    const layer = canvas(), outer = g
    {
    const g = layer.getContext('2d')!
    g.save()
    // Drawn centred first; moved into place once its real extent is known.
    g.translate(S / 2, S / 2)
    g.rotate(-0.1)
    const sz = Math.min(2.2, Math.max(0.3, sig.size ?? 1))
    g.scale(sz, sz)
    if (sig.image) {
      const sw = Math.min(S * 0.66, (S * 0.9) / sz), sh = sw * (sig.image.height / sig.image.width)
      g.drawImage(sig.image, -sw / 2, -sh / 2, sw, sh)
    } else if (sigText) {
      const [, , family, scale] = SIG_FONTS.find(f => f[0] === sig.font) || SIG_FONTS[0]
      try { await document.fonts.load(`120px "${family}"`) } catch { /* fallback */ }
      ;(g as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '0px'
      g.fillStyle = '#ffffff'
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      fitText(g, sigText, px => `${px}px "${family}", "Brush Script MT", cursive`, (S * 0.9) / sz, Math.round(210 * scale))
      g.fillText(sigText, 0, 0)
    }
    g.restore()
    g.globalCompositeOperation = 'source-in'
    g.fillStyle = ink
    g.fillRect(0, 0, S, S)
    }
    // The ink's actual extent (tilt and all), so it can be kept on the
    // glass: never past the edges, glow included.
    const M = 256, probe = canvas(M, M), pg = probe.getContext('2d', { willReadFrequently: true })!
    pg.drawImage(layer, 0, 0, M, M)
    const a = pg.getImageData(0, 0, M, M).data
    let x0 = M, x1 = -1, y0 = M, y1 = -1
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
      if (a[(y * M + x) * 4 + 3] < 8) continue
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
    }
    let dx = 0, dy = 0
    if (x1 >= 0) {
      const k = S / M, pad = 44
      const bx = x0 * k, by = y0 * k, bw = (x1 - x0 + 1) * k, bh = (y1 - y0 + 1) * k
      const place = (want: number, size: number) => size >= S - 2 * pad ? S / 2 : Math.min(S - pad - size / 2, Math.max(pad + size / 2, want))
      const cx = place((sig.x ?? 0.56) * S, bw), cy = place((sig.y ?? 0.74) * S, bh)
      dx = cx - (bx + bw / 2); dy = cy - (by + bh / 2)
    }
    outer.save()
    outer.shadowColor = ink + 'bf'
    outer.shadowBlur = 14
    outer.drawImage(layer, dx, dy)
    outer.restore()
  }
  return texture(c)
}

export function imageTexture(src: string): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const c = canvas(), g = c.getContext('2d')!
      const k = Math.max(S / img.width, S / img.height)
      const w = img.width * k, h = img.height * k
      g.drawImage(img, (S - w) / 2, (S - h) / 2, w, h)
      resolve(texture(c))
    }
    img.onerror = reject
    img.src = src
  })
}

// ── Front face: a backdrop of our own behind a cut-out player ─────────────
// Top Shot's fronts are layered art: a set background, the player cut out
// over it, sometimes a foreground. An uploaded photo with transparency (a
// PNG cut-out, or one the background remover produced) goes over one of
// these backdrops, drawn here in the team palette. A photo with its own
// background is used as it is.

export type Backdrop = 'none' | 'galactic' | 'omega' | 'voltage' | 'cosmic' | 'confetti' | 'crystal' | 'arena' | 'hardwood' | 'comic' | 'fire' | 'mesh' | 'ball' | 'spotlight' | 'wash' | 'sunburst' | 'sunburst-team'

function rand(seed: number) {
  let t = seed >>> 0
  return () => { t += 0x6d2b79f5; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296 }
}

/** A square backdrop in the palette (lead colour first). */
export function backdrop(kind: Exclude<Backdrop, 'none'>, palette: string[]): HTMLCanvasElement {
  const c = canvas(), g = c.getContext('2d')!
  const cols = palette.length ? palette : ['#4891CE', '#9b7bff']
  const r = rand(7)
  g.fillStyle = '#05050a'
  g.fillRect(0, 0, S, S)
  if (kind === 'galactic') {
    // After Top Shot's Galactic parallel: a field of fine vertical light
    // streaks and stars, brightest toward the edges and top and dark through
    // the middle where the player stands, coloured by an iridescent
    // cyan-blue-violet-magenta sweep (not the team colours).
    const streaks = canvas(), sg = streaks.getContext('2d')!
    sg.fillStyle = '#000'
    sg.fillRect(0, 0, S, S)
    sg.globalCompositeOperation = 'lighter'
    // Broken bars of every width with hard ends, plus fine hairlines.
    for (let i = 0; i < 420; i++) {
      const x = Math.floor(r() * S), w = r() < 0.55 ? 1 + r() * 3 : 4 + r() ** 2 * 34
      const edge = Math.min(1, Math.abs(x / S - 0.5) * 2.4)
      const top = r() * S * 1.1 - S * 0.1, len = S * (0.04 + r() ** 1.5 * 0.7)
      const a = (0.1 + r() * 0.6) * (0.45 + 0.55 * edge)
      const gr = sg.createLinearGradient(0, top, 0, top + len)
      gr.addColorStop(0, `rgba(255,255,255,${a * 0.6})`)
      gr.addColorStop(0.5, `rgba(255,255,255,${a})`)
      gr.addColorStop(1, `rgba(255,255,255,${a * 0.5})`)
      sg.fillStyle = gr
      sg.fillRect(x, top, w, len)
    }
    for (let i = 0; i < 160; i++) {
      const x = r() * S
      sg.fillStyle = `rgba(255,255,255,${0.05 + r() * 0.25})`
      sg.fillRect(x, 0, 1, S)
    }
    // Dim the lower middle, behind the player.
    sg.globalCompositeOperation = 'source-over'
    const hole = sg.createRadialGradient(S / 2, S * 0.62, S * 0.08, S / 2, S * 0.62, S * 0.55)
    hole.addColorStop(0, 'rgba(0,0,0,0.5)')
    hole.addColorStop(1, 'rgba(0,0,0,0)')
    sg.fillStyle = hole
    sg.fillRect(0, 0, S, S)
    // Colour: multiply the white streaks by the iridescent sweep.
    sg.globalCompositeOperation = 'multiply'
    const iri = sg.createLinearGradient(0, S, S, 0)
    iri.addColorStop(0, '#3fe0ff')
    iri.addColorStop(0.35, '#4a6bff')
    iri.addColorStop(0.6, '#9b4dff')
    iri.addColorStop(0.85, '#ff4fd8')
    iri.addColorStop(1, '#ff8ad8')
    sg.fillStyle = iri
    sg.fillRect(0, 0, S, S)
    g.drawImage(streaks, 0, 0)
    // A faint coloured haze so the darks aren't flat black.
    g.globalCompositeOperation = 'lighter'
    const haze = g.createLinearGradient(0, S, S, 0)
    haze.addColorStop(0, 'rgba(40,120,255,0.12)')
    haze.addColorStop(1, 'rgba(200,60,220,0.12)')
    g.fillStyle = haze
    g.fillRect(0, 0, S, S)
    // Stars: mostly tiny, a few with a soft glow.
    for (let i = 0; i < 700; i++) {
      const x = r() * S, y = r() * S, s = r() ** 5 * 2.6 + 0.5
      g.globalAlpha = 0.3 + r() * 0.7
      g.fillStyle = r() < 0.7 ? '#ffffff' : r() < 0.5 ? '#9fe8ff' : '#ffb3f0'
      g.fillRect(x, y, s, s)
    }
    g.globalAlpha = 1
    for (let i = 0; i < 26; i++) {
      const x = r() * S, y = r() * S, rad = 3 + r() * 7
      const st = g.createRadialGradient(x, y, 0, x, y, rad)
      st.addColorStop(0, 'rgba(255,255,255,0.9)')
      st.addColorStop(1, 'rgba(160,200,255,0)')
      g.fillStyle = st
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2)
    }
  } else if (kind === 'omega') {
    // RGB prism: bold chevrons and bars split into red, green and blue
    // channels a few pixels apart (screen-blended so they meet in white),
    // over fine scanlines, framing the middle.
    g.fillStyle = '#04040a'
    g.fillRect(0, 0, S, S)
    const shapes = canvas(), sh = shapes.getContext('2d')!
    sh.fillStyle = '#fff'
    for (let i = 0; i < 7; i++) {
      const y = S * (0.08 + i * 0.13), h = 6 + r() * 22, inset = S * (0.12 + r() * 0.12)
      sh.globalAlpha = 0.35 + r() * 0.55
      sh.beginPath()
      sh.moveTo(0, y); sh.lineTo(inset, y + h * 2); sh.lineTo(inset, y + h * 2 + h); sh.lineTo(0, y + h); sh.fill()
      sh.beginPath()
      sh.moveTo(S, y); sh.lineTo(S - inset, y + h * 2); sh.lineTo(S - inset, y + h * 2 + h); sh.lineTo(S, y + h); sh.fill()
    }
    sh.globalAlpha = 1
    // A big ring behind the player.
    sh.lineWidth = 26
    sh.strokeStyle = '#fff'
    sh.globalAlpha = 0.5
    sh.beginPath(); sh.arc(S / 2, S * 0.5, S * 0.36, 0, Math.PI * 2); sh.stroke()
    sh.globalAlpha = 1
    g.globalCompositeOperation = 'lighter'
    const split = (col: string, dx: number, dy: number) => {
      const t = canvas(), tg = t.getContext('2d')!
      tg.drawImage(shapes, dx, dy)
      tg.globalCompositeOperation = 'source-in'
      tg.fillStyle = col
      tg.fillRect(0, 0, S, S)
      g.drawImage(t, 0, 0)
    }
    split('#ff1e3c', -9, 0); split('#1eff8a', 0, 3); split('#1e6bff', 9, 0)
    // Cyan/magenta wash at the edges.
    const wash = g.createLinearGradient(0, 0, S, 0)
    wash.addColorStop(0, 'rgba(0,230,255,0.28)')
    wash.addColorStop(0.5, 'rgba(0,0,0,0)')
    wash.addColorStop(1, 'rgba(255,0,200,0.28)')
    g.fillStyle = wash
    g.fillRect(0, 0, S, S)
    g.globalCompositeOperation = 'source-over'
    g.fillStyle = 'rgba(0,0,0,0.28)'
    for (let y = 0; y < S; y += 4) g.fillRect(0, y, S, 2)
  } else if (kind === 'voltage') {
    // Electric: neon arcs crackling in from the edges, each drawn three
    // times in cyan, magenta and white a hair apart (RGB fringing), over a
    // deep violet glow.
    const bgV = g.createRadialGradient(S / 2, S * 0.5, 10, S / 2, S / 2, S * 0.75)
    bgV.addColorStop(0, '#1a0638')
    bgV.addColorStop(1, '#03020a')
    g.fillStyle = bgV
    g.fillRect(0, 0, S, S)
    g.globalCompositeOperation = 'lighter'
    g.lineCap = 'round'; g.lineJoin = 'round'
    const bolt = (x0: number, y0: number, x1: number, y1: number, depth: number) => {
      const pts: [number, number][] = [[x0, y0]]
      const n = 18
      for (let i = 1; i < n; i++) {
        const t = i / n
        pts.push([x0 + (x1 - x0) * t + (r() - 0.5) * 22, y0 + (y1 - y0) * t + (r() - 0.5) * 22])
      }
      pts.push([x1, y1])
      for (const [col, dx, w, a] of [['#00e5ff', -3, 26, 0.16], ['#ff2bd6', 3, 26, 0.16], ['#00e5ff', -2, 4, 0.7], ['#ff2bd6', 2, 4, 0.7], ['#ffffff', 0, 1.6, 1]] as const) {
        g.strokeStyle = col; g.globalAlpha = a; g.lineWidth = w
        g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x + dx, y) : g.moveTo(x + dx, y))); g.stroke()
      }
      g.globalAlpha = 1
      if (depth > 0) for (let k = 0; k < 2; k++) {
        const [bx, by] = pts[3 + Math.floor(r() * (pts.length - 6))]
        bolt(bx, by, bx + (r() - 0.5) * S * 0.4, by + (r() - 0.5) * S * 0.4, depth - 1)
      }
    }
    for (let i = 0; i < 6; i++) {
      const side = i % 2, y = S * (0.1 + r() * 0.8)
      bolt(side ? S + 10 : -10, y, side ? S * 0.68 : S * 0.32, S * (0.2 + r() * 0.6), 1)
    }
    g.globalCompositeOperation = 'source-over'
  } else if (kind === 'cosmic') {
    // Deep space: a glowing horizon of light in the palette, rays fanning
    // out from it, nebula cloud and stars.
    const cx = S / 2, cy = S * 0.42
    g.globalCompositeOperation = 'lighter'
    for (let i = 0; i < 140; i++) {
      const a = r() * Math.PI * 2, w = 0.004 + r() ** 3 * 0.05
      const col = r() < 0.4 ? '#ffffff' : cols[Math.floor(r() * cols.length)]
      const gr = g.createRadialGradient(cx, cy, 0, cx, cy, S * 0.9)
      gr.addColorStop(0, col)
      gr.addColorStop(1, 'rgba(0,0,0,0)')
      g.globalAlpha = 0.04 + r() * 0.16
      g.fillStyle = gr
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, S, a, a + w); g.closePath(); g.fill()
    }
    g.globalAlpha = 1
    for (let i = 0; i < 40; i++) {
      const x = r() * S, y = r() * S, rad = S * (0.08 + r() * 0.22)
      const neb = g.createRadialGradient(x, y, 0, x, y, rad)
      const col = cols[Math.floor(r() * cols.length)]
      neb.addColorStop(0, col)
      neb.addColorStop(1, 'rgba(0,0,0,0)')
      g.globalAlpha = 0.05 + r() * 0.08
      g.fillStyle = neb
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2)
    }
    g.globalAlpha = 1
    const core = g.createRadialGradient(cx, cy, 0, cx, cy, S * 0.35)
    core.addColorStop(0, 'rgba(255,255,255,0.9)')
    core.addColorStop(0.15, cols[0])
    core.addColorStop(1, 'rgba(0,0,0,0)')
    g.fillStyle = core
    g.fillRect(0, 0, S, S)
    for (let i = 0; i < 600; i++) {
      const x = r() * S, y = r() * S, s = r() ** 5 * 2.4 + 0.5
      g.globalAlpha = 0.3 + r() * 0.7
      g.fillStyle = '#fff'
      g.fillRect(x, y, s, s)
    }
    g.globalAlpha = 1
  } else if (kind === 'confetti') {
    // After the Championship parallel: gold and palette confetti drifting
    // over a warm dark ground.
    const bgG = g.createRadialGradient(S / 2, S * 0.35, 10, S / 2, S / 2, S * 0.8)
    bgG.addColorStop(0, '#3a2a10')
    bgG.addColorStop(1, '#07060a')
    g.fillStyle = bgG
    g.fillRect(0, 0, S, S)
    const golds = ['#ffd36b', '#f2b33d', '#fff1c2', '#c98a1e']
    for (let i = 0; i < 520; i++) {
      const x = r() * S, y = r() * S, w = 5 + r() * 14, h = 3 + r() * 7
      g.save()
      g.translate(x, y)
      g.rotate(r() * Math.PI)
      g.globalAlpha = 0.35 + r() * 0.65
      g.fillStyle = r() < 0.7 ? golds[Math.floor(r() * golds.length)] : cols[Math.floor(r() * cols.length)]
      r() < 0.3 ? (g.beginPath(), g.arc(0, 0, h * 0.7, 0, Math.PI * 2), g.fill()) : g.fillRect(-w / 2, -h / 2, w, h)
      g.restore()
    }
    g.globalAlpha = 1
  } else if (kind === 'crystal') {
    // Faceted gemstone: triangles in shades of the palette with bright
    // edges, like the Ultimate crystal.
    const n = 9, cell = S / n
    const pts: [number, number][][] = []
    for (let y = 0; y <= n; y++) { pts.push([]); for (let x = 0; x <= n; x++) pts[y].push([x * cell + (x % n ? (r() - 0.5) * cell * 0.7 : 0), y * cell + (y % n ? (r() - 0.5) * cell * 0.7 : 0)]) }
    const tri = (a: [number, number], b: [number, number], c: [number, number]) => {
      const col = cols[Math.floor(r() * cols.length)]
      const gr = g.createLinearGradient(a[0], a[1], c[0], c[1])
      gr.addColorStop(0, col)
      gr.addColorStop(1, '#05050a')
      g.globalAlpha = 0.35 + r() * 0.55
      g.fillStyle = gr
      g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.lineTo(...c); g.closePath(); g.fill()
      g.globalAlpha = 0.5
      g.strokeStyle = 'rgba(255,255,255,0.35)'
      g.lineWidth = 1
      g.stroke()
    }
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const a = pts[y][x], b = pts[y][x + 1], c = pts[y + 1][x + 1], d = pts[y + 1][x]
      tri(a, b, c); tri(a, c, d)
    }
    g.globalAlpha = 1
  } else if (kind === 'arena') {
    // Game night: dark rafters, three spotlight beams crossing onto the
    // player, crowd bokeh in the palette, a glossy floor glow.
    g.fillStyle = '#040408'
    g.fillRect(0, 0, S, S)
    for (let i = 0; i < 160; i++) {
      const x = r() * S, y = S * (0.45 + r() * 0.35), rad = 3 + r() * 14
      const b = g.createRadialGradient(x, y, 0, x, y, rad)
      b.addColorStop(0, cols[Math.floor(r() * cols.length)])
      b.addColorStop(1, 'rgba(0,0,0,0)')
      g.globalAlpha = 0.15 + r() * 0.3
      g.fillStyle = b
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2)
    }
    g.globalAlpha = 1
    g.globalCompositeOperation = 'lighter'
    for (const [x, tilt] of [[S * 0.15, 0.35], [S * 0.5, 0], [S * 0.85, -0.35]] as const) {
      const beam = g.createLinearGradient(x, 0, S / 2, S * 0.85)
      beam.addColorStop(0, 'rgba(255,255,255,0.55)')
      beam.addColorStop(1, 'rgba(255,255,255,0.02)')
      g.fillStyle = beam
      g.beginPath()
      g.moveTo(x - 10, 0); g.lineTo(x + 10, 0)
      g.lineTo(S / 2 + 140 - tilt * 60, S * 0.92); g.lineTo(S / 2 - 140 - tilt * 60, S * 0.92)
      g.fill()
    }
    const pool = g.createRadialGradient(S / 2, S * 0.9, 10, S / 2, S * 0.9, S * 0.45)
    pool.addColorStop(0, 'rgba(255,255,255,0.4)')
    pool.addColorStop(0.4, cols[0])
    pool.addColorStop(1, 'rgba(0,0,0,0)')
    g.globalAlpha = 0.5
    g.fillStyle = pool
    g.fillRect(0, S * 0.6, S, S * 0.4)
    g.globalAlpha = 1
    g.globalCompositeOperation = 'source-over'
  } else if (kind === 'hardwood') {
    // The court: maple planks in perspective, the key and three-point arc
    // painted in the lead colour, a polished sheen.
    const horizon = S * 0.38
    const sky = g.createLinearGradient(0, 0, 0, horizon)
    sky.addColorStop(0, '#07070c')
    sky.addColorStop(1, '#1b1410')
    g.fillStyle = sky
    g.fillRect(0, 0, S, horizon)
    const vx = S / 2
    for (let i = -24; i <= 24; i++) {
      const x0 = vx + i * 9, x1 = vx + i * 70, x2 = vx + (i + 1) * 70, x3 = vx + (i + 1) * 9
      const tone = 150 + Math.floor(r() * 50)
      g.fillStyle = `rgb(${tone},${Math.floor(tone * 0.68)},${Math.floor(tone * 0.4)})`
      g.beginPath(); g.moveTo(x0, horizon); g.lineTo(x1, S); g.lineTo(x2, S); g.lineTo(x3, horizon); g.fill()
      g.fillStyle = 'rgba(60,30,10,0.5)'
      g.beginPath(); g.moveTo(x0, horizon); g.lineTo(x1, S); g.lineTo(x1 + 1.5, S); g.lineTo(x0 + 0.3, horizon); g.fill()
    }
    // Paint and lines, flattened into the floor's perspective.
    g.save()
    g.translate(S / 2, horizon)
    g.scale(1, 0.32)
    g.strokeStyle = 'rgba(255,255,255,0.9)'
    g.lineWidth = 8
    g.fillStyle = cols[0]
    g.globalAlpha = 0.75
    g.fillRect(-150, 300, 300, 1800)
    g.globalAlpha = 1
    g.strokeRect(-150, 300, 300, 1800)
    g.beginPath(); g.arc(0, 2100 - 1800, 150, 0, Math.PI); g.stroke()
    g.beginPath(); g.arc(0, 2400, 760, Math.PI * 1.08, Math.PI * 1.92); g.stroke()
    g.restore()
    const shine = g.createRadialGradient(S / 2, S * 0.55, 10, S / 2, S * 0.6, S * 0.6)
    shine.addColorStop(0, 'rgba(255,240,210,0.35)')
    shine.addColorStop(1, 'rgba(0,0,0,0.5)')
    g.fillStyle = shine
    g.fillRect(0, horizon, S, S - horizon)
  } else if (kind === 'comic') {
    // Comic burst: rays from behind the player in two palette colours,
    // halftone dots fading out, a jagged pop outline.
    const c1 = cols[0], c2 = cols[1] || '#ffd23f'
    g.fillStyle = c2
    g.fillRect(0, 0, S, S)
    const cx = S / 2, cy = S * 0.45
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2
      g.fillStyle = i % 2 ? c1 : c2
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, S * 1.2, a, a + Math.PI * 2 / 28); g.closePath(); g.fill()
    }
    g.fillStyle = 'rgba(0,0,0,0.35)'
    for (let y = 0; y < S; y += 16) for (let x = 0; x < S; x += 16) {
      const d = Math.hypot(x - cx, y - cy) / S
      const rad = Math.max(0, (d - 0.15) * 9)
      if (rad > 0.3) { g.beginPath(); g.arc(x + (y % 32 ? 8 : 0), y, Math.min(7, rad), 0, Math.PI * 2); g.fill() }
    }
    // Starburst behind the player.
    g.fillStyle = '#fff'
    g.strokeStyle = '#111'
    g.lineWidth = 10
    g.beginPath()
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI * 2, rad = (i % 2 ? 0.26 : 0.36) * S * (0.9 + r() * 0.2)
      const x = cx + Math.cos(a) * rad, y = cy + Math.sin(a) * rad
      i ? g.lineTo(x, y) : g.moveTo(x, y)
    }
    g.closePath(); g.stroke(); g.fill()
  } else if (kind === 'sunburst' || kind === 'sunburst-team') {
    // Sunburst, after the Origins art style: colour rays alternating with
    // flat cream rays from a point just below centre, a regular grid of
    // darker halftone dots in the colour rays, and a few yellow flecks.
    // Original uses the classic red and blue; Team uses the palette.
    const shade = (hex: string, k: number) => {
      const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16)
      const ch = (v: number) => Math.round(v * k).toString(16).padStart(2, '0')
      return `#${ch(n >> 16)}${ch((n >> 8) & 255)}${ch(n & 255)}`
    }
    const rays = kind === 'sunburst'
      ? [['#ee1018', '#a80008'], ['#0a1e9a', '#021052']]
      : [cols[0], cols[1] || shade(cols[0], 0.55)].map(c => [c, shade(c, 0.62)])
    g.fillStyle = '#f3e6be'
    g.fillRect(0, 0, S, S)
    const cx = S / 2, cy = S * 0.6, n = 22, step = (Math.PI * 2) / n
    for (let i = 0; i < n; i += 2) {
      const [base, dot] = rays[(i / 2) % 2]
      const a = -Math.PI / 2 - step / 2 + i * step
      g.save()
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, S * 2, a, a + step); g.closePath()
      g.fillStyle = base; g.fill(); g.clip()
      g.fillStyle = dot
      const pitch = 26
      for (let y = 0, row = 0; y < S + pitch; y += pitch, row++) for (let x = 0; x < S + pitch; x += pitch) {
        g.beginPath(); g.arc(x + (row % 2) * pitch / 2, y, 8, 0, Math.PI * 2); g.fill()
      }
      g.restore()
    }
    g.fillStyle = '#f2b51c'
    for (let i = 0; i < 9; i++) {
      const a = i * 0.7 + 0.3, r0 = S * (0.12 + (i % 3) * 0.05), r1 = r0 + S * (0.06 + (i % 4) * 0.02), w = 0.035
      g.beginPath()
      g.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1)
      g.lineTo(cx + Math.cos(a - w) * r0, cy + Math.sin(a - w) * r0)
      g.lineTo(cx + Math.cos(a + w) * r0, cy + Math.sin(a + w) * r0)
      g.fill()
    }
  } else if (kind === 'fire') {
    // On fire: flames licking up from the bottom, orange to the team colour
    // at the tips, embers rising.
    g.fillStyle = '#060204'
    g.fillRect(0, 0, S, S)
    g.globalCompositeOperation = 'lighter'
    for (let i = 0; i < 90; i++) {
      const x = r() * S, w = 40 + r() * 120, h = S * (0.3 + r() ** 1.5 * 0.65)
      const fl = g.createLinearGradient(0, S, 0, S - h)
      fl.addColorStop(0, 'rgba(255,220,120,0.5)')
      fl.addColorStop(0.35, 'rgba(255,110,20,0.35)')
      fl.addColorStop(0.75, cols[0] + '55')
      fl.addColorStop(1, 'rgba(0,0,0,0)')
      g.fillStyle = fl
      g.beginPath()
      g.moveTo(x - w / 2, S)
      g.quadraticCurveTo(x - w * 0.6 + (r() - 0.5) * 60, S - h * 0.5, x + (r() - 0.5) * 40, S - h)
      g.quadraticCurveTo(x + w * 0.6 + (r() - 0.5) * 60, S - h * 0.5, x + w / 2, S)
      g.fill()
    }
    for (let i = 0; i < 220; i++) {
      const x = r() * S, y = S * (0.1 + r() * 0.85), s2 = 1 + r() * 3
      g.fillStyle = `rgba(255,${150 + Math.floor(r() * 100)},60,${0.3 + r() * 0.6})`
      g.fillRect(x, y, s2, s2)
    }
    g.globalCompositeOperation = 'source-over'
  } else if (kind === 'mesh') {
    // Jersey mesh: the perforated fabric of a game jersey in the lead colour,
    // with a trim stripe in the second colour and soft folds.
    g.fillStyle = cols[0]
    g.fillRect(0, 0, S, S)
    const fold = g.createLinearGradient(0, 0, S, S)
    for (let i = 0; i <= 6; i++) fold.addColorStop(i / 6, i % 2 ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.08)')
    g.fillStyle = fold
    g.fillRect(0, 0, S, S)
    g.fillStyle = 'rgba(0,0,0,0.45)'
    for (let y = 0; y < S; y += 9) for (let x = (y / 9) % 2 ? 4.5 : 0; x < S; x += 9) { g.beginPath(); g.ellipse(x, y, 2.4, 1.8, 0, 0, Math.PI * 2); g.fill() }
    const trim = cols[1] || '#ffffff'
    g.fillStyle = trim
    g.fillRect(0, S * 0.08, S, 14); g.fillRect(0, S * 0.08 + 22, S, 5)
    g.fillRect(0, S * 0.88, S, 14); g.fillRect(0, S * 0.88 - 12, S, 5)
  } else if (kind === 'ball') {
    // Ball seams: a giant basketball filling the frame behind the player,
    // pebbled leather, black channels.
    const cx = S / 2, cy = S * 0.5, R = S * 0.62
    const ballG = g.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R)
    ballG.addColorStop(0, '#f39a4a')
    ballG.addColorStop(0.6, '#c8601d')
    ballG.addColorStop(1, '#5a2408')
    g.fillStyle = ballG
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill()
    g.fillStyle = 'rgba(70,25,0,0.35)'
    for (let i = 0; i < 9000; i++) { const x = r() * S, y = r() * S; if (Math.hypot(x - cx, y - cy) < R) g.fillRect(x, y, 1.5, 1.5) }
    g.strokeStyle = '#1a0d05'
    g.lineWidth = 12
    g.beginPath(); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke()
    g.beginPath(); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.stroke()
    g.beginPath(); g.ellipse(cx - R * 1.05, cy, R * 0.75, R * 1.1, 0, -Math.PI / 2.6, Math.PI / 2.6); g.stroke()
    g.beginPath(); g.ellipse(cx + R * 1.05, cy, R * 0.75, R * 1.1, 0, Math.PI - Math.PI / 2.6, Math.PI + Math.PI / 2.6); g.stroke()
  } else if (kind === 'spotlight') {
    const gr = g.createRadialGradient(S / 2, S * 0.42, 10, S / 2, S * 0.5, S * 0.75)
    gr.addColorStop(0, cols[0])
    gr.addColorStop(0.45, cols[1] || cols[0])
    gr.addColorStop(1, '#05050a')
    g.globalAlpha = 0.85
    g.fillStyle = gr
    g.fillRect(0, 0, S, S)
    g.globalAlpha = 1
  } else {
    const gr = g.createLinearGradient(0, 0, S, S)
    cols.slice(0, 3).forEach((col, i, a) => gr.addColorStop(i / Math.max(1, a.length - 1), col))
    g.fillStyle = gr
    g.fillRect(0, 0, S, S)
    const v = g.createRadialGradient(S / 2, S / 2, S * 0.2, S / 2, S / 2, S * 0.75)
    v.addColorStop(0, 'rgba(0,0,0,0)')
    v.addColorStop(1, 'rgba(0,0,0,0.65)')
    g.fillStyle = v
    g.fillRect(0, 0, S, S)
  }
  g.globalCompositeOperation = 'source-over'
  // Soft vignette so the frame sits on darkness.
  const v = g.createRadialGradient(S / 2, S / 2, S * 0.35, S / 2, S / 2, S * 0.72)
  v.addColorStop(0, 'rgba(0,0,0,0)')
  v.addColorStop(1, 'rgba(0,0,0,0.55)')
  g.fillStyle = v
  g.fillRect(0, 0, S, S)
  return c
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })
}

/** Does this image carry real transparency (a cut-out)? */
export function hasCutout(img: CanvasImageSource & { width: number; height: number }) {
  const w = 64, h = 64
  const c = canvas(w, h), g = c.getContext('2d', { willReadFrequently: true })!
  g.drawImage(img, 0, 0, w, h)
  const d = g.getImageData(0, 0, w, h).data
  let clear = 0
  for (let i = 3; i < d.length; i += 4) if (d[i] < 200) clear++
  return clear > w * h * 0.04
}

/**
 * The front face: the image cover-cropped to a square. A cut-out goes over
 * `kind`'s backdrop, with a soft rim of the lead colour behind it so it
 * lifts off the background.
 */
export async function frontTexture(img: CanvasImageSource & { width: number; height: number }, kind: Backdrop, palette: string[], brightness = 1): Promise<THREE.Texture> {
  const c = canvas(), g = c.getContext('2d')!
  const cut = kind !== 'none' && hasCutout(img)
  if (cut) g.drawImage(backdrop(kind as Exclude<Backdrop, 'none'>, palette), 0, 0)
  const k = Math.max(S / img.width, S / img.height)
  const w = img.width * k, h = img.height * k
  if (cut) {
    g.save()
    g.shadowColor = palette[0] || '#ffffff'
    g.shadowBlur = 48
    g.globalAlpha = 0.9
    g.drawImage(img, (S - w) / 2, (S - h) / 2, w, h)
    g.restore()
  }
  // Brightness applies to the image only, never the backdrop behind a cut-out.
  if (brightness !== 1) g.filter = `brightness(${brightness})`
  g.drawImage(img, (S - w) / 2, (S - h) / 2, w, h)
  g.filter = 'none'
  return texture(c)
}

/** A clear panel: the glass shows nothing on that face. */
export function blankPanel() {
  return texture(canvas())
}

// ── The set cover: a live LED board ────────────────────────────────────────
// A 128 × 128 dot matrix. Curved diagonal light waves in the team palette
// (lead colour first, the rest and tints of them mixed in) run at half
// brightness behind the text; the text is pure white bulbs, ringed by an
// outline of dark LEDs so it reads over the waves.
//
// Each frame computes one colour per LED into a 128² canvas, then draws it
// twice onto the 1024² texture: smoothly scaled (a soft glow under the
// dots) and pixel-scaled through a round-dot mask (the bulbs). That keeps an
// animated board to a few milliseconds a frame.

export type LedStyle = 'static' | 'flow' | 'pulse' | 'sparkle' | 'ticker'
export interface LedBoard {
  texture: THREE.CanvasTexture
  /** Redraw for time t (seconds). Static boards ignore it. */
  tick(t: number): void
  animated: boolean
  dispose(): void
}

const N = 128, P = S / N

/** The cover board's light: the letters' strength over the panel's base glow. */
export const coverGain = (bright: number) => 1.2 * bright

/**
 * `bright` scales the letters (via the material's glow, coverGain); the waves
 * and floor are drawn down by the same factor so only the letters change.
 */
/**
 * `metal`: the jersey number's finish colour (gold, chrome, a tint). The
 * letters take it as a metal gradient so cover and number match; without
 * it they're the pale lead colour, like the number's own finish.
 */
export async function ledBoard(palette: string[], text: string, style: LedStyle, bright = 1, onMesh = false, metal?: string): Promise<LedBoard> {
  const bgK = 1 / coverGain(bright)
  await fonts()
  // Empty text is allowed: a plain board (or plain fabric).
  const word = text.trim().toUpperCase()
  const hex = (h: string) => { const v = parseInt(h.replace('#', ''), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map(x => x / 255) }
  const cols = (palette.length ? palette : ['#4891CE']).map(hex)
  const tint = (c: number[], k: number) => c.map(v => Math.min(1, v + (1 - v) * k))
  const shadeC = (c: number[], k: number) => c.map(v => v * (1 - k))
  const lead = cols[0], other = cols[1] || tint(lead, 0.45)
  const floor = lead.map(v => 0.025 + v * 0.06)
  // Wave bands: [offset, slope, curve, width, colour].
  const bands: [number, number, number, number, number[]][] = [
    [-0.55, 0.95, 0.22, 0.09, lead],
    [-0.38, 0.95, 0.22, 0.05, tint(lead, 0.35)],
    [0.25, 0.95, -0.18, 0.08, other],
    [0.42, 0.95, -0.18, 0.05, cols[2] || shadeC(other, 0.25)],
    [0.62, 0.95, -0.2, 0.1, lead],
    [-0.9, 0.95, 0.25, 0.06, cols[3] || tint(other, 0.4)],
  ]

  // Text and outline masks at LED resolution. The ticker draws the word on
  // a strip twice as wide and scrolls through it.
  const ticker = style === 'ticker'
  const MW = ticker ? N * 3 : N
  const mask = canvas(MW * 8, N * 8), mg = mask.getContext('2d')!
  // Set like the jersey numerals: Russo One, a heavy rounded-square block
  // close to the 3D digits, upright, tracked open.
  const font = (px: number) => `400 ${px}px "Russo One", "Barlow Condensed", sans-serif`
  const track = (g: CanvasRenderingContext2D, px: number) => { (g as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${Math.round(px * 0.04)}px` }
  mg.textBaseline = 'middle'
  mg.textAlign = 'center'
  const maxW = ticker ? Infinity : mask.width * 0.86
  let px = ticker ? Math.round(mask.height * 0.46) : 300 * (mask.width / S)
  mg.font = font(px); track(mg, px)
  while (px > 30 && mg.measureText(word).width > maxW) { px -= 4; mg.font = font(px); track(mg, px) }
  const slant = (g: CanvasRenderingContext2D) => g.setTransform(1, 0, 0, 1, 0, 0)
  const sample = (draw: (g: CanvasRenderingContext2D) => void) => {
    mg.setTransform(1, 0, 0, 1, 0, 0)
    mg.clearRect(0, 0, mask.width, mask.height)
    slant(mg)
    draw(mg)
    // Down to one value per LED.
    const small = canvas(MW, N), sg = small.getContext('2d')!
    sg.drawImage(mask, 0, 0, MW, N)
    const d = sg.getImageData(0, 0, MW, N).data
    const out = new Float32Array(MW * N)
    for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3] / 255
    return out
  }
  const tx = ticker ? mask.width * 0.5 : mask.width / 2
  mg.fillStyle = '#fff'
  const textM = sample(g => { g.fillStyle = '#fff'; g.fillText(word, tx, mask.height / 2) })
  const ringM = sample(g => { g.strokeStyle = '#fff'; g.lineJoin = 'round'; g.lineWidth = 8 * 2.4; g.strokeText(word, tx, mask.height / 2) })

  // The letters themselves, drawn like the jersey numerals rather than as
  // bulbs: a pale fill in the lead colour lit from above, a dark inset line,
  // and a thin bright rim, over a soft drop shadow. Full resolution, slanted
  // like the masks, so the LEDs under them can go dark and it lines up.
  const letters = canvas(mask.width, mask.height), lt = letters.getContext('2d')!
  {
    const css = (c: number[]) => `rgb(${c.map(v => Math.round(v * 255)).join(',')})`
    const u = px / 220
    const y0 = mask.height / 2
    lt.font = font(px)
    track(lt, px)
    lt.textBaseline = 'middle'
    lt.textAlign = 'center'
    lt.lineJoin = 'round'
    slant(lt)
    lt.save()
    lt.shadowColor = 'rgba(0,0,0,0.85)'
    lt.shadowBlur = 18 * u
    lt.shadowOffsetY = 6 * u
    const face = metal ? hex(metal) : null
    lt.strokeStyle = css(face ? tint(face, 0.6) : tint(lead, 0.82))
    lt.lineWidth = 15 * u
    lt.strokeText(word, tx, y0)
    lt.restore()
    const m = lt.measureText(word)
    const top = y0 - m.actualBoundingBoxAscent, bot = y0 + m.actualBoundingBoxDescent
    const fill = lt.createLinearGradient(0, top, 0, bot)
    if (face) {
      // Polished metal: a bright top, the finish colour, a darker foot.
      fill.addColorStop(0, css(tint(face, 0.55)))
      fill.addColorStop(0.45, css(face))
      fill.addColorStop(0.55, css(shadeC(face, 0.18)))
      fill.addColorStop(1, css(shadeC(face, 0.4)))
    } else {
      fill.addColorStop(0, css(tint(lead, 0.72)))
      fill.addColorStop(0.55, css(tint(lead, 0.58)))
      fill.addColorStop(1, css(tint(lead, 0.46)))
    }
    lt.fillStyle = fill
    lt.fillText(word, tx, y0)
    lt.strokeStyle = css(face ? shadeC(face, 0.7) : shadeC(lead, 0.15))
    lt.lineWidth = 6 * u
    lt.strokeText(word, tx, y0)
  }

  // Per-LED randoms for the sparkle.
  const seed = new Float32Array(N * N).map(() => Math.random())

  const leds = canvas(N, N), lg = leds.getContext('2d')!
  const img = lg.createImageData(N, N)
  const dotMask = canvas(), dm = dotMask.getContext('2d')!
  dm.fillStyle = '#fff'
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { dm.beginPath(); dm.arc(x * P + P / 2, y * P + P / 2, P * 0.36, 0, Math.PI * 2); dm.fill() }
  const dots = canvas(), dg = dots.getContext('2d')!
  const out = canvas(), g = out.getContext('2d')!
  const tex = texture(out)

  const draw = (t: number) => {
    const flow = style === 'flow' ? t * 0.08 : 0
    const pulse = style === 'pulse' ? 0.62 + 0.38 * Math.sin(t * 2.2) : 1
    const shift = ticker ? Math.floor((t * 22) % (MW - N + N)) : 0
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const u = x / N, v = y / N
        let r = 0.07, gg = 0.07, b = 0.08
        for (const [o, k, curve, w, bc] of bands) {
          const line = o + flow + k * u + curve * Math.sin(Math.PI * u + flow * 3)
          // Waves wrap so the flow never runs dry.
          let dv = v - line
          dv -= Math.round(dv / 1.6) * 1.6
          const tt = Math.exp(-((dv / w) ** 2))
          r += bc[0] * tt; gg += bc[1] * tt; b += bc[2] * tt
        }
        let mx = ticker ? x + shift : x
        if (ticker) mx = ((mx % MW) + MW) % MW
        const ti = textM[y * MW + mx], ri = ringM[y * MW + mx]
        let k = 0.2 * pulse
        if (style === 'sparkle') {
          const s = seed[y * N + x]
          k *= 0.55 + 0.45 * Math.max(0, Math.sin(t * (1.5 + s * 3) + s * 40)) ** 6 * 2.2
        }
        // Like the jersey-number panel: the letters are the only bright
        // thing. The waves run near dark (an unlit floor keeps the dot grid
        // visible), and the LEDs outlining the letters are off.
        r = Math.max(Math.min(1, r) * k, floor[0])
        gg = Math.max(Math.min(1, gg) * k, floor[1])
        b = Math.max(Math.min(1, b) * k, floor[2])
        const o = ri * (1 - ti)
        r *= 1 - 0.9 * o; gg *= 1 - 0.9 * o; b *= 1 - 0.9 * o
        r *= bgK; gg *= bgK; b *= bgK
        // Under the letters the LEDs are off; the lettering is drawn on top.
        r *= 1 - ti; gg *= 1 - ti; b *= 1 - ti
        const i = (y * N + x) * 4
        img.data[i] = r * 255; img.data[i + 1] = gg * 255; img.data[i + 2] = b * 255; img.data[i + 3] = 255
      }
    }
    lg.putImageData(img, 0, 0)
    // Bulbs: the LEDs pixel-scaled, cut to round dots.
    dg.globalCompositeOperation = 'source-over'
    dg.imageSmoothingEnabled = false
    dg.clearRect(0, 0, S, S)
    dg.drawImage(leds, 0, 0, S, S)
    dg.globalCompositeOperation = 'destination-in'
    dg.drawImage(dotMask, 0, 0)
    g.globalCompositeOperation = 'source-over'
    g.imageSmoothingEnabled = true
    if (onMesh) {
      // Over the jersey mesh this is the glow map only: black emits nothing,
      // so the mesh shows through, lit exactly like the jersey-number panel
      // beside it. Static adds no light of its own; the animated styles keep
      // a faint wash so their motion still reads.
      g.fillStyle = '#000'
      g.fillRect(0, 0, S, S)
      g.globalAlpha = style === 'static' ? 0 : 0.16
      g.drawImage(leds, 0, 0, S, S)
      g.globalAlpha = 1
    } else {
      // Board: dark ground, a soft glow (the LEDs smoothly scaled), the bulbs.
      g.fillStyle = '#06060a'
      g.fillRect(0, 0, S, S)
      g.globalAlpha = 0.3
      g.drawImage(leds, 0, 0, S, S)
      g.globalAlpha = 1
      g.globalCompositeOperation = 'lighter'
      g.drawImage(dots, 0, 0)
      g.globalCompositeOperation = 'source-over'
    }
    // The board glows (coverGain); the lettering is drawn down to match the
    // jersey numerals at the default Text Glow, which then scales it.
    // On the jersey fabric the letters are glow only (no lit base under
    // them), so they're drawn up to the same apparent brightness.
    g.filter = onMesh ? 'brightness(0.95) saturate(1.2)' : 'brightness(0.7) saturate(1.25)'
    if (ticker) {
      // Scroll with the LEDs, wrapping around the strip.
      const ox = -shift * P
      g.drawImage(letters, ox, 0)
      g.drawImage(letters, ox + MW * P, 0)
    } else g.drawImage(letters, 0, 0)
    g.filter = 'none'
    tex.needsUpdate = true
  }
  draw(0)
  let last = -1
  return {
    texture: tex,
    animated: style !== 'static',
    tick(t) {
      if (style === 'static') return
      // ~30 fps is plenty for an LED board.
      if (t - last < 1 / 30) return
      last = t
      draw(t)
    },
    dispose() { tex.dispose() },
  }
}

// ── Foil ramps ──────────────────────────────────────────────────────────────
// The holo foil looks a colour up along a ramp by view angle. Top Shot ships
// its ramps inside each model; these are ours, drawn as 256 × 1 strips.
export type FoilKind = 'off' | 'rainbow' | 'gold' | 'chrome' | 'galactic' | 'team'
export function foilRamp(kind: FoilKind, palette: string[]): THREE.Texture | null {
  if (kind === 'off') return null
  const stops: Record<Exclude<FoilKind, 'off' | 'team'>, string[]> = {
    rainbow: ['#ff4d6d', '#ffb347', '#fff275', '#5cf2a0', '#4cc9f0', '#8d6bff', '#ff4d6d'],
    gold: ['#3a2606', '#c8902e', '#fff1b8', '#d9a441', '#5a3c0c', '#f4d27a', '#3a2606'],
    chrome: ['#2b2f36', '#dfe6ee', '#7d8794', '#ffffff', '#4b525c', '#c9d2dc', '#2b2f36'],
    galactic: ['#120b3a', '#5b2bd6', '#3fd0ff', '#ff4fd8', '#1c1060', '#9b7bff', '#120b3a'],
  }
  const list = kind === 'team' ? [...palette, palette[0]].filter(Boolean) : stops[kind]
  const c = canvas(256, 1), g = c.getContext('2d')!
  const gr = g.createLinearGradient(0, 0, 256, 0)
  list.forEach((col, i) => gr.addColorStop(i / Math.max(1, list.length - 1), col))
  g.fillStyle = gr
  g.fillRect(0, 0, 256, 1)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = THREE.RepeatWrapping
  return t
}
