// adapters/recognition/web-speech.js

import { TextActivitySignal } from '../../lib/speech/text-activity-signal.js'
import { MicrophoneRequest } from './microphone.js'

function recognitionConstructor(browser = globalThis) {
  return [browser?.SpeechRecognition, browser?.webkitSpeechRecognition]
    .find(value => typeof value === 'function') || null
}

function supportsWebSpeech(browser = globalThis) {
  return typeof recognitionConstructor(browser) === 'function'
}

function normalizeLanguage(value) {
  return String(value || 'en-US').trim() || 'en-US'
}

// A leaked sequence marker separates phrases. Removing it must never
// join two unrelated words into a command such as "send draft".
function transcript(raw) {
  if (!/<\/?s>/i.test(raw)) return { text: raw }
  const fragments = raw.split(/<\/?s>/i)
    .map(part => part.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const text = fragments.join(' ')
  return fragments.length > 1 ? { text, fragments } : { text }
}

function stopTracks(stream) {
  for (const track of stream?.getTracks?.() || []) {
    try { track.stop() } catch {}
  }
}

// Keep the real capture lifetime across native recognizer restarts. The
// intent ends only on explicit Stop, provider change or session disposal.
function retainMicrophone(request, intent) {
  const controller = new AbortController()
  let stream = null
  const release = () => {
    if (controller.signal.aborted) return
    controller.abort()
    intent?.removeEventListener('abort', release)
    stopTracks(stream)
    stream = null
  }
  intent?.addEventListener('abort', release, { once: true })
  if (intent?.aborted) release()
  const ready = request.acquire({ audio: true }, {
    signal: controller.signal, captureSignal: controller.signal,
  }).then(granted => {
    if (controller.signal.aborted) {
      stopTracks(granted)
      return
    }
    stream = granted
  })
  return { intent, signal: controller.signal, ready, release }
}

function createWebSpeechProvider({
  browser = globalThis,
  language = () => 'en-US',
  now = () => Date.now(),
} = {}) {
  const Recognition = recognitionConstructor(browser)
  const getUserMedia = browser?.navigator?.mediaDevices?.getUserMedia
    ?.bind(browser.navigator.mediaDevices)
  const microphone = new MicrophoneRequest(getUserMedia)
  let capture = null
  const configuredLanguage = typeof language === 'function'
    ? language : () => language
  let serial = 0
  let serviceStarted = false
  let currentActivity = null
  let diagnostics = null
  const clock = () => browser.performance?.now?.() ?? Date.now()
  const duration = value => Math.round(value * 10) / 10
  function readDiagnostics() {
    return diagnostics ? { ...diagnostics } : null
  }

  return {
    id: 'web-speech',
    label: 'Browser',
    simulation: false,
    // Continuous recognition can legitimately remain silent for hours.
    // A result watchdog aborts queued audio before Chrome can deliver it.
    // Native end/error and startup timeout still drive recovery.
    timeouts: { start: 10000, result: 0, stop: 2000 },
    capabilities: {
      local: false, sendsAudio: true, interim: true,
      available: Boolean(Recognition && getUserMedia), permission: 'browser',
    },
    readDiagnostics,
    readSignal() { return currentActivity?.read() ?? null },
    create(context) {
      if (!Recognition || !getUserMedia) {
        const error = new Error('Web Speech recognition is unavailable')
        error.code = 'unavailable'
        throw error
      }
      const run = ++serial
      const stats = {
        run, events: 0, finals: 0, pending: 0,
        lastDispatchMs: null, lastHandlerMs: null,
        maxHandlerMs: 0, lastGapMs: null, ending: null,
      }
      diagnostics = stats
      let lastCallback = null
      const controller = context.signal
      const intent = context.captureSignal || controller
      let lease = null
      const delivered = new Set()
      const pending = new Map()
      let recognition = null
      let active = false
      let disposed = false
      let token = 0
      const activity = new TextActivitySignal({ now })
      let captureOpen = false
      let captureEnded = false
      let soundObserved = false

      function live(own) {
        return active && !disposed && own === token && !controller?.aborted &&
          !intent?.aborted && !lease?.signal.aborted
      }

      function visual(own) {
        return live(own) && currentActivity === activity
      }

      function clearActivity() {
        captureOpen = false
        activity.clear()
        if (currentActivity === activity) currentActivity = null
      }

      function halt(method) {
        try { recognition?.[method]?.() } catch {}
      }

      function abort() {
        const wasActive = active
        active = false
        clearActivity()
        token += 1
        if (wasActive) halt('abort')
      }

      function stop() {
        // Browser partial words are sealed literally by the workspace. A
        // late stop-final must not execute commands after explicit Stop.
        if (!controller?.aborted) lease?.release()
        if (active && !disposed) abort()
      }

      return {
        async start() {
          if (disposed || controller?.aborted || intent?.aborted) return false
          if (active) return true
          active = true
          captureOpen = captureEnded = soundObserved = false
          pending.clear()
          activity.clear()
          currentActivity = activity
          const own = ++token
          if (!capture || capture.intent !== intent || capture.signal.aborted) {
            capture?.release()
            capture = retainMicrophone(microphone, intent)
          }
          lease = capture
          controller?.addEventListener('abort', abort, { once: true })
          lease.signal.addEventListener('abort', abort, { once: true })
          try {
            await lease.ready
          } catch (error) {
            abort()
            if (controller?.aborted || lease.signal.aborted) return false
            lease.release()
            throw error
          }
          if (!live(own)) return false
          recognition = new Recognition()
          recognition.continuous = true
          recognition.interimResults = true
          recognition.lang = normalizeLanguage(configuredLanguage())
          recognition.onstart = () => {
            if (live(own)) {
              serviceStarted = true
              context.onStart()
            }
          }
          recognition.onaudiostart = () => {
            if (visual(own) && !captureEnded) captureOpen = true
          }
          recognition.onaudioend = () => {
            if (!visual(own)) return
            captureOpen = false
            captureEnded = true
            activity.setActive(false)
          }
          recognition.onsoundstart = () => {
            if (!visual(own)) return
            soundObserved = true
            if (captureOpen) activity.setActive(true)
          }
          recognition.onsoundend = () => {
            if (!visual(own)) return
            soundObserved = true
            activity.setActive(false)
          }
          // Sound events are local/low latency. Once observed, delayed
          // recognizer speech events must not reopen a closed sound interval.
          recognition.onspeechstart = () => {
            if (visual(own) && captureOpen && !soundObserved)
              activity.setActive(true)
          }
          recognition.onspeechend = () => {
            if (visual(own) && !soundObserved) activity.setActive(false)
          }
          recognition.onresult = event => {
            if (!live(own)) return
            serviceStarted = true
            const entered = clock()
            const timestamp = event?.timeStamp
            stats.events++
            stats.lastGapMs = lastCallback === null ? null :
              duration(entered - lastCallback)
            lastCallback = entered
            stats.lastDispatchMs = Number.isFinite(timestamp) &&
              timestamp > 0 && timestamp <= entered &&
              typeof browser.performance?.now === 'function'
              ? duration(entered - timestamp) : null
            const results = event?.results || []
            const from = Number.isInteger(event?.resultIndex) &&
              event.resultIndex >= 0
              ? Math.min(event.resultIndex, results.length) : 0
            const updates = []
            const prior = pending.keys().next().value
            for (const index of pending.keys()) {
              if (index >= results.length) pending.delete(index)
            }
            for (let index = from; index < results.length; index += 1) {
              if (!live(own)) return
              const result = results[index]
              const raw = result?.[0]?.transcript
              if (typeof raw !== 'string') {
                pending.delete(index)
                continue
              }
              if (result.isFinal) {
                pending.delete(index)
                if (delivered.has(index)) continue
                delivered.add(index)
                stats.finals++
                const phrase = transcript(raw)
                updates.push({ id: index, text: phrase.text, final: true })
                context.onEvent({ type: 'final',
                  id: `web-speech-${run}-${index}`, ...phrase })
              } else pending.set(index, raw)
            }
            if (!live(own)) return
            const slots = [...pending].sort(([left], [right]) => left - right)
            for (const [id, raw] of slots)
              updates.push({ id, text: transcript(raw).text })
            if (slots.length) {
              const raw = slots.map(([, text]) => text).join(' ')
                .replace(/\s+/g, ' ').trim()
              context.onEvent({ type: 'interim',
                id: `web-speech-${run}-${slots[0][0]}`, ...transcript(raw) })
            } else if (prior !== undefined && !delivered.has(prior)) {
              // The browser retracted a provisional slot without a final.
              context.onEvent({ type: 'interim',
                id: `web-speech-${run}-${prior}`, text: '' })
            }
            if (visual(own)) activity.update(updates)
            stats.pending = slots.length
            stats.lastHandlerMs = duration(clock() - entered)
            stats.maxHandlerMs = Math.max(stats.maxHandlerMs,
              stats.lastHandlerMs)
          }
          recognition.onerror = event => {
            if (live(own)) {
              stats.ending = event?.error || 'provider-error'
              clearActivity()
              // API exposure does not guarantee admission to the vendor
              // service. A denial before any native Start is actionable;
              // after proven admission retain normal continuous recovery.
              const code = stats.ending === 'service-not-allowed' &&
                !serviceStarted ? 'browser-service-unavailable' : stats.ending
              context.onError({ code })
            }
          }
          recognition.onend = () => {
            if (!live(own)) return
            active = false
            stats.ending = 'native-end'
            clearActivity()
            context.onEnd()
          }
          try {
            recognition.start()
            return true
          } catch (error) {
            abort()
            throw error
          }
        },
        stop,
        dispose() {
          if (disposed) return
          disposed = true
          controller?.removeEventListener('abort', abort)
          lease?.signal.removeEventListener('abort', abort)
          if (!controller?.aborted) lease?.release()
          abort()
          pending.clear()
          if (!recognition) return
          recognition.onaudiostart = recognition.onaudioend = null
          recognition.onsoundstart = recognition.onsoundend = null
          recognition.onspeechstart = recognition.onspeechend = null
          recognition.onstart = null
          recognition.onresult = null
          recognition.onerror = null
          recognition.onend = null
          recognition = null
        },
      }
    },
  }
}

export { createWebSpeechProvider, supportsWebSpeech }
