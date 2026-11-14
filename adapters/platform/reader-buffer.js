// adapters/platform/reader-buffer.js

// WAV is used by the managed/local neural engines. Read only the header;
// compressed or unfamiliar formats use a speech-rate estimate until playback
// supplies actual duration. No extra audio players or decoded copies.
async function wavDuration(blob) {
  try {
    const bytes = new DataView(await blob.slice(0, 65536).arrayBuffer())
    if (bytes.byteLength < 12 || bytes.getUint32(0) !== 0x52494646 ||
        bytes.getUint32(8) !== 0x57415645) return 0
    let byteRate = 0
    for (let i = 12; i + 8 <= bytes.byteLength;) {
      const type = bytes.getUint32(i)
      const size = bytes.getUint32(i + 4, true)
      if (type === 0x666d7420 && size >= 16 && i + 24 <= bytes.byteLength)
        byteRate = bytes.getUint32(i + 16, true)
      if (type === 0x64617461 && byteRate && size > 0)
        return Math.min(size, blob.size - i - 8) / byteRate
      i += 8 + size + (size % 2)
    }
  } catch {}
  return 0
}

function speechUnits(text) {
  const chars = [...text.trim()].length
  const words = text.trim().split(/\s+/u).filter(Boolean).length
  return Math.max(1, words, chars / 6)
}

function createReadBuffer(baseSeconds = 24) {
  const base = Math.max(1, Math.min(90, Number(baseSeconds) || 24))
  const generated = new Map()
  const failures = new Map()
  let target = base
  let secondsPerChar = null
  let warmGeneration = 0
  let warmRatio = 0
  let warmSamples = 0
  let uncached = 0
  let secondsPerUnit = null
  let underruns = 0
  function duration(item) {
    return item.duration || Math.max(0.5, item.characters *
      (secondsPerChar || item.secondsPerChar))
  }
  function estimate(range, rate) {
    return Math.max(0.5, range.units *
      (secondsPerUnit || 0.4 / rate))
  }
  function forecast(index, portions, rate) {
    let produced = 0
    let consumed = 0
    let required = 0
    // One warm sample can be noisy. Apply a modest safety margin, not
    // the cold-start latency or a blanket multiplication of the document.
    const ratio = warmSamples ? warmRatio * 1.08 : 1
    for (let i = index; i < portions.length; i++) {
      const seconds = generated.has(i)
        ? duration(generated.get(i)) : estimate(portions[i], rate)
      if (!generated.has(i)) {
        produced += Math.max(0.15, seconds * ratio)
        required = Math.max(required, produced - consumed)
      }
      consumed += seconds
    }
    return Math.max(0, required) + (index < portions.length ? 2 : 0)
  }
  return {
    generated, failures,
    get warmSamples() { return warmSamples },
    get warmRatio() { return warmRatio },
    estimate,
    forecast,
    seconds(index) {
      const item = generated.get(index)
      return item ? duration(item) : 0
    },
    get target() { return target },
    // This is a wall-clock deadline for recovery, not an audio-duration
    // target. Never postpone audible speech indefinitely for a slow model.
    get recoveryWaitMs() {
      return Math.min(6000, Math.max(1500, 1000 + 1000 * underruns,
        Math.round(warmGeneration * 1250)))
    },
    async measure(result, text, rate) {
      return {
        ...result,
        characters: Math.max(1, [...text.trim()].length),
        units: speechUnits(text),
        secondsPerChar: 1 / (14 * rate),
        duration: await wavDuration(result.blob),
      }
    },
    retain(item, elapsed) {
      generated.set(item.index, item)
      const seconds = duration(item)
      const synthesis = elapsed / 1000
      if (item.duration) {
        const sample = seconds / item.units
        secondsPerUnit = secondsPerUnit === null ? sample :
          secondsPerUnit * 0.7 + sample * 0.3
      }
      // Hits cost no inference; the first real request can include model
      // loading. Neither predicts steady-state synthesis throughput.
      if (item.cached || uncached++ === 0) return
      warmSamples++
      const ratio = synthesis / seconds
      warmRatio = warmSamples === 1 ? ratio :
        Math.max(ratio, warmRatio * 0.7 + ratio * 0.3)
      warmGeneration = warmGeneration
        ? warmGeneration * 0.7 + synthesis * 0.3 : synthesis
      target = Math.min(90, Math.max(target, base,
        warmGeneration * 2 + base / 2, base * synthesis / seconds))
    },
    metadata(index, seconds) {
      if (!Number.isFinite(seconds) || seconds <= 0) return
      const item = generated.get(index)
      if (!item) return
      const estimate = seconds / item.characters
      if (!item.duration) {
        secondsPerChar = secondsPerChar === null ? estimate :
          secondsPerChar * 0.7 + estimate * 0.3
      }
      if (!item.duration) {
        const sample = seconds / item.units
        secondsPerUnit = secondsPerUnit === null ? sample :
          secondsPerUnit * 0.7 + sample * 0.3
      }
      item.duration = seconds
    },
    underrun() {
      underruns++
      target = Math.min(90, Math.max(target * 1.5, target + base / 2))
    },
    contiguous(index, offset, portions) {
      let seconds = 0
      let next = index
      while (next < portions.length && generated.has(next)) {
        const range = portions[next]
        const remaining = next === index && offset != null
          ? 1 - (offset - range.start) / (range.end - range.start) : 1
        seconds += duration(generated.get(next)) *
          Math.max(0, Math.min(1, remaining))
        next++
      }
      return { seconds, next }
    },
    clear() {
      for (const item of generated.values()) item.controller.abort()
      generated.clear()
      failures.clear()
      target = base
      secondsPerChar = null
      warmGeneration = underruns = warmRatio = warmSamples = uncached = 0
      secondsPerUnit = null
    },
  }
}

export { createReadBuffer, wavDuration, speechUnits }
