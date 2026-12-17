// Optional space sound: a low drone, plus a swoosh when something falls in. Off by default.
export function createSound() {
  let context = null
  let drone = null

  function on() {
    try {
      context ??= new AudioContext()
      context.resume()
      const gain = context.createGain()
      gain.gain.value = 0
      gain.connect(context.destination)
      const filter = context.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = 260
      filter.connect(gain)
      const oscillators = [55, 55.6, 82.4].map((frequency, i) => {
        const osc = context.createOscillator()
        osc.type = i === 2 ? 'triangle' : 'sine'
        osc.frequency.value = frequency
        osc.connect(filter)
        osc.start()
        return osc
      })
      const lfo = context.createOscillator()
      const depth = context.createGain()
      lfo.frequency.value = 0.07
      depth.gain.value = 120
      lfo.connect(depth)
      depth.connect(filter.frequency)
      lfo.start()
      gain.gain.linearRampToValueAtTime(0.09, context.currentTime + 2)
      drone = { gain, oscillators: [...oscillators, lfo] }
      return true
    } catch {
      return false
    }
  }

  function off() {
    if (!drone) return
    const { gain, oscillators } = drone
    drone = null
    gain.gain.linearRampToValueAtTime(0, context.currentTime + 0.6)
    setTimeout(() => oscillators.forEach((osc) => osc.stop()), 700)
  }

  function play(kind) {
    if (!drone) return
    const t = context.currentTime
    const osc = context.createOscillator()
    const gain = context.createGain()
    osc.connect(gain)
    gain.connect(context.destination)
    gain.gain.setValueAtTime(0.0001, t)
    if (kind === 'swallow') {
      osc.type = 'sawtooth'
      osc.frequency.setValueAtTime(420, t)
      osc.frequency.exponentialRampToValueAtTime(28, t + 2.3)
      gain.gain.exponentialRampToValueAtTime(0.07, t + 0.3)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 2.4)
      osc.start(t)
      osc.stop(t + 2.5)
    } else {
      osc.type = 'sine'
      osc.frequency.setValueAtTime(330, t)
      osc.frequency.exponentialRampToValueAtTime(880, t + 0.5)
      gain.gain.exponentialRampToValueAtTime(0.06, t + 0.05)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.7)
      osc.start(t)
      osc.stop(t + 0.75)
    }
  }

  function close() {
    off()
    setTimeout(() => context?.close(), 800)
  }

  return { on, off, play, close }
}
