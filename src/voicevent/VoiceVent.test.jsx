import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import VoiceVent from './VoiceVent.jsx'
import { startRecording } from './recorder.js'

// jsdom has no WebGL, microphone or audio, so the black hole, recorder and sound are stand-ins.
const scene = vi.hoisted(() => ({ current: null }))
const rec = vi.hoisted(() => ({ can: true }))

vi.mock('./scene.js', () => ({
  createScene: vi.fn((opts) => {
    scene.current = {
      opts,
      webgl: true,
      setVoices: vi.fn(),
      setCatchable: vi.fn(),
      setLevel: vi.fn(),
      catchOrb: vi.fn(),
      holdOrb: vi.fn(),
      releaseOrb: vi.fn(),
      swallowOrb: vi.fn((id, done) => done?.()),
      swallowFrom: vi.fn((rect, done) => done?.()),
      launchToOrbit: vi.fn(),
      throwSmall: vi.fn(),
      destroy: vi.fn(),
    }
    return scene.current
  }),
}))
vi.mock('./recorder.js', () => ({
  VOICES: [
    { id: 'robot', label: 'Robot' },
    { id: 'deep', label: 'Deep' },
    { id: 'squeaky', label: 'Squeaky' },
    { id: 'own', label: 'My own voice' },
  ],
  canRecord: () => rec.can,
  startRecording: vi.fn(),
}))
vi.mock('./sound.js', () => ({
  createSound: () => ({ on: () => true, off: vi.fn(), play: vi.fn(), close: vi.fn() }),
}))

const ID = 'AbCdEfGhIjKlMnOpQrStUv'
const OTHER = 'ZyXwVuTsRqPoNmLkJiHgFe'
const REPLY_ID = 'RrRrRrRrRrRrRrRrRrRrRr'
const soon = () => new Date(Date.now() + 20 * 3600e3).toISOString().replace('Z', '')
const earlier = () => new Date(Date.now() - 3 * 3600e3).toISOString().replace('Z', '')
const strangerClip = () => ({
  id: ID, seconds: 42, voice: 'deep', createdAt: earlier(), expiresAt: soon(), hugs: 2, sames: 1, strongs: 0, myReaction: null,
})
const myClip = (replies = []) => ({
  id: OTHER, seconds: 20, voice: 'robot', createdAt: earlier(), expiresAt: soon(), hidden: false, hugs: 4, sames: 0, strongs: 1, replies,
})

function mockVent({ orbit = [], mine = [] } = {}) {
  const respond = (body, status = 200) => ({
    ok: status < 300,
    status,
    json: async () => body,
    blob: async () => new Blob(['voice'], { type: 'audio/webm' }),
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init = {}) => {
      const method = init.method ?? 'GET'
      const path = url.replace('http://api.test', '')
      if (path === '/api/vent/orbit') return respond(orbit)
      if (path === '/api/vent/mine') return respond(mine)
      if (method === 'POST' && path.startsWith('/api/vent/clips?')) return respond({ id: 'NewNewNewNewNewNewNewNe', expiresAt: soon() })
      if (method === 'POST' && path.includes('/replies?')) return respond({ id: REPLY_ID })
      if (path.endsWith('/reaction')) {
        const { kind } = JSON.parse(init.body)
        return respond({ hugs: kind === 'hug' ? 3 : 2, sames: 1, strongs: 0, myReaction: kind })
      }
      if (path.endsWith('/audio')) return respond(null)
      if (path === '/api/vent/reports' || method === 'DELETE') return respond(null, 204)
      return respond(null, 404)
    }),
  )
}

const calls = (pathPart, method = 'GET') =>
  fetch.mock.calls.filter(([url, init = {}]) => url.includes(pathPart) && (init.method ?? 'GET') === method)

const recording = (seconds = 12) => ({
  stop: async () => ({ blob: new Blob(['x'.repeat(300)], { type: 'audio/webm' }), seconds }),
  cancel: vi.fn(),
})

beforeEach(() => {
  rec.can = true
  localStorage.setItem('vv-adult', '1')
  URL.createObjectURL = vi.fn(() => 'blob:local')
  URL.revokeObjectURL = vi.fn()
  window.HTMLMediaElement.prototype.play = vi.fn(async () => {})
  window.HTMLMediaElement.prototype.pause = vi.fn()
})

describe('VoiceVent', () => {
  it('asks for 18+ and the rules before entering, and remembers the answer', async () => {
    localStorage.removeItem('vv-adult')
    mockVent()
    render(<VoiceVent />)

    const dialog = screen.getByRole('dialog', { name: 'Welcome to the void' })
    const enter = within(dialog).getByRole('button', { name: 'Enter the void' })
    expect(enter).toBeDisabled()

    await userEvent.click(within(dialog).getByRole('checkbox', { name: /18 or older/ }))
    await userEvent.click(enter)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(localStorage.getItem('vv-adult')).toBe('1')
  })

  it('says so when the browser cannot record', () => {
    rec.can = false
    mockVent()
    render(<VoiceVent />)

    expect(screen.getByText(/This browser can't record audio/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start recording' })).not.toBeInTheDocument()
  })

  it('records a scream with the chosen disguise and puts it in orbit', async () => {
    mockVent()
    startRecording.mockResolvedValue(recording(12))
    render(<VoiceVent />)

    await userEvent.click(screen.getByRole('button', { name: 'Deep' }))
    await userEvent.click(screen.getByRole('button', { name: 'Start recording' }))
    expect(startRecording).toHaveBeenCalledWith(expect.objectContaining({ voice: 'deep', maxSeconds: 60 }))

    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
    await userEvent.click(await screen.findByRole('button', { name: /Put it in orbit/ }))

    await waitFor(() => expect(calls('/api/vent/clips?', 'POST')).toHaveLength(1))
    const [url, init] = calls('/api/vent/clips?', 'POST')[0]
    expect(url).toBe('http://api.test/api/vent/clips?seconds=12&voice=deep')
    expect(init.headers['X-Vent-Key']).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(init.credentials).toBe('omit')
    expect(init.body).toBeInstanceOf(Blob)

    expect(await screen.findByText(/Your voice is in orbit/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /My orbs/ })).toHaveTextContent('1')
    expect(scene.current.launchToOrbit).toHaveBeenCalled()
  })

  it('feeds a scream to the black hole without sending it anywhere', async () => {
    mockVent()
    startRecording.mockResolvedValue(recording())
    render(<VoiceVent />)

    await userEvent.click(screen.getByRole('button', { name: 'Start recording' }))
    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
    await userEvent.click(await screen.findByRole('button', { name: /Feed it to the black hole/ }))

    expect(scene.current.swallowFrom).toHaveBeenCalled()
    expect(screen.getByText(/Nobody will ever hear it/)).toBeInTheDocument()
    expect(fetch.mock.calls.some(([, init = {}]) => init.method === 'POST')).toBe(false)
  })

  it('explains a blocked microphone', async () => {
    mockVent()
    startRecording.mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
    render(<VoiceVent />)

    await userEvent.click(screen.getByRole('button', { name: 'Start recording' }))

    expect(await screen.findByText(/The microphone is blocked/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeEnabled()
  })

  it('catches a voice, plays it and reacts to it', async () => {
    mockVent({ orbit: [strangerClip()] })
    render(<VoiceVent />)

    await userEvent.click(screen.getByRole('button', { name: 'Catch a voice' }))
    expect(await screen.findByText(/1 voice circling right now/)).toBeInTheDocument()
    expect(scene.current.setCatchable).toHaveBeenLastCalledWith(true)

    act(() => scene.current.opts.onOrbClick(ID))
    expect(screen.getByRole('heading', { name: 'You caught a voice' })).toBeInTheDocument()
    expect(scene.current.catchOrb).toHaveBeenCalledWith(ID, expect.any(Function))
    expect(screen.getByText('Deep voice')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Play this voice' }))
    await waitFor(() => expect(calls(`/api/vent/clips/${ID}/audio`)).toHaveLength(1))
    expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: /Hug · 2/ }))
    const [, init] = calls(`/api/vent/clips/${ID}/reaction`, 'PUT')[0]
    expect(JSON.parse(init.body)).toEqual({ kind: 'hug' })
    expect(await screen.findByRole('button', { name: /Hug · 3/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('records a voice reply and sends it to the caught clip', async () => {
    mockVent({ orbit: [strangerClip()] })
    startRecording.mockResolvedValue(recording(8))
    render(<VoiceVent />)

    await userEvent.click(screen.getByRole('button', { name: 'Catch a voice' }))
    await screen.findByText(/circling right now/)
    act(() => scene.current.opts.onOrbClick(ID))

    await userEvent.click(screen.getByRole('button', { name: 'Record' }))
    expect(startRecording).toHaveBeenLastCalledWith(expect.objectContaining({ maxSeconds: 30 }))
    await userEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Send it' }))

    expect(await screen.findByText('Reply sent')).toBeInTheDocument()
    expect(calls(`/api/vent/clips/${ID}/replies?seconds=8&voice=robot`, 'POST')).toHaveLength(1)
    expect(scene.current.throwSmall).toHaveBeenCalled()
  })

  it('reports a voice with a reason, and the black hole takes it away', async () => {
    mockVent({ orbit: [strangerClip()] })
    render(<VoiceVent />)

    await userEvent.click(screen.getByRole('button', { name: 'Catch a voice' }))
    await screen.findByText(/circling right now/)
    act(() => scene.current.opts.onOrbClick(ID))
    await userEvent.click(screen.getByRole('button', { name: 'Report this voice' }))

    const dialog = screen.getByRole('dialog', { name: /What's wrong with this voice/ })
    const send = within(dialog).getByRole('button', { name: 'Report it' })
    expect(send).toBeDisabled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Spam or ads' }))
    await userEvent.click(send)

    const [, init] = calls('/api/vent/reports', 'POST')[0]
    expect(JSON.parse(init.body)).toEqual({ targetType: 'clip', targetId: ID, reason: 'spam' })
    expect(await screen.findByText(/Reported. The black hole ate it/)).toBeInTheDocument()
    expect(scene.current.swallowOrb).toHaveBeenCalledWith(ID, expect.any(Function))
    expect(screen.getByRole('heading', { name: 'Voices in orbit' })).toBeInTheDocument()
  })

  it('closes the report dialog with Escape without reporting', async () => {
    mockVent({ orbit: [strangerClip()] })
    render(<VoiceVent />)

    await userEvent.click(screen.getByRole('button', { name: 'Catch a voice' }))
    await screen.findByText(/circling right now/)
    act(() => scene.current.opts.onOrbClick(ID))
    await userEvent.click(screen.getByRole('button', { name: 'Report this voice' }))
    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(calls('/api/vent/reports', 'POST')).toHaveLength(0)
  })

  it('lists my orbs with their replies, and deletes one', async () => {
    const reply = { id: REPLY_ID, seconds: 9, voice: 'squeaky', createdAt: earlier() }
    mockVent({ mine: [myClip([reply])] })
    render(<VoiceVent />)

    await userEvent.click(await screen.findByRole('button', { name: /My orbs/ }))
    const drawer = screen.getByRole('complementary', { name: 'My orbs' })
    expect(within(drawer).getByText('Scream · 0:20')).toBeInTheDocument()
    expect(within(drawer).getByText(/Reply · 0:09 · Squeaky voice/)).toBeInTheDocument()

    await userEvent.click(within(drawer).getByRole('button', { name: 'Play this reply' }))
    await waitFor(() => expect(calls(`/api/vent/replies/${REPLY_ID}/audio`)).toHaveLength(1))

    await userEvent.click(within(drawer).getByRole('button', { name: /Feed it to the black hole now/ }))
    await waitFor(() => expect(calls(`/api/vent/clips/${OTHER}`, 'DELETE')).toHaveLength(1))
    expect(await screen.findByText(/It fell past the horizon/)).toBeInTheDocument()
    expect(within(drawer).queryByText('Scream · 0:20')).not.toBeInTheDocument()
  })

  it('reports a reply someone sent me', async () => {
    const reply = { id: REPLY_ID, seconds: 9, voice: 'deep', createdAt: earlier() }
    mockVent({ mine: [myClip([reply])] })
    render(<VoiceVent />)

    await userEvent.click(await screen.findByRole('button', { name: /My orbs/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Report' }))
    await userEvent.click(screen.getByRole('button', { name: 'Threats or hate' }))
    await userEvent.click(screen.getByRole('button', { name: 'Report it' }))

    const [, init] = calls('/api/vent/reports', 'POST')[0]
    expect(JSON.parse(init.body)).toEqual({ targetType: 'reply', targetId: REPLY_ID, reason: 'threat-or-hate' })
    expect(await screen.findByText(/Thank you for keeping the void kind/)).toBeInTheDocument()
    expect(screen.queryByText(/Reply · 0:09/)).not.toBeInTheDocument()
  })

  it('opens My orbs when one of my own orbs is clicked', async () => {
    mockVent({ mine: [myClip()] })
    render(<VoiceVent />)

    await waitFor(() => expect(screen.getByRole('button', { name: /My orbs/ })).toHaveTextContent('1'))
    act(() => scene.current.opts.onOrbClick(OTHER))

    expect(screen.getByRole('complementary', { name: 'My orbs' })).toBeInTheDocument()
    expect(scene.current.catchOrb).not.toHaveBeenCalled()
  })

  it('cleans up the black hole when leaving', () => {
    mockVent()
    const { unmount } = render(<VoiceVent />)
    unmount()
    expect(scene.current.destroy).toHaveBeenCalled()
  })
})
