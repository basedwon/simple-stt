// lib/search/text.js

const DEFAULT_CHUNK_CHARS = 4096
const DEFAULT_EXCERPT_CHARS = 240
const tokenPattern = /[\p{L}\p{N}]+/gu

function identityPart(value, name) {
  const type = typeof value
  if (value === null || (type !== 'string' && type !== 'number')) {
    throw new TypeError(`${name} must be a string or finite number`)
  }
  if (type === 'number' && !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a string or finite number`)
  }
  return value
}

function chunkIdentity(sourceId, revision, offset) {
  identityPart(sourceId, 'sourceId')
  identityPart(revision, 'revision')
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError('offset must be a non-negative safe integer')
  }
  return JSON.stringify([sourceId, revision, offset])
}

function validChunkSize(maxChars) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 2) {
    throw new RangeError('maxChars must be an integer of at least 2')
  }
  return maxChars
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff
}

function safeEnd(text, start, end) {
  if (end <= start || end >= text.length) return end
  const previous = text.charCodeAt(end - 1)
  const next = text.charCodeAt(end)
  return isHighSurrogate(previous) && isLowSurrogate(next) ? end - 1 : end
}

function lastBoundary(text, start, limit, pattern) {
  pattern.lastIndex = start
  let result = 0
  let match = pattern.exec(text)
  while (match && match.index < limit) {
    const end = match.index + match[0].length
    if (end > start && end <= limit) result = end
    if (end > limit) break
    match = pattern.exec(text)
  }
  return result
}

function preferredEnd(text, start, limit) {
  const paragraph = lastBoundary(text, start, limit, /\r?\n[ \t\r]*\n[ \t]*/gu)
  if (paragraph) return paragraph

  const sentence = lastBoundary(text, start, limit,
    /[.!?…]["'”’\])]*\s+/gu)
  if (sentence) return sentence

  const whitespace = lastBoundary(text, start, limit, /\s+/gu)
  return whitespace || safeEnd(text, start, limit)
}

function chunkText(source, { maxChars = DEFAULT_CHUNK_CHARS } = {}) {
  if (!source || typeof source !== 'object') {
    throw new TypeError('source must be an object')
  }
  const sourceId = identityPart(source.id ?? source.sourceId, 'sourceId')
  const revision = identityPart(source.revision, 'revision')
  const text = String(source.text ?? '')
  const size = validChunkSize(maxChars)
  const chunks = []
  let offset = 0

  while (offset < text.length) {
    const limit = Math.min(text.length, offset + size)
    let end = limit === text.length
      ? limit : preferredEnd(text, offset, limit)
    end = safeEnd(text, offset, end)
    if (end <= offset) end = safeEnd(text, offset, limit)
    if (end <= offset) {
      throw new RangeError('maxChars cannot preserve this text boundary')
    }
    chunks.push({
      id: chunkIdentity(sourceId, revision, offset),
      sourceId,
      revision,
      offset,
      end,
      text: text.slice(offset, end),
    })
    offset = end
  }

  return chunks
}

function normalizeSearchText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
}

function normalizedSource(value) {
  const source = String(value ?? '')
  const text = normalizeSearchText(source)
  let offsets
  if (text.length !== source.length || source.normalize('NFKC') !== source) {
    offsets = []
    const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    for (const { segment, index } of graphemes.segment(source)) {
      for (let n = 0; n < normalizeSearchText(segment).length; n += 1) {
        offsets.push({ start: index, end: index + segment.length })
      }
    }
  }
  return { text, range(start, end) {
    return { start: offsets?.[start]?.start ?? start,
      end: offsets?.[end - 1]?.end ?? end }
  } }
}

function tokenizeNormalized(normalized) {
  const tokens = []
  tokenPattern.lastIndex = 0
  let match = tokenPattern.exec(normalized.text)
  while (match) {
    tokens.push({ value: match[0],
      ...normalized.range(match.index, tokenPattern.lastIndex) })
    match = tokenPattern.exec(normalized.text)
  }
  return tokens
}

function tokenizeSearchText(value) {
  return tokenizeNormalized(normalizedSource(value))
}

function queryTerms(query) {
  return normalizeSearchText(query).trim().split(/\s+/u).filter(Boolean)
}

function boundedEditDistance(left, right, maximum) {
  if (Math.abs(left.length - right.length) > maximum) return maximum + 1
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row]
    let minimum = current[0]
    for (let column = 1; column <= right.length; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1
      const value = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + cost,
      )
      current.push(value)
      minimum = Math.min(minimum, value)
    }
    if (minimum > maximum) return maximum + 1
    previous = current
  }
  return previous[right.length]
}

function lexicalCandidate(queryToken, tokens, { prefix, maxEdits }) {
  const exact = tokens.find(token => token.value === queryToken)
  if (exact) return { ...exact, kind: 'exact', quality: 3 }

  if (prefix) {
    const partial = tokens.find(token => token.value.startsWith(queryToken))
    if (partial) return { ...partial, kind: 'prefix', quality: 2 }
  }

  if (maxEdits === null) return null
  for (const token of tokens) {
    const distance = boundedEditDistance(queryToken, token.value, maxEdits)
    if (distance <= maxEdits) {
      return { ...token, kind: 'fuzzy', quality: 1, distance }
    }
  }
  return null
}

function sourceExcerpt(text, start, end, maxChars) {
  if (text.length <= maxChars) {
    return { excerpt: text, excerptStart: 0, excerptEnd: text.length }
  }
  let excerptStart = Math.max(0, start - Math.floor(maxChars / 3))
  let excerptEnd = Math.min(text.length, excerptStart + maxChars)
  if (excerptEnd < end) {
    excerptEnd = Math.min(text.length, end + Math.floor(maxChars / 3))
    excerptStart = Math.max(0, excerptEnd - maxChars)
  }
  if (excerptStart > 0) {
    const boundary = text.indexOf(' ', excerptStart)
    if (boundary !== -1 && boundary < start) excerptStart = boundary + 1
  }
  if (excerptEnd < text.length) {
    const boundary = text.lastIndexOf(' ', excerptEnd)
    if (boundary > end) excerptEnd = boundary
  }
  return {
    excerpt: text.slice(excerptStart, excerptEnd),
    excerptStart,
    excerptEnd,
  }
}

function matchLexical(text, query, {
  prefix = true,
  fuzzy = false,
  maxEdits = 1,
  excerptChars = DEFAULT_EXCERPT_CHARS,
} = {}) {
  if (!Number.isSafeInteger(excerptChars) || excerptChars < 1) {
    throw new RangeError('excerptChars must be a positive safe integer')
  }
  if (!Number.isSafeInteger(maxEdits) || maxEdits < 0) {
    throw new RangeError('maxEdits must be a non-negative safe integer')
  }

  const source = String(text ?? '')
  const phrase = normalizeSearchText(query).trim()
  if (!phrase) {
    return {
      score: 0,
      relevance: 0,
      matches: [],
      ...sourceExcerpt(source, 0, 0, excerptChars),
    }
  }

  const normalizedInfo = normalizedSource(source)
  const normalized = normalizedInfo.text
  const terms = queryTerms(query)
  const phraseStart = normalized.indexOf(phrase)
  const fallback = terms.every(term => normalized.includes(term))
  const tokens = tokenizeNormalized(normalizedInfo)
  const allowedEdits = fuzzy ? maxEdits : null
  const matches = []
  let quality = 0

  for (const term of tokenizeSearchText(query)) {
    const candidate = lexicalCandidate(term.value, tokens, {
      prefix,
      maxEdits: allowedEdits,
    })
    if (!candidate) {
      if (!fallback) return null
      continue
    }
    quality += candidate.quality
    matches.push({
      start: candidate.start,
      end: candidate.end,
      query: term.value,
      kind: candidate.kind,
      ...(candidate.distance === undefined
        ? {} : { distance: candidate.distance }),
    })
  }

  if (!matches.length && !fallback) return null
  if (phraseStart !== -1) {
    matches.unshift({
      ...normalizedInfo.range(phraseStart, phraseStart + phrase.length),
      query: phrase,
      kind: 'phrase',
    })
  }

  const first = matches[0] || { start: 0, end: 0 }
  const score = (phraseStart === -1 ? 0 : 20) + quality + (fallback ? 1 : 0)
  const relevance = phraseStart === -1
    ? Math.min(1, quality / Math.max(1, terms.length * 3)) : 1
  return {
    score,
    relevance,
    matches,
    ...sourceExcerpt(source, first.start, first.end, excerptChars),
  }
}

function sourceIdFor(item, index) {
  return item?.sourceId ?? item?.id ?? index
}

function searchLexical(items, query, {
  getText = item => item?.text ?? '',
  getSourceId = sourceIdFor,
  limit = Infinity,
  ...options
} = {}) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array')
  if (!(limit > 0)) return []
  const results = []
  for (const [index, item] of items.entries()) {
    const text = String(getText(item, index) ?? '')
    const match = matchLexical(text, query, options)
    if (!match) continue
    results.push({
      item,
      sourceId: getSourceId(item, index),
      text,
      ...match,
    })
  }
  return results.sort((left, right) => right.score - left.score ||
    left.excerptStart - right.excerptStart).slice(0, limit)
}

function vectorValues(vector, name) {
  if (!Array.isArray(vector) && !ArrayBuffer.isView(vector)) {
    throw new TypeError(`${name} must be an array or typed array`)
  }
  const values = Array.from(vector, Number)
  if (!values.length || values.some(value => !Number.isFinite(value))) {
    throw new TypeError(`${name} must contain finite values`)
  }
  return values
}

function vectorMagnitude(vector) {
  const values = vectorValues(vector, 'vector')
  return Math.sqrt(values.reduce((sum, value) => sum + value * value, 0))
}

function normalizeVector(vector) {
  const values = vectorValues(vector, 'vector')
  const magnitude = Math.sqrt(values.reduce(
    (sum, value) => sum + value * value, 0,
  ))
  if (magnitude === 0) return null
  return values.map(value => value / magnitude)
}

function cosineSimilarity(left, right) {
  const leftValues = vectorValues(left, 'left vector')
  const rightValues = vectorValues(right, 'right vector')
  if (leftValues.length !== rightValues.length) {
    throw new RangeError('vectors must have the same dimensions')
  }
  let dot = 0
  let leftSquare = 0
  let rightSquare = 0
  for (let index = 0; index < leftValues.length; index += 1) {
    dot += leftValues[index] * rightValues[index]
    leftSquare += leftValues[index] * leftValues[index]
    rightSquare += rightValues[index] * rightValues[index]
  }
  if (leftSquare === 0 || rightSquare === 0) return null
  return dot / Math.sqrt(leftSquare * rightSquare)
}

function rankHybrid(chunks, query, {
  queryVector = null,
  semanticWeight = 0.5,
  getText = item => item?.text ?? '',
  getVector = item => item?.vector ?? null,
  getSourceId = sourceIdFor,
  limit = Infinity,
  ...lexicalOptions
} = {}) {
  if (!Array.isArray(chunks)) throw new TypeError('chunks must be an array')
  if (!Number.isFinite(semanticWeight) || semanticWeight < 0 ||
    semanticWeight > 1) {
    throw new RangeError('semanticWeight must be between zero and one')
  }
  if (!(limit > 0)) return []

  const hasQueryVector = queryVector !== null && queryVector !== undefined
  const rows = []
  for (const [index, chunk] of chunks.entries()) {
    const text = String(getText(chunk, index) ?? '')
    const lexical = matchLexical(text, query, lexicalOptions)
    let semanticScore = null
    if (hasQueryVector) {
      const vector = getVector(chunk, index)
      if (vector !== null && vector !== undefined) {
        semanticScore = cosineSimilarity(queryVector, vector)
      }
    }
    if (!lexical && semanticScore === null) continue

    const hasSemanticScore = semanticScore !== null
    const lexicalRelevance = lexical?.relevance ?? 0
    const semanticRelevance = Math.max(0, semanticScore ?? 0)
    const score = hasSemanticScore
      ? ((1 - semanticWeight) * lexicalRelevance) +
        (semanticWeight * semanticRelevance)
      : lexicalRelevance
    rows.push({
      item: chunk,
      chunk,
      sourceId: getSourceId(chunk, index),
      score,
      lexicalScore: lexical?.score ?? 0,
      lexicalRelevance,
      semanticScore,
      ...(lexical || sourceExcerpt(text, 0, 0, DEFAULT_EXCERPT_CHARS)),
    })
  }

  const strongest = new Map()
  for (const row of rows) {
    const previous = strongest.get(row.sourceId)
    if (!previous || row.score > previous.score ||
      (row.score === previous.score &&
        row.lexicalScore > previous.lexicalScore)) {
      strongest.set(row.sourceId, row)
    }
  }
  return [...strongest.values()].sort((left, right) =>
    right.score - left.score || right.lexicalScore - left.lexicalScore,
  ).slice(0, limit)
}

export {
  DEFAULT_CHUNK_CHARS,
  boundedEditDistance,
  chunkIdentity,
  chunkText,
  cosineSimilarity,
  matchLexical,
  normalizeSearchText,
  normalizeVector,
  rankHybrid,
  searchLexical,
  tokenizeSearchText,
  vectorMagnitude,
}
