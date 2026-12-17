// Records from the microphone through the voice disguise, compressed by the browser.
import workletUrl from './disguise-worklet.js?url'

export const VOICES = [
  { id: 'robot', label: 'Robot' },
  { id: 'deep', label: 'Deep' },
  { id: 'squeaky', label: 'Squeaky' },
  { id: 'own', label: 'My own voice' },
]

const SETTINGS = {
  own: { ratio: 1, ring: 0 },
  deep: { ratio: 0.72, ring: 0 },
  robot: { ratio: 0.92, ring: 55 },
  squeaky: { ratio: 1.5, ring: 0 },
}

export function canRecord() {
  return Boolean(
    typeof window !== 'undefined' &&
      navigator.mediaDevices?.getUserMedia &&
      window.MediaRecorder &&
      window.AudioContext &&
      window.AudioWorkletNode,
  )
}

// Formats every browser can play back: MP4/AAC first (Safari, new Chrome), then WebM/Opus.
function pickType() {
  const types = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm']
  return types.find((type) => MediaRecorder.isTypeSupported?.(type)) ?? ''
}

// Starts recording. Calls onLevel(0..1) and onTick(seconds) every frame, and onLimit() when
// maxSeconds is reached. Returns { stop() -> Promise<{ blob, seconds }>, cancel() }.
export async function startRecording({ voice, maxSeconds, onLevel, onTick, onLimit }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  })
  const context = new AudioContext()
  try {
    await context.audioWorklet.addModule(workletUrl)
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop())
    context.close()
    throw error
  }

  const source = context.createMediaStreamSource(stream)
  const disguise = new AudioWorkletNode(context, 'vv-disguise', { processorOptions: SETTINGS[voice] ?? SETTINGS.robot })
  const analyser = context.createAnalyser()
  analyser.fftSize = 512
  const destination = context.createMediaStreamDestination()
  source.connect(disguise)
  disguise.connect(analyser)
  disguise.connect(destination)

  const type = pickType()
  const recorder = new MediaRecorder(destination.stream, { ...(type && { mimeType: type }), audioBitsPerSecond: 32000 })
  const chunks = []
  recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data)
  recorder.start(250)

  const started = performance.now()
  const samples = new Uint8Array(analyser.fftSize)
  let frame = 0
  let finished = false
  const loop = () => {
    analyser.getByteTimeDomainData(samples)
    let peak = 0
    for (const value of samples) peak = Math.max(peak, Math.abs(value - 128))
    onLevel?.(Math.min(1, peak / 64))
    const seconds = (performance.now() - started) / 1000
    onTick?.(seconds)
    if (seconds >= maxSeconds) onLimit?.()
    else frame = requestAnimationFrame(loop)
  }
  frame = requestAnimationFrame(loop)

  const cleanUp = () => {
    cancelAnimationFrame(frame)
    stream.getTracks().forEach((track) => track.stop())
    context.close()
  }

  return {
    stop: () =>
      new Promise((resolve) => {
        if (finished) return
        finished = true
        const seconds = Math.min(maxSeconds, Math.max(1, Math.round((performance.now() - started) / 1000)))
        recorder.onstop = () => {
          cleanUp()
          resolve({ blob: new Blob(chunks, { type: recorder.mimeType || type || 'audio/webm' }), seconds })
        }
        recorder.stop()
      }),
    cancel: () => {
      if (finished) return
      finished = true
      recorder.onstop = cleanUp
      recorder.stop()
    },
  }
}
