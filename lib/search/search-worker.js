// lib/search/search-worker.js

import { createEmletEncoder } from './emlet-encoder.js'
import { matchLexical, rankHybrid } from './text.js'

let encoder
self.onmessage = async event => {
  const { id, action, value, options } = event.data
  try {
    let result
    if (action === 'load') {
      encoder ||= createEmletEncoder(options || {})
      result = await encoder.load()
    } else if (action === 'encode') {
      if (!encoder) throw new Error('Emlet model is not loaded')
      const encoded = await encoder.encode(value)
      result = { ...encoded, vector: encoded.vector
        ? Array.from(encoded.vector) : null }
    } else if (action === 'rank') {
      const lexical = matchLexical(value.record.text, value.query,
        { fuzzy: value.fuzzy })
      const ranked = value.queryVector ? rankHybrid(value.chunks,
        value.query, { queryVector: value.queryVector,
          semanticWeight: value.semanticWeight, fuzzy: value.fuzzy,
          limit: 1 })[0] : null
      result = { lexical, ranked }
    } else throw new Error('Unknown history worker action')
    self.postMessage({ id, result })
  } catch (error) {
    self.postMessage({ id, error: error.message, code: error.code })
  }
}
