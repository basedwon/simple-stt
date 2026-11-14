// scripts/kokoro-native-worker.cjs

const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createInterface } = require('node:readline')
const manifest = require('../adapters/platform/kokoro/manifest.json')

// DirectML's quantized output exhibited excess DC/subsonic energy. A 35 Hz
// Butterworth high-pass removes it without filtering the CPU/browser voices.
function removeSubsonic(samples, rate = 24000) {
  const omega = 2 * Math.PI * 35 / rate
  const cosine = Math.cos(omega)
  const alpha = Math.sin(omega) / Math.SQRT2
  const scale = 1 / (1 + alpha)
  const b0 = (1 + cosine) * .5 * scale
  const b1 = -2 * b0
  const a1 = -2 * cosine * scale
  const a2 = (1 - alpha) * scale
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]
    const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2
    samples[i] = y
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
  }
}

async function createEngine(root, backend) {
  const ort = require(path.join(root, 'native-ort-1.31.1',
    'node_modules/onnxruntime-node'))
  const model = file => path.join(root, manifest.revision, file)
  const misaki = file => path.join(root, manifest.phonemizer.revision, file)
  const { createEnglishG2P } = await import(pathToFileURL(misaki('index.js')))
  const { KokoroEngine } = await import(
    '../adapters/platform/kokoro/engine.js')
  const loadAccent = createEnglishG2P({
    json: async name => JSON.parse(await fs.readFile(misaki(name), 'utf8')),
    binary: async name => {
      const data = await fs.readFile(misaki(name))
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.length)
    },
  })
  const session = await ort.InferenceSession.create(
    model('model_quantized.onnx'), {
      executionProviders: backend === 'gpu'
        ? [{ name: 'dml', deviceId: 0 }, 'cpu'] : ['cpu'],
      intraOpNumThreads: 2, interOpNumThreads: 1,
      executionMode: 'sequential', enableMemPattern: false,
      graphOptimizationLevel: 'all', logSeverityLevel: 3,
      extra: { session: { intra_op: { allow_spinning: '0' } } },
    })
  const { model: tokenizer } = JSON.parse(
    await fs.readFile(model('tokenizer.json'), 'utf8'))
  const engine = new KokoroEngine({
    ort, session, vocabulary: tokenizer.vocab,
    phonemize: async (text, language) =>
      (await loadAccent(language === 'en-us' ? 'us' : 'gb'))(text),
    async loadVoice(id) {
      const data = await fs.readFile(model(id + '.bin'))
      return new Float32Array(data.buffer, data.byteOffset, data.length / 4)
    },
    validateWaveform: true,
    filterWaveform: backend === 'gpu' ? removeSubsonic : undefined,
  })
  try {
    await engine.synthesize('Hello, world!', { voice: 'af_heart' })
    return engine
  } catch (error) {
    await engine.dispose()
    throw error
  }
}

async function main() {
  const [root, backend] = process.argv.slice(2)
  const send = value => process.stdout.write(JSON.stringify(value) + '\n')
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  const engine = await createEngine(root, backend)
  send({ ready: true, backend })
  try {
    for await (const line of lines) {
      let request
      try {
        request = JSON.parse(line)
        const bytes = await engine.synthesize(request.text, {
          voice: request.voice, speed: request.speed,
        })
        send({ id: request.id, wav: Buffer.from(bytes).toString('base64') })
      } catch {
        send({ id: request?.id, error: 'Kokoro synthesis failed' })
      }
    }
  } finally { await engine.dispose() }
}
if (require.main === module) main().catch(() => {
  process.stderr.write('Native Kokoro initialization failed\n')
  process.exitCode = 1
  process.stdin.destroy()
})
module.exports = { createEngine, removeSubsonic }
