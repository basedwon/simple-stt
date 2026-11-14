// adapters/recognition/audio-wav.js

const rate = 16000
const maxSeconds = 10 * 60

function audioError(message) {
  return Object.assign(new Error(message), { code: 'audio-format' })
}

function checkSignal(signal) {
  if (signal?.aborted) {
    const error = audioError('Audio conversion cancelled')
    error.name = 'AbortError'
    throw error
  }
}

function wavBytes(samples, sampleRate = rate) {
  const bytes = new ArrayBuffer(44 + 2 * samples.length)
  const view = new DataView(bytes)
  const text = (offset, value) => {
    for (let i = 0; i < value.length; i++)
      view.setUint8(offset + i, value.charCodeAt(i))
  }
  text(0, 'RIFF')
  view.setUint32(4, bytes.byteLength - 8, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, bytes.byteLength - 44, true)
  for (let i = 0; i < samples.length; i++) {
    const finite = Number.isFinite(samples[i]) ? samples[i] : 0
    const sample = Math.max(-1, Math.min(1, finite))
    view.setInt16(44 + 2 * i, Math.round(sample *
      (sample < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

// Decode the complete recording (including MediaRecorder WebM), then
// let Web Audio downmix/resample before encoding PCM16. No ffmpeg, network,
// second microphone, or other installed program is needed.
async function wavFromAudio(blob, {
  scope = globalThis, signal,
  BlobType = scope.Blob || globalThis.Blob,
} = {}) {
  const AudioContext = scope.AudioContext || scope.webkitAudioContext
  const OfflineAudioContext = scope.OfflineAudioContext ||
    scope.webkitOfflineAudioContext
  if (typeof AudioContext !== 'function' || !blob?.size ||
      typeof blob.arrayBuffer !== 'function') {
    throw audioError('Browser audio decoding is unavailable')
  }
  checkSignal(signal)
  const context = new AudioContext()
  try {
    const encoded = await blob.arrayBuffer()
    checkSignal(signal)
    let decoded
    try {
      decoded = await context.decodeAudioData(encoded)
    } catch {
      throw audioError('Could not decode audio for whisper.cpp')
    }
    checkSignal(signal)
    if (!Number.isInteger(decoded.sampleRate) ||
        decoded.sampleRate < 8000 || decoded.sampleRate > 96000 ||
        !Number.isInteger(decoded.length) || decoded.length < 1 ||
        !Number.isInteger(decoded.numberOfChannels) ||
        decoded.numberOfChannels < 1 || decoded.numberOfChannels > 8 ||
        decoded.length / decoded.sampleRate > maxSeconds) {
      throw audioError('Unsupported audio or recording over 10 minutes')
    }
    let mono
    if (decoded.sampleRate === rate) {
      mono = new Float32Array(decoded.length)
      for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
        const data = decoded.getChannelData(ch)
        for (let i = 0; i < mono.length; i++)
          mono[i] += data[i] / decoded.numberOfChannels
      }
    } else {
      if (typeof OfflineAudioContext !== 'function')
        throw audioError('Browser cannot resample audio for whisper.cpp')
      const frames = Math.round(decoded.length * rate /
        decoded.sampleRate)
      const offline = new OfflineAudioContext(1, frames, rate)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start()
      const output = await offline.startRendering()
      checkSignal(signal)
      mono = output.getChannelData(0)
    }
    checkSignal(signal)
    return new BlobType([wavBytes(mono)], { type: 'audio/wav' })
  } finally {
    await Promise.resolve(context.close?.()).catch(() => {})
  }
}

export { wavFromAudio, wavBytes }
