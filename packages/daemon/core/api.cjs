// packages/daemon/core/api.cjs

const { timingSafeEqual } = require('node:crypto')
const { identityError, IDENTITY_HEADERS } = require('./protocol.cjs')

const BODY_LIMIT = 8 * 1024 * 1024 + 4096
const workspaceId = /^[a-zA-Z0-9_-]{1,80}$/
let pastePolicy


const { workspaceOperation } = require('./workspace-api.cjs')

function createApi(opts) {
  const grantedCapabilities = new Set(opts.capabilities || [])
  if (!grantedCapabilities.has('clipboard') ||
      opts.clipboard?.supportsPaste !== true ||
      typeof opts.clipboard.paste !== 'function')
    grantedCapabilities.delete('native-paste')
  const allowedOrigins = opts.origins
  const token = opts.sessionToken
  const requireToken = opts.requireClientToken !== false
  const maxBodyBytes = opts.maxBodyBytes || BODY_LIMIT
  let repository
  let opening
  let storageIdentity
  let closed = false
  let closing

  function rejectClosed(res) {
    return closed && json(res, 503, {
      error: 'host-closing', deliveryUncertain: false,
    })
  }

  function rejectCaller(req, res) {
    return (req.aborted || res.destroyed) && json(res, 400, {
      error: 'request-aborted', deliveryUncertain: false,
    })
  }

  function log(level, message) {
    // Diagnostics must never turn a confirmed delivery into a failed reply.
    try { opts.log?.(level, message) } catch {}
  }

  function logFailure(operation, error, uncertain) {
    const native = nativeDiagnostic(error)
    const detail = native ? nativeSummary(native) : 'Operation failed'
    const outcome = uncertain
      ? 'Check the destination before retrying'
      : 'Nothing was sent'
    log('error', operation + ' failed: ' + detail + '. ' + outcome)
    return native
  }

  async function handler(req, res, url) {
    const origin = req.headers.origin
    const workspace = /^\/api\/workspaces\/([^/]+)(\/read|\/ops|\/revision(?:\/read)?)?$/
      .exec(url.pathname)
    const clipboardRead = url.pathname === '/api/clipboard/read'
    // ServiceHost has already validated the loopback peer and Host.
    // This opt-in grants clipboard access, never storage or control.
    const extensionClipboard = opts.allowExtensionClipboard === true &&
      !requireToken && grantedCapabilities.has('clipboard') &&
      /^chrome-extension:\/\/[a-p]{32}$/.test(origin || '')
    const clipboardRoute = ['/api/capabilities', '/api/clipboard',
      '/api/clipboard/read', '/api/clipboard/paste'].includes(url.pathname)
    const requestOrigins = opts.ownWebOrigin?.(req)
      ? new Set([...allowedOrigins, origin]) : allowedOrigins
    const origins = extensionClipboard && clipboardRoute
      ? new Set([...requestOrigins, origin]) : requestOrigins
    const capabilities = extensionClipboard && !allowedOrigins.has(origin)
      ? new Set([...grantedCapabilities].filter(name => name !== 'storage'))
      : grantedCapabilities
    const methods = url.pathname === '/api/capabilities' ? ['GET', 'POST'] :
      workspace?.[2] === '/revision' ? ['GET'] :
      url.pathname === '/api/clipboard/paste' || clipboardRead || workspace?.[2]
        ? ['POST'] : ['GET', 'PUT']

    if (origin && origins.has(origin)) {
      for (const [name, value] of Object.entries(corsHeaders(origin, methods)))
        res.setHeader(name, value)
    }

    if (req.method === 'OPTIONS')
      return preflight(req, res, origins, methods)

    if (url.pathname === '/api/health' && req.method === 'GET')
      return json(res, 200, opts.health())

    if (!url.pathname.startsWith('/api/')) return false

    if (!origin) return json(res, 403, { error: 'origin-required' })
    if (!origins.has(origin))
      return json(res, 403, { error: 'origin-not-allowed' })

    const handshake = url.pathname === '/api/capabilities'
    const originOnly = !requireToken && !req.headers.authorization
    const mismatch = identityError(req.headers, opts.identity,
      originOnly && !handshake)
    if (mismatch) return json(res, 409, {
      error: mismatch, deliveryUncertain: false,
    })

    if (url.pathname === '/api/capabilities' &&
        ['GET', 'POST'].includes(req.method)) {
      if (!authorized(req, origin, origins, token, requireToken))
        return json(res, accessStatus(origin, origins), {
          error: 'unauthorized',
        })
      if (rejectClosed(res)) return true
      let storageId
      if (capabilities.has('storage') && opts.storageIdentity) {
        try {
          storageId = await (storageIdentity ||= opts.storageIdentity())
        } catch {
          storageIdentity = null
          return json(res, 503, { error: 'storage-unavailable' })
        }
        if (rejectClosed(res)) return true
      }
      return json(res, 200, {
        ...opts.identity,
        ...(storageId ? { storageId } : {}),
        capabilities: [...capabilities].sort(),
        ...(opts.openRepository && capabilities.has('storage')
          ? { workspaceSync: 1, correctionFieldSync: 1, historyApi: 1 } : {}),
        ...(opts.modelStatus ? { models: opts.modelStatus(origin) } : {}),
      })
    }

    if (workspace) {
      if (!requireAccess(req, res, origin, origins, token, requireToken,
        capabilities,
        'storage')) return true
      if (rejectClosed(res)) return true
      if (!workspaceId.test(workspace[1]))
        return json(res, 400, { error: 'invalid-workspace-id' })
      if (!methods.includes(req.method))
        return json(res, 405, { error: 'method-not-allowed' })
      if (!opts.openRepository)
        return json(res, 503, { error: 'storage-unavailable' })
      try {
        if (!repository) {
          try {
            repository = await (opening ||= opts.openRepository())
          } catch (error) {
            opening = null
            throw error
          }
        }
        if (rejectClosed(res)) return true
        if (workspace[2]?.startsWith('/revision')) {
          const revision = repository.revision
            ? await repository.revision(workspace[1])
            : (await repository.loadRecord?.(workspace[1]))?.revision || 0
          return json(res, 200, { revision })
        }
        if (workspace[2] === '/ops') {
          const body = await readJson(req, maxBodyBytes)
          if (rejectClosed(res) || rejectCaller(req, res)) return true
          // An explicitly admitted storage origin can use the History API.
          // Database-wide reset/import/remove remain on the owned web app.
          if (origin !== 'http://' + req.headers.host &&
              (!allowedOrigins.has(origin) ||
                !/^history\./.test(body.action || '')))
            return json(res, 403, { error: 'origin-not-allowed' })
          const value = await workspaceOperation(repository, workspace[1], body)
          return json(res, 200, { value: value ?? null })
        }
        if (req.method === 'GET' || workspace[2]) {
          if (typeof repository.loadRecord === 'function') {
            const record = await repository.loadRecord(workspace[1])
            return json(res, 200, { id: workspace[1],
              state: record?.state ?? null, revision: record?.revision ?? 0 })
          }
          const state = await repository.load(workspace[1])
          return json(res, 200, { id: workspace[1], state: state ?? null })
        }
        if (req.method === 'PUT') {
          const body = await readJson(req, maxBodyBytes)
          if (rejectClosed(res)) return true
          if (!Object.hasOwn(body, 'state'))
            return json(res, 400, { error: 'state-required' })
          const expectedRevision = body.expectedRevision
          if (expectedRevision !== undefined &&
              (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0))
            return json(res, 400, { error: 'invalid-revision' })
          const preserve = body.preserveCorrectionFields || []
          if (!Array.isArray(preserve) || preserve.some(key => ![
            'enabled', 'vocabulary', 'rules', 'learner', 'entries',
          ].includes(key)))
            return json(res, 400, { error: 'invalid-correction-fields' })
          const result = await repository.save(workspace[1], body.state,
            body.writePolicy === 'latest' ? {
              ...(expectedRevision === undefined ? {} : { expectedRevision }),
              ...(Array.isArray(body.retained) ? { retained: body.retained } : {}),
              checkpoint: body.checkpoint === true,
              preserveCorrectionFields: preserve,
            } : expectedRevision === undefined ? undefined : { expectedRevision })
          return expectedRevision === undefined && body.writePolicy !== 'latest'
            ? json(res, 204) :
            json(res, 200, { revision: result.revision,
              ...(preserve.some(key =>
                JSON.stringify(result.state?.corrections?.[key]) !==
                JSON.stringify(body.state?.corrections?.[key]))
                ? { correctionFieldsPreserved: true } : {}),
            })
        }
      } catch (error) {
        if (error.code === 'conflict')
          return json(res, 409, { error: 'workspace-conflict' })
        return json(res, bodyErrorStatus(error, 500), {
          error: ['body-too-large', 'invalid-json', 'request-aborted']
            .includes(error.code)
            ? error.code : 'storage-failed',
        })
      }
      return json(res, 405, { error: 'method-not-allowed' })
    }

    if (url.pathname === '/api/clipboard/paste') {
      if (!requireAccess(req, res, origin, origins, token, requireToken,
        capabilities,
        'clipboard') ||
        !requireAccess(req, res, origin, origins, token, requireToken,
        capabilities,
          'native-paste')) return true
      if (rejectClosed(res)) return true
      if (req.method !== 'POST')
        return json(res, 405, { error: 'method-not-allowed' })
      if (rejectCaller(req, res)) return true
      let invoked = false
      try {
        const body = await readJson(req, maxBodyBytes)
        if (rejectCaller(req, res)) return true
        const policy = await (pastePolicy ||=
          import('../shared/paste-chunks.mjs'))
        const chunkLimit = policy.normalizeChunkLimit(body.chunkLimit)
        const chunks = policy.splitPasteText(body.text, chunkLimit)
        if (rejectClosed(res) || rejectCaller(req, res)) return true
        invoked = true
        log('info', 'Preparing native paste (' + chunks.length + ' chunks)')
        const receipt = await opts.clipboard.paste(body.text, { chunkLimit })
        if (!policy.isCompletePasteReceipt(receipt, chunks.length)) {
          const native = logFailure('Native paste', {
            code: 'NATIVE_PASTE_UNCONFIRMED',
          }, true)
          return json(res, 502, {
            error: 'native-paste-uncertain', deliveryUncertain: true, native,
          })
        }
        const timing = receipt.timing
        const phases = ['workerMs', 'prepareMs', 'firstDispatchMs',
          'deliveryMs'].filter(key => Number.isSafeInteger(timing?.[key]) &&
          timing[key] >= 0).map(key => key + '=' + timing[key])
        log('info', 'Native paste acknowledged (' + chunks.length + ' chunks' +
          (phases.length ? '; ' + phases.join(' ') : '') + ')')
        return json(res, 200, {
          ok: true, pasted: true, acknowledged: true,
          chunkCount: receipt.chunkCount,
        })
      } catch (error) {
        const failure = pasteFailure(error, invoked)
        const native = invoked
          ? logFailure('Native paste', error, failure.uncertain) : undefined
        return json(res, failure.status, {
          error: failure.code, deliveryUncertain: failure.uncertain,
          ...(native ? { native } : {}),
        })
      }
    }

    if (url.pathname === '/api/clipboard' || clipboardRead) {
      if (!requireAccess(req, res, origin, origins, token, requireToken,
        capabilities,
        'clipboard')) return true
      if (rejectClosed(res)) return true
      if (rejectCaller(req, res)) return true
      if (!methods.includes(req.method))
        return json(res, 405, { error: 'method-not-allowed' })
      if (!opts.clipboard) return json(res, 503, {
        error: 'clipboard-unavailable', deliveryUncertain: false,
      })
      let invoked = false
      try {
        if (req.method === 'GET' || clipboardRead) {
          if (typeof opts.clipboard.read !== 'function')
            return json(res, 503, { error: 'clipboard-unavailable' })
          return json(res, 200, { text: await opts.clipboard.read() })
        }
        if (req.method === 'PUT') {
          if (typeof opts.clipboard.write !== 'function')
            return json(res, 503, { error: 'clipboard-unavailable' })
          const body = await readJson(req, maxBodyBytes)
          if (rejectClosed(res)) return true
          if (typeof body.text !== 'string')
            return json(res, 400, { error: 'text-required' })
          if (rejectCaller(req, res)) return true
          invoked = true
          await opts.clipboard.write(body.text)
          return json(res, 204)
        }
      } catch (error) {
        const status = error.code === 'NATIVE_BRIDGE_BUSY' ? 409 : 503
        const uncertain = invoked && error.deliveryUncertain !== false
        const native = nativeDiagnostic(error)
        if (native) logFailure(invoked ? 'Clipboard copy' : 'Clipboard read',
          error, uncertain)
        return json(res, bodyErrorStatus(error, status), {
          error: ['body-too-large', 'invalid-json', 'request-aborted']
            .includes(error.code)
            ? error.code : 'clipboard-unavailable',
          deliveryUncertain: uncertain,
          ...(native ? { native } : {}),
        })
      }
      return json(res, 405, { error: 'method-not-allowed' })
    }

    return json(res, 404, { error: 'not-found' })
  }

  function close() {
    if (closing) return closing
    closed = true
    closing = (async () => {
      const results = await Promise.allSettled([
        Promise.resolve().then(() => opts.clipboard?.dispose?.()),
        (async () => {
          const pending = repository || await opening?.catch(() => null)
          await pending?.close?.()
        })(),
      ])
      const errors = results.filter(result => result.status === 'rejected')
        .map(result => result.reason)
      if (errors.length === 1) throw errors[0]
      if (errors.length) throw new AggregateError(errors,
        'Simple STT local services close failed')
    })()
    return closing
  }

  return { close, handler }
}

function pasteFailure(error, invoked) {
  if (['body-too-large', 'invalid-json', 'request-aborted']
    .includes(error?.code))
    return {
      code: error.code, status: bodyErrorStatus(error, 400), uncertain: false,
    }
  if (error?.code === 'CLIPBOARD_INPUT')
    return { code: 'invalid-paste', status: 400, uncertain: false }
  if (error?.code === 'NATIVE_BRIDGE_BUSY')
    return { code: 'native-paste-busy', status: 409, uncertain: false }
  const uncertain = invoked && error?.deliveryUncertain !== false
  if (error?.code === 'NATIVE_BRIDGE_SHUTDOWN_UNCONFIRMED')
    return {
      code: 'native-paste-shutdown-unconfirmed', status: 503, uncertain,
    }
  return {
    code: uncertain ? 'native-paste-uncertain' : 'native-paste-unavailable',
    status: uncertain ? 502 :
      nativeDiagnostic(error)?.stage === 'preparation' ? 409 : 503,
    uncertain,
  }
}

const nativeFailures = {
  NATIVE_BRIDGE_ACCESS_DENIED: ['startup', 'access-denied'],
  NATIVE_BRIDGE_STARTUP_TIMEOUT: ['startup', 'startup-timeout'],
  NATIVE_BRIDGE_UNAVAILABLE: ['startup', 'startup-failed'],
  NATIVE_BRIDGE_STARTUP_FAILED: ['startup', 'startup-failed'],
  NATIVE_BRIDGE_SHUTDOWN_UNCONFIRMED: ['shutdown', 'shutdown-unconfirmed'],
  NATIVE_BRIDGE_BUSY: ['admission', 'busy'],
  NATIVE_PASTE_ACCESS_DENIED: ['preparation', 'access-denied'],
  NATIVE_PASTE_TARGET_UNAVAILABLE: ['preparation', 'target-unavailable'],
  NATIVE_PASTE_TARGET_CHANGED: ['preparation', 'target-changed'],
  NATIVE_PASTE_CLIPBOARD_CHANGED: ['preparation', 'clipboard-changed'],
  NATIVE_PASTE_INPUT_BLOCKED: ['preparation', 'input-blocked'],
  NATIVE_PASTE_PREPARATION_FAILED: ['preparation', 'preparation-failed'],
  NATIVE_PASTE_UNCONFIRMED: ['delivery', 'delivery-unconfirmed'],
  CLIPBOARD_COPY_FAILED: ['copy', 'copy-failed'],
  CLIPBOARD_COPY_UNCONFIRMED: ['copy', 'copy-unconfirmed'],
  CLIPBOARD_READ_FAILED: ['read', 'read-failed'],
}
const nativeReasons = {
  'access-denied': 'Windows denied access to the native operation',
  'interop-unavailable': 'WSL could not reach Windows PowerShell',
  'powershell-missing': 'Windows PowerShell could not be found',
  'startup-timeout': 'Windows worker startup timed out',
  'startup-failed': 'Windows worker could not start',
  'target-unavailable': 'Windows could not confirm the focused destination',
  'target-changed': 'The foreground Windows window changed',
  'clipboard-unavailable': 'The Windows clipboard is unavailable',
  'clipboard-changed': 'The clipboard changed during the operation',
  'input-blocked': 'Release shortcut keys before trying again',
  'input-unconfirmed': 'Windows did not confirm the paste keystroke',
  'preparation-failed': 'The Windows paste could not be prepared',
  'delivery-unconfirmed': 'Paste delivery was not confirmed',
  'shutdown-unconfirmed': 'Windows worker exit could not be confirmed',
  busy: 'Another native clipboard operation is running',
  'copy-failed': 'Windows clipboard copy failed',
  'copy-unconfirmed': 'Windows clipboard copy was not confirmed',
  'read-failed': 'Windows clipboard read failed',
}
const nativeStages = new Set([
  'startup', 'preparation', 'delivery', 'shutdown', 'admission', 'copy', 'read',
])

function nativeDiagnostic(error) {
  if (!Object.hasOwn(nativeFailures, error?.code)) return undefined
  const known = nativeFailures[error.code]
  const source = error.native || {}
  const reason = typeof source.code === 'string'
    ? source.code.replaceAll('_', '-') : ''
  const native = {
    stage: nativeStages.has(source.stage) ? source.stage : known[0],
    code: Object.hasOwn(nativeReasons, reason) ? reason : known[1],
  }
  for (const [key, maximum] of [
    ['deliveredChunks', 500], ['elapsedMs', 3600000], ['timeoutMs', 3600000],
    ['exitCode', 2147483647],
  ]) {
    if (Number.isSafeInteger(source[key]) &&
        source[key] >= 0 && source[key] <= maximum)
      native[key] = source[key]
  }
  if (typeof source.submitted === 'boolean')
    native.submitted = source.submitted
  return native
}

function nativeSummary(native) {
  const fields = [native.stage, native.code]
  if (native.exitCode !== undefined) fields.push('exit ' + native.exitCode)
  if (native.elapsedMs !== undefined) fields.push(native.elapsedMs + 'ms')
  if (native.deliveredChunks !== undefined)
    fields.push(native.deliveredChunks + ' chunks acknowledged')
  return nativeReasons[native.code] + ' [' + fields.join('; ') + ']'
}

function preflight(req, res, origins, methods) {
  const origin = req.headers.origin
  const method = req.headers['access-control-request-method']
  const headers = String(req.headers['access-control-request-headers'] || '')
    .split(',').map(value => value.trim().toLowerCase()).filter(Boolean)
  const allowedHeaders = new Set([
    'authorization', 'content-type', ...IDENTITY_HEADERS,
  ])
  if (!origins.has(origin) || !methods.includes(method) ||
    headers.some(value => !allowedHeaders.has(value)))
    return json(res, 403, { error: 'origin-not-allowed' })
  res.writeHead(204, corsHeaders(origin, methods))
  res.end()
  return true
}

function requireAccess(req, res, origin, origins, token, requireToken,
  capabilities, name) {
  if (!authorized(req, origin, origins, token, requireToken)) {
    json(res, accessStatus(origin, origins), { error: 'unauthorized' })
    return false
  }
  if (!capabilities.has(name)) {
    json(res, 403, { error: 'capability-not-granted' })
    return false
  }
  return true
}

function authorized(req, origin, origins, token, requireToken) {
  if (!origin || !origins.has(origin)) return false
  const value = req.headers.authorization || ''
  if (!value && requireToken === false) return true
  const match = /^Bearer (.+)$/.exec(value)
  if (!match || !token) return false
  const expected = Buffer.from(token)
  const actual = Buffer.from(match[1])
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function accessStatus(origin, origins) {
  return origin && origins.has(origin) ? 401 : 403
}

function corsHeaders(origin, methods) {
  return {
    'access-control-allow-headers': [
      'authorization', 'content-type', ...IDENTITY_HEADERS,
    ].join(', '),
    'access-control-allow-methods': methods.join(', '),
    'access-control-allow-origin': origin,
    'access-control-max-age': '600',
    vary: 'Origin',
  }
}

function json(res, status, value) {
  if (res.writableEnded || res.destroyed) return true
  const body = value === undefined ? '' : JSON.stringify(value)
  res.writeHead(status, {
    ...(value === undefined ? {} : {
      'content-type': 'application/json; charset=utf-8',
    }),
    'cache-control': 'no-store',
  })
  res.end(body)
  return true
}

function readJson(req, limit) {
  if (req.aborted) return Promise.reject(requestAborted())
  const declared = Number(req.headers['content-length'] || 0)
  if (declared > limit) {
    req.resume()
    return Promise.reject(bodyTooLarge())
  }

  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    let done = false
    const fail = error => {
      if (done) return
      done = true
      req.resume()
      reject(error)
    }
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) return fail(bodyTooLarge())
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (done) return
      if (req.aborted) return fail(requestAborted())
      done = true
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!value || Array.isArray(value) || typeof value !== 'object')
          throw new Error('JSON body must be an object')
        resolve(value)
      } catch (error) {
        error.code ||= 'invalid-json'
        reject(error)
      }
    })
    req.once('aborted', () => fail(requestAborted()))
    req.on('error', fail)
  })
}

function bodyErrorStatus(error, fallback) {
  if (error.code === 'body-too-large') return 413
  if (['invalid-json', 'request-aborted'].includes(error.code) ||
      error instanceof TypeError) return 400
  return fallback
}

function requestAborted() {
  const error = new Error('Request was aborted')
  error.code = 'request-aborted'
  return error
}

function bodyTooLarge() {
  const error = new Error('Request body is too large')
  error.code = 'body-too-large'
  return error
}

module.exports = {
  BODY_LIMIT, createApi, readJson, workspaceId, authorized, json, preflight,
}
