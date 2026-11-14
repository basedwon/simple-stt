// packages/daemon/config/settings.cjs

const path = require('node:path')
const os = require('node:os')
const { readFile } = require('node:fs/promises')
const {
  checkedCapabilities,
  checkedOrigins,
} = require('../core/protocol.cjs')

const DEFAULT_PORT = 9986
const CONFIG_KEYS = new Set([
  'host', 'port', 'dataRoot', 'webRoot', 'capabilities', 'allowedOrigins',
  'requireClientToken', 'allowExtensionClipboard',
])

function absolute(value, label, paths = path) {
  if (typeof value !== 'string' || !paths.isAbsolute(value))
    throw new Error(label + ' requires an absolute path')
  return paths.resolve(value)
}

function resolveServiceSettings(options = {}) {
  const platform = options.platform || process.platform
  const env = options.env || process.env
  const paths = platform === 'win32' ? path.win32 : path
  const home = options.home || os.homedir()
  let configDir
  let dataRoot
  let runtimeDir

  if (options.rootDir) {
    const root = absolute(options.rootDir, 'Service root', paths)
    configDir = paths.join(root, 'config')
    dataRoot = paths.join(root, 'data')
    runtimeDir = paths.join(root, 'run')
  } else if (!options.legacyLayout) {
    configDir = paths.join(home, '.simple-stt')
    dataRoot = paths.join(configDir, 'data')
    runtimeDir = paths.join(configDir, 'run')
  } else if (platform === 'win32') {
    const root = paths.join(env.LOCALAPPDATA ||
      paths.join(home, 'AppData', 'Local'), 'SimpleSTT')
    configDir = paths.join(root, 'config')
    dataRoot = paths.join(root, 'data')
    runtimeDir = paths.join(root, 'run')
  } else if (platform === 'darwin') {
    const root = paths.join(home, 'Library', 'Application Support', 'SimpleSTT')
    configDir = paths.join(root, 'config')
    dataRoot = paths.join(root, 'data')
    runtimeDir = paths.join(root, 'run')
  } else {
    configDir = paths.join(env.XDG_CONFIG_HOME || paths.join(home, '.config'),
      'simple-stt')
    dataRoot = paths.join(env.XDG_DATA_HOME ||
      paths.join(home, '.local', 'share'), 'simple-stt')
    runtimeDir = paths.join(env.XDG_STATE_HOME ||
      paths.join(home, '.local', 'state'), 'simple-stt', 'run')
  }

  configDir = absolute(options.configDir || configDir, 'Config directory',
    paths)
  dataRoot = absolute(options.dataRoot || dataRoot, 'Data directory', paths)
  runtimeDir = absolute(options.runtimeDir || runtimeDir, 'Runtime directory',
    paths)
  const host = options.host || '127.0.0.1'
  if (!['127.0.0.1', 'localhost', '::1'].includes(host))
    throw new Error('Service listener must use an explicit loopback host')
  const port = Number(options.port ?? DEFAULT_PORT)
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Service port must be an integer from 0 to 65535')

  return {
    host,
    port,
    configDir,
    dataRoot,
    runtimeDir,
    configFile: absolute(options.configFile ||
      paths.join(configDir, 'service.json'), 'Config file', paths),
    credentialsFile: absolute(options.credentialsFile ||
      paths.join(configDir, 'credentials.json'), 'Credentials file', paths),
    webRoot: options.webRoot
      ? absolute(options.webRoot, 'Prebuilt web directory', paths) : null,
  }
}

async function loadServiceConfig(options = {}) {
  const initial = resolveServiceSettings(options)
  let configured = {}
  try {
    const text = await (options.readFile || readFile)(initial.configFile,
      'utf8')
    if (Buffer.byteLength(text) > 64 * 1024)
      throw new Error('Service configuration exceeds 64 KiB')
    configured = JSON.parse(text)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (!configured || typeof configured !== 'object' ||
      Array.isArray(configured))
    throw new Error('Service configuration must be a JSON object')
  for (const key of Object.keys(configured)) {
    if (!CONFIG_KEYS.has(key))
      throw new Error('Unsupported service configuration key: ' + key)
  }
  const overrides = Object.fromEntries(Object.entries(options)
    .filter(([, value]) => value !== undefined))
  const merged = { ...configured, ...overrides }
  if (!Object.hasOwn(merged, 'webRoot') && options.defaultWebRoot)
    merged.webRoot = options.defaultWebRoot
  const requireClientToken = merged.requireClientToken ??
    options.defaultRequireClientToken ?? true
  if (typeof requireClientToken !== 'boolean')
    throw new Error('requireClientToken must be boolean')
  const allowExtensionClipboard = merged.allowExtensionClipboard ?? false
  if (typeof allowExtensionClipboard !== 'boolean')
    throw new Error('allowExtensionClipboard must be boolean')
  return {
    ...resolveServiceSettings(merged), requireClientToken,
    allowExtensionClipboard,
    capabilities: [...checkedCapabilities(merged.capabilities === undefined
      ? options.defaultCapabilities : merged.capabilities)],
    allowedOrigins: [...checkedOrigins(merged.allowedOrigins)],
  }
}

module.exports = { DEFAULT_PORT, resolveServiceSettings, loadServiceConfig }
