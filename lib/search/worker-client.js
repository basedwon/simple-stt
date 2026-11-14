// lib/search/worker-client.js

const responseTimeout = 30_000

function createSearchWorker(options = {}) {
  const Worker = options.Worker || globalThis.Worker
  if (!Worker) throw new Error('Semantic search requires a browser worker')
  const worker = new Worker(new URL('./search-worker.js', import.meta.url),
    { type: 'module', name: 'simple-stt-history-search' })
  const pending = new Map()
  let sequence = 0
  let disposed = false
  function close(error) {
    if (disposed) return
    disposed = true
    worker.terminate()
    for (const item of pending.values()) {
      clearTimeout(item.timer)
      item.reject(error)
    }
    pending.clear()
  }
  worker.onmessage = event => {
    const { id, result, error, code } = event.data || {}
    const item = pending.get(id)
    if (!item) return
    pending.delete(id)
    clearTimeout(item.timer)
    if (error) item.reject(Object.assign(new Error(error), { code }))
    else item.resolve(result)
  }
  worker.onerror = () => close(new Error('History search worker failed'))
  worker.onmessageerror = () => close(new Error(
    'History search worker response could not be read',
  ))
  function call(action, value, opts) {
    if (disposed) return Promise.reject(new Error('Search worker is disposed'))
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => close(Object.assign(
        new Error('History search worker did not respond'),
        { code: 'HISTORY_WORKER_TIMEOUT' },
      )), responseTimeout)
      pending.set(id, { resolve, reject, timer })
      try { worker.postMessage({ id, action, value, options: opts }) }
      catch (error) {
        pending.delete(id)
        clearTimeout(timer)
        reject(error)
      }
    })
  }
  return {
    load: opts => call('load', null, opts),
    encode: text => call('encode', text),
    rank: value => call('rank', value),
    dispose () {
      close(new Error('Search canceled'))
    },
  }
}

export { createSearchWorker }
