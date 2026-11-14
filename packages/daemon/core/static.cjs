// packages/daemon/core/static.cjs

const { readFile, realpath, stat } = require('node:fs/promises')
const path = require('node:path')
const { json } = require('./api.cjs')

async function prepareWeb(root) {
  if (!root) return { enabled: false, state: 'disabled', root: null }
  try {
    const resolved = await realpath(root)
    const index = await stat(path.join(resolved, 'index.html'))
    if (!index.isFile()) throw new Error('Missing prebuilt web entry')
    return { enabled: true, state: 'ready', root: resolved }
  } catch {
    return { enabled: true, state: 'unavailable', root: null,
      error: 'prebuilt-web-unavailable' }
  }
}

async function serveWeb(web, pathname, res, method = 'GET') {
  if (!['GET', 'HEAD'].includes(method)) {
    res.setHeader('allow', 'GET, HEAD')
    return json(res, 405, { error: 'method-not-allowed' })
  }
  if (web.state !== 'ready')
    return json(res, web.enabled ? 503 : 404, {
      error: web.enabled ? 'prebuilt-web-unavailable' : 'not-found',
    })
  let file
  try {
    const decoded = decodeURIComponent(pathname).replace(/^\/+/, '')
    file = path.resolve(web.root, decoded || 'index.html')
  } catch {
    return json(res, 400, { error: 'invalid-path' })
  }
  if (!inside(web.root, file))
    return json(res, 403, { error: 'forbidden' })
  try {
    if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html')
    file = await realpath(file)
    if (!inside(web.root, file))
      return json(res, 403, { error: 'forbidden' })
    let body = await readFile(file)
    if (file === path.join(web.root, 'index.html')) {
      body = Buffer.from(body.toString('utf8').replace('<head>',
        '<head><meta name="simple-stt-storage" content="server">'))
    }
    res.writeHead(200, {
      'cache-control': file.endsWith('.html') ? 'no-cache' :
        'public, max-age=60',
      'content-type': contentType(file),
      'x-content-type-options': 'nosniff',
    })
    res.end(method === 'HEAD' ? undefined : body)
    return true
  } catch {
    return json(res, 404, { error: 'not-found' })
  }
}

function inside(root, file) {
  return file === root || file.startsWith(root + path.sep)
}

function contentType(file) {
  const types = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.wasm': 'application/wasm',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
  }
  return types[path.extname(file)] || 'application/octet-stream'
}

module.exports = { prepareWeb, serveWeb }
