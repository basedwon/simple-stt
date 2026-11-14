// adapters/recognition/silero/engine.js

const frameSize = 512
const contextSize = 64

class SileroVad {
  constructor(ort, session) {
    this.ort = ort
    this.session = session
    this.state = new Float32Array(256)
    this.context = new Float32Array(contextSize)
    this.remainder = new Float32Array(0)
  }
  async score(pcm) {
    const samples = new Float32Array(this.remainder.length + pcm.length)
    samples.set(this.remainder)
    samples.set(pcm, this.remainder.length)
    this.remainder.fill(0)
    let score = 0
    let offset = 0
    try {
      for (; offset + frameSize <= samples.length; offset += frameSize) {
        const input = new Float32Array(contextSize + frameSize)
        input.set(this.context)
        input.set(samples.subarray(offset, offset + frameSize), contextSize)
        const tensor = (kind, data, dims) =>
          new this.ort.Tensor(kind, data, dims)
        const result = await this.session.run({
          input: tensor('float32', input, [1, input.length]),
          state: tensor('float32', this.state, [2, 1, 128]),
          sr: tensor('int64', BigInt64Array.of(16000n), []),
        })
        this.state.set(result.stateN.data)
        this.context.set(input.subarray(frameSize))
        score = Math.max(score, result.output.data[0])
        input.fill(0)
        result.stateN.dispose?.()
        result.output.dispose?.()
      }
      this.remainder = samples.slice(offset)
      return score
    } finally { samples.fill(0) }
  }
  async dispose() {
    this.state.fill(0)
    this.context.fill(0)
    this.remainder.fill(0)
    await this.session.release()
  }
}

export { SileroVad }
