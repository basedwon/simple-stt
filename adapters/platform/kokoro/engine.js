// adapters/platform/kokoro/engine.js

import { wavBytes } from '../../recognition/audio-wav.js'
import { normalizeMisakiText } from './misaki-text.js'

const voices = Object.freeze([
  { id: 'af_heart', title: 'Heart · US English', language: 'en-us' },
  { id: 'af_bella', title: 'Bella · US English', language: 'en-us' },
  { id: 'am_adam', title: 'Adam · US English', language: 'en-us' },
  { id: 'bf_emma', title: 'Emma · UK English', language: 'en' },
])

function voiceFor(id) {
  return voices.find(voice => voice.id === id) || voices[0]
}

class KokoroEngine {
  constructor({ ort, session, phonemize, vocabulary, loadVoice,
    validateWaveform = false, filterWaveform }) {
    Object.assign(this, { ort, session, phonemize, vocabulary, loadVoice,
      validateWaveform, filterWaveform })
    this.styles = new Map()
  }
  async tokenIds(text, voice) {
    // Misaki emits Kokoro's character vocabulary, including punctuation
    // and stress. Do not apply eSpeak-specific substitutions or split context.
    const phonemes = await this.phonemize(
      normalizeMisakiText(text), voice.language)
    return Array.from(phonemes).filter(char => char !== '$' &&
      Object.hasOwn(this.vocabulary, char)).map(char => this.vocabulary[char])
  }
  async synthesize(text, { voice: id, speed = 1 } = {}) {
    const voice = voiceFor(id)
    const pieces = []
    let size = 0
    const generate = async source => {
      const tokens = await this.tokenIds(source, voice)
      if (!tokens.length) return
      if (tokens.length > 510) {
        // Do not truncate long or unexpectedly expanded phonetic content.
        const middle = Math.floor(source.length / 2)
        const boundary = source.lastIndexOf(' ', middle)
        const split = boundary > 0 ? boundary : middle
        if (split < 1) throw new Error('Kokoro phoneme sequence too long')
        await generate(source.slice(0, split))
        await generate(source.slice(split))
        return
      }
      if (!this.styles.has(voice.id))
        this.styles.set(voice.id, await this.loadVoice(voice.id))
      const style = this.styles.get(voice.id)
      const offset = Math.min(tokens.length, 509) * 256
      const ids = BigInt64Array.from([0, ...tokens, 0], value => BigInt(value))
      const tensor = (type, data, dims) => new this.ort.Tensor(type, data, dims)
      const result = await this.session.run({
        input_ids: tensor('int64', ids, [1, ids.length]),
        style: tensor('float32', style.slice(offset, offset + 256), [1, 256]),
        speed: tensor('float32', Float32Array.of(
          Math.max(0.5, Math.min(2, Number(speed) || 1))), [1]),
      })
      const waveform = new Float32Array(result.waveform.data)
      result.waveform.dispose?.()
      if (this.validateWaveform) {
        let peak = 0
        for (const sample of waveform) {
          if (!Number.isFinite(sample) || Math.abs(sample) > 1.5)
            throw new Error('Invalid Kokoro waveform')
          peak = Math.max(peak, Math.abs(sample))
        }
        if (peak < .001) throw new Error('Silent Kokoro waveform')
      }
      this.filterWaveform?.(waveform)
      pieces.push(waveform)
      size += waveform.length
    }
    await generate(String(text))
    if (!size) throw new Error('No speakable text')
    const samples = new Float32Array(size)
    let offset = 0
    for (const piece of pieces) {
      samples.set(piece, offset)
      offset += piece.length
    }
    const bytes = wavBytes(samples, 24000)
    samples.fill(0)
    for (const piece of pieces) piece.fill(0)
    return bytes
  }
  dispose() { return this.session.release() }
}

export { KokoroEngine, voices, voiceFor }
