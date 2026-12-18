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
    g.translate(S * 0.56, S * 0.74)
    g.rotate(-0.1)
    if (sig.image) {
      const sw = S * 0.66, sh = sw * (sig.image.height / sig.image.width)
      g.drawImage(sig.image, -sw / 2, -sh / 2, sw, sh)
    } else if (sigText) {
      const [, , family, scale] = SIG_FONTS.find(f => f[0] === sig.font) || SIG_FONTS[0]
      try { await document.fonts.load(`120px "${family}"`) } catch { /* fallback */ }
      ;(g as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '0px'
      g.fillStyle = '#ffffff'
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      fitText(g, sigText, px => `${px}px "${family}", "Brush Script MT", cursive`, S * 0.74, Math.round(210 * scale))
      g.fillText(sigText, 0, 0)
    }
    g.restore()
    g.globalCompositeOperation = 'source-in'
    g.fillStyle = ink
    g.fillRect(0, 0, S, S)
    }
    outer.save()
    outer.shadowColor = ink + 'bf'
    outer.shadowBlur = 14
    outer.drawImage(layer, 0, 0)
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

export type Backdrop = 'none' | 'galactic' | 'spotlight' | 'wash'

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
