// apps/web/server/silero-assets.cjs

const { existsSync } = require('node:fs')
const path = require('node:path')
const { createWhistleAssets } = require('./whistle-assets.cjs')
const manifest = require('../../../adapters/recognition/silero/manifest.json')

function createSileroAssets(options = {}) {
  const assets = createWhistleAssets({
    ...options, family: 'silero',
    files: manifest.files.map(file => ({
      ...file, revision: manifest.revision, repository: 'silero',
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

async function stageSilero(output, options) {
  const assets = createSileroAssets(options)
  return assets.installed() ? assets.stage(output) : []
}

module.exports = { createSileroAssets, stageSilero }
