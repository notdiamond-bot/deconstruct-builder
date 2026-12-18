import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { Muxer, ArrayBufferTarget } from 'mp4-muxer'
import { runTickers, setClock, clockNow } from '../lib/clock'
import type { MomentScene } from '../lib/types'
import type { InteractiveScene, ViewDef } from '../lib/sindri'

// The shared 3D stage: renderer, studio light, bloom, orbit, the animation
// clock and the view chips. Whatever `load` returns is what it shows: a
// Top Shot model (InteractiveScene, `kind: 'sindri'`) or the recipe rebuild.
// Re-runs `load` when `loadKey` changes; one WebGL context per mounted viewer.

export type Loaded = { scene: MomentScene; kind: 'sindri' | 'recipe' }
export interface ViewerHandle {
  /** The current frame as a PNG data URL. */
  snapshot(): string | null
  /** Record one seamless pass of a looping view (idle, turntable), front-on, as a video. */
  record(id: string, px?: number, once?: boolean): Promise<Blob | null>
  /** A view from front-on, played out and squared, as a PNG data URL. `transparent`: no background. */
  still(id: string, px?: number, transparent?: boolean): Promise<string | null>
  /** Bring a view up (as if its chip were clicked), unless it's already showing. */
  show(id: string): void
}

export const Viewer3D = forwardRef<ViewerHandle, {
  load: (renderer: THREE.WebGLRenderer) => Promise<Loaded>
  loadKey: string
  onScene?: (scene: MomentScene | null) => void
  note?: string
  /** View ids not to offer (the Builder drops the video views). */
  hideViews?: string[]
  /** While set, the stage is dimmed under this message (an export is rendering). */
  saving?: string
  /** Stage background colour. */
  background?: string
  /** Bloom multiplier (1 = the tuned default). */
  glow?: number
}>(function Viewer3D({ load, loadKey, onScene, note, hideViews, saving, background = '#05060a', glow = 1 }, ref) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [playing, setPlaying] = useState(true)
  const [kind, setKind] = useState<'sindri' | 'recipe' | null>(null)
  const playingRef = useRef(true)
  const restart = useRef<() => void>(() => {})
  const [views, setViews] = useState<ViewDef[]>([])
  const [view, setView] = useState('idle')
  const go = useRef<(id: string, hard?: boolean) => void>(() => {})
  const home = useRef<() => void>(() => {})
  const snap = useRef<() => string | null>(() => null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const bloomRef = useRef<UnrealBloomPass | null>(null)
  const bloomBase = useRef(0.35)
  const bgRef = useRef(background)
  bgRef.current = background
  const glowRef = useRef(glow)
  glowRef.current = glow
  useEffect(() => { if (sceneRef.current) sceneRef.current.background = new THREE.Color(background) }, [background, state])
  useEffect(() => { if (bloomRef.current) bloomRef.current.strength = bloomBase.current * glow }, [glow, state])
  const recordRef = useRef<ViewerHandle['record']>(async () => null)
  const stillRef = useRef<ViewerHandle['still']>(async () => null)
  const loadRef = useRef(load)
  loadRef.current = load
  const onSceneRef = useRef(onScene)
  onSceneRef.current = onScene

  useImperativeHandle(ref, () => ({
    snapshot: () => snap.current(),
    record: (id, px, once) => recordRef.current(id, px, once),
    still: (id, px, transparent) => stillRef.current(id, px, transparent),
    show: id => showRef.current(id),
  }), [])
  useEffect(() => { playingRef.current = playing }, [playing])
  const viewRef = useRef(view)
  viewRef.current = view
  const showRef = useRef((_id: string) => {})
  showRef.current = id => {
    if (viewRef.current === id || !views.some(v => v.id === id)) return
    home.current()
    go.current(id, true)
    setPlaying(true)
  }

  useEffect(() => {
    const el = host.current
    if (!el) return
    let disposed = false
    let moment: MomentScene | null = null
    setState('loading')
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.05
    // Exports draw a square buffer: keep it in proportion on the stage.
    renderer.domElement.style.objectFit = 'contain'
    el.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(bgRef.current)
    sceneRef.current = scene
    const pmrem = new THREE.PMREMGenerator(renderer)
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = env
    const key = new THREE.DirectionalLight(0xffffff, 1.6)
    key.position.set(2, 3, 4)
    scene.add(key, new THREE.AmbientLight(0xffffff, 0.15))

    const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 200)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.enablePan = false

    const composer = new EffectComposer(renderer)
    composer.addPass(new RenderPass(scene, camera))
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.35, 0.35, 0.9)
    composer.addPass(bloom)
    bloomRef.current = bloom
    composer.addPass(new OutputPass())

    const size = () => {
      const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight)
      renderer.setSize(w, h)
      composer.setSize(w, h)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(size)
    ro.observe(el)
    size()
    // Read the canvas right after a render, before the buffer is cleared.
    snap.current = () => { composer.render(); return renderer.domElement.toDataURL('image/png') }

    // ── Exports: render square at a fixed size, from the home framing ──────
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
    const atSize = async <T,>(px: number, fn: (im: InteractiveScene) => Promise<T>): Promise<T | null> => {
      if (!moment || !('setView' in moment)) return null
      const im = moment as InteractiveScene
      ro.disconnect()
      controls.enabled = false
      renderer.setPixelRatio(1)
      composer.setPixelRatio(1)
      renderer.setSize(px, px, false)
      composer.setSize(px, px)
      camera.aspect = 1
      camera.updateProjectionMatrix()
      try { return await fn(im) } finally {
        renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
        composer.setPixelRatio(Math.min(devicePixelRatio, 2))
        controls.enabled = true
        size()
        ro.observe(el)
      }
    }
    const reset = (im: InteractiveScene, id: string) => {
      home.current()
      // A square frame fits the cube closer than the wide stage does.
      camera.position.sub(controls.target).multiplyScalar(0.86).add(controls.target)
      controls.update()
      im.setView(id, true)
      playingRef.current = true
      setPlaying(true)
    }
    recordRef.current = (id, px = 1080, once = false) => atSize(px, im => new Promise<Blob | null>(resolve => {
      // A loop records one pass; a one-shot (Cinematic) plays through and settles.
      const secs = once ? im.settleSeconds(id) + 0.6 : im.loopSeconds(id)
      if (!secs) { resolve(null); return }
      // Render frame by frame at a fixed 30 fps and encode each one, so a slow
      // machine takes longer but never drops or stretches frames. MediaRecorder
      // (real time, can stutter) is the fallback where WebCodecs is missing.
      encodeMp4(px).then(async enc => {
        if (!enc) return recordWebm()
        const n = Math.round(secs * 30)
        const t0 = clockNow()
        reset(im, id)
        offline = true
        try {
          for (let i = 0; i < n; i++) {
            setClock(t0 + i / 30)
            im.update(i ? 1 / 30 : 0)
            panToShift()
            controls.update()
            runTickers()
            composer.render()
            enc.add(renderer.domElement, i * 1e6 / 30)
            // Let the encoder catch up and the page breathe.
            await enc.drain()
          }
        } finally {
          setClock(null)
          offline = false
          last = performance.now()
        }
        resolve(await enc.finish())
      })
      function recordWebm() {
      const type = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t))
      const rec = new MediaRecorder(renderer.domElement.captureStream(30), { mimeType: type, videoBitsPerSecond: 14e6 })
      const chunks: Blob[] = []
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      rec.onstop = () => resolve(new Blob(chunks, { type: rec.mimeType }))
      // Start recording on the same tick as the reset: frame one is the
      // loop's frame zero, and the last frame meets it again.
      reset(im, id)
      rec.start()
      setTimeout(() => rec.stop(), secs * 1000)
      }
    })).then(b => b ?? null)
    const PAD = 0.07
    const fitFrame = () => {
      // Judged against the background colour, as the eye sees it: faint
      // glow haze doesn't count as the subject.
      const M = 256, c = document.createElement('canvas')
      c.width = c.height = M
      const g = c.getContext('2d', { willReadFrequently: true })!
      const right = new THREE.Vector3(), up = new THREE.Vector3()
      try {
        for (let k = 0; k < 8; k++) {
          composer.render()
          g.clearRect(0, 0, M, M)
          g.drawImage(renderer.domElement, 0, 0, M, M)
          const d = g.getImageData(0, 0, M, M).data
          const r0 = d[0], g0 = d[1], b0 = d[2]
          let x0 = M, x1 = -1, y0 = M, y1 = -1
          for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
            const i = (y * M + x) * 4
            if (Math.abs(d[i] - r0) + Math.abs(d[i + 1] - g0) + Math.abs(d[i + 2] - b0) < 40) continue
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
          }
          if (x1 < 0) return
          const cx = (x0 + x1 + 1) / M - 1, cy = 1 - (y0 + y1 + 1) / M
          const ext = Math.max(x1 - x0 + 1, y1 - y0 + 1) / M
          // Content touching an edge may run past it: zoom out before judging.
          const clipped = x0 === 0 || y0 === 0 || x1 === M - 1 || y1 === M - 1
          const kz = clipped ? 1.25 : ext / (1 - 2 * PAD)
          if (!clipped && Math.abs(cx) < 0.004 && Math.abs(cy) < 0.004 && Math.abs(kz - 1) < 0.006) break
          const dist = camera.position.distanceTo(controls.target)
          const half = dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
          camera.updateMatrixWorld()
          right.setFromMatrixColumn(camera.matrixWorld, 0).normalize()
          up.setFromMatrixColumn(camera.matrixWorld, 1).normalize()
          const shift = right.multiplyScalar(cx * half * camera.aspect).addScaledVector(up, cy * half)
          camera.position.add(shift)
          controls.target.add(shift)
          camera.position.sub(controls.target).multiplyScalar(kz).add(controls.target)
          camera.updateMatrixWorld()
        }
      } finally { /* nothing to restore */ }
    }
    stillRef.current = (id, px = 1440, transparent = false) => atSize(px, async im => {
      reset(im, id)
      await sleep(id === 'idle' ? 120 : im.settleSeconds(id) * 1000 + 250)
      // Hold the pose and frame what's actually drawn: centred, with the
      // same margin on every side of its longer dimension.
      offline = true
      try { fitFrame() } finally { offline = false; last = performance.now() }
      const bg = scene.background
      if (transparent) { scene.background = null; renderer.setClearColor(0x000000, 0) }
      composer.render()
      const url = renderer.domElement.toDataURL('image/png')
      scene.background = bg
      return url
    }).then(u => u ?? null)

    // Pan the camera sideways as the playing clip asks, so a view that sits
    // off to one side (Turntable, Cinematic) is centred.
    let panned = 0
    const right = new THREE.Vector3()
    const panToShift = () => {
      const s = moment && 'shift' in moment ? (moment as InteractiveScene).shift() : 0
      const d = s - panned
      if (Math.abs(d) < 1e-6) return
      right.setFromMatrixColumn(camera.matrixWorld, 0).normalize()
      camera.position.addScaledVector(right, d)
      controls.target.addScaledVector(right, d)
      panned = s
    }

    let t = 0
    let offline = false
    let last = performance.now()
    let raf = 0
    const frame = (now: number) => {
      // Real elapsed time, so the animation keeps pace on slow frames; long
      // gaps (a hidden tab) don't jump it forward.
      if (offline) { raf = requestAnimationFrame(frame); return }
      const dt = Math.min(0.25, (now - last) / 1000)
      last = now
      if (moment && playingRef.current) {
        t += dt
        if ('update' in moment) (moment as InteractiveScene).update(dt)
        else moment.pose(t)
      } else if (moment && 'update' in moment) {
        // Paused: hold the pose but keep pushing edits (panels, art) through.
        (moment as InteractiveScene).update(0)
      }
      panToShift()
      controls.update()
      runTickers()
      composer.render()
      raf = requestAnimationFrame(frame)
    }

    loadRef.current(renderer).then(({ scene: m, kind: k }) => {
      if (disposed) { m.dispose(); return }
      moment = m
      setKind(k)
      scene.add(m.root)
      if (import.meta.env.DEV) Object.assign(window, { __m3d: { m, scene, camera, renderer, bloom } })
      if (k === 'sindri') {
        // Top Shot's scenes are lit for a dark HDRP studio; the stock room
        // environment is far brighter and turns the metal floor white.
        renderer.toneMappingExposure = 0.85
        scene.environmentIntensity = 0.3
        bloom.threshold = 0.95
        // A soft knee: glows fade in and out of the bloom as they brighten
        // and dim (the glow pulse) instead of popping at the threshold.
        ;(bloom.highPassUniforms as { smoothWidth: { value: number } }).smoothWidth.value = 0.6
        bloomBase.current = 0.45
        bloom.strength = 0.45 * glowRef.current
      }
      // Frame the camera on the moment in its settled idle pose.
      m.pose(Math.min(m.duration * 0.25, 7))
      const box = m.focus()
      const c = box.getCenter(new THREE.Vector3())
      const r = Math.max(0.5, box.getSize(new THREE.Vector3()).length() / 2)
      const dist = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.9
      // The animation turns the cube to present each face to a fixed camera
      // (orbit is the viewer's to change). The recipe rebuild mirrors Unity's
      // left-handed space itself, so its camera sits at -z; Top Shot's .glb is
      // already converted to glTF's right-handed space, so theirs is at +z.
      const side = k === 'sindri' ? 1 : -1
      camera.position.copy(c).addScaledVector(new THREE.Vector3(0, 0.1, side).normalize(), dist)
      camera.near = dist / 100
      camera.far = dist * 50
      camera.updateProjectionMatrix()
      controls.target.copy(c)
      controls.minDistance = dist * 0.35
      controls.maxDistance = dist * 3
      // The framing to return to on a hard reset (undoes any orbit / zoom).
      const homePos = camera.position.clone(), homeTarget = c.clone()
      home.current = () => { camera.position.copy(homePos); controls.target.copy(homeTarget); panned = 0; controls.update() }
      t = 0
      if ('setView' in m) {
        // Top Shot's model: views are clips. Start the way their viewer does.
        const im = m as InteractiveScene
        setViews(im.views.filter(v => !hideViews?.includes(v.id)))
        im.onView(setView)
        im.attachCamera(camera)
        go.current = (id, hard) => im.setView(id, hard)
        restart.current = () => im.setView('intro')
        im.setView('intro')
      } else {
        setViews([])
        restart.current = () => { t = 0; if (m.video) m.video.currentTime = 0 }
        m.pose(0)
      }
      setState('ready')
      onSceneRef.current?.(m)
    }).catch(() => { if (!disposed) setState('error') })

    raf = requestAnimationFrame(frame)
    return () => {
      disposed = true
      onSceneRef.current?.(null)
      cancelAnimationFrame(raf)
      ro.disconnect()
      controls.dispose()
      moment?.dispose()
      env.dispose()
      pmrem.dispose()
      composer.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [loadKey])

  // Arrow keys push the cube the way Top Shot's swipes do.
  const onKey = (e: React.KeyboardEvent) => {
    const id = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom', ' ': 'front' }[e.key]
    if (id && views.some(v => v.id === id)) { e.preventDefault(); go.current(id) }
  }

  return (
    <div className="m3d" tabIndex={0} onKeyDown={onKey}>
      <div className="m3d-stage" ref={host} />
      {state === 'ready' && views.length > 0 && (
        <div className="m3d-views" role="toolbar" aria-label="3D views">
          {(['view', 'face', 'motion'] as const).map(g => (
            <div key={g} className="m3d-group">
              {views.filter(v => v.group === g).map(v => (
                <button key={v.id} type="button" aria-pressed={view === v.id} onClick={() => {
                  // Every view starts front-on: camera home, cube at rest.
                  home.current()
                  go.current(v.id, true)
                  setPlaying(true)
                }}>{v.label}</button>
              ))}
            </div>
          ))}
        </div>
      )}
      {saving && <div className="m3d-saving" role="status"><span>{saving}</span></div>}
      {state !== 'ready' && <div className="m3d-note">{state === 'loading' ? 'Building the 3D moment…' : 'Couldn’t build the 3D moment.'}</div>}
      {state === 'ready' && (
        <div className="m3d-bar">
          <button type="button" onClick={() => setPlaying(p => !p)}>{playing ? 'Pause' : 'Play'}</button>
          <button type="button" onClick={() => { restart.current(); setPlaying(true) }}>Replay</button>
          <span>{note || (kind === 'sindri' ? 'Top Shot model · arrow keys push the cube' : 'Rebuilt from recipe')} · drag to orbit · scroll to zoom</span>
        </div>
      )}
    </div>
  )
})

/** An H.264 MP4 encoder built on WebCodecs, or null where the browser can't. */
async function encodeMp4(px: number) {
  if (typeof VideoEncoder === 'undefined') return null
  const base = { width: px, height: px, bitrate: 14e6, framerate: 30 }
  let config: VideoEncoderConfig | undefined
  for (const codec of ['avc1.640033', 'avc1.4d0033', 'avc1.42e033', 'avc1.640028', 'avc1.42001f']) {
    const c = { ...base, codec, avc: { format: 'avc' as const } }
    try { if ((await VideoEncoder.isConfigSupported(c)).supported) { config = c; break } } catch { /* try the next */ }
  }
  if (!config) return null
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: px, height: px, frameRate: 30 }, fastStart: 'in-memory', firstTimestampBehavior: 'offset' })
  let failed = false
  const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: () => { failed = true } })
  encoder.configure(config)
  let n = 0
  return {
    add(canvas: HTMLCanvasElement, us: number) {
      if (failed) return
      const f = new VideoFrame(canvas, { timestamp: Math.round(us), duration: Math.round(1e6 / 30) })
      encoder.encode(f, { keyFrame: n++ % 60 === 0 })
      f.close()
    },
    /** Waits while too many frames are queued, and at least one macrotask. */
    async drain() {
      do await new Promise(r => setTimeout(r, 0))
      while (!failed && encoder.encodeQueueSize > 2)
    },
    async finish(): Promise<Blob | null> {
      try { await encoder.flush() } catch { failed = true }
      encoder.close()
      if (failed || !n) return null
      muxer.finalize()
      return new Blob([muxer.target.buffer], { type: 'video/mp4' })
    },
  }
}
