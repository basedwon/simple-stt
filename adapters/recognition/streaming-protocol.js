// adapters/recognition/streaming-protocol.js

const ids = ['deepgram', 'soniox', 'sherpa']

function pcm16(pcm) {
  const result = new ArrayBuffer(pcm.length * 2)
  const view = new DataView(result)
  for (let i = 0; i < pcm.length; i++) {
    const value = Math.max(-1, Math.min(1, pcm[i]))
    view.setInt16(i * 2, value * (value < 0 ? 32768 : 32767), true)
  }
  return result
}

function connection(options) {
  const { id, key, endpoint, language = 'en-US', keywords = [] } = options
  if (id === 'sherpa') {
    const url = new URL(endpoint || 'ws://127.0.0.1:6006')
    if (!['ws:', 'wss:'].includes(url.protocol) ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.username || url.password || url.search || url.hash) {
      throw new Error('Sherpa endpoint must be a loopback WebSocket URL')
    }
    return { url: url.href, encode: pcm => pcm.slice().buffer, end: 'Done' }
  }
  if (!key || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)) {
    throw new Error('Enter the session API key for this provider')
  }
  if (id === 'deepgram') {
    const url = new URL('wss://api.deepgram.com/v1/listen')
    for (const [name, value] of Object.entries({
      model: 'nova-3', encoding: 'linear16', sample_rate: '16000',
      channels: '1', interim_results: 'true', punctuate: 'true',
      smart_format: 'true', endpointing: '300',
      language: language === 'auto' ? 'multi' : language.split('-')[0],
    })) url.searchParams.set(name, value)
    for (const word of keywords) url.searchParams.append('keyterm', word)
    return {
      url: url.href, protocols: ['token', key], encode: pcm16,
      end: JSON.stringify({ type: 'CloseStream' }),
    }
  }
  if (id !== 'soniox') throw new Error('Unknown streaming provider')
  return {
    url: 'wss://stt-rt.soniox.com/transcribe-websocket',
    protocols: ['soniox-api-key', key],
    start: JSON.stringify({
      model: 'stt-rt-v6', audio_format: 'pcm_s16le', sample_rate: 16000,
      num_channels: 1, enable_endpoint_detection: true,
      ...(language === 'auto' ? {} : {
        language_hints: [language.split('-')[0]],
      }),
      ...(keywords.length ? { context: { terms: keywords } } : {}),
    }),
    encode: pcm16, end: '',
  }
}

class TranscriptProtocol {
  constructor(id, emit, finish) {
    this.id = id
    this.emit = emit
    this.finish = finish
    this.index = 0
    this.final = ''
    this.partial = ''
    this.segment = null
    this.committedSegment = null
    this.finished = false
  }
  interim(text) {
    this.partial = text
    this.emit('interim', this.index, text)
  }
  commit(text) {
    this.partial = ''
    this.final = ''
    this.emit('final', this.index++, text)
  }
  receive(raw) {
    if (this.finished) return
    if (this.id === 'sherpa' && raw === 'Done!') return this.complete()
    const data = JSON.parse(raw)
    if (data.error_code || data.type === 'Error' || data.error) {
      throw new Error('Recognition provider rejected the stream')
    }
    if (this.id === 'deepgram') {
      if (data.type === 'Results') {
        const text = data.channel?.alternatives?.[0]?.transcript || ''
        if (data.is_final) this.commit(text)
        else this.interim(text)
      } else if (data.type === 'Metadata') this.complete()
    } else if (this.id === 'soniox') {
      let partial = ''
      for (const token of data.tokens || []) {
        if (['<end>', '<fin>'].includes(token.text)) {
          if (this.final) this.commit(this.final)
        } else if (token.is_final) this.final += token.text || ''
        else partial += token.text || ''
      }
      this.interim(this.final + partial)
      if (data.finished) this.complete()
    } else if (typeof data.text === 'string') {
      if (data.segment === this.committedSegment) return
      if (this.segment !== null && data.segment !== this.segment &&
          this.partial) this.commit(this.partial)
      this.segment = data.segment
      this.interim(data.text)
      if (data.is_final === true) {
        this.committedSegment = data.segment
        this.commit(data.text)
      }
    }
  }
  complete() {
    if (this.finished) return
    this.finished = true
    if (this.id === 'soniox' && this.final) this.commit(this.final)
    if (this.id === 'sherpa' && this.partial) this.commit(this.partial)
    this.finish()
  }
}

export { ids, connection, pcm16, TranscriptProtocol }
