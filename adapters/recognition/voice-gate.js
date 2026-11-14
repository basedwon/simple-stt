// adapters/recognition/voice-gate.js

// A browser-native PCM activity gate. A speech classifier can supply its
// decision instead of RMS; no cloud recognition is required while idle.
const rate = 16000

class VoiceGate {
  constructor(options = {}) {
    const { preMs = 600, tailMs = 1800, threshold = 0.006 } = options
    this.pre = Math.round(preMs * rate / 1000)
    this.tail = Math.round(tailMs * rate / 1000)
    this.threshold = threshold
    this.active = false
    this.quiet = 0
    this.buffer = []
    this.samples = 0
  }
  push(pcm, speech = this.isSpeech(pcm)) {
    if (!this.active && !speech) {
      this.buffer.push(pcm.slice())
      this.samples += pcm.length
      while (this.samples > this.pre && this.buffer.length) {
        const first = this.buffer[0]
        const excess = this.samples - this.pre
        if (excess >= first.length) {
          this.samples -= first.length
          this.buffer.shift().fill(0)
        } else {
          this.buffer[0] = first.slice(excess)
          this.samples -= excess
          first.fill(0)
        }
      }
      return {}
    }
    const start = !this.active
    this.active = true
    this.quiet = speech ? 0 : this.quiet + pcm.length
    const frames = [...this.buffer, pcm.slice()]
    this.buffer = []
    this.samples = 0
    const end = this.quiet >= this.tail
    if (end) {
      this.active = false
      this.quiet = 0
    }
    return { frames, start, end }
  }
  isSpeech(pcm) {
    if (!pcm.length) return false
    let sum = 0
    for (const sample of pcm) sum += sample * sample
    return Math.sqrt(sum / pcm.length) >= this.threshold
  }
  dispose() {
    for (const pcm of this.buffer) pcm.fill(0)
    this.buffer = []
    this.samples = 0
    this.active = false
    this.quiet = 0
  }
}

export { VoiceGate }
