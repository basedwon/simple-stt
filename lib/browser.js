// lib/browser.js

export { createBrowserStt, LIVE_DATABASE } from './runtime/browser-runtime.js'
export { createBrowserProviders, providers } from './runtime/browser-providers.js'
export { createWhistleProvider } from
  '../adapters/recognition/whistle-browser.js'
export { createWebSpeechProvider } from '../adapters/recognition/web-speech.js'
export { createAudioApiProvider } from '../adapters/recognition/audio-api.js'
export { createClipboard } from '../adapters/platform/clipboard.js'
export { createBrowserReader } from '../adapters/platform/browser-reader.js'
export { createApiReader } from '../adapters/platform/api-reader.js'
export { openBrowserRepository } from
  '../adapters/storage/levelplane-browser.js'
