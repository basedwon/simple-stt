// config/project.cjs

const path = require('node:path')
const { readFileSync } = require('node:fs')
const { resolveServiceSettings } =
  require('../packages/daemon/config/settings.cjs')

function projectConfig(options = {}) {
  if (options.config) return options.config
  const root = path.resolve(options.projectRoot || path.join(__dirname, '..'))
  const metadata = options.packageMetadata || JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  )
  const adapter = metadata.simpleStt?.configAdapter
  if (adapter !== undefined) {
    if (adapter !== './config/forge.cjs') {
      throw new Error('Unsupported Simple STT configuration adapter')
    }
    // A selected private adapter must load successfully; never change stores.
    return require(path.join(root, adapter))()
  }
  return portableConfig(options)
}

function portableConfig(options = {}) {
  const platform = options.platform || process.platform
  const paths = platform === 'win32' ? path.win32 : path
  const env = options.env || process.env
  const settings = resolveServiceSettings({
    platform,
    env,
    home: options.home,
    rootDir: options.rootDir,
    dataRoot: options.baseDataRoot || env.SIMPLE_STT_DATA_ROOT,
  })
  const modelsRoot = options.modelsRoot || env.SIMPLE_STT_MODELS_ROOT ||
    paths.join(settings.dataRoot, 'models')
  if (!paths.isAbsolute(modelsRoot)) {
    throw new Error('Model directory requires an absolute path')
  }
  const roots = [
    ['@@data/simple-stt/', paths.join(settings.dataRoot, 'web')],
    ['@@data/models/', paths.resolve(modelsRoot)],
  ]
  return {
    get (key, fallback) {
      const match = /^simpleStt\.host\.(development|stable|production)$/
        .exec(key)
      return match ? {
        dataRoot: paths.join(settings.dataRoot, 'web', match[1]),
      } : fallback
    },
    resolve (value) {
      const match = roots.find(([prefix]) => value.startsWith(prefix))
      if (!match) throw new Error('Unknown Simple STT data path: ' + value)
      const [prefix, root] = match
      const resolved = paths.resolve(root, value.slice(prefix.length))
      if (resolved !== root && !resolved.startsWith(root + paths.sep)) {
        throw new Error('Simple STT data path must stay inside its owner')
      }
      return resolved
    },
  }
}

module.exports = { projectConfig, portableConfig }
