// adapters/platform/api-reader.js

import { timeOffset } from './reader-timeline.js'
// Explicit user-configured OpenAI-compatible audio/speech TTS endpoint.
// It never installs or starts a model service and never retries remotely.
import { wordSpans } from './browser-reader.js'
import { createSpeechCache } from './speech-cache.js'
import { createReaderCache } from './reader-cache.js'
import { PlaybackSignal } from './playback-signal.js'
import { createReadBuffer, speechUnits } from './reader-buffer.js'
import { prepareSpeechText, sourceWordAt, seekWordOffset } from './reader-text.js'
import { createAudioGenerator, createCacheResult } from './reader-generate.js'
import {
  speechConfig,
  speechEndpoint,
  waitFor,
  playbackError,
  speechPortions,
  paragraphRanges,
} from './reader-request.js'

function createApiReader({
  fetchRequest = globalThis.fetch,
  synthesize = null,
  portionLimits = undefined,
  bufferSeconds = 24,
  mode: defaultMode = 'continuous',
  AudioCtor = globalThis.Audio,
  AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
  createUrl = blob => URL.createObjectURL(blob),
  revokeUrl = url => URL.revokeObjectURL(url),
  cache = createSpeechCache(),
  onChange,
} = {}) {
  const supported = (typeof synthesize === 'function' ||
    typeof fetchRequest === 'function') &&
    typeof AudioCtor === 'function'
  const listeners = new Set(typeof onChange === 'function' ? [onChange] : [])
  let status = 'idle'
  let phase = null
  let phaseStartedAt = null
  let error = null
  let source = ''
  let sourceOffsets = null
  let words = []
  let portions = []
  let options = null
  let position = 0
  let progress = 0
  let seekable = false
  let paused = false
  let current = null
  const buffer = createReadBuffer(bufferSeconds)
  const memory = createReaderCache()
  let cacheIdentity = null
  let planKey = null
  let lastPlan = null
  let replayPlan = false
  const noticeClips = new Map()
  const sessionNotices = new Map()
  let initialSeconds = 12
  let generation = null
  let wanted = null
  let recoveryTimer = null
  let firstRead = null
  let audioSignal = null
  let token = 0
  let navigation = 0
  let disposed = false

  function snapshot() {
    const canSkip = supported && !disposed && status !== 'idle' &&
      seekable && words.length > 0
    let generatedAudio = null
    if (phase === 'generating' && options) {
      let ready = 0
      let total = 0
      for (const [index, range] of portions.entries()) {
        const seconds = buffer.seconds(index)
        ready += seconds
        total += seconds || buffer.estimate(range, options.payload.speed)
      }
      generatedAudio = { ready, total }
    }
    let reserve = null
    if (wanted?.gate && options?.mode === 'continuous' &&
        buffer.warmSamples > 0) {
      const ready = buffer.contiguous(wanted.index, wanted.offset, portions)
      reserve = { ready: ready.seconds, required: startupReserve(ready) }
    }
    return {
      supported, status, phase, phaseStartedAt, progress, reserve,
      generatedAudio, mode: options?.mode || null, canSeek: Boolean(canSkip),
      sourceWord: ['reading', 'paused'].includes(status)
        ? sourceWordAt(words, position, sourceOffsets) : null,
      textLength: source.length, position,
      boundaryAvailable: false,
      signalMode: audioSignal?.available ? 'audio' : 'activity',
      canSkipBack: Boolean(canSkip),
      canSkipForward: Boolean(canSkip && position < source.length),
      error,
    }
  }

  function setPhase(value) {
    if (phase === value) return
    phase = value
    phaseStartedAt = value ? Date.now() : null
  }

  function notify() {
    const value = snapshot()
    for (const listener of listeners) listener(value)
  }

  function live(own) {
    return own === token && !disposed && options !== null
  }

  function owns(own, item) {
    return live(own) && current === item
  }

  function settleFirst(value) {
    const settle = firstRead
    firstRead = null
    settle?.(value)
  }

  function setPosition(value) {
    position = Math.max(0, Math.min(source.length, value))
    progress = source.length
      ? Math.min(99, Math.round(position / source.length * 100)) : 0
  }

  function releaseCurrent() {
    const item = current
    current = null
    if (!item) return
    item.controller.abort()
    const player = item.player
    if (player) {
      player.onplay = player.onplaying = player.onpause = null
      player.ontimeupdate = player.onended = player.onerror = null
      player.onloadedmetadata = null
      try { player.pause() } catch {}
    }
    audioSignal?.detach()
    try {
      if (typeof player?.removeAttribute === 'function') {
        player.removeAttribute('src')
        player.load?.()
      }
    } catch {}
    if (item.resource) revokeUrl(item.resource)
  }

  function clearRecovery() {
    if (recoveryTimer !== null) clearTimeout(recoveryTimer)
    recoveryTimer = null
  }

  function release() {
    if (planKey && options && portions.length)
      lastPlan = { key: planKey, portions: portions.map(range => ({ ...range })) }
    planKey = null
    replayPlan = false
    clearRecovery()
    const job = generation
    generation = null
    job?.controller.abort()
    buffer.clear()
    sessionNotices.clear()
    wanted = null
    releaseCurrent()
    audioSignal?.dispose()
    audioSignal = null
    options = null
    portions = []
    settleFirst(false)
  }

  function stop() {
    if (disposed) return false
    token += 1
    release()
    status = 'idle'
    setPhase(null)
    error = null
    source = ''
    sourceOffsets = null
    words = []
    seekable = paused = false
    progress = position = 0
    notify()
    return true
  }

  function fail(own, cause) {
    if (own !== token || disposed) return false
    token += 1
    release()
    status = 'idle'
    setPhase(null)
    error = cause?.message || 'Local TTS unavailable'
    notify()
    return false
  }

  function complete(own) {
    if (!live(own)) return false
    token += 1
    release()
    status = 'idle'
    setPhase(null)
    position = source.length
    progress = 100
    notify()
    return true
  }

  function playing(own, item) {
    if (!owns(own, item) || paused) return false
    const changed = status !== 'reading' || phase !== 'playing'
    status = 'reading'
    setPhase('playing')
    progress = Math.max(1, progress)
    settleFirst(true)
    if (changed) notify()
    pump()
    return owns(own, item)
  }

  function markPaused(own, item) {
    if (!owns(own, item)) return false
    if (paused && status === 'paused') return true
    if (!paused) item.playVersion++
    paused = true
    status = 'paused'
    setPhase('paused')
    audioSignal?.pause()
    notify()
    return true
  }

  function updatePosition(own, item) {
    if (!owns(own, item) || !item.duration ||
        !Number.isFinite(item.player.currentTime)) return
    const fraction = Math.max(0,
      Math.min(1, item.player.currentTime / item.duration))
    setPosition(item.range.start + Math.floor(
      fraction * (item.range.end - item.range.start),
    ))
    notify()
    pump()
  }

  const cacheResult = createCacheResult(cache)

  function failPlayer(own, item, cause) {
    if (!owns(own, item)) return false
    if ((item.cacheKey || item.memoryKey) && cause?.name !== 'NotAllowedError' &&
        (cause?.name === 'NotSupportedError' ||
          [2, 3, 4].includes(cause?.code))) {
      memory.delete(item.memoryKey)
      if (item.cacheKey) void cacheResult('delete', item.cacheKey)
    }
    return fail(own, playbackError(cause))
  }

  function startPlayer(own, item) {
    if (!owns(own, item) || paused) return false
    const attempt = ++item.playVersion
    status = 'queued'
    setPhase('starting')
    notify()
    try {
      void waitFor(item.player.play(), item.controller.signal).then(() => {
        if (attempt !== item.playVersion) return
        if (playing(own, item)) audioSignal?.attach(item.player)
      }, cause => {
        if (attempt === item.playVersion && owns(own, item) && !paused)
          failPlayer(own, item, cause)
      })
      return true
    } catch (cause) {
      return failPlayer(own, item, cause)
    }
  }

  function paragraphEnd(index) {
    const group = portions[index]?.paragraph
    while (index < portions.length && portions[index].paragraph === group)
      index++
    return index
  }

  function activate(own, next, target) {
    if (!live(own) || wanted !== target) return
    clearRecovery()
    wanted = null
    const range = portions[target.index]
    const item = {
      index: target.index,
      range,
      offset: Math.max(range.start, Math.min(range.end, target.offset)),
      duration: 0,
      resource: '',
      player: null,
      playVersion: 0,
      controller: new AbortController(),
      cacheKey: next.cacheKey,
      memoryKey: next.memoryKey,
    }
    current = item
    setPosition(item.offset)
    status = paused ? 'paused' : 'queued'
    setPhase(paused ? 'paused' : 'starting')
    try {
      item.resource = createUrl(next.blob)
      item.player = new AudioCtor(item.resource)
      const player = item.player
      player.onplaying = () => { playing(own, item) }
      player.onpause = () => {
        // Natural completion fires pause before ended, without user intent.
        if (!player.ended) markPaused(own, item)
      }
      player.ontimeupdate = () => { updatePosition(own, item) }
      player.onloadedmetadata = () => {
        if (!owns(own, item)) return
        item.duration = Number.isFinite(player.duration) ? player.duration : 0
        if (item.duration > 0) {
          buffer.metadata(item.index, item.duration)
          seekable = true
          if (item.offset !== null) {
            player.currentTime = (item.offset - range.start) /
              (range.end - range.start) * item.duration
            item.offset = null
          }
        }
        audioSignal?.attach(player)
        notify()
      }
      player.onended = () => {
        if (!owns(own, item)) return
        if (item.index === portions.length - 1) {
          complete(own)
          return
        }
        setPosition(range.end)
        const nextIndex = item.index + 1
        const paragraph = options.mode === 'paragraph'
        const buffering = paragraph
          ? buffer.contiguous(nextIndex, null, portions).next <
            paragraphEnd(nextIndex)
          : !buffer.generated.has(nextIndex)
        if (buffering && !paragraph && !buffer.failures.has(nextIndex))
          buffer.underrun()
        wanted = {
          resumeBy: buffering && !paragraph && options.mode !== 'complete'
            ? Date.now() + buffer.recoveryWaitMs : null,
          gate: buffering,
          index: item.index + 1,
          offset: portions[item.index + 1].start,
        }
        status = paused ? 'paused' : 'queued'
        setPhase(paused ? 'paused' : buffering ? 'generating' : 'starting')
        releaseCurrent()
        if (buffering || paused) notify()
        pump()
      }
      player.onerror = () => {
        failPlayer(own, item, player.error)
      }
      notify()
      if (!paused) startPlayer(own, item)
    } catch (cause) {
      failPlayer(own, item, cause)
    }
  }

  const generate = createAudioGenerator({
    cache,
    cacheResult,
    memory,
    live,
    currentGeneration: () => generation,
    fetchRequest, synthesize,
  })

  function splitRange(index, lead) {
    const range = portions[index]
    if (range.notice) return 0
    const cost = buffer.estimate(range, options.payload.speed) *
      buffer.warmRatio * 1.08
    if (cost <= lead - 2 || cost <= 0 || lead <= 2) return 0
    const cap = Math.floor((range.end - range.start) * (lead - 2) / cost)
    if (cap < 80 || cap >= range.end - range.start) return 0
    const chunks = speechPortions(source.slice(range.start, range.end), {
      limit: cap, minimum: Math.floor(cap * 0.7),
    })
    if (chunks.length < 2) return 0
    portions.splice(index, 1, ...chunks.map(chunk => {
      const start = range.start + chunk.start
      const end = range.start + chunk.end
      return { start, end, units: speechUnits(source.slice(start, end)) }
    }))
    return chunks.length - 1
  }

  function canShape(index) {
    return !replayPlan && options.mode === 'continuous' &&
      options.chunking === 'balanced' &&
      buffer.warmSamples > 0 && buffer.warmRatio < 0.92 &&
      ![...buffer.generated.keys()].some(i => i >= index) &&
      ![...buffer.failures.keys()].some(i => i >= index)
  }

  function splitForLead(index) {
    if (!current || !canShape(index)) return
    const future = buffer.contiguous(current.index + 1, null, portions)
    const lead = Math.max(0, current.duration -
      (current.player.currentTime || 0)) + future.seconds
    splitRange(index, lead)
  }

  // Once a steady-state measurement is available, avoid choosing later jobs
  // longer than the initial playable lead can cover. Only unrequested
  // portions can move; generated ranges and their cache indices stay fixed.
  function shapeStartup(ready) {
    if (generation || ready.seconds < initialSeconds ||
        !canShape(ready.next)) return
    for (let i = ready.next; i < portions.length; i++)
      i += splitRange(i, ready.seconds)
  }

  function requestPortion(index) {
    if (generation || !options || disposed) return
    splitForLead(index)
    const range = portions[index]
    const startedAt = Date.now()
    const job = {
      own: token,
      index,
      navigation,
      controller: new AbortController(),
    }
    generation = job
    const text = source.slice(range.start, range.end)
    const rate = options.payload.speed
    const noticeKey = range.notice ? JSON.stringify([
      options.url, options.payload, text,
    ]) : null
    const notices = options.apiKey ? sessionNotices : noticeClips
    const existing = noticeKey && notices.get(noticeKey)
    const request = existing ? Promise.resolve({
      index, blob: existing, controller: job.controller, cached: true,
    }) : generate(job, options, text)
    void request.then(async result => {
      if (!live(job.own) || generation !== job) return
      const item = result && !result.error
        ? await buffer.measure(result, text, rate) : null
      if (!live(job.own) || generation !== job) return
      generation = null
      if (item) {
        buffer.retain(item, Date.now() - startedAt)
        if (noticeKey && !existing) {
          if (notices.size >= 8) notices.delete(notices.keys().next().value)
          notices.set(noticeKey, item.blob)
        }
      } else if (result?.error) {
        result.controller.abort()
        if (job.navigation === navigation)
          buffer.failures.set(index, result.error)
      }
      if (wanted?.gate) notify()
      pump()
    })
  }

  function startupReserve(ready) {
    // The forecast is useful for sizing lookahead, not permission to
    // postpone playback for the entire remaining document.
    return Math.max(initialSeconds, Math.min(initialSeconds * 2,
      buffer.forecast(ready.next, portions, options.payload.speed)))
  }

  function pump() {
    if (!options || disposed || status === 'idle') return
    if (wanted) {
      const target = wanted
      const next = buffer.generated.get(target.index)
      const failure = buffer.failures.get(target.index)
      if (failure) {
        fail(token, failure)
        return
      }
      const ready = buffer.contiguous(target.index, target.offset, portions)
      if (target.gate) shapeStartup(ready)
      const paragraph = options.mode === 'paragraph'
      const end = paragraph ? paragraphEnd(target.index) : portions.length
      if ((options.mode === 'complete' || paragraph && ready.next < end) &&
          buffer.failures.has(ready.next)) {
        fail(token, buffer.failures.get(ready.next))
        return
      }
      const tailReady = ready.next >= end ||
        !paragraph && buffer.failures.has(ready.next)
      const continuousReady = ready.seconds >= startupReserve(ready) ||
        (target.resumeBy != null && Date.now() >= target.resumeBy)
      const canStart = !target.gate || tailReady ||
        (options.mode === 'continuous' ? continuousReady :
          options.mode === 'progressive' &&
          (!target.resumeBy || Date.now() >= target.resumeBy ||
            ready.seconds >= buffer.target))
      if (next && canStart) {
        activate(token, next, target)
        return
      }
      // While recovering, give a fast generator time to build more reserve,
      // but play the available audio at the deadline even if the next job
      // is still running. A cold or slow model must not cause extra silence.
      if (!paused && next && recoveryTimer === null && target.resumeBy != null) {
        const own = token
        recoveryTimer = setTimeout(() => {
          recoveryTimer = null
          if (live(own) && wanted === target) pump()
        }, Math.max(0, target.resumeBy - Date.now()))
      }
      if (!paused && !generation && ready.next < portions.length)
        requestPortion(ready.next)
      return
    }
    if (current && status === 'reading' && !paused && !generation) {
      const ready = buffer.contiguous(current.index + 1, null, portions)
      if (options.mode === 'paragraph') {
        // Prefetch one whole following paragraph, not the whole document.
        const end = paragraphEnd(paragraphEnd(current.index))
        if (ready.next < end && !buffer.failures.has(ready.next))
          requestPortion(ready.next)
        return
      }
      const desired = options.mode === 'continuous' ?
        Math.max(buffer.target, Math.min(90, buffer.forecast(ready.next,
          portions, options.payload.speed))) : buffer.target
      if (ready.seconds < desired && ready.next < portions.length &&
          !buffer.failures.has(ready.next)) requestPortion(ready.next)
    }
  }

  async function read(value, {
    endpoint, model, voice = '', rate = 1, responseFormat = 'mp3',
    apiKey = '', mode = defaultMode, chunking = 'balanced',
    markdown = true, codeBlocks = 'omit', startupSeconds = 12,
    startupWaitMs: maxStartupWait = 20000,
  } = {}) {
    if (!supported || disposed) return false
    stop()
    const prepared = prepareSpeechText(value, { markdown, codeBlocks, omitEmoji: true })
    const text = prepared.text
    if (!text.trim()) return false
    const own = ++token
    let config
    try {
      config = speechConfig({ endpoint, model, voice, rate,
        responseFormat, apiKey }, Boolean(synthesize))
    } catch (cause) {
      return fail(own, cause)
    }
    source = text
    sourceOffsets = prepared.sourceOffsets
    words = wordSpans(source)
    if (!['continuous', 'progressive', 'paragraph', 'complete'].includes(mode))
      return fail(own, new Error('Unknown read-aloud playback mode'))
    if (!['balanced', 'paragraph', 'largest'].includes(chunking))
      return fail(own, new Error('Unknown read-aloud chunk strategy'))
    const limits = { ...portionLimits, strategy: chunking,
      ...(mode === 'continuous' && chunking === 'balanced'
        ? { probeCount: 2 } : {}),
      ...(chunking === 'largest' || ['paragraph', 'complete'].includes(mode)
        ? { probeCount: 0 } : {}) }
    const ranges = mode === 'paragraph'
      ? paragraphRanges(source, prepared.ranges) : prepared.ranges
    portions = ranges.flatMap((range, paragraph) => {
      const chunks = range.notice ? [{ start: 0, end: range.end - range.start }]
        : speechPortions(source.slice(range.start, range.end), limits)
      return chunks.map(chunk => {
        const start = range.start + chunk.start
        const end = range.start + chunk.end
        return { start, end, notice: range.notice, paragraph,
          units: speechUnits(source.slice(start, end)) }
      })
    })
    if (!portions.length) return fail(own, new Error('No speakable text'))
    const identity = config.apiKey ? null :
      JSON.stringify([config.url, config.payload])
    if (identity !== cacheIdentity) clearCache()
    cacheIdentity = identity
    planKey = identity && JSON.stringify([
      identity, source, prepared.ranges, mode, chunking,
    ])
    replayPlan = Boolean(planKey && lastPlan?.key === planKey)
    if (replayPlan)
      portions = lastPlan.portions.map(range => ({ ...range }))
    initialSeconds = Math.max(1, Math.min(60, Number(startupSeconds) || 12))
    const startupWaitMs = Math.max(0, Math.min(60000,
      Number.isFinite(maxStartupWait) ? maxStartupWait : 20000))
    options = { ...config, mode, chunking }
    navigation = 0
    wanted = { index: 0, offset: portions[0].start,
      gate: mode !== 'progressive',
      resumeBy: mode === 'continuous' ? Date.now() + startupWaitMs : null }
    const result = new Promise(resolve => { firstRead = resolve })
    status = 'queued'
    setPhase('generating')
    const prototype = AudioCtor.prototype
    const canCapture = typeof prototype?.captureStream === 'function' ||
      typeof prototype?.mozCaptureStream === 'function'
    if (canCapture && typeof AudioContextCtor === 'function') {
      try {
        // Resume during the Read action, before the synthesis request awaits.
        audioSignal = new PlaybackSignal({
          AudioContextCtor,
          onChange: () => {
            if (live(own)) notify()
          },
        })
      } catch {}
    }
    notify()
    pump()
    return result
  }

  function pause() {
    if (!options || disposed ||
        !['queued', 'reading'].includes(status)) return false
    if (current) {
      const item = current
      markPaused(token, item)
      item.player.pause()
    } else {
      paused = true
      status = 'paused'
      setPhase('paused')
      clearRecovery()
      audioSignal?.pause()
      notify()
    }
    return true
  }

  function resume() {
    if (status !== 'paused' || disposed || !options) return false
    paused = false
    audioSignal?.resume()
    if (current) return startPlayer(token, current)
    status = 'queued'
    setPhase('generating')
    notify()
    pump()
    return true
  }

  function readSignal() {
    if (disposed || status !== 'reading') return null
    return audioSignal?.read() || null
  }

  function skipWords(count) {
    if (count !== -5 && count !== 5) return false
    if (!snapshot().canSkipBack) return false
    const index = words.findIndex(word => word.end > position)
    const target = Math.max(0, (index < 0 ? words.length : index) + count)
    const offset = target === 0 ? 0 : words[target]?.start ?? source.length
    if (offset === position && count > 0) return false
    return seekOffset(offset)
  }

  function skipSeconds(seconds) {
    if (!Number.isFinite(seconds) || !seconds || !snapshot().canSeek)
      return false
    const speed = options.payload.speed
    const offset = timeOffset({ portions, position, current, seconds,
      length: source.length, durations: portions.map((range, index) =>
        buffer.seconds(index) || buffer.estimate(range, speed)) })
    return offset === null ? false : seekOffset(offset)
  }

  function seek(percent) {
    if (!snapshot().canSeek) return false
    const offset = seekWordOffset(words, source.length, percent)
    return offset === null ? false : seekOffset(offset)
  }

  function seekOffset(offset) {
    navigation++
    clearRecovery()
    buffer.failures.clear()
    if (offset >= source.length) return complete(token)
    setPosition(offset)
    if (current && offset >= current.range.start &&
        offset < current.range.end) {
      if (current.duration > 0) {
        current.player.currentTime = (offset - current.range.start) /
          (current.range.end - current.range.start) * current.duration
      } else current.offset = offset
      notify()
      pump()
      return true
    }
    const part = portions.findIndex(portion => portion.end > offset)
    wanted = { index: part < 0 ? portions.length - 1 : part, offset,
      gate: options.mode === 'paragraph' }
    status = paused ? 'paused' : 'queued'
    setPhase(paused ? 'paused' : 'generating')
    releaseCurrent()
    notify()
    pump()
    return true
  }

  function clearCache() {
    memory.clear()
    noticeClips.clear()
    cacheIdentity = planKey = lastPlan = null
    replayPlan = false
  }

  return {
    clearCache,
    get supported() { return supported },
    get status() { return status },
    get progress() { return progress },
    snapshot, read, pause, resume, stop, skipWords, skipSeconds, seek, readSignal,
    voices: () => [],
    subscribe(listener) {
      if (!disposed) listeners.add(listener)
      listener(snapshot())
      return () => listeners.delete(listener)
    },
    dispose() {
      if (disposed) return
      stop()
      disposed = true
      listeners.clear()
      clearCache()
    },
  }
}

export { speechEndpoint, createApiReader }
