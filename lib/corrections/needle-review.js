// lib/corrections/needle-review.js

// Needle chooses among known user corrections. The model never supplies
// arbitrary replacement text and cannot mutate a live transcript.
function buildNeedleReview(text, rules = []) {
  if (typeof text !== 'string' || text.length > 2000) {
    throw new TypeError('Use a transcript of at most 2,000 characters')
  }
  const candidates = []
  for (const rule of rules) {
    if (candidates.length >= 12) break
    const source = String(rule?.source || '').trim()
    const replacement = String(rule?.replacement || '').trim()
    if (!source || !replacement || source === replacement ||
        source.length > 80 || replacement.length > 80) continue
    const start = text.toLocaleLowerCase().indexOf(source.toLocaleLowerCase())
    if (start < 0) continue
    const before = text[start - 1] || ''
    const after = text[start + source.length] || ''
    if (/[\p{L}\p{N}]/u.test(before) ||
        /[\p{L}\p{N}]/u.test(after)) continue
    candidates.push({
      id: 'c' + (candidates.length + 1),
      start, end: start + source.length,
      source: text.slice(start, start + source.length), replacement,
    })
  }
  if (!candidates.length) return null
  const options = ['none', ...candidates.map(item => item.id)]
  const tools = [{
    type: 'function',
    function: {
      name: 'review_transcript',
      description: 'Choose one supplied, contextually appropriate ' +
        'correction for recognized speech, or none when unsure.',
      parameters: {
        type: 'object',
        properties: {
          choice: { type: 'string', enum: options },
        },
        required: ['choice'],
        additionalProperties: false,
      },
    },
  }]
  const system = 'You review speech recognition against known user edits. ' +
    'Do not rewrite arbitrary prose. Choose none when unsure.'
  const optionsText = candidates.map(item =>
    item.id + ': ' + JSON.stringify(item.source) + ' to ' +
    JSON.stringify(item.replacement)).join('\n')
  const input = 'Transcript: ' + JSON.stringify(text) + '\n' +
    'Known corrections:\n' + optionsText + '\nChoose one or none.'
  return { text, candidates, tools, system, input }
}

function reviewNeedleOutput(task, result) {
  if (!task) return null
  const raw = result?.raw || result
  const calls = raw?.function_calls
  if (!Array.isArray(calls) || calls.length !== 1) return null
  const call = calls[0]
  if (call?.name !== 'review_transcript') return null
  const selected = task.candidates.find(item =>
    item.id === call.arguments?.choice)
  if (!selected) return null
  const after = task.text.slice(0, selected.start) +
    selected.replacement + task.text.slice(selected.end)
  return {
    original: task.text, suggested: after,
    candidate: selected, confidence: raw.confidence ?? null,
  }
}

function applyReviewedCorrection(current, proposal) {
  if (!proposal || current !== proposal.original) {
    throw new Error('Transcript changed; review correction again')
  }
  return proposal.suggested
}

export { buildNeedleReview, reviewNeedleOutput, applyReviewedCorrection }
