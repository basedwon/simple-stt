// lib/search/emlet-encoder.js

import emlet from 'emlet'

// The published 0.1.4 package is a self-contained deterministic model.
// This is a DIFFERENT embedding space from the formerly pinned compressed
// @emlet/text assets. Its identity forces existing derived vectors to
// rebuild from unchanged durable History originals.
const DIMENSIONS = 256
const PROFILE = 'published-256'
const MAX_CHARACTERS = 4096
const IDENTITY = Object.freeze({
  assetRevision:
    'sha256:345f8fd161bdd5621b4200145d587250bee832500584f4467c229c0546680aa8',
  dimensions: DIMENSIONS,
  encoderId: 'emlet/npm-0.1.4/256/l2-v1',
  modelId: 'emlet/npm-0.1.4/256',
  normalization: 'l2-v1',
  profile: PROFILE,
  revision: '0.1.4',
  role: 'query',
  sourceModelId: 'emlet/npm-0.1.4',
  spaceId: 'emlet/npm-0.1.4/256/l2-v1',
})

function encoderError(code, message) {
  return Object.assign(new Error(message), { code })
}

function validateOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => key !== 'profile') ||
      options.profile !== undefined && options.profile !== PROFILE) {
    throw encoderError('ERR_EMLET_OPTIONS',
      'Only published Emlet 256-dimensional profile is supported')
  }
}

function createEmletEncoder(options = {}) {
  validateOptions(options)
  let model
  let disposed = false

  async function load() {
    if (disposed)
      throw encoderError('ERR_EMLET_DISPOSED', 'Encoder is disposed')
    if (!model) {
      if (typeof emlet?.Emlet !== 'function')
        throw encoderError('ERR_EMLET_PACKAGE',
          'Published Emlet package does not provide Emlet')
      model = new emlet.Emlet(DIMENSIONS)
    }
    return IDENTITY
  }

  return Object.freeze({
    async encode(text) {
      if (typeof text !== 'string' || text.length > MAX_CHARACTERS) {
        throw encoderError('ERR_EMLET_INPUT',
          'Emlet text must be a string of at most 4096 UTF-16 units')
      }
      await load()
      if (!text.trim() || text.includes('\0')) return {
        vector: null, coverage: {
          status: 'unsupported', warnings: ['empty-or-nul'],
        },
      }
      const result = model.embed(text)
      if (!Array.isArray(result) || !result.length) return {
        vector: null, coverage: {
          status: 'unsupported', warnings: ['no-embeddable-words'],
        },
      }
      if (result.length !== DIMENSIONS ||
          result.some(value => !Number.isFinite(value))) {
        throw encoderError('ERR_EMLET_VECTOR',
          'Published Emlet returned an invalid embedding')
      }
      const norm = Math.hypot(...result)
      if (!Number.isFinite(norm) || norm <= 0)
        throw encoderError('ERR_EMLET_VECTOR',
          'Published Emlet returned a zero embedding')
      return {
        vector: Float32Array.from(result, value => value / norm),
        coverage: { status: 'complete', warnings: [] },
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      model = null
    },
    load,
    get profile() { return IDENTITY },
  })
}

export { createEmletEncoder, IDENTITY as PUBLISHED_EMLET_IDENTITY }
