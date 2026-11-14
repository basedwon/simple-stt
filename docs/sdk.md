<!-- docs/sdk.md -->

# Simple STT SDK

The SDK is the application's workspace, session and correction engine. The web, extension and standalone interfaces reuse it. Import and initialization never start recognition, request microphone permission, fetch a model, contact a host or call a transcription endpoint. Browser initialization opens only its explicitly selected local database.

## Package and module boundary

The public **simplestt** package exposes these entries:

| Import | Purpose |
| --- | --- |
| `simplestt` | Headless controller, providers, preferences, transcripts, transfers and records |
| `simplestt/browser` | Browser composition, providers, Levelplane, clipboard and speech synthesis |
| `simplestt/editor` | Framework-free textarea/mirror binding, selection, focus and scroll |
| `simplestt/corrections` | Pure correction of existing text or batches |
| `simplestt/storage` | Memory/Levelplane repositories, versioned records and portability |
| `simplestt/vue` | Optional Vue 3 presentation composable |
| `require('simplestt/host')` | CommonJS local-service host |

Install the package:

```sh
npm install simplestt
```

Node **20.19 or newer** and npm **8 or newer** are required. The package contains its ready-to-use runtime; it has no application build step.

[SDK examples](../examples/sdk-consumer/) demonstrate headless use and editor binding.

The host/CLI uses CommonJS; SDK modules use ESM. CommonJS consumers can load the SDK with `await import('simplestt')`. The internal `@simple-stt/sdk` package boundary resolves to the same modules and is already included; it is not a second package you need to install.

Headless, storage, editor and correction initialization does not require a browser. Browser composition uses `levelplane/browser`, the Vue binding uses Vue, and optional History search uses `emlet`. These runtime dependencies are declared by the package. Reuse your application's Vue instance when using the composable.

## Correct existing text

Use `simplestt/corrections` for retrospective correction without creating a workspace, provider, capture session or repository. The package root also exports the same `createTextCorrector` and `correctText` functions. This entry has no third-party imports or initialization side effects.

```js
import { createTextCorrector, correctText } from 'simplestt/corrections'

const corrector = createTextCorrector({
  vocabulary: [
    { canonical: 'Whistle', aliases: ['whisle'], strength: -1 },
    { canonical: 'Nuxt', aliases: ['nux'] },
  ],
  rules: [
    { source: 'audio CPP', replacement: 'audio.cpp' },
    {
      source: 'new dock',
      replacement: 'Nuxt docs',
      before: 'read',
      after: 'today',
    },
  ],
})

const result = corrector.correct('Use whisle with audio CPP.')
// result.original: 'Use whisle with audio CPP.'
// result.text: 'Use Whistle with audio.cpp.'
// result.changed: true
// result.applications: applied replacements and their evidence
// result.suggestions: candidates left unchanged for review
// result.coverage: exact/fuzzy work limits and skipped work

const results = corrector.correctMany([
  'Use whisle with audio CPP.',
  'read new dock today',
])
// Same ordered results as mapping corrector.correct over these strings.

const once = correctText('audio CPP', {
  rules: [{ source: 'audio CPP', replacement: 'audio.cpp' }],
})
```

All calls are synchronous and return new result objects. Text must be a string; batches must be arrays of strings, including any empty strings. A batch validates every item before processing. There is no persistence, history update, learning, command execution or automatic application of the result to a draft. The caller decides whether and where to save `result.text`. Original text, input arrays and configuration remain unchanged. Configuration is captured when the corrector is created; create another corrector to use changed vocabulary.

### Configuration and authority

Use one of these input modes:

- `{ vocabulary: [...], rules: [...] }`: explicitly authored entries and rules; either array is optional. A vocabulary entry accepts `canonical`, `aliases` (an array or comma-separated string), `strength` and `enabled`. Aliases are confirmed exact replacements, subject to the existing strength setting. Disabled entries stay disabled. A rule cannot override a disabled or suggestions-only vocabulary entry.
- `{ corrections: stt.inspectCorrections() }`: an isolated copy of the existing correction snapshot, retaining its enabled state, vocabulary, contextual rules, disabled bindings, rejection evidence and reversals. Legacy rules are migrated only inside that copy; preexisting disabled, removed and strength settings remain authoritative during migration. This mode cannot be combined with `vocabulary` or `rules`; conflicting inputs throw rather than silently reconfirming rejected changes.
- `{ vocabulary: versionedVocabulary }`: an isolated version-1 vocabulary snapshot, preserving its disabled/removed entries, confirmations and bindings. This cannot be combined with explicit `rules`. Use the complete `corrections` snapshot when ledger evidence matters; a vocabulary-only snapshot does not contain that evidence.

```js
const corrector = createTextCorrector({
  corrections: stt.inspectCorrections(),
})
const reviewed = corrector.correctMany(previousTranscripts)
```

An explicit rule with only `source` and `replacement` confirms that alias globally. Rules that introduce a new term use strength `-1` (confirmed exact matches only); they do not implicitly enable fuzzy rewriting. If either `before` or `after` is present, the rule is contextual. Each context is exactly one neighboring word; an omitted or empty counterpart means the start/end of the input, not a wildcard. Matching uses the same token context as live corrections, so punctuation does not itself reset the neighboring-word context. A batch item is independent of the preceding item.

Explicit rules accept only `source`, `replacement`, `before` and `after`. Use a correction snapshot for existing disabled rules and learning evidence. Source aliases are word phrases of up to eight words and 120 characters; punctuation, tabs and newlines cannot occur inside a matched alias. Replacements use the existing canonical-term validation. New explicit vocabularies accept at most 1,000 canonical terms and 20 aliases per term. Repeated canonical entries are rejected; multiple rules may target one canonical term within the alias limit.

The existing matcher remains authoritative: it matches whole words case-insensitively with NFC comparison, prefers longer equally eligible phrases, abstains on equally ranked conflicting replacements and never rematches generated output. Text outside replacement spans is preserved exactly, including whitespace, paragraph breaks and Unicode. It does not normalize spacing inside phrases. Already-canonical spellings keep their existing capitalization; explicit rules that only change capitalization are rejected. Strength `-2` remains suggestions-only; `-1` permits confirmed exact aliases; neutral/positive strengths retain the existing evidence requirements for automatic fuzzy correction.

### Results and work limits

Each result contains `original`, `text`, `changed`, `applications`, `suggestions` and `coverage`. Every applied or suggested item retains the matcher's source, replacement, vocabulary ID/revision, context, provenance, distance, evidence IDs and tier. `start`/`end` address the corrected output; `inputStart`/`inputEnd` address the original input. These are end-exclusive JavaScript UTF-16 offsets, suitable for `slice`. Applications and suggestions are not truncated.

Retrospective calls traverse the complete input, including text longer than 32,000 characters or 4,000 tokens. The live matcher's existing bounds remain unchanged. Exact matches continue through the end even when fuzzy work is exhausted; batch items each receive their own fuzzy budget.

`coverage` reports:

- `enabled`, `characters` and `tokensScanned`: whether correction is enabled, input length in UTF-16 units, and the number of input tokens covered by the traversal. Disabled correction returns the original with zero tokens scanned.
- `exactTerms` and `exactTermsSkipped`: enabled, nonremoved terms admitted by the existing 1,000-term matcher limit and the number beyond it. Oversized imported snapshots remain intact; their unvisited terms are reported. Explicit new lists above this limit are rejected.
- `fuzzy.budget` and `fuzzy.comparisons`: the 20,000-comparison ceiling per text and actual edit-distance comparisons performed.
- `fuzzy.terms` and `fuzzy.termsSkipped`: eligible fuzzy terms admitted from the first 200 ordered terms and eligible terms outside that range.
- `fuzzy.skippedByBudget`: further fuzzy candidate traversal was skipped after the budget ran out. Exact replacements are unaffected. This flag and the skipped-term counts make incomplete fuzzy coverage visible; no result claims exhaustive fuzzy review.

The complete-snapshot path retains the engine's existing last-500 ledger-entry bound and last-30 vocabulary-undo-snapshot bound. It does not recover evidence already absent from that snapshot. There is no independent limit on text length, number of batch items or number of returned applications/suggestions, so callers should schedule unusually large jobs appropriately for their own UI. The API does not yield or create a worker on the caller's behalf.

## Headless application

```js
import { createSimpleStt } from 'simplestt'
import { createMemoryRepository } from 'simplestt/storage'

// Your provider descriptor implements the documented contract below.
const stt = await createSimpleStt({
  providers: [myProvider],
  storage: createMemoryRepository(), // explicit volatile storage
  closeStorage: true,               // otherwise injected stores are caller-owned
  clipboard: {
    read: () => myClipboard.read(),
    write: text => myClipboard.write(text),
  },
  workspaceId: 'notes',
})
const unsubscribe = stt.subscribe((state, event) => {
  render({ text: state.text, interim: state.interimText,
    status: state.session.status, lastChange: event.type })
})
stt.preferences.set({ provider: myProvider.id, language: 'en-US' })
await stt.start() // explicit user action
stt.edit('Editable even while recognizing', {
  selectionStart: 10, selectionEnd: 10, composing: false,
})
stt.setSelection({ start: 0, end: 8 })
stt.paragraph()
stt.undo()
stt.redo()
await stt.stop()
await stt.transfer({ all: true }) // latest paragraph when all:false
await stt.save()
const backup = await stt.exportRecord()
// Import is explicit; replace:true permits replacing existing persisted data.
await stt.importState(backup, { replace: true })
unsubscribe()
await stt.dispose()
```

`createSimpleStt` is async and waits for hydration. A storage error is observable as `state.persistence`, not an implicit destructive replacement. A fresh headless controller without `storage` remains usable with `unavailable` persistence. Injected storage provides `load(id)`, `save(id, state)` and optionally `close`, `list`, `remove`, `import`, `export`; a load returns a state or `{ state }`. `createRepository({ db, identity })` adapts an existing Levelplane database. Reusing a repository intentionally shares persisted records; use separate stores or distinct `workspaceId`s for independent workspaces. Each controller owns its own draft, settings, subscriptions and speech session. Construct provider instances per controller when the adapter owns mutable capture handles.

`subscribe` immediately emits a detached normalized snapshot with `{type:'snapshot'}` and returns an unsubscribe function. Later events include `edit-input`, grouped `edit`, `interim`, `final`, `refinement`, `interim-commit`, `command`, `selection`, `session-state`, `persistence-state`, correction and transfer events. `state` exposes the same detached projection: `text`, committed/interim/pending text, selection, session, persistence, undo/redo stacks, logs and correction evidence. Do not mutate projections; call actions. `changeRevision`/`speechRevision` identify speech-origin updates for editor integration. Subscribers are synchronous; keep them quick and do not throw.

### Supported controller operations

- Capture: `start(id?)`, `stop()`, `selectProvider(id)`, `switchProvider(id)`. Start defaults to saved preference, rejects unknown IDs, and never substitutes another provider. `selectProvider` changes the next-start preference only; `switchProvider` retires the old capture and restarts only if it was active. `providers` exposes credential-free capability descriptors.
- Settings: `preferences.get()/set(patch)` for `provider`, `language`, `runnerEndpoint`, `runnerModel`, `remoteEndpoint`, `remoteModel`; `updateSettings({commands, chunkLimit, targets, selectedTargetId, correctionEnabled})`. Changes to language/model/settings take effect on the provider's next capture/request, not by implicitly acquiring another microphone. Session-only `setRemoteKey(value)` never enters settings, history or exports.
- Editing: `edit(text, {selectionStart, selectionEnd, composing})`, `setSelection`, `setComposing`, `flushEdit`, `paragraph`, `insertAside(text)`, `insertClipboardAside`, `undo`, `redo`. Keyboard edits group at the existing 750ms boundary; composition defers speech safely. Recognized command phrases execute through the same workspace as manual actions. For explicit text input from an external recognizer, `setInterim(text, provenance)`, `final(event)` and `refine(event)` use the same core (prefer injected providers for lifecycle fencing).
- Delivery: `transfer({all, target?, deliver?})`, `setTargets`, `selectTarget`, `selectPreviousTarget`. The injected `deliver(text, {chunks,chunkLimit,target,all})` or clipboard writer must resolve success, or return `{ok:false,error,partial?,deliveredChunks?,deliveryUncertain?,code?}`/throw on failure. The core serializes delivery, preserves racing speech, and consumes text only on success. The 9,999-unit chunk contract is unchanged; ordinary clipboard copies the full payload once. An explicit `native-paste` target uses one complete `clipboard.paste(text,{chunkLimit})` transaction, requires full acknowledged chunk count and never falls back to copy. Uncertain delivery retains source and history with outcome `uncertain`; callers must inspect the destination before an explicit new attempt.
- History/corrections: `state.sentLog`, `state.operationLog`, `inspectCorrections()`, `restoreSent`, `restoreOperation`, `addCorrectionRule`, `editCorrectionRule`, `disableCorrection`, `setCorrectionEnabled`, `reverseCorrection`, `reverseAutoCorrection`, `resetCorrections`, `correctionSuggestion`. Existing ledger, contextual rules, learning evidence and bounded learner remain authoritative, not a new acoustic or completed neural learner.
- Database reset: `await resetDatabase({ confirmed: true })` explicitly clears the selected Simple STT database, including all its workspaces/history/indexes/settings/corrections, then persists an empty default workspace. Requires repository `reset(options)` support; unconfirmed/unsupported operations reject. Queued saves and index work settle, capture stops, old callbacks are fenced and concurrent resets coalesce. Models/caches and separate databases are untouched. No reset runs implicitly after a failed load; failures surface through `state.persistence` and the rejecting promise.
- Portability/lifecycle: `save`, `exportRecord`, `importState`, `exportState` (detached low-level workspace snapshot), `dispose`/`close`. Prefer versioned `exportRecord` for interchange; it excludes transient Undo/Redo, Operations and vocabulary undo snapshots. It exports the current draft, including unsaved changes, without live session/persistence state. Stop/disposal drain provider results and pending command delivery, flush grouped edits and saves, release the session and clear credentials/subscriptions. Disposal is idempotent; do not call mutating actions afterward. An injected delivery must eventually settle for graceful disposal to complete.

`workspace` and `speech` are compatibility aliases over the same engine, not parallel managers; their Stop/close/dispose paths cannot bypass controller cleanup. `ready` resolves the controller. Stop remains an idempotent no-op after disposal, mutating actions reject, and disposed browser storage cannot reconnect a host. New consumers should use the top-level controller and never mutate the legacy raw-state view. Pinia in the existing app is only a serializable presentation projection.

### Retained interim attribution

`commitInterim({ literal: true })` retains the provider's unfinished words as one owned speech segment, including words that resemble spoken commands. The runtime uses this operation when Stop, recovery or a terminal failure leaves provisional text. It emits `interim-commit`, not a synthetic provider `final`, and does not Send or create permanent History.

The public event identifies the segment in the accompanying detached snapshot:

```js
stt.subscribe((state, event) => {
  if (event.type !== 'interim-commit' || !event.retained) return
  const segment = state.segments.find(item => item.id === event.id)
  // segment.start/end select its exact text within state.text.
  // event.retained.phraseId is the original provider phrase ID.
})
```

`event.id` and `event.retained.id` are the same stable SDK segment ID, consistent with `final` and `refinement`; treat that ID as opaque. `event.retained` also contains `kind: 'dictation'`, `source: 'interim'`, `retained: true`, `literal: true`, `text`, original `rawText`, `provider`, `sessionId`, `phraseId` and the retained timestamp `at`. Its `source` reports how the words were retained and does not claim that recognition completed.

The segment exposes the existing `id`, `start`, `end`, `text`, `rawText`, `providerText`, `provider`, `recognitionSource` and sequence fields, plus `retained: true`, `literal: true`, `sessionId`, `phraseId` and `retainedRawText`. The visible range follows the workspace's usual boundary trimming; `retainedRawText` preserves the original provider string, including its original whitespace. Retention itself does not apply automatic vocabulary rewrites.

A matching late provider final or refinement may replace only the untouched owned range and emits `refinement` with the same segment ID. It never inserts the same phrase again or executes its literal command words. Duplicate/stale results are ignored; further provisional updates for that identified phrase cannot create a second visible copy. On accepted refinement, `rawText` and `providerText` advance to the new provider text while `retainedRawText`, the original interim operation record and `event.retained.rawText` preserve the initially retained words. Existing automatic-correction protections also apply.

The existing keyboard learner can attribute an edit to this span when `edit` carries `origin: 'keyboard'` and an eligible `inputType` (`insertText`, `deleteContentBackward` or `deleteContentForward`). The group must contain only eligible input outside composition. Paste, generated replacements, undo/redo, composition and unattributed providers remain excluded. Provider provenance is preserved: simulation and other non-dictation sources such as audio files do not become dictation evidence merely because their text was retained literally. Human changes retire the overlapping owned range, protecting it from later provider replacement; callers should use public actions and never synthesize provenance or mutate snapshots.

Segments, original raw provenance and the existing bounded duplicate-identity records survive save/load and versioned export/import. Normal provider events require phrase IDs; external recognizers using `setInterim` should likewise supply `provider`, `sessionId` and `id` for exact late-result reconciliation. With no provider phrase ID, the SDK generates a distinct retained segment ID, but can only associate an id-less late final through a one-use bounded exact/prefix text match while that owned span remains untouched. Later distinct text is allowed to append, and a human edit retires unbound text matching. Changed text without an utterance identity cannot safely be associated with an earlier phrase.

### Durable history search

`stt.history` owns `search(query, options)`, `settings`, `configure(patch)`, `status`, `subscribe(listener)`, `loadModel(options)`, `unloadModel()`, `rebuild()`, `update(id, text)`, `remove(id)` and `cancel()`. Only Send adds to unlimited permanent History; Operations remains a recent bounded log without search/indexing. Existing originals are preserved. Originals belong to the selected repository, not `state.sentLog` or the index. Search always targets sent History. Options include `mode` (`hybrid` default, `lexical`, `semantic`), `semanticWeight` (hybrid ranking, default 0.7), `minSemanticScore` (raw cosine floor, default 0.9), `fuzzy` (default true), `limit` (up to 500 per page) and `offset`. `configure` validates and persists mode/weight/minimum/fuzzy settings in the selected database. Empty queries return recent History. The API returns `{items, total, status}`; records include full text, provenance and source-relative excerpts/matches. `status.fallback` identifies lexical fallback and `queryCoverage` reports real encoder coverage. A canceled query must not replace newer results.

Current semantic loading requires browser Worker support and the bundled published Emlet dependency; it never obtains a remote model or requires the historical compressed asset set. Local Emlet starts on the first durable Send or explicit semantic query; subsequent sends and edits index only changed IDs. The app requests repair of missing projections on a deliberate semantic/hybrid query; SDK consumers may opt into this with `repairMissing: true`. Persistence events acknowledge only originals actually saved, preventing an earlier draft save from prematurely consuming a later Send. Projections use MessagePack binary float32 vectors with one identity per projection, never JSON arrays. Use `await unloadModel()` before selecting another pinned profile; it also settles retiring index writes across repeated unloads. Headless hosts retain lexical search. Older HTTP hosts without the dedicated History capability expose their old sent log as a fallback and Operations has no search. See [History storage, provisioning and limits](history-search.md) for the current dependency, tests and historical quality limits. Semantic/hybrid quality is experimental, not calibrated confidence.

### Injected provider contract

```js
const myProvider = {
  id: 'my-recognizer',
  label: 'My recognizer',
  capabilities: { local: true, sendsAudio: false, interim: true },
  create({ signal, captureSignal, onStart, onEvent, onError, onEnd }) {
    // Allocate only here/on start, never while importing the module.
    return {
      async start() {
        onStart()
        onEvent({ type: 'interim', id: 'phrase-1', text: 'Hello' })
        onEvent({ type: 'final', id: 'phrase-1', text: 'Hello world' })
        onEvent({ type: 'refinement', id: 'phrase-1', text: 'Hello, world.' })
      },
      async stop() { /* drain final events before resolving */ },
      async dispose() { /* release handles/listeners */ },
    }
  },
}
```

IDs identify phrases; duplicate finals and stale callbacks are fenced by the session. Refinement changes only eligible untouched segments and never replays commands. Providers declare actual privacy/capability metadata. Honor `signal` for the current attempt and `captureSignal` for the complete user-requested capture intent: retries replace the former, while Stop/new Start aborts the latter. The session is the only retry owner. Its transient recovery has capped backoff and no retry-count stop; genuine permission denial, missing/invalid models and unsupported capability are terminal. `onStart()` and empty events do not clear a recovery episode; meaningful words do. No provider fallback occurs.

Intentional Whistle/API final drain after Stop retains literal text without executing commands; interim/refinement callbacks during drain are ignored. Browser Stop aborts and fences its callbacks immediately, preserving its raw interim words through the workspace. Dispose must release owned handles/listeners. Optional `timeouts: {start,result,stop}` uses milliseconds (0/null disable a deadline). The generic defaults are 10-second startup and 18-second meaningful-result watchdogs; provider-specific batch/model deadlines take precedence.

### Explicit native host delivery

The shared **Settings → Local service** form exposes attachment and independent storage/clipboard choices. The operator enables `clipboard` and `native-paste` capabilities and grants an exact client Origin. The standalone CLI permits URL-only connection for granted origins by default; a direct SDK host requires a token unless explicitly configured otherwise. SDK consumers use the same separate attachment and selection calls:

```js
await stt.storage.attach({ url: 'http://127.0.0.1:9986', token: sessionToken })
stt.clipboard.select('host')
await stt.delivery.select('native-paste')
await stt.transfer({ all: true })
```

Storage remains on its explicitly selected repository; clipboard selection does not switch storage. Mere attachment does not select clipboard or paste. A selected host with insufficient capability fails without browser clipboard fallback. Only HTTP loopback origins without credentials, paths, query or fragment are accepted.

Extension consumers first call `platform.allowHost(url)` from an explicit user action, then attach and select through the runtime above. That adapter checks the existing permission before attachment and again before native reads/writes/paste; a delayed permission check cannot send after selection changes or disposal. The background does not own the microphone or native worker.

The native owner captures the actual foreground window and fences it throughout the transaction; it does not guess or refocus a previous target. Readiness, delivery and HTTP deadlines remain separate. The client sends the entire text once; only the privileged owner sequences Unicode-safe chunks with 500 ms holds including the final chunk. Busy operations reject instead of queuing. Worker replies must acknowledge every chunk; `acknowledged:true, verified:false` records the complete native key/pacing transaction, not verified editor contents. Missing/lost/malformed replies, EPIPE, timeout or target changes may mean partial delivery: source stays intact, history records uncertainty, and neither client nor worker automatically resends. Request IDs are correlation identifiers, not receiver-side idempotency.

Browser compositions with Local service support expose `delivery.current()`, `visible()`, `choices()` and `select('clipboard' | 'native-paste')` over the existing persisted workspace targets. Attachment and clipboard selection never silently select foreground paste. The Settings **Send to** choice and extension paragraph/draft shortcuts use the same explicit destination. An unavailable selected native destination stays selected and fails with retained source; it does not fall back. Selection during a delivery is rejected. Headless SDK consumers can still use `setTargets` and `selectTarget` directly.

Tokenless, extension and actual same-origin browser reads use `POST /api/capabilities`, `POST /api/workspaces/:id/read` and `POST /api/clipboard/read`; cross-origin web and generic SDK reads with tokens retain GET. These specific read routes preserve Origin, applicable token, identity and capability checks and never execute writes or paste. Old hosts return `host-update-required`; there is no automatic GET fallback.

The server owns and disposes the warm worker. A worker whose exit is unconfirmed cannot be replaced. Windows/WSL use the native bridge without a clip executable or extra service. The native desktop runtime has a separately implemented WSL-to-Windows path; other desktop backends remain capability-specific. Native paste availability depends on the platform adapter, granted capabilities and destination application. Delivery can fail or remain unconfirmed; inspect the destination before retrying an uncertain operation.

## Browser and Vue application

```js
import { createBrowserStt } from 'simplestt/browser'

const stt = await createBrowserStt({ databaseName: 'my-app-dictation-v1' })
stt.preferences.set({ provider: 'whistle', language: 'en-US' })
// Render all four choices, respecting capabilities/props.disabled.
console.log(stt.providers)
// Attach your editable transcript binding; Start remains a user action.
await stt.start('whistle')
await stt.stop()
await stt.dispose()
```

Choose a database unique to your app. The existing app defaults to `simple-stt-live-v1`, preserves its older namespace and never seeds example data. Browser storage failure is explicitly `volatile`. Optional trusted host storage/clipboard attachment is available through `stt.storage`/`stt.clipboard`; attachment, capability grants and store selection remain explicit, with no discovery, replication or automatic fallback. See the project README for the unchanged host authorization contract.

The four preserved choices are Whistle (`whistle`), Browser (`web-speech`), Local (`native-runner`) and Remote (`remote-api`). `createBrowserProviders` composes them for `createSimpleStt` via its `providers: context => ...` injection seam; individual factories are also exported. Whistle uses the existing dedicated worker, capture, model manifest and revisioned cache, never a second model store or extra meter stream. `readSignal()` returns that same active capture's measured signal. Imports/initialization do not load models. Deployment must serve the existing worker/worklet modules (ordinary Vite URL handling) and pinned `/models/whistle/<revision>/...` assets relative to the page base, staged with the existing explicit procedure; no model binaries ship inside this package.

Browser uses native SpeechRecognition and may send audio off-device. Local/Remote record a clip and return final text on Stop, not live interim streams. The shared visualizer uses real audio-analysis data from the existing capture stream for Whistle/Local/Remote; Browser uses an explicitly labeled short-lived recognition-event activity estimate without a second mic request. Local/Remote show a Stop icon while recording and a button-contained processing state on Stop, without a separate row shifting the editor. Live Whistle/Browser keep the red microphone while recording. Only whisper.cpp responses collapse model-generated whitespace between segments; generic OpenAI/Remote responses are preserved. Recognition errors remain visible for 12 seconds. Configure their endpoint/model fields through `preferences`; Remote accepts `setRemoteKey` only in memory and requires HTTPS, Local is loopback-only. Local adds `runnerApi`: `openai` (default, sends original browser audio), `whisper-inference` (routes to `/inference`) and `whisper-openai` (routes to `/v1/audio/transcriptions`). Both whisper.cpp modes decode WebM or browser-supported files locally, resample/downmix through Web Audio and POST 16 kHz mono PCM16 WAV multipart with `response_format=json`; Remote and generic OpenAI media paths are unchanged. Explicit server paths still must match the server's `--inference-path` setting. Browser microphone permission is only requested on Start, not on file import. The SDK preserves detailed errors from transcription during Stop, including HTTP 400 and 200-with-error response payloads; capture status is distinct from inference status. Other local/remote text-chat endpoints are not silently treated as speech transcription servers.

### Editable transcript binding (plain DOM or Vue)

```js
import { bindWorkspaceEditor } from 'simplestt/editor'

const editor = bindWorkspaceEditor({
  controller: stt,
  input: document.querySelector('textarea'),
  measure: document.querySelector('[data-text-measure]'),
})
// Actual input/select/composition/scroll events call the controller.
// Controller speech events update textarea, mirror and speech-tail selection.
await stt.start('whistle')
// After an ordinary toolbar action, not while opening a dialog:
stt.paragraph()
editor.focusEditor()
// Unmount: first release listeners/observer/animation, then owned controller.
editor.dispose()
await stt.dispose()
```

Supply a fixed-height scrollable textarea and a hidden natural-height `div` mirror with matching width, font, line-height, `white-space:pre-wrap`, `overflow-wrap:break-word` and padding. Keep the mirror out of normal flow (`position:absolute; visibility:hidden; pointer-events:none`), mark it `aria-hidden`, and leave the textarea as the only vertical scroll owner. The binding synchronizes mirror text with a zero-width trailing marker; ResizeObserver watches **natural mirror height**, not the textarea's fixed border box. Only observed height growth while already following moves the scroll position. The binding does not impose visual styling or create another editor card.

No per-character scroll, speech-event scroll or focus steal. Speech-origin updates move the caret to the tail while preserving a deliberately scrolled-up viewport; manual edits retain their range, IME defers speech, and the first normal letter/digit after speech receives a real word boundary without stored phantom whitespace. `focusEditor` preserves saved range/viewport; callers retain responsibility for not invoking it while an overlay owns focus. `selectAll`, `speechText`, `scrollToTop` and `scrollToBottom` support ordinary toolbar actions.

`bindWorkspaceEditor({input,measure,controller,...})` installs and cleans up its own listeners. `createEditorBinding` supports delayed `.bind({input,measure})`; `.connect(controller)` replaces a subscription. For a controlled component, pass `state` and call `update(state)` with `text`, selection, scroll/follow and revision fields, using `onEdit`, `onSelection`, `onViewport`, `onText` and `onEdges` callbacks instead of `controller`. The existing Vue editor uses this same controlled mode. Tests may inject `scope` (Document-like activeElement), `ResizeObserver`, `schedule`, and animation `request`/`cancel`; importing the entrypoint needs none of these globals.

Vue 3 can project the same controller without Pinia or Vuetify:

```vue
<template>
  <section style="position:relative">
    <button @click="controller.start('whistle')">Start</button>
    <button @click="controller.stop()">Stop</button>
    <span>{{ state.session.status }}</span>
    <textarea ref="input" class="dictation" aria-label="Draft"></textarea>
    <div ref="measure" class="dictation mirror" aria-hidden="true"></div>
  </section>
</template>
<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { useSimpleStt } from 'simplestt/vue'
import { bindWorkspaceEditor } from 'simplestt/editor'

// Created by the parent via await createBrowserStt({databaseName:...}).
const props = defineProps({ stt: { type: Object, required: true } })
const { state, controller } = useSimpleStt(props.stt)
const input = ref()
const measure = ref()
let editor
onMounted(() => {
  editor = bindWorkspaceEditor({ controller,
    input: input.value, measure: measure.value })
})
onBeforeUnmount(() => {
  editor?.dispose()
  // This example assumes the view owns the controller lifetime.
  void controller.dispose()
})
</script>
<style scoped>
.dictation { display:block; width:100%; box-sizing:border-box;
  font:inherit; line-height:1.6; padding:20px;
  white-space:pre-wrap; overflow-wrap:break-word; }
textarea.dictation { height:300px; overflow-y:auto; resize:none; }
.mirror { position:absolute; visibility:hidden; pointer-events:none; }
</style>
```

`useSimpleStt` exposes readonly shallow `state` and last `event`, `controller`, and an idempotent `stop()` for manual subscription cleanup outside a Vue scope. Frontend bindings must not create another speech session or write directly into controller projections.

## Keyboard shortcuts as an SDK capability

The framework-independent shortcut contract is exposed from both the
headless `simple-stt` entry and the optional
`simplestt/editor` entry. `SHORTCUT_ACTIONS` contains the speech
action IDs, their labels, scope, default combinations and repeat
policy. `DEFAULT_SHORTCUTS`, `normalizeShortcuts`,
`changeShortcut`, `shortcutFromEvent`, `resolveShortcut` and
`bindShortcutKeys` share the canonical mapping.

`controller.preferences.get().shortcuts` is the live editable map.
Save changes using `controller.preferences.set({ shortcuts: map })`.
The normalized key/value map persists inside the existing workspace,
survives history export/import and reload, and strips unknown keys and
invalid bindings. `changeShortcut(current, action, combination)`
validates and rejects collisions, returning an updated map rather than
mutating the original. An empty string unassigns a binding; pass
`DEFAULT_SHORTCUTS` to restore defaults. Ctrl/Alt/Meta plus a letter,
digit, forward slash, function or named key are supported. Keys with no command
modifier are reserved for normal typing.

To integrate a view without installing Vue or creating a second speech
session:

```js
import { bindShortcutKeys } from 'simplestt/editor'

const remove = bindShortcutKeys(window, {
  bindings: () => controller.preferences.get().shortcuts,
  context: event => ({
    editorFocused: event.target === textarea,
    selection: textarea.selectionStart !== textarea.selectionEnd,
    overlayOpen: dialogIsOpen,
  }),
  onAction: action => {
    // Dispatch to the EXISTING controller or host buttons.
    if (action === 'undo') controller.undo()
    if (action === 'sendDraft') void controller.transfer({ all: true })
    // Handle other actions in the host with its own platform I/O.
  },
})
// When the view unmounts: remove()
```

The SDK matches keys and owns listener cleanup; a consuming
application decides which UI controls are eligible and implements
the app-specific actions (clipboard, capture toggle, visual focus).
Key handling is passive until an actual matching event occurs. It
does not acquire a microphone or DOM global during import. Editor
shortcuts are scoped to its workspace, while the existing capture
toggle, `toggleShortcuts` (default Alt+/) and `toggleHistory` (default Ctrl+K) are global app actions. Overlays block all actions unless the host explicitly supplies `shortcutsOpen: true` or `historyOpen: true` alongside `overlayOpen: true`; then only the corresponding dialog toggle is allowed to close its own dialog. Keep these flags false when an unrelated overlay is on top. The App opens History on its History tab with search focused; repeated Ctrl+K closes it. IME/AltGraph, native selection Copy/Cut and one-shot key-repeat rules are protected.
Browser or OS reserved combinations may not be interceptable,
even if saved as a custom mapping.

## Validate your integration

Keep Start and Stop explicit, dispose subscriptions and controllers when their owner closes, and preserve unconfirmed text on delivery failure. Test microphone permission, provider interoperability, caret/IME behavior and offline capture in the environment your application supports. Imports and headless correction APIs can be exercised without recording audio.
