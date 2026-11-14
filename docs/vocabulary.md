<!-- docs/vocabulary.md -->

# Personal vocabulary

Use personal vocabulary to keep names, technical terms and recurring phrases consistent. Open the **Corrections** magic wand to edit terms, review suggestions and inspect Learning history.

## Edit your vocabulary

Open the **Corrections** magic wand. The compact inline table has **Keyword or phrase**, **Strength** and optional comma-separated mistakes. An empty vocabulary already has one blank editable row; the header **Add row** creates at most one pending row. Typing a keyword and leaving its field (or pressing Enter) persists it without another Add confirmation. Text areas grow from one row as needed; ordinary edits save on blur. Rows can be removed, and manual terms precede learned terms. There is no separate vocabulary undo/redo control, confirmation button, per-row disable control, Whistle-bias switch, top-level corrections switch, or Disable learned terms action. Existing SDK history/evidence persists non-destructively. Suggestions continue to offer Apply/Dismiss and Learning history remains visible.

One versioned `corrections.vocabulary` object lives inside the existing workspace record and Levelplane database. Existing workspace import/export carries vocabulary and history. Version/entry validation rejects invalid imports before replacement. Limits for new entries: 1,000 terms, canonical text 1–120 UTF-16 units, 20 aliases of up to 120 units each. Migration preserves older material rather than truncating it to new-entry limits.

First hydration imports legacy `preferences.whistleKeywords`, manual/contextual rules, retained positive evidence and personal-learner examples. It preserves legacy preferences, rule contexts/disabled flags, aggregate counts, ledger records and learner weights/examples. Rehydration is idempotent. Imported context-bound aliases do not silently become global confirmations. An explicitly authored alias is a global confirmation. Attributable keyboard corrections become deduplicated suggestions; only explicit acceptance adds learning evidence and an alias. Partial-word deletion is not proposed. Manually authored canonical terms also restore their exact casing, except in suggestion-only mode. Moving the slider alone does not confirm an alias. Canonical edits retain imported contexts. Explicit alias removal prevents that alias being relearned/reapplied until explicitly added again. Removed rows are not silently re-enabled by later edits; editing an older disabled row intentionally restores it.

## Strength is policy, not probability

| Setting | Confirmed aliases | Learned aliases | Fuzzy spelling candidates |
| --- | --- | --- | --- |
| −2 Suggest only | Suggest | Suggest | Off |
| −1 Confirmed aliases only | Apply | Suggest | Off |
| 0 Neutral (default) | Apply | Apply after a recorded user correction or contextual support; otherwise suggest | Distance 1, suggest only |
| +1 Wider suggestions | Apply | Same support gate | Distance 1; distance 2 for spans ≥8 units, suggest only |
| +2 Evidence-gated fuzzy correction | Apply | Same support gate | Wider suggestions; distance-1 automatic only with ≥3 positive contextual corrections, zero counterexamples, source ≥6 units and nonempty neighboring context |

A direct, attributable user correction can teach its exact mistake alias immediately, without a second confirmation action; unknown/programmatic edits do not. Other aliases need two positive edits with matching context and no negative evidence. `next`/`nuts` → `Nuxt` needs explicit alias confirmation or at least three positives plus nonempty context; it never auto-applies from fuzzy similarity alone. Levenshtein distance is a spelling heuristic, not acoustic confidence or calibrated probability. Equally ranked conflicting replacements are withheld. Whole-token/multiword spans cannot cross punctuation or newlines; punctuation/case outside replaced spans is preserved. Canonical spelling/case is intentional.

The vocabulary is the source for both native Whistle keywords and final post-recognition matching. There is no separate user-facing bias or corrections switch. A removed or legacy-disabled term participates in neither until re-enabled by a deliberate edit. Slider strength does not change native decoder weights.

## Recognition bias

Whistle receives active canonical terms through the existing streaming and final-refinement keyword ABI, manual first then supported learned terms. At most 100 phrases, each at most 80 units; longer UI terms remain eligible for post-recognition matching but not native bias. A verified, unreversed user correction can contribute its learned keyword on the next session; historical rule aggregates also qualify at ≥2 positives and more than twice negatives. Native keyword order is deterministic; whether order changes native weighting/accuracy remains unverified. Updates take effect on the next recognition session. Browser/Local/Remote receive the same final-only post-recognition layer, not Whistle's native keywords.

## SDK surface

Existing `createSimpleStt` runtime exposes `saveVocabulary(value, id?)`, `removeVocabulary(id)`, `undoVocabulary()`, `setVocabularyBias(enabled)`, `disableLearnedVocabulary()`, `resolveVocabularySuggestion(segmentId, index, accept)` and `resolveLearningProposal(id, accept)`. `inspectCorrections()` includes vocabulary. `orderedTerms`, `matchVocabulary` and `levenshtein` are exported by the existing SDK entry. Existing manual-rule APIs remain available; their contexts and disabled bindings synchronize with vocabulary. Legacy SDK operations remain available for record compatibility but are not exposed as duplicate vocabulary controls.

See [Corrections](corrections.md) for attributable editing, processing limits and reversal behavior, and the [SDK guide](sdk.md) for integration. Vocabulary policy is deterministic; its effect on recognition quality depends on the provider, terms and actual speech.
