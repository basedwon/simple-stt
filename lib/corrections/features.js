// lib/corrections/features.js

const WORD = /[\p{L}\p{M}\p{N}'’]+/gu
const WHOLE_WORD = /^[\p{L}\p{M}\p{N}'’]+$/u

export function words(text) {
  const result = []
  let match
  while ((match = WORD.exec(String(text || '')))) {
    result.push({ text: match[0], start: match.index, end: WORD.lastIndex })
  }
  WORD.lastIndex = 0
  return result
}

export function lastWord(text) {
  const source = String(text || '')
  let start = source.length
  let end = start
  let found = false
  while (start > 0) {
    const tail = source.charCodeAt(start - 1)
    const head = start > 1 ? source.charCodeAt(start - 2) : 0
    const paired = tail >= 0xdc00 && tail <= 0xdfff &&
      head >= 0xd800 && head <= 0xdbff
    const previous = start - (paired ? 2 : 1)
    const word = WHOLE_WORD.test(source.slice(previous, start))
    if (found && !word) break
    if (word) found = true
    else end = previous
    start = previous
  }
  return found ? { text: source.slice(start, end), start, end } : null
}

function tokenShape(text) {
  const source = String(text || '')
  const tokens = words(source)
  const gaps = []
  let end = 0
  for (const token of tokens) {
    gaps.push(source.slice(end, token.start))
    end = token.end
  }
  gaps.push(source.slice(end))
  return { tokens, gaps }
}

export function oneWordChange(before, after, segments = []) {
  const oldShape = tokenShape(before)
  const newShape = tokenShape(after)
  if (oldShape.tokens.length !== newShape.tokens.length ||
    oldShape.gaps.some((gap, index) => gap !== newShape.gaps[index])) {
    return null
  }
  const changes = oldShape.tokens.reduce((result, token, index) => {
    return token.text === newShape.tokens[index].text ? result : result + 1
  }, 0)
  if (changes !== 1) return null
  const index = oldShape.tokens.findIndex((token, position) => {
    return token.text !== newShape.tokens[position].text
  })
  const source = oldShape.tokens[index]
  const replacement = newShape.tokens[index]
  if (!WHOLE_WORD.test(source.text) || !WHOLE_WORD.test(replacement.text)) {
    return null
  }
  const provenance = segments.find(segment => source.start < segment.end &&
    source.end > segment.start)
  if (!provenance || source.text.toLowerCase() === replacement.text.toLowerCase()) {
    return null
  }
  return {
    source: source.text,
    replacement: replacement.text,
    provider: provenance.provider || '',
    recognitionSource: provenance.recognitionSource || 'recognition',
    segmentId: provenance.id || '',
    start: source.start,
    end: source.end,
    before: oldShape.tokens[index - 1]?.text || '',
    after: oldShape.tokens[index + 1]?.text || '',
  }
}

// The shortest contiguous edit, retaining the unchanged prefix and suffix.
export function textEditRange(before, after) {
  let start = 0
  while (start < before.length && start < after.length &&
    before[start] === after[start]) start += 1
  let oldEnd = before.length
  let newEnd = after.length
  while (oldEnd > start && newEnd > start &&
    before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd -= 1
    newEnd -= 1
  }
  return { start, oldEnd, newEnd }
}

// A deletion is not learning evidence on its own. Preserve only the
// recognized word range that a subsequent local keyboard edit may replace.
export function speechDeletion(before, after, segments = []) {
  const { start, oldEnd, newEnd } = textEditRange(before, after)
  if (newEnd !== start || oldEnd <= start ||
      oldEnd - start > 120 ||
      !/^[\p{L}\p{M}\p{N}'’ ]+$/u.test(before.slice(start, oldEnd))) {
    return null
  }
  const affected = words(before).filter(word =>
    word.start < oldEnd && word.end > start)
  if (!affected.length || affected.length > 4) return null
  const sourceStart = affected[0].start
  const sourceEnd = affected.at(-1).end
  const segment = segments.find(item =>
    item.start <= sourceStart && item.end >= sourceEnd &&
    item.provider && item.recognitionSource === 'recognition' &&
    before.slice(item.start, item.end) === item.text &&
    !item.autoApplications?.some(application =>
      sourceStart < application.end && sourceEnd > application.start))
  if (!segment) return null
  return {
    segment, sourceStart, sourceEnd, anchor: start,
    fullyDeleted: start <= sourceStart && oldEnd >= sourceEnd,
  }
}

export function speechChange(before, after, segments = [],
  { allowAutomatic = false } = {}) {
  const oldTokens = words(before)
  const newTokens = words(after)
  let prefix = 0
  while (prefix < oldTokens.length && prefix < newTokens.length &&
      oldTokens[prefix].text === newTokens[prefix].text) prefix += 1
  let oldEnd = oldTokens.length
  let newEnd = newTokens.length
  while (oldEnd > prefix && newEnd > prefix &&
      oldTokens[oldEnd - 1].text === newTokens[newEnd - 1].text) {
    oldEnd -= 1
    newEnd -= 1
  }
  if (oldEnd === prefix || newEnd === prefix ||
      oldEnd - prefix > 4 || newEnd - prefix > 4) return null
  const start = oldTokens[prefix].start
  const end = oldTokens[oldEnd - 1].end
  const newStart = newTokens[prefix].start
  const newStop = newTokens[newEnd - 1].end
  const oldTail = before.slice(end)
  const newTail = after.slice(newStop)
  const trailingSpaceOnly = /^[ \t]*$/.test(oldTail) &&
    /^[ \t]*$/.test(newTail)
  if (before.slice(0, start) !== after.slice(0, newStart) ||
      oldTail !== newTail && !trailingSpaceOnly) return null
  const source = before.slice(start, end)
  const replacement = after.slice(newStart, newStop)
  if (source.toLowerCase() === replacement.toLowerCase() ||
      source.length > 120 || replacement.length > 120 ||
      !/^[\p{L}\p{M}\p{N}'’ ]+$/u.test(source) ||
      !/^[\p{L}\p{M}\p{N}'’ ]+$/u.test(replacement)) return null
  // Separated rewrites are not a single reliable correction boundary.
  if (oldEnd - prefix > 1 && newEnd - prefix > 1 &&
      oldTokens.slice(prefix, oldEnd).some(token =>
        newTokens.slice(prefix, newEnd).some(next =>
          next.text === token.text))) return null
  const segment = segments.find(item => item.start <= start && item.end >= end)
  if (!segment ||
      before.slice(segment.start, segment.end) !== segment.text) return null
  if (!allowAutomatic && (!segment.provider ||
      segment.recognitionSource !== 'recognition' ||
      segment.autoApplications?.some(item =>
        start < item.end && end > item.start))) return null
  return {
    source, replacement, start, end,
    before: oldTokens[prefix - 1]?.text || '',
    after: oldTokens[oldEnd]?.text || '',
    provider: segment.provider || '',
    recognitionSource: segment.recognitionSource || 'recognition',
    segmentId: segment.id,
    recognizedOriginal: segment.providerText || segment.rawText || segment.text,
    segmentRevision: segment.refinementSequence || 0,
    evidence: 'attributed-keyboard-edit',
  }
}

export function featureKey(candidate) {
  return [candidate.source, candidate.before, candidate.after]
    .map(value => String(value || '').toLowerCase()).join('|')
}
