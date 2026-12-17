// Runs on the browser's audio thread while recording. It changes the voice before anything is
// saved, so the real voice never leaves the visitor's device.
//
// Pitch: two read heads slide through a short delay line at `ratio` speed, each faded in and out
// so their jumps are never heard (a classic granular pitch shifter).
// Robot: ring modulation, multiplying the voice by a low sine wave.
class Disguise extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const { ratio = 1, ring = 0 } = options.processorOptions ?? {}
    this.ratio = ratio
    this.ring = ring
    this.grain = Math.round(sampleRate * 0.06)
    this.buffer = new Float32Array(this.grain * 4)
    this.write = 0
    this.phase = 0
    this.ringPhase = 0
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0]
    const output = outputs[0]?.[0]
    if (!output) return true
    const size = this.buffer.length
    const grain = this.grain

    for (let i = 0; i < output.length; i++) {
      const x = input ? input[i] : 0
      this.buffer[this.write] = x
      let y = x

      if (this.ratio !== 1) {
        this.phase += (1 - this.ratio) / grain
        this.phase -= Math.floor(this.phase)
        y = 0
        for (let head = 0; head < 2; head++) {
          const p = (this.phase + head * 0.5) % 1
          let read = this.write - (p * grain + 1)
          read = ((read % size) + size) % size
          const i0 = Math.floor(read)
          const frac = read - i0
          const sample = this.buffer[i0] * (1 - frac) + this.buffer[(i0 + 1) % size] * frac
          const fade = Math.sin(Math.PI * p)
          y += sample * fade * fade // the two fades always add up to 1
        }
      }

      if (this.ring) {
        this.ringPhase += this.ring / sampleRate
        if (this.ringPhase > 1) this.ringPhase -= 1
        y *= Math.sin(2 * Math.PI * this.ringPhase) * 1.4
      }

      output[i] = y
      this.write = (this.write + 1) % size
    }

    // Copy to any other output channels.
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(output)
    return true
  }
}

registerProcessor('vv-disguise', Disguise)
