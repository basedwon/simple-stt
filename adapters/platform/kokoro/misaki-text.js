// adapters/platform/kokoro/misaki-text.js

// Misaki can pronounce raw whitespace as letters. Replace intentional line
// boundaries with safe prosody punctuation, not literal newline tokens.
function normalizeMisakiText(value) {
  const text = String(value)
    .replace(/[\u00ad\u200c-\u200f\u202a-\u202e\u2060\u2066-\u2069]/gu, '')
    .replace(/\r\n?|\u0085|\u2028|\u2029/g, '\n')
    .replace(/[^\S\n]|[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b]/gu, ' ')
    .trim()
  return text.replace(/ *\n(?: *\n)* */g, (boundary, offset) => {
    // Existing punctuation already supplies a pause, including quoted text.
    if (/[.,!?;:…—–]["'’”\])}]*$/u.test(text.slice(0, offset))) return ' '
    return boundary.indexOf('\n') === boundary.lastIndexOf('\n') ? ', ' : '. '
  }).replace(/ +/g, ' ')
}

export { normalizeMisakiText }
