// adapters/recognition/audio-signal.js

// Observe an existing MediaStream without requesting a second microphone,
// recording more audio or connecting monitoring to audible output.
function createAudioSignal(stream, scope = globalThis) {
  const AudioContext = scope.AudioContext || scope.webkitAudioContext
  if (typeof AudioContext !== 'function') return null
  let context, source, analyser
  try {
    context = new AudioContext()
    source = context.createMediaStreamSource(stream)
    analyser = context.createAnalyser()
    analyser.fftSize = 512
    source.connect(analyser)
    const frequencies = new Uint8Array(analyser.frequencyBinCount)
    const waveform = new Float32Array(analyser.fftSize)
    const signal = { frequencies, sampleRate: context.sampleRate, rms: 0 }
    Promise.resolve(context.resume?.()).catch(() => {})
    return {
      readSignal() {
        if (!analyser) return null
        analyser.getByteFrequencyData(frequencies)
        analyser.getFloatTimeDomainData(waveform)
        let power = 0
        for (const sample of waveform) power += sample * sample
        signal.rms = Math.sqrt(power / waveform.length)
        return signal
      },
      dispose() {
        if (!analyser) return
        try { source.disconnect() } catch {}
        try { analyser.disconnect() } catch {}
        source = null
        analyser = null
        void Promise.resolve(context.close?.()).catch(() => {})
        context = null
      },
    }
  } catch {
    try { source?.disconnect() } catch {}
    try { analyser?.disconnect() } catch {}
    void Promise.resolve(context?.close?.()).catch(() => {})
    return null
  }
}

export { createAudioSignal }
