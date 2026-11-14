// adapters/platform/browser-reader.js

import { prepareSpeechText, sourceWordAt, seekWordOffset } from './reader-text.js'

function normalizeLanguage(value) {
  return String(value || 'en-US').trim() || 'en-US'
}

function wordSpans(text, language) {
  try {
    const segmenter = new Intl.Segmenter(language, { granularity: 'word' })
    return Array.from(segmenter.segment(text))
      .filter(item => item.isWordLike)
      .map(item => ({ start: item.index,
        end: item.index + item.segment.length }))
  } catch {
    // Older engines: Unicode letters/numbers/marks and internal apostrophes.
    // No whitespace-only splitting or UTF-16 slicing through a word/surrogate.
    const words = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{M}\p{N}]+)*/gu
    return Array.from(text.matchAll(words), item => ({
      start: item.index, end: item.index + item[0].length,
    }))
  }
}

// The V1 reader used short native utterances. Bound the submitted text
// without changing the captured source or the absolute navigation offsets.
function portionEnd(text, offset) {
  const limit = Math.min(offset + 190, text.length)
  if (limit === text.length) return limit
  let end = limit
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end--
  const segment = text.slice(offset, end)
  // Prefer a complete paragraph or sentence over a mid-sentence split,
  // even if that makes the first utterance shorter. For unpunctuated
  // dictation, use the latest whole-word boundary.
  let natural = 0
  const boundaries =
    /[.!?…][”’"')\]]*(?=\s)|[。！？]|[\r\n\u2028\u2029]+/gu
  for (const match of segment.matchAll(boundaries)) {
    const boundary = match.index + match[0].length
    if (segment.slice(0, boundary).trim()) natural = boundary
  }
  let clause = 0
  for (const match of segment.matchAll(/[;:,](?=\s)/gu)) {
    if (match.index >= 109) clause = match.index + 1
  }
  let space = 0
  for (const match of segment.matchAll(/\s+/gu))
    space = match.index + match[0].length
  // Do not split a surrogate pair or submit a whitespace-only prefix.
  const chosen = natural || clause || space
  if (chosen && segment.slice(0, chosen).trim()) return offset + chosen
  return end
}

function createBrowserReader({
  synthesis = globalThis.speechSynthesis,
  Utterance = globalThis.SpeechSynthesisUtterance,
  lang = 'en-US',
  voice = null,
  rate,
  pitch,
  volume,
  onChange,
  now = Date.now,
  schedule = (callback, delay) => setTimeout(callback, delay),
  clearScheduled = id => clearTimeout(id),
} = {}) {
  const supported = Boolean(synthesis && typeof Utterance === 'function' &&
    ['speak', 'cancel', 'pause', 'resume'].every(name =>
      typeof synthesis[name] === 'function'))
  const listeners = new Set(
    typeof onChange === 'function' ? [onChange] : [])
  let status = 'idle'
  let progress = 0
  let source = ''
  let sourceOffsets = null
  let speechEnd = 0
  let words = []
  let settings = {}
  let position = 0
  let boundaryAvailable = false
  let paused = false
  let flight = null
  let error = null
  let token = 0
  let disposed = false
  let ticker = null
  let anchor = 0
  let anchorAt = 0

  function stopTicker() {
    if (ticker !== null) clearScheduled(ticker)
    ticker = null
  }

  // Approximate speech position without changing the native audio path.
  // Native word boundaries reanchor the estimate when available.
  function updateEstimate() {
    if (paused || !['reading', 'queued'].includes(status) ||
        !words.length || anchorAt === 0) return
    const elapsed = Math.max(0, now() - anchorAt)
    const units = source.length / words.length
    const speed = Math.max(0.5, Number(settings.rate) || 1)
    const estimate = anchor + Math.floor(elapsed / (375 / speed) * units)
    const end = flight?.end ?? source.length
    position = Math.max(position, Math.min(end - 1, estimate))
    progress = Math.max(1, Math.round(position / source.length * 100))
    notify()
  }

  function observe(own) {
    stopTicker()
    const run = () => {
      ticker = null
      if (!current(own) || paused || status === 'idle') return
      // Some voices never issue onstart. Observe but do not control audio.
      if (synthesis.speaking === true && status === 'queued') {
        status = 'reading'
        anchor = position
        anchorAt = now()
        if (!progress) progress = 1
        notify()
      }
      updateEstimate()
      ticker = schedule(run, 250)
      ticker?.unref?.()
    }
    ticker = schedule(run, 250)
    ticker?.unref?.()
  }

  function snapshot() {
    const canSkip = supported && !disposed && status !== 'idle' &&
      words.length > 0
    return {
      supported,
      status,
      progress,
      textLength: source.length,
      position,
      boundaryAvailable,
      canSeek: Boolean(canSkip),
      sourceWord: ['reading', 'paused'].includes(status)
        ? sourceWordAt(words, position, sourceOffsets) : null,
      canSkipBack: Boolean(canSkip),
      canSkipForward: Boolean(canSkip && position < source.length),
      error,
    }
  }

  function notify() {
    const value = snapshot()
    for (const listener of listeners) listener(value)
  }

  function current(own) {
    return !disposed && own === token
  }

  function cancel() {
    if (!supported) return true
    try {
      synthesis.cancel()
      return true
    } catch {
      return false
    }
  }

  function reset() {
    stopTicker()
    token += 1
    flight = null
    cancel()
    status = 'idle'
    progress = position = 0
    source = ''
    sourceOffsets = null
    speechEnd = 0
    words = []
    settings = {}
    boundaryAvailable = paused = false
    error = null
    notify()
  }

  function stop() {
    if (disposed) return false
    reset()
    return true
  }

  function fail(own, cause) {
    if (!current(own)) return false
    stopTicker()
    token += 1
    flight = null
    // An actual native error is not successful reading. Keep the controls
    // visible so the user can Reset or explicitly retry using Resume.
    status = 'paused'
    paused = true
    error = cause?.error || cause?.code || cause?.message ||
      cause?.name || 'speech-error'
    notify()
    return false
  }

  function finish() {
    stopTicker()
    token += 1
    flight = null
    status = 'idle'
    paused = false
    position = source.length
    progress = 100
    notify()
  }

  function submit(item) {
    if (!current(item.own) || paused || flight !== item) return false
    item.submitted = true
    item.submittedAt = now()
    try {
      synthesis.speak(item.utterance)
      if (current(item.own) && flight === item) observe(item.own)
      return true
    } catch (cause) {
      return fail(item.own, cause)
    }
  }

  function startFrom(offset, hold = false, replace = true) {
    stopTicker()
    anchorAt = 0
    const own = ++token
    flight = null
    // Fence before cancel: engines may synchronously emit end/error here.
    if (replace && !cancel()) return fail(own, { code: 'cancel-failed' })
    position = offset
    progress = source.length ? Math.round(offset / source.length * 100) : 0
    error = null
    paused = hold
    if (offset >= speechEnd) {
      finish()
      return true
    }
    try {
      // Avoid sending a silence-only range; retain all original offsets.
      let end = portionEnd(source, offset)
      while (end < speechEnd && !source.slice(offset, end).trim()) {
        offset = end
        end = portionEnd(source, offset)
      }
      if (offset >= speechEnd) {
        finish()
        return true
      }
      position = offset
      progress = Math.round(offset / source.length * 100)
      const utterance = new Utterance(source.slice(offset, end))
      Object.assign(utterance, settings)
      const item = { utterance, own, end, submitted: false, started: false,
        submittedAt: null, lastBoundary: -1 }
      flight = item
      const live = () => current(own) && flight === item && item.submitted
      utterance.onstart = () => {
        if (!live()) return
        item.started = true
        status = paused ? 'paused' : 'reading'
        anchor = position
        anchorAt = now()
        if (!paused && source.length && progress === 0) progress = 1
        notify()
      }
      utterance.onboundary = event => {
        if (!live()) return
        const index = event?.charIndex
        if (!Number.isInteger(index) || index < 0 ||
            index > utterance.text.length || index < item.lastBoundary) return
        item.lastBoundary = index
        boundaryAvailable = true
        position = offset + index
        anchor = position
        anchorAt = now()
        progress = Math.round(position / source.length * 100)
        if (!paused) status = 'reading'
        notify()
      }
      utterance.onpause = () => {
        if (!live() || !paused) return
        stopTicker()
        status = 'paused'
        notify()
      }
      utterance.onresume = () => {
        if (!live() || paused) return
        item.started = true
        status = 'reading'
        anchor = position
        anchorAt = now()
        notify()
        observe(own)
      }
      utterance.onend = () => {
        if (!live()) return
        // A long passage cannot be audibly read in a few milliseconds.
        // An early Chrome end must not silently collapse the toolbar.
        const premature = utterance.text.length >= 70 &&
          item.submittedAt !== null &&
          now() - item.submittedAt < 300
        if (premature) {
          fail(own, { code: 'speech-ended-too-soon' })
          return
        }
        // Retire this exact chunk before advancing. Natural continuation
        // never cancels the native queue or switches the selected voice.
        if (end >= speechEnd) finish()
        else startFrom(end, paused, false)
      }
      utterance.onerror = event => {
        if (live()) fail(own, event)
      }
      status = hold ? 'paused' : 'queued'
      notify()
      if (!current(own)) return false
      // Do not enqueue a replacement while paused: some voices briefly speak
      // a newly queued utterance despite the synthesis object's pause flag.
      if (hold) return true
      if (synthesis.paused) synthesis.resume()
      return submit(item)
    } catch (cause) {
      return fail(own, cause)
    }
  }

  function read(value, {
    language, voice: selectedVoice, rate: selectedRate,
    markdown = true, codeBlocks = 'omit',
  } = {}) {
    if (!supported || disposed) return false
    const prepared = prepareSpeechText(value, { markdown, codeBlocks })
    const { text } = prepared
    if (!text.trim()) {
      stop()
      return false
    }
    const selectedLanguage = language === undefined ? lang : language
    settings = {
      lang: normalizeLanguage(typeof selectedLanguage === 'function'
        ? selectedLanguage() : selectedLanguage),
    }
    const chosenVoice = selectedVoice === undefined ? voice : selectedVoice
    if (chosenVoice) settings.voice = chosenVoice
    const speed = selectedRate === undefined ? rate : selectedRate
    if (Number.isFinite(speed)) {
      settings.rate = Math.max(0.5, Math.min(2, speed))
    }
    if (Number.isFinite(pitch)) settings.pitch = pitch
    if (Number.isFinite(volume)) settings.volume = volume
    source = text
    sourceOffsets = prepared.sourceOffsets
    speechEnd = text.trimEnd().length
    words = wordSpans(text, settings.lang)
    boundaryAvailable = false
    return startFrom(0)
  }

  function seek(percent) {
    if (!snapshot().canSeek) return false
    const offset = seekWordOffset(words, source.length, percent)
    return offset === null ? false : startFrom(offset, paused)
  }

  function skipWords(count) {
    if (count !== -5 && count !== 5) return false
    return skipByWords(count)
  }
  function skipByWords(count) {
    if (!Number.isSafeInteger(count) || count === 0) return false
    const state = snapshot()
    if (count < 0 ? !state.canSkipBack : !state.canSkipForward) return false
    // A punctuation/space boundary belongs to the next word. Within a word,
    // use that whole word, never a suffix fragment. Indices remain UTF-16.
    const index = words.findIndex(word => word.end > position)
    const target = Math.max(0, (index < 0 ? words.length : index) + count)
    const offset = target === 0 ? 0 : words[target]?.start ?? source.length
    if (offset === position && !(count < 0 && offset === 0)) return false
    return startFrom(offset, paused)
  }

  function skipSeconds(seconds) {
    if (!Number.isFinite(seconds) || !seconds) return false
    const count = Math.round(seconds * (Number(settings.rate) || 1) / 0.375)
    return skipByWords(count || Math.sign(seconds))
  }

  function pause() {
    if (!supported || disposed ||
        !['queued', 'reading'].includes(status)) return false
    updateEstimate()
    // Native pause can keep Chrome's tab-audio indicator active. Cancel the
    // utterance instead, retaining a whole-word anchor for an explicit Resume.
    const word = words.find(item => item.end > position)
    return startFrom(word?.start ?? position, true)
  }

  function resume() {
    if (!supported || disposed || status !== 'paused') return false
    return startFrom(position)
  }

  return {
    get supported() { return supported },
    get status() { return status },
    get progress() { return progress },
    snapshot,
    voices() {
      if (!supported || typeof synthesis.getVoices !== 'function') return []
      return synthesis.getVoices().filter(item => item?.voiceURI && item?.lang)
    },
    read,
    skipWords, skipSeconds,
    seek,
    pause,
    resume,
    stop,
    dispose() {
      if (disposed) return
      disposed = true
      listeners.clear()
      reset()
    },
    subscribe(listener) {
      if (!disposed) listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
  }
}

export { createBrowserReader, wordSpans }
