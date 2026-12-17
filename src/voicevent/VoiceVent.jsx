import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { apiEnabled } from '../api.js'
import * as api from './ventApi.js'
import { VOICES, canRecord, startRecording } from './recorder.js'
import { createScene } from './scene.js'
import { createSound } from './sound.js'
import './voicevent.css'

const MAX_SCREAM = 60
const MAX_REPLY = 30
const DAY = 24 * 60 * 60 * 1000
const HELPLINE = 'Feeling unsafe? Tele-MANAS 14416, free, 24/7.'

const REACTIONS = [
  { id: 'hug', label: 'Hug', count: 'hugs', path: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8z' },
  { id: 'same', label: 'Same', count: 'sames', path: 'M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3' },
  { id: 'strong', label: 'Stay strong', count: 'strongs', path: 'M13 2L3 14h9l-1 8 10-12h-9z' },
]
const REASONS = [
  ['real-person', 'Names a real person'],
  ['threat-or-hate', 'Threats or hate'],
  ['sexual', 'Sexual content'],
  ['child', 'Sounds like a child'],
  ['spam', 'Spam or ads'],
]
const VOICE_NAMES = { own: 'Own voice', deep: 'Deep voice', robot: 'Robot voice', squeaky: 'Squeaky voice' }

// The server sends UTC times; SQLite drops the "Z", so add it back before reading them.
const toTime = (value) => Date.parse(/(Z|[+-]\d\d:\d\d)$/i.test(value) ? value : `${value}Z`)
const fmt = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
function ago(value) {
  const minutes = Math.round((Date.now() - toTime(value)) / 60000)
  if (minutes < 1) return 'just now'
  return minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`
}
function timeLeft(value) {
  const minutes = Math.max(0, Math.round((toTime(value) - Date.now()) / 60000))
  return minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`
}
function micError(error) {
  if (error?.name === 'NotAllowedError') return 'The microphone is blocked. Allow it from the address bar, then try again.'
  if (error?.name === 'NotFoundError') return 'No microphone found on this device.'
  return 'Could not start recording. Please try again.'
}
const readAdult = () => {
  try {
    return localStorage.getItem('vv-adult') === '1'
  } catch {
    return false
  }
}
const prefersStill = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

// ---------- Icons ----------
const Icon = ({ path, fill, size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill={fill ? 'currentColor' : 'none'}
    stroke={fill ? 'none' : 'currentColor'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={path} />
  </svg>
)
const MIC = 'M12 2a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V5a3 3 0 0 1 3-3zM5 10a7 7 0 0 0 14 0M12 17v4M8 21h8'
const STOP = 'M7 6h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z'
const PLAY = 'M7 4l13 8-13 8z'
const PAUSE = 'M6 4h4v16H6zM14 4h4v16h-4z'

// The decorative waveform: 40 bars, lit up to how far playback has got.
function Wave({ progress }) {
  const on = Math.round(progress * 40)
  return (
    <div className="vv-wave" aria-hidden="true">
      {Array.from({ length: 40 }, (_, i) => (
        <i key={i} className={i < on ? 'on' : ''} style={{ height: `${6 + Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6)) * 28}px` }} />
      ))}
    </div>
  )
}

// ---------- One shared audio player ----------
// Audio is fetched with the key header and played from a local copy, one sound at a time.
function usePlayer(onError) {
  const audioRef = useRef(null)
  const urls = useRef(new Map())
  const current = useRef(null)
  const [state, setState] = useState({ key: null, playing: false, progress: 0, loading: false })

  useEffect(() => {
    const saved = urls.current
    return () => {
      audioRef.current?.pause()
      saved.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [])

  function audio() {
    if (audioRef.current) return audioRef.current
    const element = new Audio()
    element.preload = 'auto'
    element.ontimeupdate = () => {
      const seconds = current.current?.seconds || element.duration || 1
      setState((s) => ({ ...s, progress: Math.min(1, element.currentTime / seconds) }))
    }
    element.onplay = () => setState((s) => ({ ...s, playing: true }))
    element.onpause = () => setState((s) => ({ ...s, playing: false }))
    element.onended = () => setState((s) => ({ ...s, playing: false, progress: 1 }))
    audioRef.current = element
    return element
  }

  async function toggle(key, load, seconds) {
    const element = audio()
    if (current.current?.key === key && element.src) {
      if (element.paused) await element.play().catch(() => {})
      else element.pause()
      return
    }
    element.pause()
    current.current = { key, seconds }
    setState({ key, playing: false, progress: 0, loading: true })
    try {
      let url = urls.current.get(key)
      if (!url) {
        url = await load()
        urls.current.set(key, url)
      }
      if (current.current?.key !== key) return // something else was picked meanwhile
      element.src = url
      setState((s) => ({ ...s, loading: false }))
      await element.play()
    } catch (error) {
      if (current.current?.key === key) {
        current.current = null
        setState({ key: null, playing: false, progress: 0, loading: false })
      }
      onError(error, key)
    }
  }

  const stop = useCallback(() => {
    audioRef.current?.pause()
    current.current = null
    setState({ key: null, playing: false, progress: 0, loading: false })
  }, [])

  function forget(key) {
    const url = urls.current.get(key)
    if (url) URL.revokeObjectURL(url)
    urls.current.delete(key)
    if (current.current?.key === key) stop()
  }

  const of = (key) => (state.key === key ? state : { playing: false, progress: 0, loading: false })
  return { toggle, stop, forget, of }
}

function PlayButton({ player, playKey, label, onPlay }) {
  const { playing, loading } = player.of(playKey)
  return (
    <button type="button" className="vv-mini" onClick={onPlay} aria-label={playing ? `Pause ${label}` : `Play ${label}`} aria-busy={loading}>
      <Icon path={playing ? PAUSE : PLAY} fill />
    </button>
  )
}

// ---------- The page ----------
export default function VoiceVent() {
  const recordable = canRecord()
  const [adult, setAdult] = useState(readAdult)
  const [agreed, setAgreed] = useState(false)
  const [mode, setMode] = useState('scream')
  const [voice, setVoice] = useState('robot')
  const [phase, setPhase] = useState('idle') // idle | starting | recording | done | sending
  const [secs, setSecs] = useState(0)
  const [take, setTake] = useState(null) // { blob, seconds, n }
  const [orbit, setOrbit] = useState([])
  const [orbitState, setOrbitState] = useState(apiEnabled ? 'loading' : 'off') // loading | ready | error | off
  const [mine, setMine] = useState([])
  const [caughtId, setCaughtId] = useState(null)
  const [reply, setReply] = useState({ phase: 'none', secs: 0, take: null })
  const [reportTarget, setReportTarget] = useState(null) // { type: 'clip' | 'reply', id }
  const [reason, setReason] = useState(null)
  const [reporting, setReporting] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [toast, setToast] = useState(null)
  const [sound, setSound] = useState(false)
  const [webgl, setWebgl] = useState(true)

  const rootRef = useRef(null)
  const canvasRef = useRef(null)
  const layerRef = useRef(null)
  const dockRef = useRef(null)
  const recButtonRef = useRef(null)
  const sceneRef = useRef(null)
  const soundRef = useRef(null)
  const recorderRef = useRef(null)
  const replyRecorderRef = useRef(null)
  const pendingLaunch = useRef(null)
  const orbClick = useRef(() => {})
  const takeCount = useRef(0)

  const caught = orbit.find((clip) => clip.id === caughtId) ?? null
  const modalOpen = !adult || reportTarget !== null

  const showToast = useCallback((text) => setToast({ text, n: Date.now() }), [])
  useEffect(() => {
    if (!toast) return undefined
    const timer = setTimeout(() => setToast(null), 3600)
    return () => clearTimeout(timer)
  }, [toast])

  const player = usePlayer((error, key) => {
    if (error instanceof api.NotFoundError && key.startsWith('clip:')) {
      const id = key.slice(5)
      sceneRef.current?.swallowOrb(id)
      setCaughtId((c) => (c === id ? null : c))
      setOrbit((list) => list.filter((clip) => clip.id !== id))
    }
    showToast(error?.message && !(error instanceof DOMException) ? error.message : 'Could not play that voice.')
  })

  // ---------- The black hole ----------
  useEffect(() => {
    const scene = createScene({ canvas: canvasRef.current, layer: layerRef.current, onOrbClick: (id) => orbClick.current(id) })
    const sfx = createSound()
    sceneRef.current = scene
    soundRef.current = sfx
    setWebgl(scene.webgl)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      scene.destroy()
      sfx.close()
      recorderRef.current?.cancel()
      replyRecorderRef.current?.cancel()
      document.body.style.overflow = overflow
    }
  }, [])

  useEffect(() => {
    sceneRef.current?.setCatchable(mode === 'catch')
  }, [mode])

  // Keep the orbiting lights in step with the lists, and launch a freshly sent scream.
  useLayoutEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    scene.setVoices([
      ...mine.filter((c) => !c.hidden).map((c) => ({ id: c.id, mine: true, label: `Your scream, ${fmt(c.seconds)}. Open My orbs.` })),
      ...orbit.map((c) => ({ id: c.id, mine: false, label: `A stranger's voice, ${fmt(c.seconds)}, ${VOICE_NAMES[c.voice] ?? 'voice'}. Catch it.` })),
    ])
    if (pendingLaunch.current) {
      scene.launchToOrbit(pendingLaunch.current.id, pendingLaunch.current.rect)
      pendingLaunch.current = null
    }
  }, [orbit, mine])

  // ---------- Loading ----------
  const loadOrbit = useCallback(async () => {
    if (!apiEnabled) return
    try {
      const list = await api.getOrbit()
      setOrbit(list)
      setOrbitState('ready')
    } catch {
      setOrbitState('error')
    }
  }, [])
  const loadMine = useCallback(async () => {
    if (!apiEnabled) return
    try {
      setMine(await api.getMine())
    } catch {
      // keep what we have
    }
  }, [])
  useEffect(() => {
    if (!apiEnabled) return
    api.getOrbit().then(
      (list) => {
        setOrbit(list)
        setOrbitState('ready')
      },
      () => setOrbitState('error'),
    )
    api.getMine().then(setMine, () => {})
  }, [])

  // ---------- Catching ----------
  const caughtSpot = useCallback(() => {
    const rect = dockRef.current?.getBoundingClientRect()
    return { x: window.innerWidth / 2, y: Math.max(140, (rect?.top ?? window.innerHeight) - 70), s: 96 }
  }, [])

  useEffect(() => {
    if (!caughtId) return undefined
    const hold = () => sceneRef.current?.holdOrb(caughtId, caughtSpot)
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(hold) : null
    if (dockRef.current) observer?.observe(dockRef.current)
    window.addEventListener('resize', hold)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', hold)
    }
  }, [caughtId, caughtSpot])

  function stopReplyRecording() {
    replyRecorderRef.current?.cancel()
    replyRecorderRef.current = null
    sceneRef.current?.setLevel(0)
  }

  function letDrift() {
    if (!caughtId) return
    sceneRef.current?.releaseOrb(caughtId)
    player.stop()
    stopReplyRecording()
    setCaughtId(null)
  }

  function catchVoice(id) {
    if (caughtId === id) return
    if (caughtId) letDrift()
    setMode('catch')
    setCaughtId(id)
    setReply({ phase: 'none', secs: 0, take: null })
    soundRef.current?.play('catch')
    sceneRef.current?.catchOrb(id, caughtSpot)
  }

  orbClick.current = (id) => {
    if (mine.some((clip) => clip.id === id)) {
      setDrawer(true)
      loadMine()
    } else if (mode === 'catch' || phase === 'idle') {
      catchVoice(id)
    }
  }

  function switchMode(next) {
    if (next === mode) return
    if (next !== 'catch') letDrift()
    else if (orbitState !== 'loading') loadOrbit()
    setMode(next)
  }

  async function sendReaction(kind, button) {
    const next = caught.myReaction === kind ? null : kind
    try {
      const counts = await api.react(caught.id, next)
      setOrbit((list) => list.map((clip) => (clip.id === caught.id ? { ...clip, ...counts } : clip)))
      if (next && !prefersStill()) floatIcons(kind, button)
    } catch (error) {
      showToast(error.message)
    }
  }

  function floatIcons(kind, button) {
    const root = rootRef.current
    const rect = button.getBoundingClientRect()
    const path = REACTIONS.find((r) => r.id === kind).path
    for (let k = 0; k < 5; k++) {
      const el = document.createElement('span')
      el.className = 'vv-float'
      el.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${path}"/></svg>`
      el.style.left = `${rect.left + rect.width / 2 - 11 + (k - 2) * 14}px`
      el.style.top = `${rect.top - 10}px`
      root.appendChild(el)
      const animation = el.animate?.(
        [{ transform: 'translateY(0) scale(.6)', opacity: 1 }, { transform: `translate(${(k - 2) * 18}px,-${160 + k * 30}px) scale(1.3)`, opacity: 0 }],
        { duration: 1300 + k * 120, easing: 'cubic-bezier(.2,.7,.3,1)' },
      )
      if (animation) animation.onfinish = () => el.remove()
      else el.remove()
    }
  }

  // ---------- Recording a reply ----------
  async function startReply() {
    setReply({ phase: 'starting', secs: 0, take: null })
    try {
      replyRecorderRef.current = await startRecording({
        voice,
        maxSeconds: MAX_REPLY,
        onLevel: (level) => sceneRef.current?.setLevel(level),
        onTick: (s) => setReply((r) => (r.phase === 'recording' ? { ...r, secs: Math.floor(s) } : r)),
        onLimit: () => finishReply(),
      })
      setReply({ phase: 'recording', secs: 0, take: null })
    } catch (error) {
      setReply({ phase: 'none', secs: 0, take: null })
      showToast(micError(error))
    }
  }
  async function finishReply() {
    const recorder = replyRecorderRef.current
    if (!recorder) return
    replyRecorderRef.current = null
    const result = await recorder.stop()
    sceneRef.current?.setLevel(0)
    setReply({ phase: 'done', secs: result.seconds, take: result })
  }
  async function sendTheReply(button) {
    const rect = button.getBoundingClientRect()
    const { take: result } = reply
    setReply((r) => ({ ...r, phase: 'sending' }))
    try {
      await api.sendReply(caught.id, result.blob, result.seconds, voice)
      sceneRef.current?.throwSmall(rect)
      soundRef.current?.play('catch')
      setReply({ phase: 'sent', secs: result.seconds, take: null })
    } catch (error) {
      setReply((r) => ({ ...r, phase: 'done' }))
      showToast(error.message)
    }
  }

  // ---------- Recording a scream ----------
  async function startScream() {
    setPhase('starting')
    setSecs(0)
    try {
      recorderRef.current = await startRecording({
        voice,
        maxSeconds: MAX_SCREAM,
        onLevel: (level) => {
          sceneRef.current?.setLevel(level)
          const button = recButtonRef.current
          if (button) button.style.boxShadow = `0 0 0 ${(6 + level * 22).toFixed(1)}px rgba(255,107,139,.22), 0 0 40px rgba(255,107,139,.7)`
        },
        onTick: (s) => setSecs(Math.floor(s)),
        onLimit: () => finishScream(),
      })
      setPhase('recording')
    } catch (error) {
      setPhase('idle')
      showToast(micError(error))
    }
  }
  async function finishScream() {
    const recorder = recorderRef.current
    if (!recorder) return
    recorderRef.current = null
    const result = await recorder.stop()
    sceneRef.current?.setLevel(0)
    takeCount.current += 1
    setTake({ ...result, n: takeCount.current })
    setSecs(result.seconds)
    setPhase('done')
  }
  function discardTake() {
    if (take) player.forget(`take:${take.n}`)
    setTake(null)
    setSecs(0)
    setPhase('idle')
  }
  function feedToHole(button) {
    sceneRef.current?.swallowFrom(button.getBoundingClientRect(), () =>
      showToast('Swallowed. Not even light escapes. Nobody will ever hear it.'),
    )
    soundRef.current?.play('swallow')
    discardTake()
  }
  async function putInOrbit(button) {
    const rect = button.getBoundingClientRect()
    setPhase('sending')
    try {
      const { id, expiresAt } = await api.sendClip(take.blob, take.seconds, voice)
      const now = new Date().toISOString()
      pendingLaunch.current = { id, rect }
      setMine((list) => [
        { id, seconds: take.seconds, voice, createdAt: now, expiresAt, hidden: false, hugs: 0, sames: 0, strongs: 0, replies: [] },
        ...list,
      ])
      soundRef.current?.play('catch')
      showToast('Your voice is in orbit. Find it under My orbs.')
      discardTake()
    } catch (error) {
      setPhase('done')
      showToast(error.message)
    }
  }

  // ---------- My orbs ----------
  async function deleteMine(id) {
    try {
      await api.deleteClip(id)
    } catch (error) {
      if (!(error instanceof api.NotFoundError)) {
        showToast(error.message)
        return
      }
    }
    player.forget(`mine:${id}`)
    sceneRef.current?.swallowOrb(id, () => showToast('Gone. It fell past the horizon.'))
    soundRef.current?.play('swallow')
    setMine((list) => list.filter((clip) => clip.id !== id))
  }

  // ---------- Reports ----------
  function openReport(type, id) {
    setReason(null)
    setReportTarget({ type, id })
  }
  async function sendReport() {
    const { type, id } = reportTarget
    setReporting(true)
    try {
      await api.report(type, id, reason)
    } catch (error) {
      if (!(error instanceof api.NotFoundError)) {
        setReporting(false)
        showToast(error.message)
        return
      }
    }
    setReporting(false)
    setReportTarget(null)
    if (type === 'clip') {
      player.stop()
      stopReplyRecording()
      sceneRef.current?.swallowOrb(id, () => showToast('Reported. The black hole ate it.'))
      soundRef.current?.play('swallow')
      setCaughtId((c) => (c === id ? null : c))
      setOrbit((list) => list.filter((clip) => clip.id !== id))
    } else {
      player.forget(`reply:${id}`)
      setMine((list) => list.map((clip) => ({ ...clip, replies: clip.replies.filter((r) => r.id !== id) })))
      showToast('Reported. Thank you for keeping the void kind.')
    }
  }

  // ---------- Keyboard and focus ----------
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      if (reportTarget) setReportTarget(null)
      else if (drawer) setDrawer(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reportTarget, drawer])

  function toggleSound() {
    if (sound) {
      soundRef.current?.off()
      setSound(false)
    } else {
      setSound(soundRef.current?.on() ?? false)
    }
  }

  function enter() {
    try {
      localStorage.setItem('vv-adult', '1')
    } catch {
      // private mode: ask again next time
    }
    setAdult(true)
  }

  // ---------- Rendering ----------
  const heading =
    mode === 'scream' ? 'Scream into the black hole' : caught ? 'You caught a voice' : 'Voices in orbit'
  const subheading =
    mode === 'scream'
      ? phase === 'recording'
        ? 'Watch the disk. It flares with your voice.'
        : 'Up to 60 seconds. It listens, and it never tells.'
      : caught
        ? 'Listen to the end. Then be kind, or let it drift.'
        : 'Each light is a stranger who let something out. Click one to catch it. Pink ones are yours.'

  function voiceChips(disabled) {
    return (
      <div className="vv-row" role="group" aria-label="Voice disguise">
        <span className="vv-mute">Disguise:</span>
        {VOICES.map((v) => (
          <button key={v.id} type="button" className="vv-chip" aria-pressed={voice === v.id} disabled={disabled} onClick={() => setVoice(v.id)}>
            {v.label}
          </button>
        ))}
      </div>
    )
  }

  function screamDock() {
    if (!recordable) {
      return (
        <p className="vv-mute vv-center">
          This browser can't record audio. Try Chrome, Edge, Firefox or Safari, or catch a voice instead.
        </p>
      )
    }
    if (phase === 'idle' || phase === 'starting' || phase === 'recording') {
      const live = phase === 'recording'
      return (
        <div className="vv-stack">
          <div className="vv-row vv-center vv-gap">
            <button
              ref={recButtonRef}
              type="button"
              className={`vv-rec${live ? ' vv-rec--stop' : ''}`}
              onClick={live ? finishScream : startScream}
              disabled={phase === 'starting'}
              aria-label={live ? 'Stop recording' : 'Start recording'}
            >
              <Icon path={live ? STOP : MIC} fill={live} size={30} />
            </button>
            <div className="vv-col">
              <span className="vv-time" role="timer">
                {fmt(secs)} <small>/ 1:00</small>
              </span>
              <p className="vv-mute">
                {live ? 'Recording. Let it all out, then press stop.' : 'Press the orb and say it. Shout, rant, cry or whisper.'}
              </p>
            </div>
          </div>
          {voiceChips(phase !== 'idle')}
        </div>
      )
    }
    const key = `take:${take?.n}`
    return (
      <div className="vv-stack">
        <div className="vv-row">
          <PlayButton player={player} playKey={key} label="your recording" onPlay={() => player.toggle(key, async () => URL.createObjectURL(take.blob), take.seconds)} />
          <Wave progress={player.of(key).progress} />
          <span className="vv-tag">{fmt(secs)}</span>
          <span className="vv-tag">{VOICE_NAMES[voice]}</span>
        </div>
        <div className="vv-row vv-stretch">
          <button type="button" className="vv-big" disabled={phase === 'sending'} onClick={(e) => feedToHole(e.currentTarget)}>
            <b>Feed it to the black hole</b>
            <small>Gone forever. Nobody ever hears it.</small>
          </button>
          <button
            type="button"
            className="vv-big vv-big--prime"
            disabled={phase === 'sending' || !apiEnabled}
            onClick={(e) => putInOrbit(e.currentTarget)}
          >
            <b>{phase === 'sending' ? 'Launching…' : 'Put it in orbit'}</b>
            <small>{apiEnabled ? 'Circles for 24 h. A stranger may catch it.' : 'Needs the Launchpad server, which is not set up here.'}</small>
          </button>
        </div>
        <button type="button" className="vv-ghost vv-self-center" disabled={phase === 'sending'} onClick={discardTake}>
          Record again
        </button>
      </div>
    )
  }

  function replyBox() {
    const r = reply
    const copy = {
      none: ['Throw a reply back', 'Up to 30 seconds. A kind word or a "me too".'],
      starting: ['Opening the microphone…', ''],
      recording: [`Recording… ${fmt(r.secs)} / 0:30`, `${VOICE_NAMES[voice]} is on. Press stop when done.`],
      done: [`Your reply is ready (${fmt(r.secs)})`, 'It flies straight to them, and fades with their voice.'],
      sending: ['Sending…', ''],
      sent: ['Reply sent', 'Thank you for being kind to a stranger.'],
    }[r.phase]
    return (
      <div className="vv-box">
        <div>
          <b>{copy[0]}</b>
          {copy[1] && <p className="vv-mute vv-small">{copy[1]}</p>}
        </div>
        {!recordable ? (
          <span className="vv-mute vv-small">Recording isn't available in this browser.</span>
        ) : r.phase === 'none' ? (
          <button type="button" className="vv-btn" onClick={startReply}>Record</button>
        ) : r.phase === 'recording' ? (
          <button type="button" className="vv-btn" onClick={finishReply}>Stop</button>
        ) : r.phase === 'done' || r.phase === 'sending' ? (
          <div className="vv-row">
            <button type="button" className="vv-ghost" disabled={r.phase === 'sending'} onClick={() => setReply({ phase: 'none', secs: 0, take: null })}>
              Discard
            </button>
            <button type="button" className="vv-btn vv-btn--prime" disabled={r.phase === 'sending'} onClick={(e) => sendTheReply(e.currentTarget)}>
              Send it
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  function catchDock() {
    if (!caught) {
      const count = orbit.length
      const text =
        orbitState === 'off'
          ? 'Catching voices needs the Launchpad server, which is not set up here.'
          : orbitState === 'loading'
            ? 'Waking up the void…'
            : orbitState === 'error'
              ? 'Could not reach the void. Check your connection and try again.'
              : count === 0
                ? 'The void is quiet right now. Be the first: scream something into orbit.'
                : `${count} ${count === 1 ? 'voice' : 'voices'} circling right now. Click any blue light.`
      return (
        <div className="vv-stack vv-center">
          <p className="vv-mute">{text}</p>
          {orbitState === 'error' && (
            <button type="button" className="vv-btn vv-self-center" onClick={() => { setOrbitState('loading'); loadOrbit() }}>
              Try again
            </button>
          )}
          {orbitState === 'ready' && (
            <button type="button" className="vv-ghost vv-self-center" onClick={loadOrbit}>
              Find other voices
            </button>
          )}
        </div>
      )
    }
    const key = `clip:${caught.id}`
    const played = player.of(key)
    return (
      <div className="vv-stack">
        <div className="vv-row">
          <PlayButton player={player} playKey={key} label="this voice" onPlay={() => player.toggle(key, () => api.fetchAudio('clip', caught.id), caught.seconds)} />
          <Wave progress={played.progress} />
          <span className="vv-tag">{fmt(played.progress * caught.seconds)} / {fmt(caught.seconds)}</span>
        </div>
        <div className="vv-row">
          <span className="vv-tag">{VOICE_NAMES[caught.voice] ?? 'Voice'}</span>
          <span className="vv-tag">{ago(caught.createdAt)}</span>
          <span className="vv-tag vv-tag--hot">fades in {timeLeft(caught.expiresAt)}</span>
        </div>
        <div className="vv-row" role="group" aria-label="React">
          {REACTIONS.map((r) => (
            <button key={r.id} type="button" className="vv-chip vv-chip--icon" aria-pressed={caught.myReaction === r.id} onClick={(e) => sendReaction(r.id, e.currentTarget)}>
              <Icon path={r.path} />
              {r.label} · {caught[r.count]}
            </button>
          ))}
        </div>
        {replyBox()}
        <div className="vv-row vv-between">
          <button type="button" className="vv-btn" onClick={letDrift}>Let it drift</button>
          <button type="button" className="vv-ghost" onClick={() => openReport('clip', caught.id)}>Report this voice</button>
        </div>
      </div>
    )
  }

  const RING = 2 * Math.PI * 24

  return (
    <div ref={rootRef} className={`vv${mode === 'catch' ? ' vv--catch' : ''}`}>
      <canvas ref={canvasRef} className="vv-canvas" aria-hidden="true" hidden={!webgl} />
      {!webgl && <div className="vv-fallback" aria-hidden="true" />}
      <div ref={layerRef} className="vv-orbs" inert={modalOpen} />

      <div className="vv-ui" inert={modalOpen}>
        <header className="vv-top">
          <a className="vv-brand" href="#">
            <span aria-hidden="true">←</span> Launchpad <span className="vv-brand-sub">/ Voice Vent</span>
          </a>
          <nav className="vv-tabs vv-glass" aria-label="Voice Vent">
            <button type="button" aria-pressed={mode === 'scream'} onClick={() => switchMode('scream')}>Scream</button>
            <button type="button" aria-pressed={mode === 'catch'} onClick={() => switchMode('catch')}>Catch a voice</button>
          </nav>
          <div className="vv-right">
            <button type="button" className="vv-pill vv-glass" aria-pressed={sound} onClick={toggleSound}>
              {sound ? 'Sound on' : 'Sound off'}
            </button>
            <button type="button" className="vv-pill vv-glass" aria-expanded={drawer} onClick={() => { setDrawer(!drawer); if (!drawer) loadMine() }}>
              My orbs <span className="vv-badge">{mine.length}</span>
            </button>
          </div>
        </header>

        <section className="vv-intro">
          <h1>{heading}</h1>
          <p>{subheading}</p>
        </section>

        <p className="vv-help">{HELPLINE}</p>

        <section ref={dockRef} className="vv-dock vv-glass" aria-live="polite">
          {mode === 'scream' ? screamDock() : catchDock()}
          <p className="vv-mute vv-help-dock">{HELPLINE}</p>
        </section>

        {drawer && (
          <aside className="vv-drawer vv-glass" aria-label="My orbs">
            <div className="vv-row vv-between">
              <h2>My orbs</h2>
              <button type="button" className="vv-ghost" onClick={() => setDrawer(false)} autoFocus>Close</button>
            </div>
            <p className="vv-mute">Tied to this browser, with no name or account. Each orb fades 24 hours after you set it in orbit.</p>
            {mine.length === 0 && <p className="vv-mute">Nothing in orbit. Scream something.</p>}
            {mine.map((clip) => {
              const left = Math.max(0, toTime(clip.expiresAt) - Date.now())
              const key = `mine:${clip.id}`
              return (
                <div key={clip.id} className="vv-card">
                  <div className="vv-row">
                    <svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true" className="vv-ring">
                      <circle cx="28" cy="28" r="24" fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="4" />
                      <circle cx="28" cy="28" r="24" fill="none" stroke="#ff6b8b" strokeWidth="4" strokeLinecap="round"
                        strokeDasharray={`${((RING * left) / DAY).toFixed(1)} ${RING.toFixed(1)}`} />
                    </svg>
                    <div className="vv-grow">
                      <b>Scream · {fmt(clip.seconds)}</b>
                      <p className="vv-mute vv-small">{VOICE_NAMES[clip.voice]} · sent {ago(clip.createdAt)}</p>
                      <p className="vv-mute vv-small">{timeLeft(clip.expiresAt)} left in orbit</p>
                    </div>
                    <PlayButton player={player} playKey={key} label="your scream" onPlay={() => player.toggle(key, () => api.fetchAudio('clip', clip.id), clip.seconds)} />
                  </div>
                  {clip.hidden && <p className="vv-tag vv-tag--hot">Hidden after reports. Only you can hear it.</p>}
                  <div className="vv-stats">
                    <div><b>{clip.hugs}</b>hugs</div>
                    <div><b>{clip.sames}</b>said same</div>
                    <div><b>{clip.strongs}</b>stay strong</div>
                  </div>
                  {clip.replies.length === 0 ? (
                    <p className="vv-mute vv-small">No replies yet. It is still circling.</p>
                  ) : (
                    clip.replies.map((r) => {
                      const replyKey = `reply:${r.id}`
                      return (
                        <div key={r.id} className="vv-reply">
                          <PlayButton player={player} playKey={replyKey} label="this reply" onPlay={() => player.toggle(replyKey, () => api.fetchAudio('reply', r.id), r.seconds)} />
                          <span className="vv-grow">Reply · {fmt(r.seconds)} · {VOICE_NAMES[r.voice]} · {ago(r.createdAt)}</span>
                          <button type="button" className="vv-ghost vv-small" onClick={() => openReport('reply', r.id)}>Report</button>
                        </div>
                      )
                    })
                  )}
                  <button type="button" className="vv-ghost vv-danger" onClick={() => deleteMine(clip.id)}>
                    Feed it to the black hole now
                  </button>
                </div>
              )
            })}
          </aside>
        )}
      </div>

      {!adult && (
        <div className="vv-veil">
          <div className="vv-modal vv-glass" role="dialog" aria-modal="true" aria-labelledby="vv-gate-title">
            <h2 id="vv-gate-title">Welcome to the void</h2>
            <p>
              Record what you can't say out loud. Feed it to the black hole and it's gone forever, or put it in orbit where a
              stranger might catch it. No sign-in. Every voice fades in 24 hours.
            </p>
            <p>Vent about anything, but <b>don't name real people</b>.</p>
            <label className="vv-check">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} autoFocus />
              I'm 18 or older and I'll follow this
            </label>
            <button type="button" className="vv-btn vv-btn--prime" disabled={!agreed} onClick={enter}>
              Enter the void
            </button>
            <a className="vv-ghost vv-self-center" href="#">Back to Launchpad</a>
          </div>
        </div>
      )}

      {reportTarget && (
        <div className="vv-veil">
          <div className="vv-modal vv-glass" role="dialog" aria-modal="true" aria-labelledby="vv-report-title">
            <h2 id="vv-report-title">What's wrong with this {reportTarget.type === 'clip' ? 'voice' : 'reply'}?</h2>
            <div className="vv-stack vv-tight" role="group" aria-label="Reason">
              {REASONS.map(([id, label], i) => (
                <button key={id} type="button" className="vv-reason" aria-pressed={reason === id} onClick={() => setReason(id)} autoFocus={i === 0}>
                  {label}
                </button>
              ))}
            </div>
            <p className="vv-mute">
              Reports from 3 different people remove it for everyone.
              {reportTarget.type === 'clip' ? ' It goes into the black hole for you right away.' : ''}
            </p>
            <div className="vv-row vv-end">
              <button type="button" className="vv-btn" onClick={() => setReportTarget(null)}>Cancel</button>
              <button type="button" className="vv-btn vv-btn--prime" disabled={!reason || reporting} onClick={sendReport}>
                Report it
              </button>
            </div>
          </div>
        </div>
      )}

      <div className={`vv-toast vv-glass${toast ? ' vv-toast--show' : ''}`} role="status">
        {toast?.text}
      </div>
    </div>
  )
}
