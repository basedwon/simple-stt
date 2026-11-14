// adapters/recognition/whistle-browser.js

import { WhistleLiveCaptureClient } from './whistle/capture.js'
import { WhistleDictationCoordinator } from './whistle/coordinator.js'
import { WhistleRuntime } from './whistle/runtime.js'
import { transcribeWhistleFile } from './whistle/file-transcribe.js'
import { modelRevision } from './whistle/model-manifest.js'
import { MicrophoneRequest } from './microphone.js'
import { withSilero } from './silero/capture.js'

const languages = new Set(['en', 'de', 'fr', 'es', 'it', 'nl', 'pl'])
let providerSequence = 0

function mapLanguage(value) {
  const language = String(value ?? '').trim().toLowerCase()
  const base = language.split(/[-_]/, 1)[0]
  return languages.has(base) ? base : ''
}

function normalizeWhistleError(cause) {
  const source = cause ?? {}
  const code = String(source.code ?? '').toUpperCase()
  const name = source.cause?.name || source.name
  let normalized = 'provider-error'
  if (code === 'AUDIO_WORKLET_UNAVAILABLE') {
    normalized = 'unavailable'
  } else if (['NotAllowedError', 'SecurityError'].includes(name) ||
      code === 'NOT_ALLOWED' ||
      code === 'PERMISSION_DENIED') {
    normalized = 'permission-denied'
  } else if (code === 'BACKPRESSURE' || code === 'AUDIO_OVERRUN') {
    normalized = 'overloaded'
  } else if (name === 'NotSupportedError' || [
    'BROWSER_UNSUPPORTED', 'MICROPHONE_UNAVAILABLE',
    'AUDIO_WORKLET_UNAVAILABLE', 'ENGINE_ABI', 'INVALID_LANGUAGE',
    'UNAVAILABLE',
  ].includes(code)) {
    normalized = 'unavailable'
  } else if (['NotFoundError', 'NotReadableError', 'OverconstrainedError']
    .includes(name) || [
    'MICROPHONE_FAILED',
    'INVALID_AUDIO',
    'MICROPHONE_ENDED',
    'WORKLET_FAILED',
    'AUDIO_OVERRUN',
    'INVALID_PCM',
    'FLUSH_TIMEOUT',
  ].includes(code)) {
    normalized = 'audio-capture'

  } else if (code === 'ASSET_NETWORK') {
    normalized = 'network'
  } else if (['MODEL_MISSING', 'ASSET_UNAVAILABLE'].includes(code)) {
    normalized = 'model-missing'
  } else if (code === 'MODEL_CHECKSUM') {
    normalized = 'model-checksum'
  }
  return {
    code: normalized,
    reason: source.message || 'Whistle recognition is unavailable',
  }
}

function createWhistleProvider({
  language = () => '',
  keywords = () => [],
  scope = globalThis,
  createCapture = options => new WhistleLiveCaptureClient(options),
  createRuntime = options => new WhistleRuntime(options),
  onDiagnostic = null,
  phraseMode = false,
  voiceActivity = () => 'rms',
  isSupported = typeof scope?.Worker === 'function' &&
    typeof scope?.navigator?.mediaDevices?.getUserMedia === 'function',
} = {}) {
  let capture = null
  const microphone = new MicrophoneRequest(
    scope.navigator?.mediaDevices?.getUserMedia?.bind(
      scope.navigator.mediaDevices),
  )
  const available = Boolean(isSupported)
  const fileAvailable = typeof scope?.Worker === 'function' &&
    typeof (scope.AudioContext || scope.webkitAudioContext) === 'function'
  return {
    id: 'whistle',
    label: 'Whistle',
    simulation: false,
    // Model load and stream start each own a 120 s worker deadline. Leave
    // room for both, while bounding a stalled microphone acquisition too.
    timeouts: { start: 250000, result: 0, stop: 120000 },
    capabilities: {
      local: true,
      sendsAudio: false,
      interim: !phraseMode,
      refinement: true,
      model: modelRevision,
      languages: [...languages],
      permission: 'microphone',
      available, file: fileAvailable,
    },
    transcribeFile(file, options = {}) {
      if (!fileAvailable) throw new Error(
        'Whistle file transcription is unavailable')
      return transcribeWhistleFile(file, {
        ...options, scope, language: mapLanguage(language()),
        keywords: keywords(), onDiagnostic,
        createRuntime: ({ onProgress }) => createRuntime({
          assetBase: new URL('models/whistle', scope.document?.baseURI ||
            scope.location?.href || 'http://localhost/').href,
          onProgress,
        }),
      })
    },
    readSignal() {
      return capture?.readSignal?.() ?? null
    },
    create(context = {}) {
      if (!available) {
        const error = new Error(
          'Whistle browser worker and microphone required',
        )
        error.code = 'unavailable'
        throw error
      }
      capture?.dispose?.()
      const acquisition = new AbortController()
      capture = createCapture({
        getUserMedia: constraints => microphone.acquire(constraints, {
          signal: acquisition.signal,
          captureSignal: context.captureSignal || acquisition.signal,
        }),
      })
      if (!phraseMode && voiceActivity() === 'silero')
        capture = withSilero(capture, scope)
      const coordinator = new WhistleDictationCoordinator({
        capture,
        createRuntime: () => createRuntime({
          assetBase: new URL('models/whistle', scope.document?.baseURI ||
            scope.location?.href || 'http://localhost/').href,
        }),
        language: () => mapLanguage(language()),
        keywords,
        onStart: context.onStart,
        onEvent: context.onEvent,
        onDiagnostic,
        phraseMode,
        onError: cause => context.onError?.(normalizeWhistleError(cause)),
        idPrefix: `whistle-${++providerSequence}`,
      })
      capture.onDiagnostic = onDiagnostic ? metrics => onDiagnostic({
        ...metrics, backlogMs: coordinator.queued / 16,
      }) : null
      capture.onChunk = (pcm, speech) => coordinator.enqueue(pcm, speech)
      capture.onError = cause => { void coordinator.fail(cause) }
      const cancelled = () => {
        acquisition.abort()
        void coordinator.cancel()
      }
      context.signal?.addEventListener?.('abort', cancelled, { once: true })
      if (context.signal?.aborted) cancelled()
      function dispose() {
        acquisition.abort()
        context.signal?.removeEventListener?.('abort', cancelled)
        return coordinator.dispose()
      }
      return {
        start() {
          if (acquisition.signal.aborted || context.signal?.aborted) return
          return coordinator.start()
        },
        stop() {
          acquisition.abort()
          return coordinator.stop()
        },
        dispose,
      }
    },
  }
}

export { createWhistleProvider, mapLanguage, normalizeWhistleError }
