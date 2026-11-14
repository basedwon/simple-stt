// packages/daemon/config/migrate.cjs

const fs = require('node:fs')
const path = require('node:path')
const { resolveServiceSettings } = require('./settings.cjs')
const { Admission, exited } = require('../cli/lifecycle.cjs')

function prepareDefaultLayout(action, options = {}) {
  const old = resolveServiceSettings({ ...options, legacyLayout: true })
  const next = resolveServiceSettings(options)
  const exists = file => fs.existsSync(file)
  const dirs = ['configDir', 'dataRoot', 'runtimeDir']
  if (!dirs.some(key => exists(old[key]))) return {}
  const admission = new Admission(old.runtimeDir)
  const owner = admission.read()
  const locked = admission.locked()
  if ((owner && !exited(owner, options.inspect)) || (locked && !owner)) {
    if (['start', 'restart'].includes(action))
      throw new Error('Stop the legacy Simple STT server before migrating')
    return { configDir: old.configDir, dataRoot: old.dataRoot,
      runtimeDir: old.runtimeDir }
  }
  fs.mkdirSync(next.configDir, { recursive: true, mode: 0o700 })
  const lock = path.join(next.configDir, '.migration')
  fs.mkdirSync(lock, { mode: 0o700 })
  try {
    // Refuse ambiguous custody, never merge two existing databases.
    const moves = ['dataRoot', 'runtimeDir']
      .filter(key => exists(old[key]))
      .map(key => [old[key], next[key]])
    if (exists(old.configDir)) {
      for (const name of fs.readdirSync(old.configDir)) {
        moves.push([path.join(old.configDir, name),
          path.join(next.configDir, name)])
      }
    }
    for (const [source, destination] of moves) {
      if (exists(destination))
        throw new Error('Simple STT migration conflict: ' + destination)
      if (fs.lstatSync(source).isSymbolicLink())
        throw new Error('Simple STT migration refuses symbolic links')
    }
    // Rename, not copy: credentials keep their permissions and Levelplane
    // retains a single durable owner. If interrupted, remaining files retry.
    for (const [source, destination] of moves)
      fs.renameSync(source, destination)
    if (exists(old.configDir)) fs.rmdirSync(old.configDir)
  } finally {
    fs.rmdirSync(lock)
  }
  return {}
}

module.exports = { prepareDefaultLayout }
