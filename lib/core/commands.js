// lib/core/commands.js

function phrasePattern(phrase) {
  return String(phrase || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+')
}

export function commandList(commands = {}) {
  return [
    ['paragraph', commands.paragraph],
    ['flush', commands.flush],
    ['send', commands.send],
    ['clear', commands.clear],
    ['live', commands.live],
  ].flatMap(([type, phrases]) => String(phrases || '').split(',')
    .map(phrase => phrase.trim())
    .filter(Boolean)
    .map(phrase => ({ type, phrase })))
    .sort((left, right) => right.phrase.length - left.phrase.length)
}

export function parseCommands(text, commands) {
  const items = commandList(commands)
  if (!items.length) return [{ type: 'text', text: String(text || '') }]
  const normalize = phrase => phrase.trim().replace(/\s+/g, ' ')
    .toLowerCase()
  const lookup = new Map()
  for (const item of items) {
    const key = normalize(item.phrase)
    if (!lookup.has(key)) lookup.set(key, item)
  }
  const expression = items.map(item => phrasePattern(item.phrase)).join('|')
  return String(text || '').split(new RegExp(`\\b(${expression})\\b[.,!?;:]*`, 'ig'))
    .filter(Boolean)
    .map(part => lookup.get(normalize(part.replace(/[.,!?;:]+$/, ''))) || {
      type: 'text', text: part,
    })
}

// Recognizer interim text is provisional. Do not show command phrases;
// their actions are performed only once a final event arrives.
export function displaySpeech(text, commands) {
  return parseCommands(text, commands)
    .filter(part => part.type === 'text')
    .map(part => part.text).join('')
    .replace(/ +/g, ' ')
    .trim()
}
