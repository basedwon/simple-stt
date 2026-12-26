// apps/web/server/whistle-assets.cjs

const { createHash } = require('node:crypto')
const { constants } = require('node:fs')
const { copyFile, mkdir, open, realpath } = require('node:fs/promises')
const path = require('node:path')
const { pipeline } = require('node:stream/promises')
const { projectConfig } = require('../../../config/project.cjs')

const ROUTE_PREFIX = '/models/whistle/'
const HASH_BUFFER_SIZE = 64 * 1024

const manifest = require(
  '../../../adapters/recognition/whistle/model-manifest.json',
)
const whistleFiles = Object.freeze(manifest.modelFiles.map(checkedFile))

function createWhistleAssets(opts = {}) {
  const family = opts.family || 'whistle'
  if (!['whistle', 'silero', 'kokoro', 'piper'].includes(family))
    throw new Error('Unknown model asset family')
  const prefix = '/models/' + family + '/'
  const files = checkedFiles(opts.files || whistleFiles)
  const byRoute = new Map(files.map(file => [routeKey(file), file]))
  const directoryFor = opts.directoryFor || defaultDirectoryFor(opts)

  async function handler(req, res, url, webRoot) {
    if (!isAssetPath(url.pathname, prefix)) return false
    const file = routeFile(url.pathname, byRoute)
    if (!file) return assetJson(res, 404, 'not-found')
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.setHeader('allow', 'GET, HEAD')
      return assetJson(res, 405, 'method-not-allowed')
    }
    try {
      const bundled = webRoot && path.join(webRoot, 'models', family,
        file.revision)
      const handle = await openVerifiedAsset(file, directoryFor(file), bundled)
      try {
        res.writeHead(200, assetHeaders(file))
        if (req.method === 'HEAD') {
          res.end()
          return true
        }
        await pipeline(handle.createReadStream({
          autoClose: false,
          start: 0,
        }), res)
      } finally {
        await handle.close()
      }
      return true
    } catch (error) {
      if (res.headersSent || res.destroyed) {
        res.destroy()
        return true
      }
      return assetJson(res, assetStatus(error), assetErrorName(error))
    }
  }

  async function stage(destinationRoot) {
    const output = path.resolve(destinationRoot)
    const staged = []
    for (const file of files) {
      const source = path.resolve(directoryFor(file))
      await verifyWhistleAsset(file, source)
      const directory = path.join(output, 'models', family, file.revision)
      const target = path.join(directory, file.name)
      await mkdir(directory, { recursive: true })
      await copyFile(path.join(source, file.name), target)
      await verifyWhistleAsset(file, directory)
      staged.push(target)
    }
    return staged
  }

  return {
    directoryFor,
    files: [...files],
    handler,
    stage,
  }
}

function defaultDirectoryFor(opts) {
  if (opts.modelsRoot) {
    const modelsRoot = path.resolve(opts.modelsRoot)
    return file => path.join(modelsRoot, repositoryOwner(file), file.revision)
  }
  const config = projectConfig(opts)
  return file => config.resolve(`@@data/models/${repositoryOwner(file)}/` +
    file.revision)
}

async function verifyWhistleAsset(file, directory) {
  const handle = await openVerifiedAsset(checkedFile(file), directory)
  await handle.close()
}

async function openVerifiedAsset(file, directory, bundled) {
  const root = path.resolve(directory)
  const target = path.resolve(root, file.name)
  if (!target.startsWith(root + path.sep)) throw assetError('ASSET_MISSING')
  let handle
  try {
    handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (!bundled || error.code !== 'ENOENT') throw missingAssetError(error)
    // Only the exact pinned route may fall back to the prepared web root.
    const candidate = path.join(bundled, file.name)
    const resolved = await realpath(candidate).catch(cause => {
      throw missingAssetError(cause)
    })
    if (resolved !== candidate) throw assetError('ASSET_MISSING')
    return openVerifiedAsset(file, bundled)
  }
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size !== file.bytes)
      throw assetError('ASSET_CHECKSUM')
    await verifyHandle(handle, file)
    const after = await handle.stat()
    if (!sameFile(before, after)) throw assetError('ASSET_CHECKSUM')
    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

async function verifyHandle(handle, file) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(HASH_BUFFER_SIZE)
  let offset = 0
  while (offset < file.bytes) {
    const length = Math.min(buffer.length, file.bytes - offset)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    if (!bytesRead) break
    hash.update(buffer.subarray(0, bytesRead))
    offset += bytesRead
  }
  if (offset !== file.bytes || hash.digest('hex') !== file.sha256)
    throw assetError('ASSET_CHECKSUM')
}

function sameFile(before, after) {
  return before.dev === after.dev && before.ino === after.ino &&
    before.size === after.size && before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
}

function routeFile(pathname, byRoute) {
  const parts = pathname.split('/')
  if (parts.length !== 5) return null
  const revision = decodeSegment(parts[3])
  const name = decodeSegment(parts[4])
  if (!revision || !name) return null
  return byRoute.get(`${revision}/${name}`) || null
}

function isAssetPath(pathname, prefix = ROUTE_PREFIX) {
  return pathname === prefix.slice(0, -1) ||
    pathname.startsWith(prefix)
}

function decodeSegment(value) {
  try {
    const decoded = decodeURIComponent(value)
    return decoded.includes('/') || decoded.includes('\\') ? null : decoded
  } catch {
    return null
  }
}

function routeKey(file) {
  return `${file.revision}/${file.name}`
}

function checkedFiles(files) {
  if (!Array.isArray(files) || !files.length)
    throw new Error('Whistle asset manifest must contain files')
  const checked = files.map(checkedFile)
  const names = new Set(checked.map(routeKey))
  if (names.size !== checked.length)
    throw new Error('Whistle asset manifest contains duplicate routes')
  return checked
}

function checkedFile(file) {
  if (!file || typeof file !== 'object' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(file.name) ||
      !/^[a-f0-9]{40}$/.test(file.revision) ||
      !['whistle', 'needle3', 'silero', 'kokoro', 'piper'].includes(file.repository) ||
      !Number.isSafeInteger(file.bytes) || file.bytes < 1 ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      typeof file.contentType !== 'string' || !file.contentType) {
    throw new Error('Invalid Whistle asset manifest entry')
  }
  return Object.freeze({
    name: file.name,
    revision: file.revision,
    repository: file.repository,
    bytes: file.bytes,
    sha256: file.sha256,
    contentType: file.contentType,
  })
}

function repositoryOwner(file) {
  if (file.repository === 'silero') return 'simple-stt-silero'
  if (file.repository === 'kokoro') return 'simple-stt-kokoro'
  return file.repository === 'whistle' ? 'cactus-whistle' : 'cactus-needle3'
}

function assetHeaders(file) {
  return {
    'cache-control': 'public, max-age=31536000, immutable',
    'content-length': file.bytes,
    'content-type': file.contentType,
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
  }
}

function missingAssetError(error) {
  if (['EACCES', 'EISDIR', 'ELOOP', 'ENOENT', 'ENOTDIR'].includes(error.code))
    return assetError('ASSET_MISSING')
  return error
}

function assetError(code) {
  const error = new Error(code)
  error.code = code
  return error
}

function assetStatus(error) {
  if (error.code === 'ASSET_MISSING') return 404
  if (error.code === 'ASSET_CHECKSUM') return 409
  return 500
}

function assetErrorName(error) {
  if (error.code === 'ASSET_MISSING') return 'asset-missing'
  if (error.code === 'ASSET_CHECKSUM') return 'asset-integrity-failed'
  return 'asset-unavailable'
}

function assetJson(res, status, error) {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  res.end(JSON.stringify({ error }))
  return true
}

module.exports = {
  ROUTE_PREFIX,
  createWhistleAssets,
  verifyWhistleAsset,
  whistleFiles,
}
