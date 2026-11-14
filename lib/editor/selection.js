// lib/editor/selection.js

// Speech changes keep an existing tail caret at the growing end; a cursor
// deliberately placed mid-transcript or an active selection stays put.
function reconcileSpeechSelection({
  previous = '',
  next = '',
  start = 0,
  end = 0,
  forceTail = false,
} = {}) {
  const tail = forceTail ||
    start === end && end >= String(previous).length
  const size = String(next).length
  return tail
    ? { start: size, end: size, tail: true }
    : {
        start: Math.max(0, Math.min(start, size)),
        end: Math.max(0, Math.min(end, size)),
        tail: false,
      }
}

// The first key typed immediately after recognized speech needs a word
// boundary, but the stored transcript should not grow a phantom trailing
// space before the user actually types. Do not alter IME/paste/punctuation.
function speechTypingBoundary({
  spoken = '', value = '', caret = 0, inputType = '',
} = {}) {
  const base = String(spoken)
  const text = String(value)
  if (inputType !== 'insertText' || !base || /\s$/.test(base) ||
      !text.startsWith(base) || caret !== text.length)
    return null
  const typed = text.slice(base.length)
  if (typed.length !== 1 || !/^[\p{L}\p{N}]$/u.test(typed)) return null
  return { value: base + ' ' + typed, caret: caret + 1 }
}

export { reconcileSpeechSelection, speechTypingBoundary }
