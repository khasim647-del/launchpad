import { useEffect, useState } from 'react'
import { SignedOutError } from '../api.js'
import { createPost, findSimilar, preparePhoto, timeAgo } from '../community.js'
import { CATEGORIES, categoryOf, DISTRICTS } from '../communityData.js'

// The form for a new civic issue or help-board post.
function CommunityPostForm({ board, token, onCreated, onMeTooExisting, onCancel, onSignedOut }) {
  const isCivic = board === 'civic'
  const [category, setCategory] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [district, setDistrict] = useState('')
  const [area, setArea] = useState('')
  const [location, setLocation] = useState(null) // { latitude, longitude, accuracy }
  const [locating, setLocating] = useState(false)
  const [photo, setPhoto] = useState(null) // { photo, thumb, previewUrl }
  const [preparingPhoto, setPreparingPhoto] = useState(false)
  const [showName, setShowName] = useState(false)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  // Open reports that may be the same issue, and the details they were found for.
  const [similar, setSimilar] = useState(null) // { key, items }

  // Free the preview image's memory when it is replaced or the form closes.
  useEffect(() => () => photo && URL.revokeObjectURL(photo.previewUrl), [photo])

  function useMyLocation() {
    if (!navigator.geolocation) {
      setError('Your browser cannot share its location.')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false)
        setLocation({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: Math.round(position.coords.accuracy),
        })
      },
      () => {
        setLocating(false)
        setError('Could not get your location. You can type the area instead.')
      },
      { enableHighAccuracy: true, timeout: 15000 },
    )
  }

  async function choosePhoto(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setPreparingPhoto(true)
    setError('')
    try {
      const prepared = await preparePhoto(file)
      setPhoto({ ...prepared, previewUrl: URL.createObjectURL(file) })
    } catch (caught) {
      setError(caught.message)
    } finally {
      setPreparingPhoto(false)
    }
  }

  // What the duplicate check depends on; if any of it changes, check again.
  const similarKey = JSON.stringify([
    category,
    district,
    title.trim(),
    area.trim(),
    location?.latitude,
    location?.longitude,
  ])

  async function handleSubmit(event, { skipDuplicateCheck = false } = {}) {
    event?.preventDefault()
    if (!category) return setError(isCivic ? 'Pick what kind of issue it is.' : 'Pick a post type.')
    if (title.trim().length < 3) return setError('Please write a short title (at least 3 letters).')
    if (body.trim() === '') return setError('Please describe it.')
    if (isCivic && !district) return setError('Pick the district where the problem is.')

    setSending(true)
    setError('')

    // Before adding a civic issue, look for an open report of the same problem.
    if (isCivic && !skipDuplicateCheck && similar?.key !== similarKey) {
      const items = await findSimilar(token, {
        category,
        district,
        title: title.trim(),
        area: area.trim(),
        latitude: location?.latitude,
        longitude: location?.longitude,
      }).catch(() => []) // if the check fails, still let people post
      setSimilar({ key: similarKey, items })
      if (items.length > 0) {
        setSending(false)
        return
      }
    }

    try {
      const post = await createPost(token, {
        board,
        category,
        title: title.trim(),
        body: body.trim(),
        district: district || null,
        area: area.trim() || null,
        latitude: isCivic ? (location?.latitude ?? null) : null,
        longitude: isCivic ? (location?.longitude ?? null) : null,
        showName,
        photo: photo?.photo ?? null,
        thumb: photo?.thumb ?? null,
      })
      onCreated(post)
    } catch (caught) {
      if (caught instanceof SignedOutError) onSignedOut()
      setError(caught.message)
      setSending(false)
    }
  }

  return (
    <form className="add-form cm-form" onSubmit={handleSubmit} noValidate aria-label="New post">
      <div className="add-form-fields">
        <div className="field">
          <label htmlFor="cm-category">{isCivic ? 'What is the problem?' : 'Type of post'}</label>
          <select id="cm-category" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">Choose…</option>
            {CATEGORIES[board].map((option) => (
              <option key={option.id} value={option.id}>
                {option.emoji} {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="cm-district">{isCivic ? 'District' : 'District (optional)'}</label>
          <select id="cm-district" value={district} onChange={(event) => setDistrict(event.target.value)}>
            <option value="">{isCivic ? 'Choose…' : 'Anywhere / online'}</option>
            {DISTRICTS.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className="field cm-wide">
          <label htmlFor="cm-title">Title</label>
          <input
            id="cm-title"
            type="text"
            maxLength={100}
            placeholder={
              isCivic ? 'e.g. Deep pothole near Ameerpet metro pillar 1032' : 'e.g. Need old school books for class 8'
            }
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            autoFocus
          />
        </div>
        <div className="field cm-wide">
          <label htmlFor="cm-body">Details</label>
          <textarea
            id="cm-body"
            rows={4}
            maxLength={2000}
            placeholder={
              isCivic
                ? 'What is the danger? Since when? Which side of the road?'
                : 'Explain what you need or offer. Never ask for or send money here.'
            }
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="cm-area">{isCivic ? 'Area / landmark' : 'Area (optional)'}</label>
          <input
            id="cm-area"
            type="text"
            maxLength={100}
            placeholder="e.g. Kukatpally, near KPHB bus stop"
            value={area}
            onChange={(event) => setArea(event.target.value)}
          />
        </div>
        {isCivic && (
          <div className="field">
            <span className="cm-field-label">Exact spot (optional)</span>
            {location ? (
              <p className="cm-located">
                📍 Location added (±{location.accuracy} m). It will be shown on the post.{' '}
                <button type="button" className="button button--ghost" onClick={() => setLocation(null)}>
                  Remove
                </button>
              </p>
            ) : (
              <button
                type="button"
                className="button button--ghost cm-locate"
                onClick={useMyLocation}
                disabled={locating}
              >
                {locating ? 'Finding you…' : '📍 Use my current location'}
              </button>
            )}
          </div>
        )}
        <div className="field cm-wide">
          <span className="cm-field-label">Photo (optional)</span>
          {photo ? (
            <div className="cm-photo-preview">
              <img src={photo.previewUrl} alt="Chosen photo" />
              <button type="button" className="button button--ghost" onClick={() => setPhoto(null)}>
                Remove photo
              </button>
            </div>
          ) : (
            <label className="button button--ghost cm-photo-pick">
              {preparingPhoto ? 'Preparing photo…' : '📷 Add a photo'}
              <input type="file" accept="image/*" className="visually-hidden" onChange={choosePhoto} />
            </label>
          )}
          <p className="cm-hint">Avoid faces and number plates. Hidden location data is removed from the photo.</p>
        </div>
      </div>

      <label className="cm-check">
        <input type="checkbox" checked={showName} onChange={(event) => setShowName(event.target.checked)} />
        Show my first name (otherwise you appear as &quot;Anonymous neighbour&quot;)
      </label>

      {similar?.key === similarKey && similar.items.length > 0 && (
        <div className="cm-similar" role="region" aria-label="Already reported">
          <p>
            <strong>Is it one of these?</strong> {similar.items.length === 1 ? 'This was' : 'These were'} already
            reported. Pressing &quot;Me too&quot; on the existing report shows officials more people are affected.
          </p>
          <ul>
            {similar.items.map(({ post, distanceMeters }) => (
              <li key={post.id}>
                <div>
                  <strong>
                    {categoryOf(post.board, post.category).emoji} {post.title}
                  </strong>
                  <span className="cm-muted">
                    {' '}
                    {[
                      post.area,
                      distanceMeters != null && `about ${distanceMeters} m away`,
                      `${post.meTooCount} me too`,
                      timeAgo(post.createdAt),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                {post.mine ? (
                  <span className="cm-muted">You reported this already</span>
                ) : (
                  <button type="button" className="button button--primary" onClick={() => onMeTooExisting(post)}>
                    👍 {post.meToo ? "I've said me too" : "Me too, it's this one"}
                  </button>
                )}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="button button--ghost"
            onClick={() => handleSubmit(null, { skipDuplicateCheck: true })}
            disabled={sending}
          >
            No, it&apos;s a different problem. Post mine.
          </button>
        </div>
      )}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <div className="add-form-actions">
        <button type="button" className="button button--ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="button button--primary" disabled={sending || preparingPhoto}>
          {sending ? 'Posting…' : 'Post'}
        </button>
      </div>
    </form>
  )
}

export default CommunityPostForm
