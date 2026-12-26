// lib/speech/provider.js

const statuses = Object.freeze([
  'unavailable', 'ready', 'loading', 'listening', 'recovering',
  'stopping', 'stopped', 'error',
])

const eventTypes = new Set(['interim', 'final', 'refinement'])
const timeoutNames = new Set(['start', 'result', 'stop'])

function validateTimeouts(timeouts) {
  if (timeouts === undefined) return
  if (!timeouts || typeof timeouts !== 'object' || Array.isArray(timeouts)) {
    throw new TypeError('Provider timeouts must be an object')
  }
  for (const [name, value] of Object.entries(timeouts)) {
    if (!timeoutNames.has(name) || (value !== null &&
        (!Number.isFinite(value) || value < 0))) {
      throw new TypeError('Provider timeouts must be nonnegative milliseconds')
    }
  }
}

function validateProvider(provider) {
  if (!provider || !/^[a-z][a-z0-9-]*$/.test(provider.id) ||
      typeof provider.create !== 'function') {
    throw new TypeError('Provider requires an id and create function')
  }
  if (typeof provider.capabilities?.local !== 'boolean' ||
      typeof provider.capabilities?.sendsAudio !== 'boolean') {
    throw new TypeError('Provider must declare audio privacy capabilities')
  }
  validateTimeouts(provider.timeouts)
  return provider
}

function normalizeEvent(event, context) {
  if (!event || !eventTypes.has(event.type)) return null
  if (typeof event.text !== 'string') return null
  if (!event.id || typeof event.id !== 'string') return null
  return {
    type: event.type,
    id: event.id,
    text: event.text,
    ...(Array.isArray(event.fragments) &&
      event.fragments.every(part => typeof part === 'string') &&
      event.fragments.join(' ') === event.text
      ? { fragments: [...event.fragments] } : {}),
    provider: context.provider,
    sessionId: context.sessionId,
    source: context.simulation ? 'simulation' : 'recognition',
    sequence: context.sequence,
  }
}

export { statuses, validateProvider, normalizeEvent }
