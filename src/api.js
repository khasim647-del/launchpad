// Talking to the Launchpad API (the .NET server in the server/ folder).
// Both values come from .env.local locally, or from the host's environment variables.

export const API_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '')
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? ''

// Voice Vent only needs the API; sign-in also needs the Google client ID.
export const apiEnabled = API_URL !== ''

// Sign-in only appears once both settings are filled in.
export const accountsEnabled = API_URL !== '' && GOOGLE_CLIENT_ID !== ''

// Thrown when the saved sign-in has expired, so the app can sign the user out.
export class SignedOutError extends Error {}

// Sends a tiny request so a sleeping server starts waking up. Errors are ignored.
export function wakeServer() {
  if (API_URL === '') return
  fetch(API_URL + '/').catch(() => {})
}

export async function apiRequest(path, token, { method = 'GET', body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  const response = await fetch(API_URL + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  if (response.status === 401) throw new SignedOutError('Please sign in again.')
  if (response.status === 429) throw new Error('You are doing that too fast. Please wait a minute and try again.')
  if (response.status === 413) throw new Error('That is too large to send.')
  if (!response.ok) {
    // For a rejected request (400) the server explains why, e.g. "You can save up to 200 private links."
    const reason = response.status === 400 ? await response.json().catch(() => null) : null
    throw new Error(typeof reason === 'string' ? reason : 'Something went wrong. Please try again.')
  }
  return response.status === 204 ? null : response.json()
}
