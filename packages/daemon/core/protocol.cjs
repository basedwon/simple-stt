// packages/daemon/core/protocol.cjs

const SERVICE_NAME = 'simple-stt-local-service'
const PROTOCOL_VERSION = 1
const IDENTITY_HEADERS = [
  'x-simple-stt-protocol',
  'x-simple-stt-instance',
  'x-simple-stt-generation',
]

function serviceIdentity(options) {
  const identity = {
    service: SERVICE_NAME,
    protocolVersion: PROTOCOL_VERSION,
    instanceId: options.instanceId,
    generation: options.generation ?? 1,
    kind: options.kind || 'daemon',
  }
  if (typeof identity.instanceId !== 'string' ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(identity.instanceId))
    throw new Error('Service instance ID must be an opaque 8–128 character ID')
  if (!Number.isSafeInteger(identity.generation) || identity.generation < 1)
    throw new Error('Service generation must be a positive safe integer')
  if (!['daemon', 'desktop'].includes(identity.kind))
    throw new Error('Service kind must be daemon or desktop')
  return Object.freeze(identity)
}

function identityError(headers, identity, required = false) {
  if (!identity) return null
  const version = headers['x-simple-stt-protocol']
  const instance = headers['x-simple-stt-instance']
  const generation = headers['x-simple-stt-generation']
  if ((required || version !== undefined) &&
      version !== String(identity.protocolVersion))
    return 'host-protocol-mismatch'
  if ((required || instance !== undefined) && instance !== identity.instanceId)
    return 'host-instance-changed'
  if ((required || generation !== undefined) &&
      generation !== String(identity.generation))
    return 'host-generation-changed'
  return null
}

function checkedCapabilities(values = []) {
  const valid = new Set(['clipboard', 'native-paste', 'storage'])
  const selected = Array.isArray(values) ? values : [values]
  for (const value of selected) {
    if (!valid.has(value)) throw new Error('Unknown host capability: ' + value)
  }
  return new Set(selected)
}

function checkedOrigins(values = []) {
  const origins = new Set()
  const selected = Array.isArray(values) ? values : [values]
  for (const value of selected) {
    if (typeof value !== 'string')
      throw new Error('Allowed origin must be an exact origin')
    let parsed
    try {
      parsed = new URL(value)
    } catch {
      throw new Error('Allowed origin must be an exact origin')
    }
    const browserOrigin = ['http:', 'https:'].includes(parsed.protocol) &&
      parsed.origin === value
    const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/.test(value) ||
      /^moz-extension:\/\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
        .test(value)
    if (!browserOrigin && !extensionOrigin)
      throw new Error('Allowed origin must be exact: ' + value)
    origins.add(value)
  }
  return origins
}

function isLoopbackAddress(value) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']
    .includes(String(value).replace(/^\[|\]$/g, ''))
}

function loopbackRequest(req, server) {
  if (!isLoopbackAddress(req.socket.remoteAddress)) return false
  const value = req.headers.host
  if (typeof value !== 'string' || !value) return false
  let parsed
  try {
    parsed = new URL('http://' + value)
  } catch {
    return false
  }
  const port = String(server.address()?.port || '')
  return value === parsed.host && !parsed.username && !parsed.password &&
    parsed.pathname === '/' && !parsed.search && !parsed.hash &&
    isLoopbackAddress(parsed.hostname) && (parsed.port || '80') === port
}

module.exports = {
  SERVICE_NAME,
  PROTOCOL_VERSION,
  IDENTITY_HEADERS,
  serviceIdentity,
  identityError,
  checkedCapabilities,
  checkedOrigins,
  isLoopbackAddress,
  loopbackRequest,
}
