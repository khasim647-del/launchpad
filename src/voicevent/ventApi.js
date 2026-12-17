// Talking to the Voice Vent part of the API (server/VoiceVent.cs).
import { API_URL } from '../api.js'

const KEY_STORE = 'vv-key'
const KEY_PATTERN = /^[A-Za-z0-9_-]{32,64}$/
let memoryKey

function newKey() {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// This browser's anonymous key. Made once and kept, so "My orbs" and replies come back to it.
// No account, no name: the server only stores a hash of it.
export function getKey() {
  try {
    let key = localStorage.getItem(KEY_STORE)
    if (!KEY_PATTERN.test(key ?? '')) {
      key = newKey()
      localStorage.setItem(KEY_STORE, key)
    }
    return key
  } catch {
    memoryKey ??= newKey() // storage blocked: works until the tab closes
    return memoryKey
  }
}

export class NotFoundError extends Error {}

async function call(path, { method = 'GET', json, audio } = {}) {
  const headers = { 'X-Vent-Key': getKey() }
  let body
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(json)
  } else if (audio) {
    headers['Content-Type'] = audio.type || 'application/octet-stream'
    body = audio
  }

  const response = await fetch(API_URL + path, { method, headers, body, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (response.ok) return response
  if (response.status === 404) throw new NotFoundError('That voice has already faded.')
  if (response.status === 429) throw new Error('Slow down a little. Try again in a minute.')
  if (response.status === 413) throw new Error('That recording is too big to send.')
  const reason = response.status === 400 ? await response.json().catch(() => null) : null
  throw new Error(typeof reason === 'string' ? reason : 'Something went wrong. Please try again.')
}

const id = (value) => encodeURIComponent(value)

export const getOrbit = async () => (await call('/api/vent/orbit')).json()
export const getMine = async () => (await call('/api/vent/mine')).json()

export const sendClip = async (blob, seconds, voice) =>
  (await call(`/api/vent/clips?seconds=${seconds}&voice=${id(voice)}`, { method: 'POST', audio: blob })).json()

export const deleteClip = (clipId) => call(`/api/vent/clips/${id(clipId)}`, { method: 'DELETE' })

export const react = async (clipId, kind) =>
  (await call(`/api/vent/clips/${id(clipId)}/reaction`, { method: 'PUT', json: { kind } })).json()

export const sendReply = async (clipId, blob, seconds, voice) =>
  (await call(`/api/vent/clips/${id(clipId)}/replies?seconds=${seconds}&voice=${id(voice)}`, { method: 'POST', audio: blob })).json()

export const report = (targetType, targetId, reason) =>
  call('/api/vent/reports', { method: 'POST', json: { targetType, targetId, reason } })

// Audio needs the key header, which an <audio src> can't send, so fetch it and play a local copy.
export async function fetchAudio(kind, itemId) {
  const response = await call(`/api/vent/${kind === 'reply' ? 'replies' : 'clips'}/${id(itemId)}/audio`)
  return URL.createObjectURL(await response.blob())
}
