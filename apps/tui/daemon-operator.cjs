// apps/tui/daemon-operator.cjs

const path = require('node:path')
const { EventEmitter } = require('node:events')
const { mkdir, readFile, rename, writeFile, rm } =
  require('node:fs/promises')
const { OperatorHost, preferences } = require('./operator-host.cjs')
const { projectConfig } = require('../../config/project.cjs')
const { createSileroAssets } = require('../web/server/silero-assets.cjs')
const { createKokoroAssets } = require('../web/server/kokoro-assets.cjs')

async function openJsonPreferences(settings, defaults = {}) {
  const file = path.join(settings.configDir, 'operator.json')
  let value = defaults
  try {
    const text = await readFile(file, 'utf8')
    if (Buffer.byteLength(text) > 16384)
      throw new Error('Operator configuration is too large')
    value = { ...defaults, ...JSON.parse(text) }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return {
    value: preferences(value),
    originsFile: file,
    async save(next) {
      await mkdir(settings.configDir, { recursive: true, mode: 0o700 })
      const temporary = file + '.' + process.pid + '.tmp'
      try {
        await writeFile(temporary, JSON.stringify(next, null, 2) + '\n',
          { mode: 0o600, flag: 'wx' })
        await rename(temporary, file)
      } finally { await rm(temporary, { force: true }) }
    },
    async close() {},
  }
}

async function createDaemonOperator(settings, getHost, options = {}) {
  const root = path.resolve(__dirname, '../..')
  const config = options.config || projectConfig({ baseDataRoot: settings.dataRoot })
  const store = await openJsonPreferences(settings, {
    web: Boolean(settings.webRoot),
  })
  if (settings.operatorWebOverride !== undefined)
    store.value.web = settings.operatorWebOverride
  const operator = new OperatorHost({
    config, store,
    settings: { ...settings, projectRoot: root, mode: 'stable' },
    webOptions: { allowedOrigins: settings.allowedOrigins || [] },
    async createWeb() {
      const host = getHost()
      const web = new EventEmitter()
      web.listen = async () => {
        if (!settings.webRoot)
          throw new Error('Set webRoot in service.json to a built web directory')
        await host.setWeb(settings.webRoot)
        return host.status().url
      }
      web.close = () => host.setWeb(null)
      web.status = () => ({ ...host.status(), state: host.status().web.state })
      return web
    },
  })
  function updateOrigins() {
    getHost().setAllowedOrigins(operator.prefs.origins)
    operator.log('info', 'origins', 'App access updated')
  }
  return {
    operator,
    assets: [createSileroAssets({ config }), createKokoroAssets({ config })],
    async start() {
      // Native model readiness is independent of the service listener.
      getHost().setAllowedOrigins(operator.prefs.origins)
      await operator.listen()
    },
    async command(body) {
      if (body?.type === 'web') return operator.toggleWeb()
      if (body?.type === 'add-origins') {
        if (!Array.isArray(body.origins) || !body.origins.length)
          throw new Error('Enter an exact app origin')
        await operator.addOrigins(body.origins)
        updateOrigins()
        return
      }
      if (body?.type === 'configure') {
        const patch = body.patch
        if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
            Object.keys(patch).some(key =>
              !['web', 'model', 'autoModel', 'autoTts', 'ttsModel',
                'kokoroBackend', 'origins']
                .includes(key)))
          throw new Error('Invalid operator configuration')
        await operator.configure(patch)
        if (Object.hasOwn(patch, 'origins')) updateOrigins()
        return
      }
      if (body?.type === 'model') {
        if (!operator.status().operator.models.some(m => m.id === body.id))
          throw new Error('Unknown model')
        if (operator.installing || operator.modelState === 'starting' ||
            operator.ttsState === 'starting')
          throw new Error('Model operation already in progress')
        // Don't hold the daemon control lock during downloads/model startup.
        operator.modelAction(body.id).catch(() => {})
        return
      }
      throw new Error('Unknown operator command')
    },
  }
}

module.exports = { createDaemonOperator, openJsonPreferences }
