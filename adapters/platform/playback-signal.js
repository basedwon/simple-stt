// adapters/platform/playback-signal.js

// Capture a copy of the player's output; never reroute audible playback.
class PlaybackSignal {
  constructor(opts) {
    this.onChange = opts.onChange
    this.context = new opts.AudioContextCtor()
    this.stream = null
    this.player = null
    this.source = null
    this.analyser = null
    this.signal = null
    this.waveform = null
    this.onTrack = () => this.connect()
    this.context.onstatechange = () => this.onChange()
    this.resume()
  }
  get available() {
    return Boolean(this.analyser && this.context?.state === 'running')
  }
  attach(player) {
    if (!this.context || (this.stream && this.player === player)) return
    this.detach()
    this.player = player
    try {
      const capture = player.captureStream || player.mozCaptureStream
      this.stream = capture.call(player)
      this.stream.addEventListener('addtrack', this.onTrack)
      this.connect()
    } catch {
      this.dispose()
    }
  }
  connect() {
    if (!this.context || this.source ||
        !this.stream?.getAudioTracks().length) return
    try {
      this.source = this.context.createMediaStreamSource(this.stream)
      this.analyser = this.context.createAnalyser()
      this.analyser.fftSize = 512
      this.source.connect(this.analyser)
      this.signal = {
        frequencies: new Uint8Array(this.analyser.frequencyBinCount),
        sampleRate: this.context.sampleRate,
        rms: 0,
      }
      this.waveform = new Float32Array(this.analyser.fftSize)
      this.onChange()
    } catch {
      this.dispose()
    }
  }
  resume() {
    const context = this.context
    if (!context) return
    try {
      void Promise.resolve(context.resume()).catch(() => {
        if (this.context === context) this.dispose()
      })
    } catch {
      this.dispose()
    }
  }
  pause() {
    try {
      void Promise.resolve(this.context?.suspend()).catch(() => {})
    } catch {}
  }
  read() {
    if (!this.available) return null
    try {
      this.analyser.getByteFrequencyData(this.signal.frequencies)
      this.analyser.getFloatTimeDomainData(this.waveform)
      let power = 0
      for (const sample of this.waveform) power += sample * sample
      this.signal.rms = Math.sqrt(power / this.waveform.length)
      return this.signal
    } catch {
      this.dispose()
      return null
    }
  }
  detach() {
    if (!this.player && !this.stream) return
    this.stream?.removeEventListener('addtrack', this.onTrack)
    for (const track of this.stream?.getTracks() || []) {
      try { track.stop() } catch {}
    }
    try { this.source?.disconnect() } catch {}
    try { this.analyser?.disconnect() } catch {}
    this.player = this.stream = this.source = this.analyser = null
    this.signal = this.waveform = null
    this.onChange()
  }
  dispose() {
    const context = this.context
    if (!context) return
    this.context = null
    context.onstatechange = null
    this.detach()
    try {
      void Promise.resolve(context.close()).catch(() => {})
    } catch {}
    this.onChange()
  }
}

export { PlaybackSignal }
