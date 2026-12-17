import { describe, expect, it, vi } from 'vitest'
import { NotFoundError, deleteClip, getKey, getOrbit, report } from './ventApi.js'

const respond = (status, body = null) =>
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: status < 300, status, json: async () => body })))

describe('ventApi', () => {
  it('makes one random anonymous key per browser and keeps it', () => {
    const key = getKey()
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(localStorage.getItem('vv-key')).toBe(key)
    expect(getKey()).toBe(key)
  })

  it('replaces a stored key that is not valid', () => {
    localStorage.setItem('vv-key', '<script>')
    const key = getKey()
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(localStorage.getItem('vv-key')).toBe(key)
  })

  it('sends the key header, but no cookies and no referrer', async () => {
    respond(200, [])
    await getOrbit()

    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('http://api.test/api/vent/orbit')
    expect(init.headers['X-Vent-Key']).toBe(getKey())
    expect(init.credentials).toBe('omit')
    expect(init.referrerPolicy).toBe('no-referrer')
  })

  it('escapes ids so they cannot reach other addresses', async () => {
    respond(204)
    await deleteClip('../../api/private-links?x=1')
    expect(fetch.mock.calls[0][0]).toBe('http://api.test/api/vent/clips/..%2F..%2Fapi%2Fprivate-links%3Fx%3D1')
  })

  it('turns error responses into friendly messages', async () => {
    respond(404)
    await expect(report('clip', 'x', 'spam')).rejects.toBeInstanceOf(NotFoundError)
    respond(429)
    await expect(getOrbit()).rejects.toThrow('Slow down a little')
    respond(413)
    await expect(getOrbit()).rejects.toThrow('too big')
    respond(400, 'Choose a reason.')
    await expect(getOrbit()).rejects.toThrow('Choose a reason.')
    respond(500)
    await expect(getOrbit()).rejects.toThrow('Something went wrong')
  })
})
