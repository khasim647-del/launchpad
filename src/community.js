// Talking to the Community endpoints of the API, plus photo and time helpers.
import { API_URL, apiRequest } from './api.js'

export const MAX_PHOTO_BYTES = 1_400_000 // the server accepts up to 1.5 MB
const MAX_THUMB_BYTES = 140_000 // the server accepts up to 150 kB
const MAX_PHOTO_SIDE = 1280
const THUMB_SIDE = 320 // lists show photos at 120 px; 320 stays sharp on high-density screens

export function listPosts(token, filters) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== '' && value !== undefined && value !== null) params.set(key, value)
  }
  return apiRequest(`/api/community/posts?${params}`, token)
}

export const getPost = (token, id) => apiRequest(`/api/community/posts/${id}`, token)
export const createPost = (token, post) => apiRequest('/api/community/posts', token, { method: 'POST', body: post })
export const deletePost = (token, id) => apiRequest(`/api/community/posts/${id}`, token, { method: 'DELETE' })
export const voteFixed = (token, id) => apiRequest(`/api/community/posts/${id}/fixed-vote`, token, { method: 'POST' })
export function findSimilar(token, { category, district, latitude, longitude, title, area }) {
  const params = new URLSearchParams({ category, district, title, area })
  if (latitude != null) params.set('latitude', latitude)
  if (longitude != null) params.set('longitude', longitude)
  return apiRequest(`/api/community/similar?${params}`, token)
}
export const toggleMeToo = (token, id) => apiRequest(`/api/community/posts/${id}/me-too`, token, { method: 'POST' })
export const setResolved = (token, id, resolved) =>
  apiRequest(`/api/community/posts/${id}/resolved`, token, { method: 'POST', body: { resolved } })
export const addReply = (token, id, reply) =>
  apiRequest(`/api/community/posts/${id}/replies`, token, { method: 'POST', body: reply })
export const deleteReply = (token, id) => apiRequest(`/api/community/replies/${id}`, token, { method: 'DELETE' })
export const report = (token, type, id, reason) =>
  apiRequest(`/api/community/${type === 'post' ? 'posts' : 'replies'}/${id}/report`, token, {
    method: 'POST',
    body: { reason },
  })
export const getCommunityMe = (token) => apiRequest('/api/community/me', token)
export const getHidden = (token) => apiRequest('/api/community/admin/hidden', token)
export const setHidden = (token, type, id, hidden) =>
  apiRequest(`/api/community/admin/${type === 'post' ? 'posts' : 'replies'}/${id}/hidden`, token, {
    method: 'POST',
    body: { hidden },
  })

export const photoUrl = (postId, size) =>
  `${API_URL}/api/community/posts/${postId}/photo${size === 'thumb' ? '?size=thumb' : ''}`

export const mapUrl = (latitude, longitude) => `https://www.google.com/maps?q=${latitude},${longitude}`

// Shrinks a photo to at most 1280 px and makes a 320 px copy for lists, both JPEG.
// Re-drawing on a canvas also drops the hidden EXIF data (GPS position, phone model).
// Resolves to { photo, thumb } as base64 text without the "data:" prefix.
export async function preparePhoto(file) {
  let bitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('Could not read that photo. Please choose a JPEG or PNG picture.')
  }
  try {
    const photo = await encodeJpeg(bitmap, MAX_PHOTO_SIDE, MAX_PHOTO_BYTES)
    const thumb = await encodeJpeg(bitmap, THUMB_SIDE, MAX_THUMB_BYTES)
    if (!photo || !thumb) throw new Error('That photo is too large. Please choose a smaller one.')
    return { photo, thumb }
  } finally {
    bitmap.close?.()
  }
}

async function encodeJpeg(bitmap, maxSide, maxBytes) {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  for (const quality of [0.82, 0.7, 0.55]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (blob && blob.size <= maxBytes) return blobToBase64(blob)
  }
  return null
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('Could not read that photo.'))
    reader.readAsDataURL(blob)
  })
}

// "5 minutes ago", "3 days ago"
export function timeAgo(isoDate, now = Date.now()) {
  const seconds = Math.round((new Date(isoDate).getTime() - now) / 1000)
  const units = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['week', 604_800],
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ]
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit)
  }
  return 'just now'
}
