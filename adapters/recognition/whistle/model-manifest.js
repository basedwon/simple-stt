// adapters/recognition/whistle/model-manifest.js

import manifest from './model-manifest.json' with { type: 'json' }

const modelRevision = manifest.modelRevision
const engineRevision = manifest.engineRevision
const modelFiles = Object.freeze(manifest.modelFiles.map(file =>
  Object.freeze({ ...file }),
))
const cacheName = `simple-stt-whistle-${modelRevision}-${engineRevision}`

function assetPath(file, base = '/models/whistle') {
  const root = String(base).replace(/\/$/, '')
  return `${root}/${file.revision}/${file.name}`
}

export {
  assetPath,
  cacheName,
  engineRevision,
  modelFiles,
  modelRevision,
}
