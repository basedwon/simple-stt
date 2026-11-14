// adapters/recognition/whistle/engine.js

import { loadWhistleAssets } from './cache.js'
import { engineRevision, modelRevision } from './model-manifest.js'
import { keywordText } from '../../../lib/speech/keywords.js'

const capacity = 65536
const languages = new Set(['', 'en', 'de', 'fr', 'es', 'it', 'nl', 'pl'])

function fail(code, message) {
  const error = new Error(message)
  error.code = code
  throw error
}

async function importGlue(bytes) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const url = URL.createObjectURL(new Blob([
    source, '\nexport default createNeedle\n',
  ], { type: 'text/javascript' }))
  try {
    return (await import(/* @vite-ignore */ url)).default
  } catch {
    fail('BROWSER_UNSUPPORTED', 'Whistle browser glue could not load')
  } finally {
    URL.revokeObjectURL(url)
  }
}

function installNetwork(wasm, scope = globalThis) {
  const allowed = new URL('needle.wasm', scope.location.href).href
  const blocked = () => fail('NETWORK_DISABLED',
    'Whistle worker network disabled')
  scope.fetch = async (input, options = {}) => {
    const url = typeof input === 'string' || input instanceof URL
      ? String(input) : input?.url
    if (url !== allowed || String(options.method ?? input?.method ?? 'GET')
      .toUpperCase() !== 'GET') return blocked()
    return new Response(wasm, {
      headers: { 'content-type': 'application/wasm' },
    })
  }
  scope.XMLHttpRequest = class {
    constructor() {
      blocked()
    }
  }
  scope.WebSocket = scope.XMLHttpRequest
  scope.EventSource = scope.XMLHttpRequest
}

function validPcm(pcm, limit = 480000) {
  if (!(pcm instanceof Float32Array) || !pcm.length || pcm.length > limit) {
    fail('INVALID_AUDIO', 'Whistle requires bounded Float32 PCM')
  }
  for (const sample of pcm) {
    if (!Number.isFinite(sample) || sample < -1 || sample > 1) {
      fail('INVALID_AUDIO', 'Whistle PCM must be finite and clipped')
    }
  }
}

class WhistleEngine {
  constructor(options = {}) {
    this.loadAssets = options.loadAssets ?? loadWhistleAssets
    this.now = options.now ?? (() => performance.now())
    this.engine = null
    this.output = 0
    this.evidence = null
    this.stream = null
  }
  checked(value) {
    if (value < 0) fail('ENGINE_ERROR', this.engine.UTF8ToString(
      this.engine._needle_last_error()) || 'Whistle engine failed')
    return value
  }
  async load(onProgress = () => {}, options = {}) {
    const start = this.now()
    const { assets, ...cache } = await this.loadAssets({
      ...options, onProgress,
    })
    onProgress({ phase: 'initializing' })
    installNetwork(assets[2])
    const factory = await importGlue(assets[1])
    try { this.engine = await factory({ wasmBinary: assets[2] }) } catch {
      fail('BROWSER_UNSUPPORTED', 'Whistle requires WASM SIMD and memory')
    }
    const required = ['_needle_load', '_needle_models', '_needle_transcribe',
      '_needle_stream_transcribe_process', '_needle_stream_transcribe_stop',
      '_needle_last_error', '_malloc', '_free', 'ccall', 'UTF8ToString']
    if (required.some(name => typeof this.engine[name] !== 'function')) {
      fail('ENGINE_ABI', 'Whistle audio WASM ABI unavailable')
    }
    const weights = this.engine._malloc(assets[0].length)
    if (!weights) fail('ENGINE_ERROR', 'Whistle model allocation failed')
    try {
      this.engine.HEAPU8.set(assets[0], weights)
      this.checked(this.engine._needle_load(weights, BigInt(assets[0].length)))
    } finally { this.engine._free(weights) }
    if (!(this.engine._needle_models() & 2)) fail('ENGINE_ABI',
      'Whistle speech model did not load')
    this.output = this.engine._malloc(capacity)
    if (!this.output) fail('ENGINE_ERROR', 'Whistle output allocation failed')
    this.evidence = {
      ...cache, loadMs: this.now() - start, modelRevision, engineRevision,
      wasmMemoryBytes: this.engine.HEAPU8.byteLength,
    }
    return this.evidence
  }
  parse(final = false) {
    let value
    try { value = JSON.parse(this.engine.UTF8ToString(this.output)) } catch {
      fail('INVALID_RESULT', 'Whistle returned invalid JSON')
    }
    if (!value || typeof value.text !== 'string' ||
        (final && value.pending !== undefined && value.pending !== '')) {
      fail('INVALID_RESULT', 'Whistle returned invalid transcript')
    }
    return value
  }
  call(name, pcm, language, keywords, types) {
    validPcm(pcm, name === 'needle_stream_transcribe_process' ? 32000 : 480000)
    if (!languages.has(language)) {
      fail('INVALID_LANGUAGE', 'Unsupported language')
    }
    const pointer = this.engine._malloc(pcm.byteLength)
    if (!pointer) fail('ENGINE_ERROR', 'Whistle audio allocation failed')
    try {
      new Float32Array(this.engine.HEAPU8.buffer, pointer, pcm.length).set(pcm)
      const bias = keywordText(keywords) || null
      const args = name === 'needle_transcribe'
        ? [pointer, pcm.length, language || null, bias, 0, this.output,
          capacity]
        : [pointer, pcm.length, language || null, bias, this.output, capacity]
      this.checked(this.engine.ccall(name, 'number', types, args))
      return this.parse(false)
    } finally {
      this.engine.HEAPU8.fill(0, pointer, pointer + pcm.byteLength)
      this.engine._free(pointer)
    }
  }
  startStream(language = '', keywords = []) {
    if (!this.engine || this.stream || !languages.has(language)) {
      fail('NOT_READY', 'Whistle stream is not ready')
    }
    this.stream = { language, keywords: keywordText(keywords), received: 0 }
  }
  pushStream(pcm) {
    if (!this.stream) fail('NOT_READY', 'Whistle stream is not ready')
    if (this.stream.received + pcm.length > 480000) fail('AUDIO_TOO_LONG',
      'Whistle streaming is limited to 30 seconds')
    const start = this.now()
    const value = this.call('needle_stream_transcribe_process', pcm,
      this.stream.language, this.stream.keywords,
      ['number', 'number', 'string', 'string', 'number', 'number'])
    this.stream.received += pcm.length
    return { ...value, received: this.stream.received,
      inferenceMs: this.now() - start }
  }
  stopStream() {
    if (!this.stream) fail('NOT_READY', 'Whistle stream is not ready')
    const start = this.now()
    this.checked(this.engine.ccall('needle_stream_transcribe_stop', 'number',
      ['number', 'number'], [this.output, capacity]))
    const value = this.parse(true)
    const received = this.stream.received
    this.stream = null
    return { ...value, received, inferenceMs: this.now() - start }
  }
  transcribe(pcm, language = '', keywords = []) {
    const start = this.now()
    const value = this.call('needle_transcribe', pcm, language, keywords,
      ['number', 'number', 'string', 'string', 'number', 'number', 'number'])
    return { ...value, inferenceMs: this.now() - start }
  }
  dispose() {
    if (this.engine && this.output) this.engine._free(this.output)
    this.engine = null
    this.output = 0
    this.stream = null
  }
}

export { WhistleEngine }
