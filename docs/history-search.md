<!-- docs/history-search.md -->

# History and local search

**History** retains complete text from Send attempts so you can find, copy or restore it later. Search runs locally. **Operations** is a separate recent workspace log.

## Use History

Open the History dialog. Its two tabs are:

- **History:** saved sends, with a debounced search field and search settings.
- **Operations:** the recent 500-entry workspace log, without search or embeddings.

Clear the query to return to recent sent History. Open an item for its complete original text, copy it or restore it to the workspace. History originals are read-only in the viewer; its title shows the saved timestamp, and Copy and To draft use the complete text. Results are paged in groups of 80, including beyond the first 500 entries.

A newer query, closing the dialog or changing storage cancels stale results. Search failures show their reason in the app's notification.

## What is retained

A Send attempt retains the full text, delivery outcome and available provider, source, session and workspace metadata. New History writes exclude unsent editor text, interim speech, ordinary recognition/refinement operations, microphone buffers and audio files.

There is no application-imposed count, age, record-size or aggregate-size limit on the dedicated History store. The workspace's recent sent/Operations logs and search page sizes do not limit that retained History. Browser quota, memory and platform limits still apply. Storage errors are reported; older History is not automatically pruned or truncated to make space.

Earlier record formats may contain dictation or operation-kind originals. They remain readable and portable, but new sent History searches and indexes include only sent originals.

### Edits, deletion and migration

Editing an original increments its revision and invalidates stale index chunks. Deleting it removes its source text and vectors. A result is checked against the current source and revision before it is returned, including when another action edits or deletes it.

Migration retains complete sent text still present in older workspace logs. It cannot reconstruct previously pruned originals or operation previews. Deleted-record markers prevent a later migration from resurrecting deleted text. Numeric legacy dates normalize to ISO; a missing or invalid timestamp uses the saved workspace timestamp with explicit provenance.

Imports select a new data generation and invalidate obsolete indexing work. Existing IDs, dates and retained text are preserved according to the record format rather than silently reset.

## Search modes

**Hybrid** is the default. It combines local semantic vectors with keyword, phrase, prefix and fuzzy spelling matches. The settings button controls search mode, fuzzy matching, semantic weight and minimum score. Those settings persist in the selected database.

Lexical matching uses NFKC/lowercase normalization while excerpts and highlights retain original Unicode offsets. Fuzzy search uses Levenshtein distance. Semantic ranking uses the bundled local Emlet model.

Meaning weight (default 0.7) balances words and meaning when ranking hybrid
results. Minimum cosine (default 0.900) admits semantic matches; it does not
exclude independently matching words in hybrid mode. The slider spans the
model's crowded upper range with 0.001 resolution; the number field accepts
the full 0–1 range. Existing saved choices are retained. Hybrid ranking
scales admitted cosine scores above the floor into the meaning contribution;
raw cosine remains unchanged. A lower floor can be useful for short
paraphrases. Semantic scores are not probabilities or guarantees of relevance.

Lexical search remains available while semantic indexing is pending, if model execution fails or if Workers are unavailable. The results footer identifies whether the current query used Emlet vectors or lexical fallback. This search fallback does not change the selected speech-recognition provider.

## Local indexing

The current worker uses the pinned `emlet@0.1.4` dependency. Its model is included in that package: no separate model fetch is required.

Every durably saved successful Send queues its own embeddings. Opening the app or History does not backfill older originals. A deliberate semantic or hybrid query queues missing or incompatible projections for previously delivered sends; results refresh when indexing finishes. Lexical queries do not trigger this repair. Source-revision and model-identity checks protect existing projections.

Long originals are divided into chunks of up to 2,048 UTF-16 units without splitting surrogate pairs or dropping text. Chunk hits collapse into one result for the current original, with a source-relative passage. Opening a result shows the complete original, highlights the matching terms or semantic passage and scrolls to it.

Embedding inference is local. With Local service workspace storage selected, originals and derived vectors are stored through that service; no third-party embedding service is used.

### Derived storage

Indexes are rebuildable projections of retained History. Missing or incompatible projections remain lexical until the saved-Send queue or an explicit semantic/hybrid query repairs them. Model changes can regenerate vectors without deleting original sends, dates, IDs or deleted-record markers.

The encoder produces finite, normalized 256-dimensional vectors. Projection identity includes the model, encoder, algorithm, dimension, normalization and source revision/offsets. Vectors are stored as little-endian float32 MessagePack binary, 1,024 bytes per vector. Compatible older numeric-array projections migrate on read; invalid vectors rebuild.

The current model identity is `emlet/npm-0.1.4/256/l2-v1`. Earlier separately provisioned compressed-model assets use a different vector space and are not prerequisites for this encoder.

## Export, storage changes and reset

Version-2 Export/Import includes History originals and deleted-record markers. It excludes model caches and derived vectors, which can be rebuilt. Version-1 migration remains supported.

Export and import currently materialize one JSON packet in memory. Very large workspaces can reach device memory or browser limits; streaming/multipart archive export is not implemented.

Dedicated History support depends on the selected storage adapter. Older hosts without the dedicated History capability expose their existing sent log with an unavailable indication for dedicated History. That log does not provide the dedicated store's unlimited-retention contract.

### Reset database

**Settings → General → Reset database** requires destructive confirmation. The SDK equivalent is `stt.resetDatabase({ confirmed: true })`.

Reset clears the selected Simple STT database: all its workspaces, History originals/deleted-record markers, import generations, projections, settings and correction state. It drains queued work, retires active capture/indexing and creates an empty default workspace so late callbacks cannot restore cleared text.

Separate databases, model files and model-asset caches are not deleted. Reset never runs automatically on startup or after a load failure. A storage adapter without supported reset rejects the action.
