// apps/tui/model-catalog.cjs

const path = require('node:path')
const { existsSync, readdirSync } = require('node:fs')

const models = [
  {
    id: 'compact', title: 'Sherpa English INT8', size: '42 MiB',
    folder: 'zipformer-en-20m',
    files: [
      'encoder-epoch-99-avg-1.int8.onnx',
      'decoder-epoch-99-avg-1.int8.onnx',
      'joiner-epoch-99-avg-1.int8.onnx', 'tokens.txt',
    ],
  },
  {
    id: 'punct', title: 'Sherpa X-ASR 160ms', size: '163 MiB',
    folder: 'sherpa-onnx-x-asr-160ms-streaming-zipformer-transducer-zh-en-' +
      'punct-int8-2026-06-05',
    files: ['encoder.int8.onnx', 'decoder.onnx', 'joiner.int8.onnx',
      'tokens.txt'],
  },
]

const ttsModels = [
  { id: 'kokoro-server', title: 'Kokoro Q8 server TTS', size: 'Shared weights + runtime',
    folder: 'simple-stt-kokoro', tts: true },
  { id: 'piper', title: 'Piper LJSpeech medium (local TTS)', size: '65 MiB',
    folder: 'vits-piper-en_US-ljspeech-medium', tts: true,
    files: ['en_US-ljspeech-medium.onnx', 'tokens.txt',
      'espeak-ng-data/phontab', '.simple-stt-verified',
      '.phonemizer-verified'] },
]

const browserModels = [
  { id: 'silero', title: 'Silero V5 browser VAD', size: '13 MiB',
    folder: 'simple-stt-silero', script: 'install-silero.py', browser: true },
  { id: 'kokoro', title: 'Kokoro Q8 browser TTS', size: '117 MiB + runtime',
    folder: 'simple-stt-kokoro', script: 'install-kokoro.py', browser: true },
]

function browserModelInstalled(config, id) {
  const { createSileroAssets } = require('../web/server/silero-assets.cjs')
  const { createKokoroAssets } = require('../web/server/kokoro-assets.cjs')
  if (id === 'silero') return createSileroAssets({ config }).installed()
  return id === 'kokoro' && createKokoroAssets({ config }).installed() &&
    createSileroAssets({ config }).installed()
}

function modelPaths(config, id) {
  const model = [...models, ...ttsModels].find(item => item.id === id)
  if (!model) throw new Error('Unknown local model')
  if (id === 'kokoro-server') {
    const root = config.resolve('@@data/models/simple-stt-kokoro/')
    return { model, root, folder: root,
      runtime: path.join(root, 'native-ort-1.31.1') }
  }
  const root = config.resolve('@@data/models/sherpa-onnx/')
  const folder = path.join(root, model.folder)
  const runtime = path.join(root, 'runtime-v2.0.4')
  const python = path.join(runtime, process.platform === 'win32'
    ? 'Scripts/python.exe' : 'bin/python')
  return { model, root, folder, runtime, python }
}

function runtimeReady(runtime) {
  if (existsSync(path.join(runtime, '.simple-stt-installing'))) return false
  if (existsSync(path.join(runtime, '.simple-stt-verified'))) return true
  // Pre-receipt venvs must have all three completed wheel installs.
  const lib = path.join(runtime, process.platform === 'win32' ? 'Lib' : 'lib')
  try {
    const roots = process.platform === 'win32' ? [''] :
      readdirSync(lib).filter(name => /^python3\.\d+$/.test(name))
    return roots.some(root => {
      const site = path.join(lib, root, 'site-packages')
      return ['sherpa_onnx-2.0.4', 'numpy-2.2.6', 'websockets-15.0.1']
        .every(wheel => existsSync(path.join(site, wheel + '.dist-info',
          'RECORD')) && existsSync(path.join(site, wheel.split('-')[0],
          '__init__.py')))
    })
  } catch { return false }
}

function installed(config, id) {
  const { model, folder, python, runtime } = modelPaths(config, id)
  if (id === 'kokoro-server') {
    const { createKokoroAssets } = require('../web/server/kokoro-assets.cjs')
    return createKokoroAssets({ config }).installed() && existsSync(
      path.join(runtime, 'node_modules/onnxruntime-node/package.json'))
  }
  return existsSync(python) && model.files.every(file =>
    existsSync(path.join(folder, file))) && runtimeReady(runtime)
}

module.exports = { models, modelPaths, installed, browserModels, ttsModels,
  browserModelInstalled }
