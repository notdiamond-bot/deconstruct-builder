// "Import a Top Shot moment": a pasted nbatopshot.com link → that moment's
// own 3D recipe, loaded as the chassis.
//
// Edition links (…/edition/18537 or …/search?edition=18537) are looked up in public/data/
// import.json (Series 7+ editions, the ones Top Shot made 3D models for).
// Moment links (…/moment/53490241) name one serial; its edition comes from
// the Flow chain: the MomentMinted event carries setID, playID and the
// subedition (parallel). Found by binary-searching the block where
// TopShot.totalSupply passed the moment's id, as the archive site does.
// That only reaches the current spork, which covers every 3D-era moment.

const CDN = 'https://assets.nbatopshot.com/recipes'
const REST = 'https://rest-mainnet.onflow.org/v1'
const TOPSHOT = '0x0b2a3299cc857e29'

export type ParsedLink = { kind: 'edition' | 'moment'; id: number } | null

export function parseLink(raw: string): ParsedLink {
  const t = raw.trim()
  const moment = t.match(/\/(?:moment|media)\/(\d+)/i)
  if (moment) return { kind: 'moment', id: Number(moment[1]) }
  const edition = t.match(/(?:[?&]edition=|\/editions?\/)(\d+)/i)
  if (edition) return { kind: 'edition', id: Number(edition[1]) }
  // A bare number is taken as an edition id.
  if (/^\d+$/.test(t)) return { kind: 'edition', id: Number(t) }
  return null
}

export interface ImportedMoment {
  editionId: number
  momentId?: number
  tier: string
  parallel: string
  team: string
  player: string
  sindri: string
  sub: string
}

type Row = [string, string, string, string, string, string, string, number, number]
let index: Promise<Record<string, Row>> | null = null
const loadIndex = () => (index ??= fetch('/data/import.json').then(r => r.json()).then(d => d.e as Record<string, Row>))

function toMoment(editionId: number, r: Row, momentId?: number): ImportedMoment {
  const [slug, sub, play, tier, parallel, team, player] = r
  const base = sub ? `${CDN}/${slug}/${sub}/${play}` : `${CDN}/${slug}/${play}`
  return { editionId, momentId, tier, parallel, team, player, sindri: `${base}/${play}_sindri.json`, sub }
}

export class ImportError extends Error {}

const OLD = 'This moment is from before Top Shot made 3D models (Series 7, 2024–25, onward), so it can’t be rebuilt.'

export async function resolveLink(raw: string, onStatus?: (s: string) => void): Promise<ImportedMoment> {
  const link = parseLink(raw)
  if (!link) throw new ImportError('Paste an nbatopshot.com moment or edition link.')
  const idx = await loadIndex()
  if (link.kind === 'edition') {
    const r = idx[link.id]
    if (!r) throw new ImportError(OLD)
    return toMoment(link.id, r)
  }
  onStatus?.('Finding this serial on the Flow blockchain…')
  const minted = await mintedAs(link.id)
  if (!minted) throw new ImportError(OLD)
  for (const [id, r] of Object.entries(idx)) {
    if (r[7] === minted.setID && r[8] === minted.playID && Number(r[1] || 0) === minted.sub) return toMoment(Number(id), r, link.id)
  }
  // Standard is minted through subedition 0 or the edition itself.
  for (const [id, r] of Object.entries(idx)) {
    if (r[7] === minted.setID && r[8] === minted.playID && !r[1]) return toMoment(Number(id), r, link.id)
  }
  throw new ImportError(OLD)
}

// ── Flow ─────────────────────────────────────────────────────────────────
const SUPPLY = `import TopShot from ${TOPSHOT}
access(all) fun main(): UInt64 { return TopShot.totalSupply }`

async function supplyAt(height: number): Promise<number> {
  const r = await fetch(`${REST}/scripts?block_height=${height}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ script: btoa(SUPPLY), arguments: [] }),
  })
  if (!r.ok) throw new Error(`script ${r.status}`)
  return Number(JSON.parse(atob(JSON.parse(await r.text()))).value)
}

async function sealedHeight(): Promise<number> {
  const b = await (await fetch(`${REST}/blocks?height=sealed`)).json() as { header: { height: string } }[]
  return Number(b[0].header.height)
}

interface Minted { setID: number; playID: number; sub: number }

async function mintedAs(momentId: number): Promise<Minted | null> {
  const key = `deconstruct.mint.${momentId}`
  try { const hit = localStorage.getItem(key); if (hit) return JSON.parse(hit) } catch { /* storage blocked */ }
  try {
    let hi = await sealedHeight()
    if ((await supplyAt(hi)) < momentId) return null
    let step = 200_000, lo = hi - step
    for (;;) {
      let s: number
      try { s = await supplyAt(lo) } catch { return null } // before this spork
      if (s < momentId) break
      hi = lo; step *= 2; lo = Math.max(1, hi - step)
    }
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      if ((await supplyAt(mid)) >= momentId) hi = mid; else lo = mid
    }
    const type = `A.${TOPSHOT.slice(2)}.TopShot.MomentMinted`
    const blocks = await (await fetch(`${REST}/events?type=${type}&start_height=${hi}&end_height=${hi}`)).json() as { events?: { payload: string }[] }[]
    for (const b of blocks) for (const ev of b.events || []) {
      const p = JSON.parse(atob(ev.payload)) as { value: { fields: { name: string; value: { value: unknown } }[] } }
      const f = Object.fromEntries(p.value.fields.map(x => [x.name, x.value.value]))
      if (String(f.momentID) !== String(momentId)) continue
      // subeditionID is optional in the event (absent before subeditions).
      const subRaw = f.subeditionID as { value?: string } | string | null | undefined
      const sub = Number(typeof subRaw === 'object' && subRaw ? subRaw.value : subRaw) || 0
      const out = { setID: Number(f.setID), playID: Number(f.playID), sub }
      try { localStorage.setItem(key, JSON.stringify(out)) } catch { /* storage blocked */ }
      return out
    }
  } catch { /* network */ }
  return null
}
