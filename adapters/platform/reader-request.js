// adapters/platform/reader-request.js

function speechEndpoint(value) {
  const url = new URL(String(value || '').trim())
  const loopback = ['localhost', '127.0.0.1', '[::1]']
    .includes(url.hostname.toLowerCase())
  if (!((url.protocol === 'http:' && loopback) ||
      url.protocol === 'https:') ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Use a loopback HTTP URL or an explicit HTTPS URL')
  }
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.endsWith('/audio/speech')) {
    url.pathname = path + '/audio/speech'
  }
  return url.href
}

// Shared request validation for playback and file generation.
function speechConfig({ endpoint, model, voice = '', rate = 1,
  responseFormat = 'wav', apiKey = '' }, local = false) {
  const url = local ? 'local:' + String(model) : speechEndpoint(endpoint)
  const key = String(apiKey || '').trim()
  if (key && (!url.startsWith('https:') ||
      key.length > 4096 || /[\s\x00-\x1f\x7f]/.test(key)))
    throw new Error('TTS API key requires HTTPS and a valid token')
  if (!String(model || '').trim())
    throw new Error('Configure a Local TTS model ID')
  if (!['wav', 'mp3'].includes(responseFormat))
    throw new Error('Choose WAV or MP3 for Local TTS')
  return { url, apiKey: key, payload: {
    model: String(model).trim(),
    ...(String(voice || '').trim() ? { voice: String(voice).trim() } : {}),
    response_format: responseFormat,
    speed: Math.max(0.5, Math.min(2, Number(rate) || 1)),
  } }
}

function waitFor(value, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => finish(reject, Object.assign(
      new Error('Read aloud stopped'), { name: 'AbortError' },
    ))
    const finish = (settle, result) => {
      signal.removeEventListener('abort', abort)
      settle(result)
    }
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(value).then(
      result => finish(resolve, result),
      cause => finish(reject, cause),
    )
    if (signal.aborted) abort()
  })
}

async function speechResponseError(response, signal) {
  const label = 'Local TTS HTTP ' + response.status
  const kind = response.headers?.get?.('content-type') || ''
  if (!kind.toLowerCase().includes('json')) return new Error(label)
  const reader = response.body?.getReader?.()
  if (!reader) return new Error(label)
  let detail = ''
  try {
    const decoder = new TextDecoder()
    let text = ''
    let bytes = 0
    while (bytes < 4096) {
      const chunk = await waitFor(reader.read(), signal)
      if (chunk.done) break
      const value = chunk.value.subarray(0, 4096 - bytes)
      text += decoder.decode(value, { stream: true })
      bytes += value.length
    }
    const body = JSON.parse(text + decoder.decode())
    const value = body.error?.message || body.error ||
      body.message || body.detail
    if (typeof value === 'string')
      detail = value.replace(/\s+/g, ' ').trim().slice(0, 240)
  } catch (cause) {
    if (signal.aborted) throw cause
  } finally {
    void reader.cancel().catch(() => {})
  }
  return new Error(label + (detail ? ': ' + detail : ''))
}

function playbackError(cause) {
  if (cause?.name === 'NotAllowedError') return new Error(
    'The browser blocked Local audio playback. Allow sound for this site ' +
    'and try Read aloud again.',
  )
  if (cause?.name === 'NotSupportedError' || cause?.code === 4)
    return new Error('The browser cannot play the Local TTS audio format')
  if (cause?.code === 3)
    return new Error('The browser could not decode the Local TTS audio')
  if (cause?.code === 2)
    return new Error('The browser could not load the Local TTS audio')
  if (cause?.name === 'AbortError' || cause?.code === 1)
    return new Error('Local audio playback was interrupted')
  return cause?.message ? cause : new Error('Local audio playback failed')
}

// Bound similarly sized portions while preferring natural speech breaks.
// Offsets always refer to the untouched captured source.
function speechPortions(text, { limit = 480, minimum = 100,
  firstLimit = limit, firstMinimum = minimum, probeCount = 1,
  strategy = 'balanced',
  words = Infinity } = {}) {
  const portions = []
  let start = 0
  while (start < text.length) {
    let end = start
    let boundaryStart = start
    let count = 0
    const probe = portions.length < probeCount
    const cap = Math.max(1, Math.min(2048,
      probe ? firstLimit : limit))
    const floor = Math.min(cap, probe ? firstMinimum : minimum)
    for (const char of text.slice(start, start + cap * 2)) {
      if (count === cap) break
      end += char.length
      count++
      if (count === floor) boundaryStart = end
    }
    if (strategy !== 'largest' && Number.isFinite(words)) {
      const prefix = text.slice(start, end)
      const spans = [...prefix.matchAll(/\S+/gu)]
      if (spans.length > words) {
        end = start + spans[words].index
        boundaryStart = Math.min(boundaryStart, start +
          spans[Math.max(0, Math.floor(words * 0.7))].index)
      }
    }
    if (end < text.length) {
      const prefix = text.slice(start, end)
      const sentences =
        /[.!?]["'”’)\]]*(?:\s+|$)|[。！？]\s*|[\r\n\u2028\u2029]+/gu
      let boundary = 0
      if (strategy === 'paragraph') {
        for (const match of prefix.matchAll(/\n\s*\n/gu))
          boundary = start + match.index + match[0].length
      }
      if (!boundary && strategy !== 'largest') for (const match of
        prefix.matchAll(sentences)) {
        const offset = start + match.index + match[0].length
        if (offset >= boundaryStart) boundary = offset
      }
      if (!boundary && strategy !== 'largest') {
        for (const match of prefix.matchAll(/[,;:—]\s+|[–—](?=\s)/gu)) {
          const offset = start + match.index + match[0].length
          if (offset >= boundaryStart) boundary = offset
        }
      }
      if (!boundary) {
        for (const match of prefix.matchAll(/\s+/gu)) {
          const offset = start + match.index + match[0].length
          if (offset >= boundaryStart) boundary = offset
        }
      }
      if (boundary > start) end = boundary
    }
    if (text.slice(start, end).trim()) portions.push({ start, end })
    start = end
  }
  return portions
}

// Each prose paragraph may require multiple bounded synthesis requests.
// Preserve offsets and treat a code notice as its own atomic group.
function paragraphRanges(text, ranges) {
  return ranges.flatMap(range => {
    if (range.notice) return [range]
    const parts = []
    let start = range.start
    const segment = text.slice(range.start, range.end)
    for (const match of segment.matchAll(/\r?\n[ \t\r]*\n+/gu)) {
      const end = range.start + match.index + match[0].length
      if (text.slice(start, end).trim()) parts.push({ ...range, start, end })
      start = end
    }
    if (text.slice(start, range.end).trim()) parts.push({ ...range, start })
    return parts
  })
}

export {
  paragraphRanges,
  speechEndpoint,
  speechConfig,
  waitFor,
  speechResponseError,
  playbackError,
  speechPortions,
}
