<!-- docs/corrections.md -->

# Corrections

Simple STT applies vocabulary and correction rules to finalized recognition text. Open the **Corrections** magic wand to manage terms, review suggestions and inspect Learning history. See [Personal vocabulary](vocabulary.md) for the table controls and strength settings.

## Learning from edits

A keyboard correction can become a learned example when it changes a still-exact finalized recognition segment whose provider and source are known.

The eligible edit is one contiguous replacement of one to four whole tokens on either side, with unchanged surrounding text and punctuation, bounded length, and no overlap with an automatic correction. Stored evidence includes the original recognized text, source/replacement, neighboring context, segment/provider identity and relevant revisions. It establishes the text's provenance; it does not establish acoustic ground truth.

Ordinary appended typing, paste, cut, drop, punctuation-only changes, IME/composition, undo/redo, edited interim text and unknown or programmatic edits do not create positive examples. A mixed group of edits is also excluded from learning.

The bounded learner uses accepted and reversed examples. It does not train a speech or neural model. Reversing evidence or an automatic application, dismissing a suggestion, and undoing a learned edit retain negative evidence. Vocabulary undo preserves learning that arrived after the vocabulary edit.

Evidence storage retains up to 500 entries. Aggregate rule counts and learner examples remain available after older ledger entries age out. Workspace Export/Import carries the correction state.

## Automatic corrections and suggestions

One matcher runs after final recognition, including verified final refinements. Interim text is left untouched.

Automatic applications and suggestions are separate. Each application retains its original/provider text, term identity/revision, supporting evidence, context, offsets and an undoable record.

**Apply** checks the source text, segment and vocabulary revision before changing a suggestion. **Dismiss** records negative evidence. Edited, stale, disabled or removed candidates cannot apply. Later offsets and selections are adjusted as text changes.

Whole-token Unicode matching supports phrases. It does not replace arbitrary substrings, cross punctuation/newline boundaries or rewrite text beyond its limits. Canonical spelling and case are intentional. Conflicting equally ranked replacements and insufficient support withhold automatic changes.

Explicitly removed aliases stay excluded from fuzzy reapplication. Changing a slider alone does not confirm an alias. Strength is a correction policy, not an acoustic confidence score; the [strength table](vocabulary.md#strength-is-policy-not-probability) describes each level.

## Processing limits

| Limit | Value |
| --- | --- |
| Final text considered per match | 32,000 UTF-16 units |
| Tokens | 4,000 |
| Active terms | 1,000 |
| Matched span | Up to eight tokens / 120 UTF-16 units |
| Fuzzy candidates | First 200 eligible terms |
| Fuzzy comparisons | 20,000 per match |

When a bound is reached, text outside the processed range remains unchanged. Exhausting the fuzzy budget withholds fuzzy work; exact alias matching and safety checks remain independent.

Corrections share the workspace's command routing, provider-switch cancellation, duplicate/late-final handling, interim edit protection, clipboard and History behavior. They do not change the selected speech provider or add an audio upload, model download or network inference path.

## SDK edit provenance

`edit(text, options)` learns only when `origin: 'keyboard'` is supplied with an eligible `inputType`: `insertText`, `deleteContentBackward` or `deleteContentForward`.

The shared WorkspaceEditor supplies this metadata from actual DOM input. SDK clients should forward the edit's real origin and input type. An editor binding without that metadata remains usable but conservatively does not learn from the edit.

Vocabulary methods and inspection are documented in [Personal vocabulary](vocabulary.md#sdk-surface) and the [SDK guide](sdk.md). Pure correction functions are available through `simplestt/corrections`.
