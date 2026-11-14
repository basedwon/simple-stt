// lib/speech/text-activity-signal.js

const recentLimit = 128
const centers = [[4, 12, 20], [2, 7, 12], [3, 8, 16],
  [10, 17, 22], [5, 13, 20], [4, 11, 18]]
const profiles = centers.map(points => Float32Array.from({ length: 24 },
  (_, index) => Math.max(...points.map((point, peak) =>
    (1 - peak * 0.18) * Math.max(0, 1 - Math.abs(index - point) / 6)))))

function smooth(value) {
  const amount = Math.max(0, Math.min(1, value))
  return amount * amount * (3 - 2 * amount)
}

function recent(text) {
  const tail = text.slice(-recentLimit)
  const first = tail.charCodeAt(0)
  return first >= 0xdc00 && first <= 0xdfff ? tail.slice(1) : tail
}

function changedText(previous, text, tail) {
  if (!previous) return tail
  if (previous.length === text.length && previous.tail === tail) return ''
  const start = previous.length - previous.tail.length
  if (text.length >= previous.length &&
    text.slice(start, previous.length) === previous.tail)
    return text.slice(Math.max(previous.length, text.length - recentLimit))
  let same = 0
  while (same < tail.length && tail[same] === previous.tail[same]) same++
  return tail.slice(same)
}

// Browser recognition supplies text, not samples. Only changed recent words
// shape this approximation; time may interpolate or lower it, never reseed it.
class TextActivitySignal {
  constructor(options = {}) {
    this.now = options.now || Date.now
    this.signal = {
      frequencies: new Uint8Array(256),
      sampleRate: 16000,
      rms: 0,
      estimated: true,
    }
    this.transition = new Uint8Array(256)
    this.target = new Float32Array(256)
    this.bands = new Float32Array(24)
    this.counts = new Uint16Array(profiles.length)
    this.slots = new Map()
    this.clear()
  }
  clear() {
    this.active = false
    this.mode = 'idle'
    this.pending = null
    this.changedAt = this.lastRead = this.now()
    this.updatedAt = null
    this.hold = 0
    this.slots.clear()
    this.transition.fill(0)
    this.target.fill(0)
    this.signal.frequencies.fill(0)
    this.signal.rms = 0
  }
  setActive(active) {
    const next = Boolean(active)
    if (next === this.active) return
    this.active = next
    if (next) return
    this.pending = null
    // Release exactly the last sampled shape, including an unpainted zero.
    // Native end events and delayed final results cannot create a new peak.
    this.transition.set(this.signal.frequencies)
    this.changedAt = Math.max(this.lastRead, this.now())
    this.mode = 'release'
  }
  update(updates) {
    let changed = ''
    const pending = new Set()
    for (const { id, text, final } of updates) {
      const tail = recent(text)
      const previous = this.slots.get(id)
      changed = recent(changed + changedText(previous, text, tail))
      if (final) this.slots.delete(id)
      else {
        pending.add(id)
        this.slots.set(id, { length: text.length, tail })
      }
    }
    for (const id of this.slots.keys()) {
      if (!pending.has(id)) this.slots.delete(id)
    }
    // Observe inactive text for deduplication without making delayed results
    // audible-looking after the native sound interval has already closed.
    if (!this.active || !/[\p{L}\p{N}]/u.test(changed)) return
    const time = Math.max(this.lastRead, this.now())
    const interval = this.updatedAt === null ? 320 : time - this.updatedAt
    // Capture only keeps a bounded recent observation. The visual consumer
    // shapes it when sampled; hidden or paused paint cannot queue that work.
    // The latest hypothesis replaces earlier unpainted observations.
    this.pending = { text: changed, time, interval }
    this.updatedAt = time
  }
  shape(update) {
    const { text, time, interval } = update
    const counts = this.counts
    counts.fill(0)
    let letters = 0
    for (const letter of text.normalize('NFD').toLowerCase()) {
      if (!/[\p{L}\p{N}]/u.test(letter)) continue
      const group = /[eiy]/.test(letter) ? 0
        : /[aou]/.test(letter) ? 1
          : /[lmnrw]/.test(letter) ? 2
            : /[fszhvx]/.test(letter) ? 3
              : /[bcdgkpqt]/.test(letter) ? 4 : 5
      counts[group]++
      letters++
    }
    if (!letters) return
    const size = Math.sqrt(Math.min(letters, 24) / 24)
    const pace = Math.min(1, letters / Math.max(0.12, interval / 1000) / 24)
    const strength = Math.min(1, 0.45 + 0.32 * size + 0.23 * pace)
    let peak = 0
    for (let index = 0; index < this.bands.length; index++) {
      let value = 0
      for (let group = 0; group < counts.length; group++)
        value += counts[group] * profiles[group][index]
      this.bands[index] = value / letters
      peak = Math.max(peak, this.bands[index])
    }
    for (let index = 0; index < this.target.length; index++) {
      const point = index * (this.bands.length - 1) / (this.target.length - 1)
      const low = Math.floor(point)
      const high = Math.min(this.bands.length - 1, low + 1)
      const band = this.bands[low] +
        (this.bands[high] - this.bands[low]) * (point - low)
      this.target[index] = 255 * strength * (0.18 + 0.82 * band / peak)
    }
    this.transition.set(this.signal.frequencies)
    this.hold = /[.!?;:]/u.test(text) ? 60
      : Math.max(80, Math.min(450, interval))
    this.changedAt = time
    this.mode = 'text'
  }
  read(time = this.now()) {
    const pending = this.pending
    this.pending = null
    if (pending) this.shape(pending)
    this.lastRead = Math.max(this.lastRead, time)
    const age = this.lastRead - this.changedAt
    const attack = smooth(age / 120)
    const gain = this.mode === 'text'
      ? 1 - smooth((age - 120 - this.hold) / 700)
      : this.mode === 'release' ? 1 - smooth(age / 250) : 0
    const frequencies = this.signal.frequencies
    let energy = 0
    for (let index = 0; index < frequencies.length; index++) {
      const value = this.mode === 'text'
        ? this.transition[index] +
          (this.target[index] - this.transition[index]) * attack
        : this.transition[index]
      frequencies[index] = Math.round(value * gain)
      energy += frequencies[index] ** 2
    }
    this.signal.rms = 0.12 * Math.sqrt(energy / frequencies.length) / 255
    return energy > 0 ? this.signal : null
  }
}

export { TextActivitySignal }
