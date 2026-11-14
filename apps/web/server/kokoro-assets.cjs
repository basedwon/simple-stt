// apps/web/server/kokoro-assets.cjs

const { existsSync } = require('node:fs')
const { readdir } = require('node:fs/promises')
const path = require('node:path')
const { createWhistleAssets, verifyWhistleAsset } =
  require('./whistle-assets.cjs')
const manifest = require('../../../adapters/platform/kokoro/manifest.json')

function createKokoroAssets(options = {}) {
  const assets = createWhistleAssets({
    ...options, family: 'kokoro',
    files: manifest.files.map(file => ({
      ...file, revision: file.revision || manifest.revision,
      repository: 'kokoro',
    })),
  })
  return {
    ...assets,
    installed() {
      return assets.files.every(file =>
        existsSync(path.join(assets.directoryFor(file), file.name)))
    },
  }
}

// A complete, pinned model and pronunciation runtime is required together.
function selectKokoro(options = {}) {
  if (options.localKokoro === false || options.assets && !options.localKokoro)
    return null
  const assets = createKokoroAssets(options)
  const { createSileroAssets } = require('./silero-assets.cjs')
  if (assets.installed() && createSileroAssets(options).installed())
    return assets
  if (options.localKokoro)
    throw new Error('Install verified Kokoro, Misaki and Silero assets first')
  return null
}

async function checkKokoroDistribution(directory) {
  const root = path.join(directory, 'models/kokoro')
  const names = await readdir(root, { recursive: true, withFileTypes: true })
    .catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
  if (!names) return false
  const expected = new Map(manifest.files.map(entry => {
    const file = { ...entry, revision: entry.revision || manifest.revision,
      repository: 'kokoro' }
    return [path.join(file.revision, file.name), file]
  }))
  for (const entry of names) {
    if (entry.isDirectory()) continue
    const name = path.relative(root, path.join(entry.parentPath || entry.path,
      entry.name))
    if (!entry.isFile() || !expected.has(name))
      throw new Error('Unapproved Kokoro distribution asset: ' + name)
    const file = expected.get(name)
    await verifyWhistleAsset(file, path.join(root, file.revision))
    expected.delete(name)
  }
  if (expected.size) throw new Error('Incomplete Kokoro distribution')
  return true
}

module.exports = { createKokoroAssets, selectKokoro, checkKokoroDistribution }
