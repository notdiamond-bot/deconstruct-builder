// One clock for everything that animates on time (the LED cover), so video
// export can render frames faster or slower than real time and stay in step.
const tickers = new Set<(t: number) => void>()
let fixed: number | null = null

/** Seconds: wall time, or the frame time while a video renders offline. */
export const clockNow = () => fixed ?? performance.now() / 1000
/** Pin the clock to a frame time (null hands it back to the wall clock). */
export const setClock = (t: number | null) => { fixed = t }
/** Runs before every rendered frame. Returns an unsubscribe. */
export const onTick = (fn: (t: number) => void) => { tickers.add(fn); return () => { tickers.delete(fn) } }
export const runTickers = () => { const t = clockNow(); for (const fn of tickers) fn(t) }
