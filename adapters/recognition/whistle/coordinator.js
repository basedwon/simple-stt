// adapters/recognition/whistle/coordinator.js

const rate = 16000
const streamSamples = 8 * rate
const phraseSamples = 24 * rate
const desktopPhraseSamples = 12 * rate
const pauseSamples = 2 * rate
// Small bounded PCM headroom allows live audio to survive transient long
// inferences without giving up after just four seconds. 16s = 1 MiB.
const queueSamples = 16 * rate
const refineBacklog = 2 * rate
const threshold = 0.003

function makeError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function rms(pcm) {
  let sum = 0
  for (const value of pcm) sum += value * value
  return Math.sqrt(sum / pcm.length)
}

function join(left, right) {
  if (!left) return right || ''
  if (!right) return left
  return /\s$/.test(left) || /^[\s,.;:!?]/.test(right)
    ? `${left}${right}` : `${left} ${right}`
}

// Whistle's provisional quotation marks often disappear at refinement.
// Strip them in delivered speech without touching user edits or apostrophes.
function stripWhistleQuotes(text) {
  return String(text ?? '')
    .replace(/["\u201c\u201d\u201e\u201f\u00ab\u00bb]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
}

function concatenate(chunks, length) {
  const pcm = new Float32Array(length)
  let offset = 0
  for (const chunk of chunks) {
    pcm.set(chunk, offset)
    offset += chunk.length
  }
  return pcm
}

class WhistleDictationCoordinator {
  constructor({
    capture,
    createRuntime,
    language = () => '',
    keywords = () => [],
    onStart = () => {},
    onEvent = () => {},
    onError = () => {},
    onDiagnostic = null,
    phraseMode = false,
    idPrefix = 'whistle',
  } = {}) {
    this.capture = capture
    this.createRuntime = createRuntime
    this.language = language
    this.keywords = keywords
    this.sessionKeywords = []
    this.onStart = onStart
    this.onEvent = onEvent
    this.onError = onError
    this.onDiagnostic = onDiagnostic
    this.phraseMode = phraseMode === true
    this.phraseSpeech = false
    this.idPrefix = idPrefix
    this.epoch = 0
    this.runtime = null
    this.queue = []
    this.classifications = new WeakMap()
    this.chunks = []
    this.samples = 0
    this.windowSamples = 0
    this.quietSamples = 0
    this.inputQuiet = 0
    this.inputSpeech = false
    this.accepting = false
    this.queued = 0
    this.phrase = 0
    this.streamOpen = false
    this.committed = ''
    this.pumping = null
    this.stopping = null
    this.started = false
  }
  phraseId() {
    return `${this.idPrefix}-phrase-${this.phrase + 1}`
  }
  async openStream(epoch) {
    if (epoch !== this.epoch || this.streamOpen) return epoch === this.epoch
    this.sessionKeywords = this.keywords()
    await this.runtime.start(this.language(), this.phraseId(),
      this.sessionKeywords)
    if (epoch !== this.epoch) return false
    this.streamOpen = true
    return true
  }
  emit(type, text) {
    // Whistle-only output normalization. Native text is kept separately
    // for prefix coordination; no manual draft edits are changed.
    const output = stripWhistleQuotes(text)
    if (type === 'interim' || output) {
      this.onEvent({ type, id: this.phraseId(), text: output })
    }
  }
  transcript(current = '') {
    return join(this.committed, current)
  }
  report(phase, started, result = {}) {
    if (!this.onDiagnostic) return
    try {
      this.onDiagnostic({
        phase,
        requestMs: performance.now() - started,
        backlogMs: this.queued / rate * 1000,
        inferenceMs: result?.inferenceMs,
        wasmMemoryBytes: result?.wasmMemoryBytes,
        audioMs: result?.audioMs,
        textChars: result?.textChars,
        signalRmsPpm: result?.signalRmsPpm,
      })
    } catch {}
  }
  async start() {
    if (this.started) return
    const epoch = ++this.epoch
    this.started = true
    this.sessionKeywords = this.keywords()
    this.runtime = this.createRuntime()
    try {
      await this.runtime.load()
      if (epoch !== this.epoch) return
      if (!this.phraseMode && !await this.openStream(epoch)) return
      if (epoch !== this.epoch) return
      this.accepting = true
      await this.capture.start()
      if (epoch !== this.epoch) return
      this.onStart()
    } catch (cause) {
      if (epoch === this.epoch) await this.fail(cause, epoch)
    }
  }
  enqueue(pcm, speech) {
    const epoch = this.epoch
    if (!this.runtime || !this.accepting) return
    if (!(pcm instanceof Float32Array) || !pcm.length || pcm.length > rate ||
        pcm.some(sample => !Number.isFinite(sample) || Math.abs(sample) > 1)) {
      void this.fail(makeError('INVALID_AUDIO', 'Invalid microphone PCM'),
        epoch)
      return
    }
    if (!this.phraseMode) {
      const speaking = speech ?? (rms(pcm) >= threshold)
      if (speaking) {
        this.inputSpeech = true
        this.inputQuiet = 0
      } else {
        // Gate streaming input before inference, including refinement.
        if (!this.inputSpeech || this.inputQuiet >= pauseSamples) return
        pcm = pcm.subarray(0, pauseSamples - this.inputQuiet)
        this.inputQuiet += pcm.length
      }
    }
    // Phrase decoding retains quiet input for the model rather than
    // discarding it by a coarse one-second amplitude threshold.
    if (this.queued + pcm.length > queueSamples) {
      void this.fail(makeError('BACKPRESSURE',
        'Whistle PCM backlog exceeded 16 seconds; restarting recognition. ' +
        'Speech during recovery may be missing; existing text is retained.'),
      epoch)
      return
    }
    const copy = new Float32Array(pcm)
    if (typeof speech === 'boolean') this.classifications.set(copy, speech)
    this.queue.push(copy)
    this.queued += pcm.length
    this.schedulePump(epoch)
  }
  schedulePump(epoch) {
    if (epoch !== this.epoch || this.pumping || !this.queue.length) return
    const task = Promise.resolve().then(() => this.pump(epoch))
    this.pumping = task
    void task.catch(cause => this.fail(cause, epoch).catch(() => {}))
      .finally(() => {
        if (this.pumping !== task) return
        this.pumping = null
        // A chunk can arrive after pump() finds an empty queue but before
        // this cleanup callback. It then sees an active pump and is stranded.
        // Always rearm any queue left at that boundary.
        if (epoch === this.epoch && this.queue.length) this.schedulePump(epoch)
      })
  }
  async drain(epoch) {
    while (epoch === this.epoch && (this.pumping || this.queue.length)) {
      this.schedulePump(epoch)
      if (this.pumping) await this.pumping
    }
  }
  async collectPhrase(pcm, epoch) {
    // Bound the decode context without dropping audio across boundaries.
    // No native streaming inference is started in this mode.
    const level = rms(pcm)
    if (!this.samples && level === 0) {
      pcm.fill(0)
      return
    }
    if (this.samples + pcm.length > desktopPhraseSamples) {
      await this.finishPhrase(epoch)
      if (epoch !== this.epoch) {
        pcm.fill(0)
        return
      }
      if (level === 0) {
        pcm.fill(0)
        return
      }
    }
    this.chunks.push(pcm)
    this.samples += pcm.length
    const speaking = level >= threshold
    this.phraseSpeech ||= speaking
    this.quietSamples = speaking ? 0 : this.quietSamples + pcm.length
    // A pause is a segmentation hint, not a gate. Quiet-only phrases
    // still reach the decoder, and even noisy pauses cannot grow forever.
    if (this.samples >= desktopPhraseSamples ||
        (this.phraseSpeech && this.quietSamples >= pauseSamples)) {
      await this.finishPhrase(epoch)
    }
  }
  async pump(epoch) {
    while (this.queue.length && epoch === this.epoch) {
      const pcm = this.queue.shift()
      this.queued -= pcm.length
      if (this.phraseMode) {
        await this.collectPhrase(pcm, epoch)
        continue
      }
      const speech = this.classifications.get(pcm)
      const speaking = speech ?? (rms(pcm) >= threshold)
      if (!speaking && !this.samples) {
        pcm.fill(0)
        continue
      }
      if (this.samples + pcm.length > phraseSamples) {
        // Continuous speech must not block the live stream for a long
        // full-phrase refinement while capture fills its four-second queue.
        await this.finishPhrase(epoch, { refine: false })
        if (epoch !== this.epoch) {
          pcm.fill(0)
          return
        }
        // A silence chunk that crossed the 24s boundary belongs to the
        // prior utterance, never the first chunk of a new empty phrase.
        if (!speaking) {
          pcm.fill(0)
          continue
        }
      }
      if (this.windowSamples + pcm.length > streamSamples) {
        await this.closeStream(epoch)
        if (epoch !== this.epoch) {
          pcm.fill(0)
          return
        }
      }
      if (!this.streamOpen && speaking && !await this.openStream(epoch)) {
        pcm.fill(0)
        return
      }
      this.chunks.push(pcm)
      this.samples += pcm.length
      this.quietSamples = speaking ? 0 : this.quietSamples + pcm.length
      if (this.streamOpen) {
        const started = this.onDiagnostic ? performance.now() : 0
        const pass = await this.runtime.push(pcm)
        if (epoch !== this.epoch) return
        this.report('push', started, pass)
        this.windowSamples += pcm.length
        // Native text is a newly committed delta; only pending is replaced.
        this.committed = join(this.committed, pass.text)
        this.emit('interim', this.transcript(pass.pending))
      }
      if (this.samples >= phraseSamples) {
        // Whistle refinement is costly on a full 24-second phrase. Keep
        // native streaming responsive; refine on an actual pause or Stop.
        await this.finishPhrase(epoch, { refine: false })
      } else if (this.quietSamples >= pauseSamples) {
        // If live audio has already queued while the worker was busy,
        // another full-phrase inference would compound that delay. Preserve
        // current native words and let the processor catch up instead.
        await this.finishPhrase(epoch, { refine: this.queued < refineBacklog })
      } else if (this.windowSamples >= streamSamples) {
        await this.closeStream(epoch)
      }
    }
  }
  async closeStream(epoch) {
    if (epoch !== this.epoch || !this.streamOpen) return null
    const started = this.onDiagnostic ? performance.now() : 0
    const final = await this.runtime.stop()
    if (epoch !== this.epoch) return null
    this.report('stream-stop', started, final)
    this.streamOpen = false
    this.windowSamples = 0
    if (final?.text) this.committed = join(this.committed, final.text)
    // Always replace the pending suffix, including an empty final. Native
    // silence-only output must not remain displayed as an interim phrase.
    this.emit('interim', this.committed)
    return final
  }
  async finishPhrase(epoch, { refine = true } = {}) {
    await this.closeStream(epoch)
    if (epoch !== this.epoch) return
    const id = this.phraseId()
    // Local's donor keeps native words provisional until refinement. On
    // uninterrupted 24s speech, seal native words without stalling the
    // capture queue on a full-context transcribe.
    // A freshly initialized native stream can return unsolicited words
    // despite receiving no PCM. Never finalize an empty capture.
    let finalText = this.samples ? this.committed : ''
    let authoritative = false
    if (refine && this.samples) {
      const pcm = concatenate(this.chunks, this.samples)
      try {
        const started = this.onDiagnostic ? performance.now() : 0
        const refined = await this.runtime.refine(pcm, this.language(), id,
          this.keywords())
        if (epoch === this.epoch) this.report('refine', started, {
          ...refined, audioMs: pcm.length / rate * 1000,
          textChars: refined?.text?.length,
          signalRmsPpm: rms(pcm) * 1000000,
        })
        if (epoch === this.epoch && typeof refined?.text === 'string') {
          // An empty full-phrase result means the native provisional words
          // were not recognized speech. Local discards them; don't commit
          // stale 'Thank you' or other silence hallucinations.
          finalText = refined.text
          authoritative = true
        }
      } finally {
        pcm.fill(0)
      }
    }
    if (epoch !== this.epoch) return
    if (stripWhistleQuotes(finalText)) this.emit('final', finalText)
    else if (authoritative) {
      // An empty refinement retires this exact provisional phrase. Finals
      // settle during the bounded Stop drain; late interims cannot.
      this.onEvent({ type: 'final', id, text: '' })
    } else this.emit('interim', '')
    for (const chunk of this.chunks) chunk.fill(0)
    this.chunks = []
    this.samples = 0
    this.windowSamples = 0
    this.quietSamples = 0
    this.phraseSpeech = false
    this.committed = ''
    this.phrase++
    // Keep the native stream closed after a pause. The next voiced
    // chunk opens it; no leading-silence inference or empty rollover.
  }
  async stop() {
    if (this.stopping) return this.stopping
    if (!this.started) return
    const epoch = this.epoch
    this.stopping = (async () => {
      try {
        await this.capture.stop()
        this.accepting = false
        await this.drain(epoch)
        if (epoch === this.epoch) await this.finishPhrase(epoch)
      } catch (cause) {
        await this.fail(cause, epoch)
      } finally {
        if (epoch === this.epoch) {
          await this.runtime?.dispose()
          this.runtime = null
          this.started = false
        }
      }
    })()
    try {
      await this.stopping
    } finally {
      this.stopping = null
    }
  }
  async fail(cause, epoch = this.epoch) {
    if (epoch !== this.epoch) return
    if (this.onDiagnostic && ['BACKPRESSURE', 'AUDIO_OVERRUN']
      .includes(cause?.code)) {
      this.report('overload', performance.now())
    }
    await this.cancel()
    this.onError(cause)
  }
  async cancel() {
    ++this.epoch
    const capture = this.capture
    const runtime = this.runtime
    this.runtime = null
    this.started = false
    this.streamOpen = false
    for (const pcm of [...this.queue, ...this.chunks]) pcm.fill(0)
    this.queue = []
    this.chunks = []
    this.samples = 0
    this.windowSamples = 0
    this.quietSamples = 0
    this.inputQuiet = 0
    this.inputSpeech = false
    this.phraseSpeech = false
    this.accepting = false
    this.queued = 0
    this.committed = ''
    this.pumping = null
    await Promise.allSettled([
      capture?.cancel?.() ?? capture?.stop?.(),
      runtime?.dispose(),
    ])
  }
  dispose() {
    return this.cancel()
  }
}

export {
  WhistleDictationCoordinator,
  WhistleDictationCoordinator as WhistleCoordinator,
  join,
  stripWhistleQuotes,
}
