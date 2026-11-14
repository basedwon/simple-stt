// packages/daemon/core/control.cjs

const { authorized, json, preflight, readJson } = require('./api.cjs')
const { identityError } = require('./protocol.cjs')

function createControl(options) {
  const origins = new Set([options.url])
  let pending = false

  async function handler(req, res, url) {
    if (!url.pathname.startsWith('/api/control/')) return false
    const action = url.pathname.slice('/api/control/'.length)
    const methods = ['status', 'logs'].includes(action) ? ['GET'] : ['POST']
    const origin = req.headers.origin
    if (req.method === 'OPTIONS')
      return preflight(req, res, origins, methods)
    if (!authorized(req, origin, origins, options.token))
      return json(res, origin === options.url ? 401 : 403, {
        error: 'control-unauthorized', deliveryUncertain: false,
      })
    const mismatch = identityError(req.headers, options.identity, true)
    if (mismatch) return json(res, 409, {
      error: mismatch, deliveryUncertain: false,
    })
    if (!['status', 'logs', 'stop', 'restart', 'operator'].includes(action))
      return json(res, 404, { error: 'not-found' })
    if (!methods.includes(req.method))
      return json(res, 405, { error: 'method-not-allowed' })
    if (['stop', 'restart', 'operator'].includes(action) &&
        options.identity.kind !== 'daemon')
      return json(res, 403, {
        error: 'embedded-lifecycle-unavailable', deliveryUncertain: false,
      })
    if (pending && req.method === 'POST')
      return json(res, 409, {
        error: 'control-busy', deliveryUncertain: false,
      })
    if (req.aborted || res.destroyed)
      return json(res, 400, {
        error: 'request-aborted', deliveryUncertain: false,
      })

    const mutation = req.method === 'POST'
    if (mutation) pending = true
    let retained = false
    try {
      const body = mutation ? await readJson(req, 16 * 1024) : {}
      if (req.aborted || res.destroyed)
        return json(res, 400, {
          error: 'request-aborted', deliveryUncertain: false,
        })
      const status = options.status()
      const result = await options.handle({ action, body, status })
      if (req.aborted || res.destroyed) return true
      if (typeof result?.afterReply === 'function') {
        retained = true
        let handled = false
        const cancel = () => {
          if (handled) return
          handled = true
          res.off('finish', finish)
          if (mutation) pending = false
        }
        const finish = () => {
          if (handled) return
          handled = true
          res.off('close', cancel)
          Promise.resolve().then(() => result.afterReply()).catch(error => {
            options.log('error', 'Control action failed', error)
          }).finally(() => {
            if (mutation) pending = false
          })
        }
        res.once('finish', finish)
        res.once('close', cancel)
      }
      res.setHeader('access-control-allow-origin', options.url)
      res.setHeader('vary', 'Origin')
      return json(res, 200, result?.body ?? {})
    } catch (error) {
      const code = ['invalid-json', 'request-aborted', 'body-too-large']
        .includes(error.code) ? error.code : 'control-failed'
      const status = code === 'body-too-large' ? 413 :
        code === 'control-failed' ? 500 : 400
      options.log('error', 'Control request failed', error)
      return json(res, status, { error: code, deliveryUncertain: false })
    } finally {
      if (mutation && !retained) pending = false
    }
  }

  return { handler }
}

module.exports = { createControl }
