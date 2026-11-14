// lib/runtime/browser-providers.js

import { createWhistleProvider } from
  '../../adapters/recognition/whistle-browser.js'
import { createWebSpeechProvider } from
  '../../adapters/recognition/web-speech.js'
import { createAudioApiProvider } from
  '../../adapters/recognition/audio-api.js'
import { createStreamingProvider } from
  '../../adapters/recognition/streaming-api.js'
import { personalKeywords } from '../speech/keywords.js'
import { modelIncluded } from '../features/flags.js'

const providers = Object.freeze([
  {
    id: 'whistle', label: 'Whistle',
    privacy: 'On-device · audio is never uploaded',
  },
  {
    id: 'web-speech', label: 'Browser',
    privacy: 'Browser speech service · audio may be processed remotely',
  },
  {
    id: 'native-runner', label: 'Local API',
    privacy: 'Sends audio to your configured localhost transcription model',
  },
  {
    id: 'remote-api', label: 'Custom API',
    privacy: 'Sends audio to your configured remote transcription service',
  },
  {
    id: 'deepgram', label: 'Deepgram',
    privacy: 'Cloud · voiced audio and vocabulary sent to Deepgram',
  },
  {
    id: 'soniox', label: 'Soniox',
    privacy: 'Cloud · voiced audio and vocabulary sent to Soniox',
  },
  {
    id: 'sherpa', label: 'Sherpa-ONNX',
    privacy: 'Local · voiced audio sent to your loopback server',
  },
].map(Object.freeze))

function createBrowserProviders({
  preferences = { get: () => ({}) }, remoteKey = () => '',
  streamingKey = () => '', corrections = () => ({}), scope = globalThis, features,
  whistleDiagnostic = null, whistlePhraseMode = false, beforeSherpa,
} = {}) {
  const language = () => preferences.get().language
  const voiceActivity = () => features?.profile?.startsWith('portable-')
    ? 'rms' : preferences.get().voiceActivity
  const definitions = [
    ['whistle', () => createWhistleProvider({
      language, scope, onDiagnostic: whistleDiagnostic,
      phraseMode: whistlePhraseMode,
      voiceActivity,
      keywords: () => personalKeywords(
        preferences.get().whistleKeywords, corrections()),
    })],
    ['web-speech', () => createWebSpeechProvider({
      language, browser: scope,
    })],
    ['native-runner', () => createAudioApiProvider({
      id: 'native-runner', kind: 'local', scope,
      settings: () => ({
        endpoint: preferences.get().runnerEndpoint,
        model: preferences.get().runnerModel,
        api: preferences.get().runnerApi,
      }),
    })],
    ['remote-api', () => createAudioApiProvider({
      id: 'remote-api', kind: 'remote', scope,
      settings: () => ({
        endpoint: preferences.get().remoteEndpoint,
        model: preferences.get().remoteModel,
      }),
      key: remoteKey,
    })],
  ]
  for (const id of ['deepgram', 'soniox', 'sherpa']) {
    definitions.push([id, () => createStreamingProvider({
      id, label: providers.find(item => item.id === id).label,
      beforeStart: id === 'sherpa' ? beforeSherpa : undefined,
      scope, language, key: () => streamingKey(id),
      voiceActivity,
      endpoint: () => preferences.get().sherpaEndpoint,
      keywords: () => personalKeywords(
        preferences.get().whistleKeywords, corrections()),
    })])
  }
  return definitions.filter(([id]) =>
    !features || modelIncluded(features, id))
    .map(([, create]) => create())
}

function providerChoices(engines, features) {
  return providers.filter(item =>
    !features || modelIncluded(features, item.id)).map(item => {
    const engine = engines.find(engine => engine.id === item.id)
    const disabled = !engine || engine.capabilities.available === false
    return {
      ...item,
      capabilities: engine?.capabilities || { available: false },
      props: { disabled, ...(item.id === 'web-speech' && disabled
        ? { subtitle: 'Requires a compatible browser' } : {}) },
    }
  })
}

function requireSherpaReady(model, serviceStatus) {
  if (model?.state === 'ready') return
  const denied = model?.state === 'unauthorized' ||
    serviceStatus === 'unauthorized'
  const error = new Error(denied
    ? 'Add this app in the service terminal (C, then A)'
    : 'Waiting for the Sherpa service to become ready')
  // Temporary outages and model restarts must not disarm capture.
  error.code = denied ? 'unavailable' : 'network'
  throw error
}

export { createBrowserProviders, providers, providerChoices,
  requireSherpaReady }
