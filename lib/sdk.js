// lib/sdk.js

export { createSimpleStt } from './runtime/create-simple-stt.js'
export { createRegistry } from './speech/registry.js'
export { validateProvider, normalizeEvent } from './speech/provider.js'
export {
  keywordList, personalKeywords,
} from './speech/keywords.js'
export {
  buildNeedleReview, reviewNeedleOutput, applyReviewedCorrection,
} from './corrections/needle-review.js'
export { orderedTerms } from './corrections/vocabulary.js'
export { matchVocabulary, levenshtein } from './corrections/matcher.js'
export { createTextCorrector, correctText } from './corrections/text.js'
export { visibleText } from './core/transcript.js'
export { splitTransferText } from './core/transfers.js'
export {
  normalizePreferences, supportedLanguages, languagesForProvider,
  legacyCommandUpgrade,
  clipboardTargets, validChunkLimit,
} from './runtime/preferences.js'
export { importRecord, exportRecord } from './storage/portability.js'
export { validateRecord } from './storage/schema.js'
export {
  SHORTCUT_ACTIONS, DEFAULT_SHORTCUTS, normalizeShortcuts,
  changeShortcut, resolveShortcut, bindShortcutKeys,
} from './editor/shortcuts.js'
