// packages/daemon/cli/client.cjs

const http = require('node:http')

const MAX_REPLY = 256 * 1024
const SERVICE = 'simple-stt-local-service'

function failure(message, code = 'UNAVAILABLE') {
  return Object.assign(new Error(message), { code })
}

function safeText(value, secrets = []) {
  let text = String(value ?? '')
  for (const secret of secrets.filter(Boolean))
    text = text.split(String(secret)).join('[redacted]')
  return text.replace(
    /(bearer\s+|(?:token|secret|password)[=:]\s*)[^\s,;}]+/gi,
    '$1[redacted]',
  ).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, 4096)
}

function endpoint(value) {
  const url = new URL(value)
  if (url.protocol !== 'http:' || url.username || url.password ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.pathname !== '/' || url.search || url.hash)
    throw failure('A loopback service URL is required', 'INVALID_URL')
  return url
}

function matches(value, owner) {
  return value?.service === SERVICE && value.protocolVersion === 1 &&
    value.instanceId === owner.instanceId &&
    value.generation === owner.generation && value.kind === owner.kind
}

function requestControl(owner, action, options = {}) {
  const url = endpoint(owner.url)
  if (!owner.operatorToken || !owner.instanceId ||
      !Number.isSafeInteger(owner.generation) || owner.generation < 1)
    return Promise.reject(failure('Service ownership is incomplete', 'OWNER'))
  if (!['status', 'logs', 'stop', 'restart', 'operator'].includes(action))
    return Promise.reject(failure('Unsupported service command', 'COMMAND'))
  const mutation = ['stop', 'restart', 'operator'].includes(action)
  if (mutation && owner.kind !== 'daemon')
    return Promise.reject(failure(
      'The desktop application owns this service', 'EMBEDDED',
    ))
  const payload = mutation ? JSON.stringify(options.body || {}) : null
  const signal = options.signal
  if (signal?.aborted)
    return Promise.reject(failure('Service observation cancelled', 'ABORTED'))
  const request = options.request || http.request
  return new Promise((resolve, reject) => {
    let settled = false
    let deadline
    const timers = options.timers || { setTimeout, clearTimeout }
    const finish = (error, value) => {
      if (settled) return
      settled = true
      timers.clearTimeout(deadline)
      signal?.removeEventListener('abort', aborted)
      error ? reject(error) : resolve(value)
    }
    const aborted = () => {
      const error = failure(mutation
        ? 'Command outcome unconfirmed; it was not replayed'
        : 'Service observation cancelled', 'ABORTED')
      req.destroy(error)
      finish(error)
    }
    const headers = {
      Authorization: `Bearer ${owner.operatorToken}`,
      Origin: url.origin,
      'x-simple-stt-instance': owner.instanceId,
      'x-simple-stt-generation': String(owner.generation),
      'x-simple-stt-protocol': '1',
    }
    if (payload) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(payload)
    }
    const req = request(new URL(`/api/control/${action}`, url), {
      method: mutation ? 'POST' : 'GET',
      headers,
      ...(url.hostname === 'localhost' ? { family: 4 } : {}),
    }, response => {
      let size = 0
      const chunks = []
      response.on('data', chunk => {
        size += Buffer.byteLength(chunk)
        if (size > MAX_REPLY) {
          const error = failure('Service reply exceeded its limit', 'REPLY')
          response.destroy(error)
          req.destroy(error)
          finish(error)
        } else chunks.push(Buffer.from(chunk))
      })
      response.on('error', error => finish(failure(safeText(
        error.message, [owner.operatorToken, owner.settings?.sessionToken],
      ), error.code)))
      response.on('end', () => {
        let body
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
        catch {
          return finish(failure('Service returned an invalid reply', 'REPLY'))
        }
        if (response.statusCode < 200 || response.statusCode >= 300)
          return finish(failure(
            safeText(body.error?.message || body.error || body.message ||
              `Service command failed (${response.statusCode})`,
            [owner.operatorToken, owner.settings?.sessionToken]),
            response.statusCode === 401 || response.statusCode === 403
              ? 'DENIED' : 'REPLY',
          ))
        finish(null, body)
      })
    })
    req.on('error', error => finish(failure(safeText(
      error.message, [owner.operatorToken, owner.settings?.sessionToken],
    ), error.code)))
    const timedOut = () => {
      const error = failure(
        mutation ? 'Command reply not confirmed; it was not replayed' :
          'Service reply deadline exceeded',
        'TIMEOUT',
      )
      req.destroy(error)
      finish(error)
    }
    req.setTimeout(options.timeout ?? 3000, timedOut)
    deadline = timers.setTimeout(timedOut, options.timeout ?? 3000)
    signal?.addEventListener('abort', aborted, { once: true })
    if (signal?.aborted) aborted()
    else req.end(payload)
  })
}

module.exports = {
  endpoint,
  failure,
  matches,
  requestControl,
  safeText,
  SERVICE,
}
