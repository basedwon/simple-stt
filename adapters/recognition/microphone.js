// adapters/recognition/microphone.js

function aborted() {
  return Object.assign(new Error('Microphone request retired'), {
    name: 'AbortError',
  })
}

function release(stream) {
  for (const track of stream?.getTracks?.() || []) {
    try { track.stop() } catch {}
  }
}

// A browser permission request cannot be cancelled. Keep its ownership across
// session retries, but let each retired attempt settle without adopting it.
class MicrophoneRequest {
  constructor(getUserMedia) {
    this.getUserMedia = getUserMedia
    this.pending = null
  }

  clear(record) {
    if (this.pending === record) this.pending = null
    record.intent?.removeEventListener('abort', record.retire)
  }

  retire(record) {
    if (!record || record.retired) return
    record.retired = true
    this.clear(record)
    if (!record.claimed) release(record.stream)
    record.stream = null
  }

  acquire(constraints, options = {}) {
    const { signal, captureSignal = signal } = options
    if (signal?.aborted || captureSignal?.aborted) {
      return Promise.reject(aborted())
    }
    let record = this.pending
    if (!record || record.intent !== captureSignal) {
      this.retire(record)
      record = { intent: captureSignal, stream: null, claimed: false,
        retired: false, retire: null, promise: null }
      record.retire = () => this.retire(record)
      this.pending = record
      captureSignal?.addEventListener('abort', record.retire, { once: true })
      record.promise = Promise.resolve().then(() => {
        if (record.retired) throw aborted()
        return this.getUserMedia(constraints)
      }).then(stream => {
        if (record.retired) release(stream)
        else record.stream = stream
        return stream
      })
      // A rejection during backoff belongs to the next current attempt. In
      // particular, don't discard a permission denial and prompt again.
      record.promise.catch(() => {})
    }
    return new Promise((resolve, reject) => {
      let finished = false
      const finish = (error, stream) => {
        if (finished) return
        finished = true
        signal?.removeEventListener('abort', cancel)
        if (error) reject(error)
        else resolve(stream)
      }
      const cancel = () => finish(aborted())
      signal?.addEventListener('abort', cancel, { once: true })
      record.promise.then(stream => {
        if (finished) return
        if (signal?.aborted || captureSignal?.aborted ||
            record.retired || record.claimed) {
          cancel()
          return
        }
        record.claimed = true
        this.clear(record)
        finish(null, stream)
      }, error => {
        if (finished) return
        this.clear(record)
        finish(record.retired ? aborted() : error)
      })
    })
  }
}

export { MicrophoneRequest }
