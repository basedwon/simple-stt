// adapters/platform/reader-text.js

const codeNotice = 'See the code block in the original text for details.'

function appendOffsets(target, source, start = 0, end = source.length) {
  for (let index = start; index < end; index++) target.push(source[index])
}

function mappedReplace(value, pattern, replacement) {
  const matches = value.text.matchAll(new RegExp(pattern.source,
    pattern.flags + 'd'))
  let text = ''
  const offsets = []
  let cursor = 0
  let changed = false
  for (const match of matches) {
    changed = true
    text += value.text.slice(cursor, match.index)
    appendOffsets(offsets, value.offsets, cursor, match.index)
    if (replacement.startsWith('$')) {
      const [start, end] = match.indices[Number(replacement.slice(1))]
      text += value.text.slice(start, end)
      appendOffsets(offsets, value.offsets, start, end)
    } else if (replacement) {
      text += replacement
      for (let index = 0; index < replacement.length; index++)
        offsets.push(value.offsets[match.index])
    }
    cursor = match.index + match[0].length
  }
  if (!changed) return value
  appendOffsets(offsets, value.offsets, cursor)
  return { text: text + value.text.slice(cursor), offsets }
}

function mappedText(text, start) {
  return { text, offsets: Array.from({ length: text.length },
    (_, index) => start + index) }
}

// Keep emoji out of neural phonemizers that turn unsupported glyphs into
// spoken letters. Replace whole emoji sequences, not individual UTF-16
// units; retain a separator and source offsets for the words around them.
const emojiBase =
  /(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?=\uFE0F|\u200D|\p{Emoji_Modifier}))/u
const emojiSequence = new RegExp([
  /[0-9#*]\uFE0F?\u20E3/u.source,
  /\p{Regional_Indicator}{1,2}/u.source,
  emojiBase.source + /\uFE0F?\p{Emoji_Modifier}?/u.source +
    /(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*/u.source +
    /(?:[\u{E0020}-\u{E007E}]+\u{E007F})?/u.source,
].join('|'), 'gu')

function speechGlyphs(value) {
  return mappedReplace(value, emojiSequence, ' ')
}

// Allow emphasis across soft line breaks, but not across paragraphs.
function emphasis(delimiters, wordBounded = false) {
  const body = /(\S(?:(?:[^\n]|\n(?![ \t]*\n))*?\S)?)/.source
  const word = /[\p{L}\p{N}]/.source
  return new RegExp((wordBounded ? '(?<!' + word + ')' : '') +
    '(' + delimiters.source + ')' + body + '\\1' +
    (wordBounded ? '(?!' + word + ')' : ''), 'gu')
}

function plainMarkdown(text, start) {
  let value = mappedReplace(mappedText(text, start),
    /\r\n?|\u2028|\u2029/g, '\n')
  const replacements = [
    [/^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-+*][ \t]+)/gm, ''],
    [/^[ \t]{0,3}(?:[-*_=][ \t]*){3,}$/gm, ''],
    [/^[ \t]{0,3}\[[ xX]\][ \t]+/gm, ''],
    [/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/gm,
      ''],
    [/!?\[([^\]\n]*)\]\([^\n)]*\)/g, '$1'],
    [/!?\[([^\]\n]+)\]\[[^\]\n]*\]/g, '$1'],
    [/^[ \t]*\[[^\]\n]+\]:[ \t]+\S+.*$/gm, ''],
    [/(`+)([^\n]*?)\1/g, '$2'],
    [emphasis(/\*\*\*|\*\*|~~/), '$2'],
    [emphasis(/\*/), '$2'],
    [emphasis(/___|__/, true), '$2'],
    [emphasis(/_/, true), '$2'],
    [/\\([\\`*_[\]{}()#+\-.!>~|])/g, '$1'],
    [/[ \t]*\|[ \t]*/g, ' '],
  ]
  for (const [pattern, replacement] of replacements)
    value = mappedReplace(value, pattern, replacement)
  return value
}

// Split notices from surrounding prose so exactly the same clip can be
// reused for every omitted fence, regardless of neighboring text.
function prepareSpeechText(value, {
  markdown = true, codeBlocks = 'omit', omitEmoji = false,
} = {}) {
  const raw = String(value || '')
  if (!markdown) {
    const value = omitEmoji ? speechGlyphs(mappedText(raw, 0)) :
      { text: raw, offsets: null }
    return { text: value.text, ranges: [{ start: 0, end: value.text.length }],
      sourceOffsets: value.text === raw ? null : value.offsets }
  }
  const linePattern =
    /[^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029])|[^\r\n\u2028\u2029]+$/g
  const lines = raw.match(linePattern) || []
  const parts = []
  let prose = ''
  let proseStart = 0
  let code = ''
  let codeStart = 0
  let cursor = 0
  let fence = null
  function flush() {
    if (prose) parts.push(plainMarkdown(prose, proseStart))
    prose = ''
  }
  function close() {
    if (codeBlocks === 'read') parts.push(mappedText(code, codeStart))
    else parts.push({ text: codeNotice, notice: true,
      offsets: Array(codeNotice.length).fill(-1) })
    code = ''
    fence = null
  }
  for (const line of lines) {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n\u2028\u2029]*)/)
    if (fence) {
      if (match && match[1][0] === fence[0] &&
          match[1].length >= fence.length && !match[2].trim()) close()
      else code += line
    } else if (match) {
      flush()
      fence = match[1]
      codeStart = cursor + line.length
    } else {
      if (!prose) proseStart = cursor
      prose += line
    }
    cursor += line.length
  }
  if (fence) close()
  flush()
  let text = ''
  const ranges = []
  const sourceOffsets = []
  for (const original of parts) {
    const part = omitEmoji ? { ...original, ...speechGlyphs(original) } :
      original
    if (!part.text.trim()) continue
    if (text && !/\s$/.test(text) && !/^\s/.test(part.text)) {
      text += ' '
      sourceOffsets.push(-1)
    }
    const start = text.length
    text += part.text
    appendOffsets(sourceOffsets, part.offsets)
    ranges.push({ start, end: text.length, notice: !!part.notice })
  }
  return { text, ranges, sourceOffsets: text === raw ? null : sourceOffsets }
}

function wordAt(words, position) {
  let begin = 0
  let end = words.length
  while (begin < end) {
    const middle = Math.floor((begin + end) / 2)
    if (words[middle].end <= position) begin = middle + 1
    else end = middle
  }
  return words[begin] || null
}

function sourceWordAt(words, position, offsets) {
  const word = wordAt(words, position)
  if (!word) return null
  if (!offsets) return word
  const start = offsets[word.start]
  const end = offsets[word.end - 1]
  return start >= 0 && end >= start ? { start, end: end + 1 } : null
}

function seekWordOffset(words, length, percent) {
  if (!Number.isFinite(percent)) return null
  const fraction = Math.max(0, Math.min(100, percent)) / 100
  if (fraction === 1) return length
  if (fraction === 0) return 0
  return wordAt(words, Math.floor(length * fraction))?.start ?? length
}

export { prepareSpeechText, sourceWordAt, seekWordOffset, codeNotice }
