import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { onTick } from '../lib/clock'
import type * as THREE from 'three'
import { buildSindriScene, fetchSindriAt, type Finish, type InteractiveScene, type Zones } from '../lib/sindri'
import { blankPanel, coverGain, foilRamp, frontTexture, hasCutout, ledBoard, loadImage, playerPanel, SIG_FONTS, type Backdrop, type FoilKind, type LedBoard, type LedStyle, type SigFont } from '../lib/panels'
import type { MomentScene } from '../lib/types'
import { readLogoFile, type CustomLogoFile } from '../lib/customLogo'
import { ImportError, resolveLink, type ImportedMoment } from '../lib/topshotImport'
import { Viewer3D, type Loaded, type ViewerHandle } from './Viewer3D'

// Build your own 3D moment. A real Top Shot model is the chassis: tier and
// parallel pick which one (its frame, cage, glows and finish). Your settings
// are swapped onto it live through scene.custom (Customizer in sindri.ts).
// Parts come from public/data/builder.json (scripts/build_builder.py) and
// stream from Top Shot's CDN; your image stays in the browser.
//
// Rule one: nothing from the donor moment shows unless a setting says so.

interface Donor {
  tier: string; subedition: number; parallel: string; frames: string[]
  /** Distinct builds of one tier × parallel (Ultimate: Signature, Holo Foil, Skyline). */
  design?: string
  sindri: string; glb: string; twoDigit: boolean
}
interface Team { name: string; abbr: string; league: string; glb: string; primary: string | null; secondary: string | null; logoImage: string | null; colours?: string[] }
interface BuilderData { donors: Donor[]; teams: Team[]; digits: Record<string, string> }

const TIERS = ['Common', 'Fandom', 'Rare', 'Legendary', 'Ultimate']
// Every setting but the image rides in the URL, so a build is a link.
const DEFAULTS = {
  tier: 'Rare', sub: '20', design: '', team: 'Minnesota Timberwolves', colour: '0', center: 'logo', side: '0', name: 'Enter Name', number: '23',
  lead: '',
  backdrop: 'none', bright: '1', sig: '', sigfont: 'dafoe', sigcol: 'ffffff', sigx: '0.56', sigy: '0.74', sigsize: '1',
  cover: 'DECONSTRUCT', led: 'static', coverlit: '1',
  edges: '', numcol: '', court: '', logocol: '', parcol: '',
  glow: '1', pulse: '0',
  foil: 'off', foilamt: '0.6', foilspeed: '1',
  logow: '1', logod: '1', logofin: 'original', numfin: 'original', logotint: 'ffc35a', numtint: 'ffc35a',
  bg: '05060a',
  // An imported Top Shot moment (its link), rebuilt as the chassis.
  moment: '',
}
type Key = keyof typeof DEFAULTS
type Cfg = Record<Key, string> & { front: string }
const KEYS = Object.keys(DEFAULTS) as Key[]
// Shown on the front until you add your own, so no donor player appears.
const FRONT = '/builder/front.jpg'
// The glass prints a panel per face. The name goes on the front (Player) and
// on Idle (remapped in sindri.ts); the rest are cleared so nothing sits over
// the number and nothing from the donor (score, category, legal) shows.
const CLEAR_FACES = ['Jersey', 'None', 'Score', 'Category', 'Legal']

const LED_STYLES: [LedStyle, string][] = [['static', 'Static'], ['flow', 'Flow'], ['pulse', 'Pulse'], ['sparkle', 'Sparkle'], ['ticker', 'Ticker']]
const FOILS: [FoilKind, string][] = [['off', 'Off'], ['rainbow', 'Rainbow'], ['gold', 'Gold'], ['chrome', 'Chrome'], ['galactic', 'Galactic'], ['team', 'Team']]
const FINISHES: [Finish, string][] = [['original', 'Original'], ['gold', 'Gold'], ['chrome', 'Chrome'], ['team', 'Team'], ['custom', 'Custom']]
const BACKDROPS: [Backdrop, string][] = [['none', 'None'], ['galactic', 'Galactic'], ['omega', 'Omega'], ['voltage', 'Voltage'], ['cosmic', 'Cosmic'], ['confetti', 'Confetti'], ['crystal', 'Crystal'], ['arena', 'Arena Lights'], ['hardwood', 'Hardwood'], ['comic', 'Comic Burst'], ['sunburst', 'Sunburst'], ['fire', 'On Fire'], ['mesh', 'Jersey Mesh'], ['ball', 'Ball Seams'], ['spotlight', 'Spotlight'], ['wash', 'Team Wash']]
const STILLS = [['idle', 'Front'], ['player', 'Player'], ['score', 'Cover'], ['jersey', 'Logo'], ['nft', 'Number']] as const
const BACKGROUNDS = ['05060a', '000000', '10141f', '1b1030', '0d2018', 'f2f2f0']

function fromQuery(q: string): Cfg {
  const p = new URLSearchParams(q)
  const c = { ...DEFAULTS, front: '' } as Cfg
  for (const k of KEYS) { const v = p.get(k); if (v !== null) c[k] = v }
  return c
}
const hex = (v: string) => (v ? `#${v.replace('#', '')}` : null)

// An imported moment shows as minted. Each part stays original until a
// setting that drives it is edited; then the Builder takes that part over.
type Part = 'front' | 'name' | 'cover' | 'number' | 'team'
const PARTS: Part[] = ['front', 'name', 'cover', 'number', 'team']
const PART_OF: Partial<Record<Key | 'front', Part>> = {
  front: 'front', backdrop: 'front', bright: 'front',
  name: 'name', sig: 'name', sigfont: 'name', sigcol: 'name', sigx: 'name', sigy: 'name', sigsize: 'name',
  cover: 'cover', led: 'cover', coverlit: 'cover', side: 'cover',
  number: 'number',
  team: 'team', colour: 'team', lead: 'team', edges: 'team', numcol: 'team', court: 'team', logocol: 'team', center: 'team',
}

let dataP: Promise<BuilderData> | null = null

export default function Builder() {
  const [data, setData] = useState<BuilderData | null>(null)
  const [cfg, setCfg] = useState<Cfg>(() => fromQuery(location.search))
  const [scene, setScene] = useState<InteractiveScene | null>(null)
  const [busy, setBusy] = useState('')
  const [transparent, setTransparent] = useState(false)
  const [copied, setCopied] = useState(false)
  const viewer = useRef<ViewerHandle>(null)
  const [imported, setImported] = useState<ImportedMoment | null>(null)
  const [importText, setImportText] = useState('')
  const [importStatus, setImportStatus] = useState('')
  const keepRef = useRef<Set<Part>>(new Set())
  const [kept, setKept] = useState<Part[]>([])
  const kept_ = (p: Part) => keepRef.current.has(p)
  const set = (k: Key | 'front', v: string) => setCfg(c => ({ ...c, [k]: v }))
  // Editing a face brings it into view: front image, name and signature on
  // the Player face, the cover on Score, the number on Serial, the logo on Jersey.
  const show = (id: string) => viewer.current?.show(id)
  const setOn = (id: string) => (k: Key | 'front', v: string) => { set(k, v); show(id) }
  const onPlayer = setOn('player'), onCover = setOn('score'), onNumber = setOn('nft'), onLogo = setOn('jersey')

  useEffect(() => {
    dataP ??= fetch('/data/builder.json', { cache: 'no-cache' }).then(r => r.json())
    dataP.then(setData).catch(() => setData({ donors: [], teams: [], digits: {} }))
  }, [])

  useEffect(() => {
    const p = new URLSearchParams()
    for (const k of KEYS) if (cfg[k] !== DEFAULTS[k]) p.set(k, cfg[k])
    const next = `${location.pathname}${p.toString() ? `?${p}` : ''}`
    if (location.pathname + location.search !== next) history.replaceState(null, '', next)
  }, [cfg])

  // Editing a setting releases the imported part it drives (runs before the
  // effects below, so they see it released in the same pass).
  const prevCfg = useRef(cfg)
  const skipRelease = useRef(false)
  useEffect(() => {
    const prev = prevCfg.current
    prevCfg.current = cfg
    if (skipRelease.current) { skipRelease.current = false; return }
    if (!keepRef.current.size) return
    let changed = false
    for (const k of Object.keys(PART_OF) as (Key | 'front')[]) {
      const part = PART_OF[k]!
      if (cfg[k] !== prev[k] && keepRef.current.delete(part)) changed = true
    }
    if (changed) setKept([...keepRef.current])
  }, [cfg])
  const releaseName = () => { if (keepRef.current.delete('name')) setKept([...keepRef.current]) }

  // Import: resolve the link (also on load, from the share link), then show
  // that moment's own recipe as minted.
  const applyImport = useCallback((m: ImportedMoment, link: string) => {
    keepRef.current = new Set(PARTS)
    setKept([...PARTS])
    skipRelease.current = true
    setImported(m)
    setCfg(c => ({ ...c, moment: link, tier: m.tier, name: m.player, team: m.team }))
  }, [])
  const runImport = async (link: string) => {
    setImportStatus('Looking up this moment…')
    try {
      const m = await resolveLink(link, setImportStatus)
      applyImport(m, link.trim())
      setImportStatus('')
      setImportText('')
    } catch (e) {
      setImportStatus(e instanceof ImportError ? e.message : 'Could not reach Top Shot. Check the link and try again.')
    }
  }
  const leaveImport = () => {
    keepRef.current = new Set()
    setKept([])
    setImported(null)
    setCfg(c => ({ ...c, moment: '' }))
  }
  useEffect(() => {
    if (cfg.moment && !imported) runImport(cfg.moment)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const parallels = useMemo(() => (data?.donors || []).filter(d => d.tier === cfg.tier), [data, cfg.tier])
  const sameSub = (sub: string) => parallels.filter(d => String(d.subedition) === sub)
  const builds = sameSub(cfg.sub).length ? sameSub(cfg.sub) : sameSub('0').length ? sameSub('0') : parallels.slice(0, 1)
  const chosen = builds.find(d => d.design === cfg.design) || builds[0]
  const importDonor = useMemo(() => imported && chosen ? { ...chosen, sindri: imported.sindri, subedition: Number(imported.sub || 0), parallel: imported.parallel, tier: imported.tier, design: '' } : null, [imported, chosen])
  const donor = importDonor || chosen
  // One entry per parallel in the list; designs are picked separately.
  const parallelList = parallels.filter((d, i) => parallels.findIndex(e => e.subedition === d.subedition) === i)
  const team = data?.teams.find(t => t.name === cfg.team) || data?.teams[0]
  // The team's colours with the one you picked first: it leads the LEDs,
  // glows and cover; the rest mix in.
  const colours = team?.colours?.length ? team.colours : [team?.primary, team?.secondary].filter(Boolean) as string[]
  const leadIdx = Math.min(Number(cfg.colour) || 0, Math.max(0, colours.length - 1))
  // A picked lead colour goes first; the team's colours mix in behind it.
  const customLead = hex(cfg.lead)
  const palette = useMemo(() => (customLead
    ? [customLead, ...colours]
    : [colours[leadIdx], ...colours.filter((_, i) => i !== leadIdx)]).filter(Boolean), [colours, leadIdx, customLead])
  const paletteKey = palette.join(',')
  const lead = palette[0] || '#ffffff'
  const zones: Zones = useMemo(() => ({ edges: hex(cfg.edges), number: hex(cfg.numcol), court: hex(cfg.court), logo: hex(cfg.logocol) }), [cfg.edges, cfg.numcol, cfg.court, cfg.logocol])
  const zonesKey = JSON.stringify(zones)
  const glow = Number(cfg.glow) || 0
  const foil = { kind: cfg.foil as FoilKind, amount: Number(cfg.foilamt), speed: Number(cfg.foilspeed) }

  // ── Dress a chassis before it's shown ────────────────────────────────────
  // The viewer adds the scene to the stage only once `load` resolves, so
  // everything is applied here first and the donor's player, art and logo
  // never flash up. The effects below then keep it in step with edits.
  // A drawn signature stays on the device, like the image.
  const [sigImage, setSigImage] = useState<HTMLCanvasElement | null>(null)
  // An uploaded logo stays on the device too (not in the link).
  const [logo, setLogo] = useState<{ file: CustomLogoFile; name: string; url: string } | null>(null)
  const [logoError, setLogoError] = useState('')
  const [sigVersion, setSigVersion] = useState(0)
  const latest = useRef({ cfg, team, palette, data, zones, glow, foil, lead, sigImage })
  latest.current = { cfg, team, palette, data, zones, glow, foil, lead, sigImage }
  const preTex = useRef<{ dispose(): void }[]>([])
  const load = useCallback(async (renderer: THREE.WebGLRenderer): Promise<Loaded> => {
    const doc = donor && await fetchSindriAt(donor.sindri)
    if (!doc) throw new Error('no donor')
    const m = await buildSindriScene(doc, renderer)
    const L = latest.current, c = L.cfg
    for (const t of preTex.current) t.dispose()
    const s = m.custom
    const keep = (p: Part) => keepRef.current.has(p)
    s.clearVideo()
    // Idle shows the name glass: the Builder's, or an import's original
    // (its real name and autograph), which Top Shot's own idle leaves blank.
    s.setIdleGlassFace('Player')
    const [name, blank, front, board] = await Promise.all([
      playerPanel(c.name, { text: c.sig, font: c.sigfont as SigFont, image: L.sigImage, color: `#${c.sigcol}`, x: Number(c.sigx), y: Number(c.sigy), size: Number(c.sigsize) || 1 }), Promise.resolve(blankPanel()), loadImage(c.front || FRONT).then(im => frontTexture(im, c.backdrop as Backdrop, L.palette, Number(c.bright) || 1)), ledBoard(L.palette, c.side === '1' ? '' : c.cover, c.led as LedStyle, Number(c.coverlit) || 1, s.coverOnMesh, finishMetal(c.numfin, c.numtint, L.lead)),
    ])
    const ramp = foilRamp(L.foil.kind, L.palette)
    preTex.current = [name, blank, front, board, ...(ramp ? [ramp] : [])]
    if (!keep('name')) {
      s.setGlassFace('Player', name)
      for (const f of CLEAR_FACES) s.setGlassFace(f, blank)
      s.setFacePanel(blank)
    }
    if (!keep('front')) s.setFront(front)
    if (!keep('cover')) s.setCover(board.texture, coverGain(Number(c.coverlit) || 1))
    s.setFoil({ ramp, amount: L.foil.kind === 'off' ? 0 : L.foil.amount, speed: L.foil.speed })
    s.setGlow(L.glow, c.pulse === '1')
    s.setParallelColor(c.parcol === 'team' ? L.palette : hex(c.parcol) ? [hex(c.parcol)!] : null)
    s.setFinish('logo', c.logofin as Finish, finishTint(c.logofin, c.logotint, L.lead))
    s.setFinish('number', c.numfin as Finish, finishTint(c.numfin, c.numtint, L.lead))
    await Promise.all([
      L.team && !keep('team') && s.setTeam(L.team, L.palette, L.zones),
      L.data && !keep('number') && s.setNumber(c.number, L.data.digits),
      L.team && !keep('team') && s.ballCenter && s.setCenterLogo(c.center !== 'ball', L.team),
      L.team && c.side === '1' && s.setSideLogo(true, L.team),
    ].map(p => (p ? p.catch(() => {}) : null)))
    return { scene: m, kind: 'sindri' }
  }, [donor])
  const onScene = useCallback((m: MomentScene | null) => setScene(m && 'custom' in m ? (m as InteractiveScene) : null), [])

  // ── Keep the live scene in step ──────────────────────────────────────────
  useEffect(() => {
    if (!scene || !team || kept_('team')) return
    setBusy('Fitting the team logo…')
    scene.custom.setTeam(team, palette, zones).catch(() => {}).finally(() => setBusy(''))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, team, paletteKey, zonesKey])

  useEffect(() => {
    if (!scene || !data || kept_('number')) return
    scene.custom.setNumber(cfg.number, data.digits).catch(() => {})
  }, [scene, data, cfg.number])

  useEffect(() => {
    if (!scene || !team || !scene.custom.ballCenter || kept_('team')) return
    scene.custom.setCenterLogo(cfg.center !== 'ball', team).catch(() => {})
  }, [scene, team, cfg.center])

  useEffect(() => {
    if (!scene || !team) return
    scene.custom.setSideLogo(cfg.side === '1', team).catch(() => {})
  }, [scene, team, cfg.side])

  // Re-seated on every new chassis, and whenever it changes.
  useEffect(() => { scene?.custom.setCustomLogo(logo?.file || null, { weight: Number(cfg.logow) || 1, depth: Number(cfg.logod) || 1 }).catch(() => {}) }, [scene, logo, cfg.logow, cfg.logod])
  const pickLogo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setLogoError('')
    readLogoFile(f).then(file => {
      setLogo(old => { if (old) URL.revokeObjectURL(old.url); return { file, name: f.name, url: URL.createObjectURL(f) } })
      show('jersey')
    }).catch(err => setLogoError(err instanceof Error && err.message ? err.message : 'That file could not be read.'))
  }

  useEffect(() => { scene?.custom.setGlow(glow, cfg.pulse === '1') }, [scene, glow, cfg.pulse])
  useEffect(() => {
    scene?.custom.setParallelColor(cfg.parcol === 'team' ? palette : hex(cfg.parcol) ? [hex(cfg.parcol)!] : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, cfg.parcol, paletteKey])

  useEffect(() => {
    if (!scene) return
    scene.custom.setFinish('logo', cfg.logofin as Finish, finishTint(cfg.logofin, cfg.logotint, lead))
    scene.custom.setFinish('number', cfg.numfin as Finish, finishTint(cfg.numfin, cfg.numtint, lead))
  }, [scene, cfg.logofin, cfg.numfin, cfg.logotint, cfg.numtint, lead, team])

  const rampRef = useRef<THREE.Texture | null>(null)
  useEffect(() => {
    if (!scene) return
    const ramp = foilRamp(foil.kind, palette)
    scene.custom.setFoil({ ramp, amount: foil.kind === 'off' ? 0 : foil.amount, speed: foil.speed })
    rampRef.current?.dispose()
    rampRef.current = ramp
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, cfg.foil, cfg.foilamt, cfg.foilspeed, paletteKey])

  // The LED cover: rebuilt when its inputs change, ticked every frame when animated.
  const boardRef = useRef<LedBoard | null>(null)
  useEffect(() => {
    if (!scene) return
    let live = true, off = () => {}
    const timer = setTimeout(() => {
      const lit = Number(cfg.coverlit) || 1
      if (kept_('cover')) return
      ledBoard(palette, cfg.side === '1' ? '' : cfg.cover, cfg.led as LedStyle, lit, scene.custom.coverOnMesh, finishMetal(cfg.numfin, cfg.numtint, lead)).then(b => {
        if (!live) { b.dispose(); return }
        scene.custom.setCover(b.texture, coverGain(lit))
        boardRef.current?.dispose()
        boardRef.current = b
        if (b.animated) {
          off = onTick(t => b.tick(t))
        }
      }).catch(() => {})
    }, 150)
    return () => { live = false; clearTimeout(timer); off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, paletteKey, cfg.cover, cfg.side, cfg.led, cfg.coverlit, cfg.numfin, cfg.numtint])

  useTexture(scene, () => playerPanel(cfg.name, { text: cfg.sig, font: cfg.sigfont as SigFont, image: sigImage, color: `#${cfg.sigcol}`, x: Number(cfg.sigx), y: Number(cfg.sigy), size: Number(cfg.sigsize) || 1 }), (s, t) => { if (!kept_('name')) { s.custom.setIdleGlassFace('Player'); s.custom.setGlassFace('Player', t) } }, [cfg.name, cfg.sig, cfg.sigfont, cfg.sigcol, cfg.sigx, cfg.sigy, cfg.sigsize, sigVersion])
  useTexture(scene, () => Promise.resolve(blankPanel()), (s, t) => { if (kept_('name')) return; for (const f of CLEAR_FACES) s.custom.setGlassFace(f, t); s.custom.setFacePanel(t) }, [kept.includes('name')])
  const [cutout, setCutout] = useState(false)
  useTexture(scene, () => loadImage(cfg.front || FRONT).then(im => {
    setCutout(hasCutout(im))
    return frontTexture(im, cfg.backdrop as Backdrop, palette, Number(cfg.bright) || 1)
  }), (s, t) => { if (!kept_('front')) s.custom.setFront(t) }, [cfg.front, cfg.backdrop, paletteKey, cfg.bright])

  const pickFront = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (!f) return
    if (cfg.front) URL.revokeObjectURL(cfg.front)
    onPlayer('front', URL.createObjectURL(f))
  }
  // ── Export ───────────────────────────────────────────────────────────────
  const [exporting, setExporting] = useState('')
  const fileBase = () => `${(cfg.name || 'moment').replace(/\W+/g, '-').toLowerCase()}-${cfg.tier.toLowerCase()}`
  const save = (href: string, name: string) => {
    const a = document.createElement('a')
    a.href = href
    a.download = name
    a.click()
  }
  const snapshot = () => { const url = viewer.current?.snapshot(); if (url) save(url, `${fileBase()}-snapshot.png`) }
  const exportVideo = async (id: 'idle' | 'turntable' | 'cinematic', label: string) => {
    if (!viewer.current || exporting) return
    setExporting(`Saving ${label} video…`)
    try {
      const blob = await viewer.current.record(id, 1080, id === 'cinematic')
      if (blob) {
        const url = URL.createObjectURL(blob)
        save(url, `${fileBase()}-${id}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`)
        setTimeout(() => URL.revokeObjectURL(url), 10000)
      }
    } finally { setExporting('') }
  }
  const exportStill = async (id: string, label: string) => {
    if (!viewer.current || exporting) return
    setExporting(`Saving ${label} image…`)
    try {
      const url = await viewer.current.still(id, 1440, transparent)
      if (url) save(url, `${fileBase()}-${label.toLowerCase()}${transparent ? '-transparent' : ''}.png`)
    } finally { setExporting('') }
  }
  const copyLink = () => {
    navigator.clipboard?.writeText(location.href).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600) }).catch(() => {})
  }

  const nba = data?.teams.filter(t => t.league === 'NBA') || []
  const wnba = data?.teams.filter(t => t.league === 'WNBA') || []
  const busyAll = !scene || !!exporting

  return (
    <div className="builder">
      <header className="topbar">
        <a className="brand" href="/"><Mark /><span>Deconstruct <em>Builder</em></span></a>
      </header>

      <div className="builder-grid">
        {/* ── Left: what the moment is ── */}
        <aside className="builder-panel left" aria-label="Moment settings">
          <div className="builder-scroll">
          <Section title="Import Moment" help="Paste a link to a Top Shot moment (nbatopshot.com/moment/…) or edition (nbatopshot.com/edition/…). Its own 3D recipe loads as the chassis and shows as minted: front art, name, set cover, number and team. Edit any setting to customize that part. Works for Series 7 (2024–25) onward, the moments Top Shot made 3D models for.">
            {imported ? <>
              <div className="import-card">
                <b>{imported.player}</b>
                <span>{imported.tier} · {imported.parallel} · Edition {imported.editionId}{imported.momentId ? ` · Moment ${imported.momentId}` : ''}</span>
              </div>
              <div className="import-parts" aria-label="Original parts">
                {PARTS.map(p => <span key={p} data-on={kept.includes(p) || undefined}>{{ front: 'Front art', name: 'Name', cover: 'Set cover', number: 'Number', team: 'Team' }[p]}</span>)}
              </div>
              <p className="hint">{kept.length ? 'Lit parts are the original. Edit a setting to replace that part with your own.' : 'Every part is now customized.'}</p>
              <button type="button" className="btn" onClick={leaveImport}>Back to Builder Chassis</button>
            </> : <>
              <form className="import-row" onSubmit={e => { e.preventDefault(); if (importText.trim()) runImport(importText) }}>
                <input value={importText} onChange={e => setImportText(e.target.value)} placeholder="nbatopshot.com/moment/… or ?edition=…" aria-label="Top Shot moment or edition link" />
                <button type="submit" className="btn primary" disabled={!importText.trim() || importStatus.startsWith('Look') || importStatus.startsWith('Find')}>Import</button>
              </form>
              {importStatus && <p className="hint status">{importStatus}</p>}
            </>}
          </Section>

          <Section title="Chassis" step={1} help="The real Top Shot moment your build is made from. Tier and Parallel pick the cube, frame and finishes; some tiers offer a Design. Glow sets how bright the edge lights are; Glow Pulse makes them breathe.">
            {imported && <p className="hint">Using the imported moment's chassis. Go back to the Builder chassis (above) to pick a tier and parallel.</p>}
            <fieldset className="plain" disabled={!!imported}>
            <label>Tier
              <div className="seg tiers">
                {TIERS.filter(t => data?.donors.some(d => d.tier === t)).map(t => (
                  <button key={t} type="button" aria-pressed={cfg.tier === t} onClick={() => setCfg(c => ({ ...c, tier: t, sub: '0', design: '' }))}>{t}</button>
                ))}
              </div>
            </label>
            <label>Parallel (Tier-Specific)
              <select value={donor ? String(donor.subedition) : ''} onChange={e => set('sub', e.target.value)}>
                {parallelList.map(d => <option key={d.subedition} value={d.subedition}>{d.parallel}</option>)}
              </select>
            </label>
            {builds.length > 1 && (
              <label>Design
                <div className="seg">
                  {builds.map(d => <button key={d.design} type="button" aria-pressed={donor === d} onClick={() => set('design', d.design || '')}>{d.design}</button>)}
                </div>
              </label>
            )}
            </fieldset>
            <label className="inline-range">Glow
              <input type="range" min="0.2" max="2" step="0.05" value={cfg.glow} onChange={e => set('glow', e.target.value)} />
              <output>{Math.round(glow * 100)}%</output>
            </label>
            <label className="check"><input type="checkbox" checked={cfg.pulse === '1'} onChange={e => set('pulse', e.target.checked ? '1' : '0')} /> Glow Pulse</label>
          </Section>

          <Section title="Front Image" step={2} help="The art on the front face. Upload any image; square works best. If it has a transparent background (a cut-out player), pick a Backdrop to sit behind it. Brightness adjusts your image only.">
            <label className="file">Front Face <small>A square image works best; images with transparent backgrounds allow for backdrops.</small>
              <input type="file" accept="image/*" onChange={pickFront} />
              {cfg.front && <span className="thumb"><img src={cfg.front} alt="" /><button type="button" onClick={() => onPlayer('front', '')}>Remove</button></span>}
            </label>
            <label className="inline-range">Brightness
              <input type="range" min="0.4" max="1.6" step="0.05" value={cfg.bright} onChange={e => onPlayer('bright', e.target.value)} onDoubleClick={() => onPlayer('bright', '1')} />
              <output>{Math.round((Number(cfg.bright) || 1) * 100)}%</output>
            </label>

            <label>Backdrop
              <select value={cfg.backdrop === 'sunburst-team' ? 'sunburst' : cfg.backdrop} onChange={e => onPlayer('backdrop', e.target.value)}>
                {BACKDROPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            {cfg.backdrop.startsWith('sunburst') && (
              <div className="zone">
                <span>Sunburst colors</span>
                <div className="mini-seg">
                  <button type="button" aria-pressed={cfg.backdrop === 'sunburst'} onClick={() => onPlayer('backdrop', 'sunburst')}>Original</button>
                  <button type="button" aria-pressed={cfg.backdrop === 'sunburst-team'} onClick={() => onPlayer('backdrop', 'sunburst-team')}>Team</button>
                </div>
              </div>
            )}
            {cutout && <p className="hint">Your cut-out sits over the backdrop, in your team colors.</p>}
          </Section>

          <Section title="Player" step="3A" help="Name prints on the glass; Jersey Number builds the 3D digits. Team sets the logo and the colors. Turn on Side Logo to put the logo on the cover face. To use your own logo, see 3B.">
            <div className="pair">
              <label>Name<input value={cfg.name} onChange={e => onPlayer('name', e.target.value)} maxLength={22} /></label>
              <label>Jersey Number<input value={cfg.number} onChange={e => onNumber('number', e.target.value.replace(/\D/g, '').slice(0, 2))} inputMode="numeric" /></label>
            </div>
            {scene?.custom.numberless ? <p className="hint">This design shows the team logo in place of the number.</p>
              : scene && !scene.custom.twoDigit && cfg.number.length > 1 && <p className="hint">This chassis has one number slot; it shows the last digit.</p>}
            <label>Team
              <select value={team?.name || ''} onChange={e => setCfg(c => ({ ...c, team: e.target.value, colour: '0', lead: '' }))}>
                <optgroup label="NBA">{nba.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}</optgroup>
                <optgroup label="WNBA">{wnba.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}</optgroup>
              </select>
            </label>
            {scene?.custom.ballCenter && (
              <label>Center
                <div className="seg">
                  <button type="button" aria-pressed={cfg.center !== 'ball'} onClick={() => set('center', 'logo')}>Team Logo</button>
                  <button type="button" aria-pressed={cfg.center === 'ball'} onClick={() => set('center', 'ball')}>Basketball</button>
                </div>
              </label>
            )}
            <label>Side Logo
              <div className="seg">
                <button type="button" aria-pressed={cfg.side !== '1'} onClick={() => onCover('side', '0')}>Off</button>
                <button type="button" aria-pressed={cfg.side === '1'} onClick={() => onCover('side', '1')}>On</button>
              </div>
            </label>
          </Section>

          <Section title="Custom Logo" step="3B" closed badge="Experimental" help="Replace the team logo with your own, wherever it shows (center, side logo, numberless designs). An SVG is raised in 3D: multi-colour art becomes a layered relief, and Line Weight and Depth tune it. A PNG prints flat. Stays on your device; not in the share link.">
            <label className="file">Logo File <small>An SVG is raised in 3D and takes the logo finish; a PNG prints flat. Replaces the team logo.</small>
              <input type="file" accept=".svg,image/svg+xml,image/png" onChange={pickLogo} />
              {logo && <span className="thumb"><img src={logo.url} alt="" /><button type="button" onClick={() => { URL.revokeObjectURL(logo.url); setLogo(null) }}>Remove</button></span>}
              {logoError && <small className="error">{logoError}</small>}
            </label>
            {logo?.file.kind === 'svg' && <>
              <label className="inline-range">Line Weight
                <input type="range" min="0.2" max="8" step="0.1" value={cfg.logow} onChange={e => onLogo('logow', e.target.value)} onDoubleClick={() => onLogo('logow', '1')} />
                <output>{Number(cfg.logow).toFixed(1)}×</output>
              </label>
              <label className="inline-range">Depth
                <input type="range" min="0.3" max="3" step="0.05" value={cfg.logod} onChange={e => onLogo('logod', e.target.value)} onDoubleClick={() => onLogo('logod', '1')} />
                <output>{Math.round(Number(cfg.logod) * 100)}%</output>
              </label>
            </>}
          </Section>

          <Section title="Signature" step={4} closed help="An autograph printed on the glass above the name. Type it and pick a style, or draw your own. Ink sets its color.">
            <label>Type It<input value={cfg.sig} onChange={e => onPlayer('sig', e.target.value)} maxLength={28} placeholder="Type a signature" disabled={!!sigImage} /></label>
            <label>Style
              <div className="seg fonts">
                {SIG_FONTS.map(([v, l, family]) => (
                  <button key={v} type="button" aria-pressed={cfg.sigfont === v} disabled={!!sigImage} onClick={() => onPlayer('sigfont', v)} title={l}
                    style={{ fontFamily: `"${family}", cursive` }}>{cfg.sig.trim().split(/\s+/)[0]?.slice(0, 10) || l}</button>
                ))}
              </div>
            </label>
            <label className="inline-range">Size
              <input type="range" min="0.4" max="2" step="0.05" value={cfg.sigsize} onChange={e => onPlayer('sigsize', e.target.value)} onDoubleClick={() => onPlayer('sigsize', '1')} />
              <output>{Math.round(Number(cfg.sigsize) * 100)}%</output>
            </label>
            <div className="sig-place">
              <span>Position <small>Drag to place it on the glass. It always stays fully on the panel.</small></span>
              <PlacePad x={Number(cfg.sigx)} y={Number(cfg.sigy)} onChange={(x, y) => setCfg(c => ({ ...c, sigx: x.toFixed(3), sigy: y.toFixed(3) }))} onStart={() => show('player')} onReset={() => setCfg(c => ({ ...c, sigx: DEFAULTS.sigx, sigy: DEFAULTS.sigy }))} />
            </div>
            <div className="sig-row">
              <span className="sig-ink">Ink
                <ColorPick value={`#${cfg.sigcol}`} active={cfg.sigcol !== 'ffffff'} label="Signature ink color" onChange={v => onPlayer('sigcol', v)} />
              </span>
              <SignaturePad image={sigImage} onOpen={() => show('player')} onChange={c => { releaseName(); setSigImage(c); setSigVersion(v => v + 1); show('player') }} />
            </div>
          </Section>

          <Section title="Set Cover" step={5} closed help="The lettering on the cover face, made to match the jersey number side. Pick how it animates; Text Glow sets how bright the letters are. Hidden while Side Logo is on.">
            <label>Cover Text<input value={cfg.cover} onChange={e => onCover('cover', e.target.value.toUpperCase())} maxLength={18} disabled={cfg.side === '1'} /></label>
            {cfg.side === '1' && <p className="hint">Hidden while the side logo is on.</p>}
            <label>Animation
              <div className="seg">
                {LED_STYLES.map(([v, l]) => <button key={v} type="button" aria-pressed={cfg.led === v} onClick={() => onCover('led', v)}>{l}</button>)}
              </div>
            </label>
            <label className="inline-range">Text Glow
              <input type="range" min="0.5" max="2" step="0.05" value={cfg.coverlit} onChange={e => onCover('coverlit', e.target.value)} onDoubleClick={() => onCover('coverlit', '1')} />
              <output>{Math.round((Number(cfg.coverlit) || 1) * 100)}%</output>
            </label>
          </Section>
          </div>
        </aside>

        {/* ── Center: the render ── */}
        <section className="builder-stage">
          {donor
            ? <Viewer3D ref={viewer} saving={exporting} background={`#${cfg.bg}`} glow={0.6 + 0.4 * glow} load={load} loadKey={donor.sindri} onScene={onScene}
                hideViews={['video', 'portrait']} note={busy || `${donor.tier} · ${donor.parallel}`} />
            : <div className="m3d-note">{data ? 'No chassis for this tier.' : 'Loading parts…'}</div>}
        </section>

        {/* ── Right: how it looks, and getting it out ── */}
        <aside className="builder-panel right" aria-label="Look and export">
          <div className="builder-scroll">
          <Section title="Colors" help="The lead color drives the edge lights, glows and cover. Pick one of the team colors or any color. Each area below follows the lead until you give it its own; Reset hands it back.">
            {team && (
              <div className="team-tag">
                {team.logoImage && <img src={team.logoImage} alt="" />}
                <span>{team.name}</span>
              </div>
            )}
            {team && (
              <div className="lead-row">
                <span title="The lead color drives the LEDs, glows and cover. Areas below follow it until you pick their own.">Lead</span>
                <div className="swatches" role="radiogroup" aria-label="Lead color">
                  {colours.map((c, i) => (
                    <button key={c} type="button" role="radio" aria-checked={!customLead && i === leadIdx} title={`Lead with ${c}`}
                      style={{ background: c }} onClick={() => setCfg(x => ({ ...x, colour: String(i), lead: '' }))} />
                  ))}
                  <ColorPick value={customLead || lead} active={!!customLead} label="Custom lead color" onChange={v => set('lead', v)} />
                </div>
              </div>
            )}
            <ZoneRow label="Edges" value={cfg.edges} lead={lead} onChange={v => set('edges', v)} />
            <ZoneRow label="Number" value={cfg.numcol} lead={lead} onChange={v => set('numcol', v)} />
            <ZoneRow label="Court" value={cfg.court} lead={lead} onChange={v => set('court', v)} />
            <ZoneRow label="Logo" value={cfg.logocol} lead={lead} onChange={v => set('logocol', v)} />
            {scene?.custom.hasFrame && (
              <div className="zone parallel-zone">
                <span title="The parallel frame's glow, flowing energy and metal.">Parallel</span>
                <ColorPick value={hex(cfg.parcol) || lead} active={!!hex(cfg.parcol)} label="Parallel frame color" onChange={v => set('parcol', v)} />
                <div className="mini-seg">
                  <button type="button" aria-pressed={cfg.parcol === 'team'} onClick={() => set('parcol', 'team')}>Team</button>
                  <button type="button" aria-pressed={!cfg.parcol} onClick={() => set('parcol', '')}>Original</button>
                </div>
              </div>
            )}
          </Section>

          <Section title="Foil" help="Pick a foil to add a moving holographic sheen to your front image, strongest at the edges. Strength sets how bold it is; Speed sets how fast it shimmers (0 holds it still). Off removes it.">
            {scene && !scene.custom.foilable && <p className="hint">This chassis's front has no foil layer, so foils don't show on it. Try another parallel.</p>}
            <div className="seg">
              {FOILS.map(([v, l]) => <button key={v} type="button" aria-pressed={cfg.foil === v} disabled={!!scene && !scene.custom.foilable} onClick={() => set('foil', v)}>{l}</button>)}
            </div>
            {cfg.foil !== 'off' && <>
              <label className="inline-range">Strength
                <input type="range" min="0.1" max="1.5" step="0.05" value={cfg.foilamt} onChange={e => set('foilamt', e.target.value)} />
                <output>{Math.round(foil.amount * 100)}%</output>
              </label>
              <label className="inline-range">Speed
                <input type="range" min="0" max="4" step="0.1" value={cfg.foilspeed} onChange={e => set('foilspeed', e.target.value)} />
                <output>{foil.speed.toFixed(1)}×</output>
              </label>
            </>}
            <p className="hint">Frames your art: strongest at the edges.</p>
          </Section>

          <Section title="Finish" help="Changes the metal of the 3D team logo and the jersey number. Original keeps the chassis's own material; Team and Custom use a tinted metal you can recolor. A custom SVG logo takes the logo finish too.">
            <label>Team Logo
              <div className="seg">
                {FINISHES.map(([v, l]) => <button key={v} type="button" aria-pressed={cfg.logofin === v} onClick={() => onLogo('logofin', v)}>{l}</button>)}
              </div>
            </label>
            {cfg.logofin === 'custom' && <div className="zone"><span>Logo Metal</span><ColorPick value={`#${cfg.logotint}`} active label="Logo finish color" onChange={v => onLogo('logotint', v)} /></div>}
            <label>Jersey Number
              <div className="seg">
                {FINISHES.map(([v, l]) => <button key={v} type="button" aria-pressed={cfg.numfin === v} onClick={() => onNumber('numfin', v)}>{l}</button>)}
              </div>
            </label>
            {cfg.numfin === 'custom' && <div className="zone"><span>Number Metal</span><ColorPick value={`#${cfg.numtint}`} active label="Number finish color" onChange={v => onNumber('numtint', v)} /></div>}
          </Section>

          <Section title="Background" help="The color behind the cube in the viewer, snapshots and videos. Pick a swatch or any color. For a see-through still, tick Transparent Background under Export.">
            <div className="swatches" role="radiogroup" aria-label="Background">
              {BACKGROUNDS.map(b => (
                <button key={b} type="button" role="radio" aria-checked={cfg.bg === b} title={`#${b}`} style={{ background: `#${b}` }} onClick={() => set('bg', b)} />
              ))}
              <input type="color" value={`#${cfg.bg}`} onChange={e => set('bg', e.target.value.slice(1))} aria-label="Custom background" />
            </div>
          </Section>

          <Section title="Export" help="Save Snapshot grabs the view as it is now. Copy Link shares your settings (not your uploaded images). Video Render saves a 1080² MP4; Still Images save a centered 1440² PNG of one face, optionally with a transparent background.">
            <fieldset className="plain" disabled={busyAll}>
            <h3 className="builder-sub">Snapshot &amp; Link</h3>
            <div className="builder-actions">
              <button type="button" className="btn primary" onClick={snapshot}>Save Snapshot</button>
              <button type="button" className="btn" onClick={copyLink}>{copied ? 'Copied' : 'Copy Link'}</button>
            </div>
            <p className="hint">The link carries everything but your image.</p>
            <h3 className="builder-sub">Video Render</h3>
            <div className="builder-actions">
              <button type="button" className="btn" onClick={() => exportVideo('idle', 'Idle')}>Idle</button>
              <button type="button" className="btn" onClick={() => exportVideo('turntable', 'Turntable')}>Turntable</button>
              <button type="button" className="btn" onClick={() => exportVideo('cinematic', 'Cinematic')}>Cinematic</button>
            </div>
            <p className="hint">1080² MP4 loops. Keep this tab open while it records.</p>
            <h3 className="builder-sub">Still Images</h3>
            <div className="builder-actions">
              {STILLS.map(([id, label]) => <button key={id} type="button" className="btn" onClick={() => exportStill(id, label)}>{label}</button>)}
            </div>
            <label className="check"><input type="checkbox" checked={transparent} onChange={e => setTransparent(e.target.checked)} /> Transparent Background <small>1440² PNG</small></label>
            </fieldset>
          </Section>

          </div>
        </aside>
      </div>
    </div>
  )
}

/** The Deconstruct mark: an exploded cube. */
function Mark() {
  return (
    <svg viewBox="0 0 32 32" width={24} height={24} aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        <path d="M16 5l9 5v10l-9 5-9-5V10z" opacity=".3" />
        <path d="M16 9l5.5 3v6L16 21l-5.5-3v-6z" />
      </g>
      <path d="M16 15l9-5M16 15v10M16 15L7 10" stroke="var(--accent)" strokeWidth="2" />
    </svg>
  )
}

/** A collapsible settings panel. Open unless `closed`. */
function Section({ title, step, closed = false, help, badge, children }: { title: string; step?: number | string; closed?: boolean; help?: string; badge?: string; children: React.ReactNode }) {
  return (
    <details className="section" open={!closed}>
      <summary>{step && <b className="step">{step}</b>}<span>{title}</span>{badge && <em className="badge">{badge}</em>}{help && <HelpTip text={help} />}</summary>
      <div className="section-body">{children}</div>
    </details>
  )
}

/** One area's color: follows the lead until picked; Reset hands it back. */
function ZoneRow({ label, value, lead, onChange }: { label: string; value: string; lead: string; onChange: (v: string) => void }) {
  return (
    <div className="zone">
      <span>{label}</span>
      <ColorPick value={value ? `#${value}` : lead} active={!!value} label={`${label} color`} onChange={onChange} />
      {value ? <button type="button" onClick={() => onChange('')}>Reset</button> : <em>Lead</em>}
    </div>
  )
}

// The browser's screen eyedropper (Chrome and Edge): pick a color off your
// image or anywhere on screen.
type EyeDropperCtor = new () => { open(): Promise<{ sRGBHex: string }> }
const EyeDropper = (globalThis as { EyeDropper?: EyeDropperCtor }).EyeDropper

/** A color well plus, where supported, an eyedropper. Hands back hex without '#'. */
function ColorPick({ value, active, label, onChange }: { value: string; active: boolean; label: string; onChange: (v: string) => void }) {
  const drop = () => { new EyeDropper!().open().then(r => onChange(r.sRGBHex.replace('#', ''))).catch(() => {}) }
  return (
    <span className="colorpick" data-active={active || undefined}>
      <input type="color" value={value} onChange={e => onChange(e.target.value.slice(1))} aria-label={label} title={label} />
      {EyeDropper && (
        <button type="button" className="dropper" onClick={drop} aria-label={`Pick ${label} from screen`} title="Pick from screen">
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M10.5 2.2a1.9 1.9 0 0 1 2.7 2.7l-1.3 1.3.6.6-1 1-.6-.6-5.2 5.2H3.6v-2.1l5.2-5.2-.6-.6 1-1 .6.6z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
        </button>
      )}
    </span>
  )
}

/** The metal tint a finish uses: its own pick for Custom, else the lead. */
function finishTint(finish: string, tint: string, lead: string) {
  return finish === 'custom' ? `#${tint}` : lead
}

/** The jersey number's finish as one colour, for the cover lettering to match. */
function finishMetal(finish: string, tint: string, lead: string) {
  return finish === 'gold' ? '#ffc35a' : finish === 'chrome' ? '#c3c9d2' : finish === 'team' || finish === 'custom' ? finishTint(finish, tint, lead) : undefined
}

/** Build a texture from settings and hand it to the scene; dispose the last one. */
function useTexture(
  scene: InteractiveScene | null,
  make: () => Promise<THREE.Texture | null>,
  apply: (s: InteractiveScene, t: THREE.Texture | null) => void,
  deps: unknown[],
) {
  const last = useRef<THREE.Texture | null>(null)
  useEffect(() => {
    if (!scene) return
    let live = true
    const timer = setTimeout(() => {
      make().then(t => {
        if (!live) { t?.dispose(); return }
        apply(scene, t)
        last.current?.dispose()
        last.current = t
      }).catch(() => {})
    }, 120)
    return () => { live = false; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, ...deps])
}

/** Draw a signature with mouse, finger or pen: white strokes on a clear canvas. */
function SignaturePad({ image, onChange, onOpen }: { image: HTMLCanvasElement | null; onChange: (c: HTMLCanvasElement | null) => void; onOpen?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [open, setOpen] = useState(false)
  const drawing = useRef(false)
  const dirty = useRef(false)
  useEffect(() => {
    const c = ref.current
    if (!c || !open) return
    const g = c.getContext('2d')!
    g.clearRect(0, 0, c.width, c.height)
    if (image) g.drawImage(image, 0, 0)
  }, [open, image])
  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return [(e.clientX - r.left) * (e.currentTarget.width / r.width), (e.clientY - r.top) * (e.currentTarget.height / r.height)]
  }
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    drawing.current = true
    const g = e.currentTarget.getContext('2d')!
    const [x, y] = pos(e)
    g.strokeStyle = '#fff'
    g.lineWidth = 7
    g.lineCap = g.lineJoin = 'round'
    g.beginPath()
    g.moveTo(x, y)
  }
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return
    const g = e.currentTarget.getContext('2d')!
    const [x, y] = pos(e)
    g.lineTo(x, y)
    g.stroke()
    dirty.current = true
  }
  const up = () => {
    if (!drawing.current) return
    drawing.current = false
    if (!dirty.current || !ref.current) return
    // Hand the scene a copy, so later strokes don't change it mid-render.
    const copy = document.createElement('canvas')
    copy.width = ref.current.width; copy.height = ref.current.height
    copy.getContext('2d')!.drawImage(ref.current, 0, 0)
    onChange(copy)
  }
  if (!open) return (
    <div className="builder-actions">
      <button type="button" className="btn" onClick={() => { setOpen(true); onOpen?.() }}>{image ? 'Edit Drawn Signature' : 'Draw Signature'}</button>
      {image && <button type="button" className="btn" onClick={() => onChange(null)}>Clear</button>}
    </div>
  )
  return (
    <div className="sigpad">
      <canvas ref={ref} width={900} height={300} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="Signature pad" />
      <div className="builder-actions">
        <button type="button" className="btn" onClick={() => { const c = ref.current; c?.getContext('2d')!.clearRect(0, 0, c.width, c.height); dirty.current = false; onChange(null) }}>Clear</button>
        <button type="button" className="btn primary" onClick={() => setOpen(false)}>Done</button>
      </div>
    </div>
  )
}

/** A square standing for the glass: drag (or arrow-key) the dot to place something on it. */
function PlacePad({ x, y, onChange, onStart, onReset }: { x: number; y: number; onChange: (x: number, y: number) => void; onStart?: () => void; onReset?: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    onChange(clamp((e.clientX - r.left - 9) / (r.width - 18)), clamp((e.clientY - r.top - 9) / (r.height - 18)))
  }
  const key = (e: React.KeyboardEvent) => {
    const d = e.shiftKey ? 0.1 : 0.02
    const m = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key]
    if (m) { e.preventDefault(); onChange(clamp(x + m[0]), clamp(y + m[1])) }
  }
  return (
    <div className="placepad" ref={ref} role="slider" tabIndex={0} aria-label="Signature position" aria-valuetext={`${Math.round(x * 100)}% across, ${Math.round(y * 100)}% down`}
      onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); onStart?.(); at(e) }}
      onPointerMove={e => { if (e.buttons) at(e) }}
      onDoubleClick={onReset} onKeyDown={key}>
      <span className="placepad-name" />
      <i style={{ left: `calc(9px + ${x} * (100% - 18px))`, top: `calc(9px + ${y} * (100% - 18px))` }} />
    </div>
  )
}

/**
 * A "?" with its explanation. The popover is drawn on the page itself (a
 * portal, fixed position), so a panel's edge or scroll area never clips it,
 * and it's kept inside the window.
 */
function HelpTip({ text }: { text: string }) {
  const ref = useRef<HTMLElement>(null)
  const tip = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const open = () => { const r = ref.current?.getBoundingClientRect(); if (r) setAt({ x: r.left + r.width / 2, y: r.bottom + 8 }) }
  const close = () => setAt(null)
  // Clamp to the window once its size is known.
  useEffect(() => {
    const el = tip.current
    if (!el || !at) return
    const w = el.offsetWidth, h = el.offsetHeight, m = 10
    let left = at.x - w / 2, top = at.y
    left = Math.max(m, Math.min(window.innerWidth - w - m, left))
    if (top + h > window.innerHeight - m) top = Math.max(m, at.y - 16 - h - (ref.current?.offsetHeight || 0))
    el.style.left = `${left}px`
    el.style.top = `${top}px`
    el.style.visibility = 'visible'
  }, [at])
  return (
    <i className="help" ref={ref} tabIndex={0} aria-label={text}
      onMouseEnter={open} onMouseLeave={close} onFocus={open} onBlur={close}
      onClick={e => { e.preventDefault(); e.stopPropagation(); at ? close() : open() }}>
      ?
      {at && createPortal(<div className="help-pop" role="tooltip" ref={tip}>{text}</div>, document.body)}
    </i>
  )
}
