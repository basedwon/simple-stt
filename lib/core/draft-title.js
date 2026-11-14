// lib/core/draft-title.js

function draftTitle(value) {
  let fence = ''
  const lines = []
  for (const line of String(value || '').split(/\r\n?|\n/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (fence) {
      if (marker && marker[1][0] === fence[0] &&
          marker[1].length >= fence.length && !marker[2].trim()) fence = ''
      continue
    }
    if (marker) { fence = marker[1]; continue }
    if (/^\s*\[[^\]\n]+\]:\s*\S+/.test(line) ||
        /^\s*(?:[-*_=][ \t]*){3,}$/.test(line) ||
        /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line))
      continue
    lines.push(line
      .replace(/^\s*(?:(?:#{1,6}|[-+*]|\d+[.)])[ \t]+|>+[ \t]*)+/, '')
      .replace(/(?:[ \t]+#{1,6})[ \t]*$/, '')
      .replace(/^\s*\[[ xX]\][ \t]+/, ''))
  }
  const text = lines.join(' ')
    .replace(/!?\[([^\]\n]*)\](?:\([^\n)]*\)|\[[^\]\n]*\])/g, '$1')
    .replace(/<\/?[a-z][^>\n]*>/gi, '')
    .replace(/(`+)([^\n]*?)\1/g, '$2')
    .replace(/(\*\*\*|\*\*|__|~~|\*)\s*(.*?)\s*\1/g, '$2')
    .replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, '$1')
    .replace(/[*~`]{2,}|(?<!\w)_{2,}|_{2,}(?!\w)/g, '')
    .replace(/(^|\s)\*+(?=\S)|(?<=\S)\*+(?=\s|$)/g, '$1')
    .replace(/[ \t]*\|[ \t]*/g, ' ')
    .replace(/\\([\\`*_[\]{}()#+\-.!>~|])/g, '$1')
    .replace(/^[\s#>*_~`]+|[\s#>*_~`]+$/g, '')
    .replace(/\s+/g, ' ').trim()
  const short = text.split(/\s+/).slice(0, 5).join(' ')
  return Array.from(short).slice(0, 64).join('') || 'Untitled page'
}

export { draftTitle }
