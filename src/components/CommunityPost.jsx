import { useState } from 'react'
import { SignedOutError } from '../api.js'
import {
  addReply,
  deletePost,
  deleteReply,
  getPost,
  mapUrl,
  photoUrl,
  report,
  setHidden,
  setResolved,
  timeAgo,
  toggleMeToo,
  voteFixed,
} from '../community.js'
import {
  categoryOf,
  FIX_VOTES_TO_CLOSE,
  meTooLabel,
  REPLY_KINDS,
  REPORT_REASONS,
  resolvedLabel,
} from '../communityData.js'

// One post on a board: summary, actions, and (when opened) its replies.
function CommunityPost({ post, token, signedIn, isAdmin, onChange, onRemove, onError }) {
  const [open, setOpen] = useState(false)
  const [replies, setReplies] = useState(null)
  const [busy, setBusy] = useState(false)
  const category = categoryOf(post.board, post.category)

  async function run(action) {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } catch (caught) {
      onError(caught)
    } finally {
      setBusy(false)
    }
  }

  async function toggleReplies() {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    await run(async () => {
      const detail = await getPost(token, post.id)
      setReplies(detail.replies)
    })
  }

  const handleMeToo = () =>
    run(async () => {
      const result = await toggleMeToo(token, post.id)
      onChange({ meToo: result.meToo, meTooCount: result.meTooCount })
    })

  const handleResolved = () =>
    run(async () => {
      const result = await setResolved(token, post.id, !post.resolved)
      onChange({ resolved: result.resolved, resolvedAt: result.resolvedAt, fixVoteCount: result.fixVoteCount })
    })

  const handleFixVote = () =>
    run(async () => {
      const result = await voteFixed(token, post.id)
      onChange({
        fixVote: result.fixVote,
        fixVoteCount: result.fixVoteCount,
        resolved: result.resolved,
        resolvedAt: result.resolvedAt,
      })
    })

  const canVoteFixed = signedIn && post.board === 'civic' && !post.mine && !post.resolved

  const handleDelete = () => {
    if (!window.confirm('Delete this post and its replies?')) return
    run(async () => {
      await deletePost(token, post.id)
      onRemove()
    })
  }

  const handleHide = () =>
    run(async () => {
      await setHidden(token, 'post', post.id, true)
      onRemove()
    })

  async function handleReply(reply) {
    let saved
    try {
      saved = await addReply(token, post.id, reply)
    } catch (caught) {
      if (caught instanceof SignedOutError) onError(caught)
      throw caught
    }
    setReplies((current) => [...(current ?? []), saved])
    onChange({ replyCount: post.replyCount + 1 })
  }

  const handleDeleteReply = (id) =>
    run(async () => {
      await deleteReply(token, id)
      setReplies((current) => current.filter((reply) => reply.id !== id))
      onChange({ replyCount: Math.max(0, post.replyCount - 1) })
    })

  const place = [post.area, post.district].filter(Boolean).join(', ')

  return (
    <li className={`cm-post ${post.resolved ? 'cm-post--resolved' : ''}`}>
      <article aria-labelledby={`post-${post.id}-title`}>
        <div className="cm-post-top">
          <span className="cm-chip">
            <span aria-hidden="true">{category.emoji}</span> {category.label}
          </span>
          {post.resolved && (
            <span className="cm-chip cm-chip--done">
              ✓ {resolvedLabel(post.board)}
              {post.resolvedAt && ` ${timeAgo(post.resolvedAt)}`}
            </span>
          )}
          {!post.resolved && post.fixVoteCount > 0 && (
            <span className="cm-chip cm-chip--pending">
              {post.fixVoteCount} of {FIX_VOTES_TO_CLOSE} say it&apos;s fixed
            </span>
          )}
        </div>

        <div className="cm-post-main">
          <div className="cm-post-text">
            <h3 id={`post-${post.id}-title`}>{post.title}</h3>
            <p className={open ? 'cm-body' : 'cm-body cm-body--clamped'}>{post.body}</p>
            <p className="cm-meta">
              {place && <span>📍 {place}</span>}
              <span>{post.author ?? 'Anonymous neighbour'}</span>
              <time dateTime={post.createdAt}>{timeAgo(post.createdAt)}</time>
            </p>
          </div>
          {post.hasPhoto && (
            <a className="cm-photo" href={photoUrl(post.id)} target="_blank" rel="noopener noreferrer">
              <img
                src={photoUrl(post.id, 'thumb')}
                alt={`Photo for: ${post.title}`}
                loading="lazy"
                decoding="async"
                width="120"
                height="120"
              />
            </a>
          )}
        </div>

        <div className="cm-actions">
          {signedIn ? (
            <button
              type="button"
              className={`cm-action ${post.meToo ? 'cm-action--on' : ''}`}
              aria-pressed={post.meToo}
              onClick={handleMeToo}
              disabled={busy}
            >
              👍 {meTooLabel(post.board)} · {post.meTooCount}
            </button>
          ) : (
            <span className="cm-action cm-action--static">
              👍 {post.meTooCount} {post.board === 'civic' ? 'me too' : 'support'}
            </span>
          )}
          <button type="button" className="cm-action" aria-expanded={open} onClick={toggleReplies}>
            💬 {post.replyCount} {post.replyCount === 1 ? 'reply' : 'replies'}
          </button>
          {post.latitude != null && (
            <a
              className="cm-action"
              href={mapUrl(post.latitude, post.longitude)}
              target="_blank"
              rel="noopener noreferrer"
            >
              🗺️ Map
            </a>
          )}
          {canVoteFixed && (
            <button
              type="button"
              className={`cm-action ${post.fixVote ? 'cm-action--on' : ''}`}
              aria-pressed={post.fixVote}
              onClick={handleFixVote}
              disabled={busy}
              title={`When ${FIX_VOTES_TO_CLOSE} people confirm, the issue is marked fixed`}
            >
              ✅ It&apos;s fixed
            </button>
          )}
          {(post.mine || isAdmin) && (
            <button type="button" className="cm-action" onClick={handleResolved} disabled={busy}>
              {post.resolved ? 'Reopen' : `Mark ${resolvedLabel(post.board).toLowerCase()}`}
            </button>
          )}
          {(post.mine || isAdmin) && (
            <button type="button" className="cm-action cm-action--danger" onClick={handleDelete} disabled={busy}>
              Delete
            </button>
          )}
          {isAdmin && !post.mine && (
            <button type="button" className="cm-action cm-action--danger" onClick={handleHide} disabled={busy}>
              Hide
            </button>
          )}
          {signedIn && !post.mine && <ReportButton onReport={(reason) => report(token, 'post', post.id, reason)} />}
        </div>

        {open && (
          <div className="cm-replies">
            {replies === null ? (
              <p className="cm-muted" role="status">
                Loading replies…
              </p>
            ) : replies.length === 0 ? (
              <p className="cm-muted">No replies yet.</p>
            ) : (
              <ul>
                {replies.map((reply) => (
                  <li key={reply.id} className="cm-reply">
                    <p className="cm-reply-head">
                      <strong>{reply.author ?? 'Anonymous neighbour'}</strong>
                      {reply.kind === 'offer' && <span className="cm-chip cm-chip--offer">🤝 Can help</span>}
                      <time dateTime={reply.createdAt}>{timeAgo(reply.createdAt)}</time>
                    </p>
                    <p className="cm-body">{reply.body}</p>
                    <div className="cm-actions">
                      {(reply.mine || isAdmin) && (
                        <button
                          type="button"
                          className="cm-action cm-action--danger"
                          onClick={() => handleDeleteReply(reply.id)}
                        >
                          Delete
                        </button>
                      )}
                      {signedIn && !reply.mine && (
                        <ReportButton onReport={(reason) => report(token, 'reply', reply.id, reason)} />
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {signedIn ? (
              <ReplyForm postId={post.id} onReply={handleReply} />
            ) : (
              <p className="cm-muted">Sign in with Google to reply.</p>
            )}
          </div>
        )}
      </article>
    </li>
  )
}

function ReplyForm({ postId, onReply }) {
  const [kind, setKind] = useState('suggestion')
  const [body, setBody] = useState('')
  const [showName, setShowName] = useState(false)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    if (body.trim() === '') {
      setError('Please write a reply.')
      return
    }
    setSending(true)
    try {
      await onReply({ kind, body: body.trim(), showName })
      setBody('')
      setError('')
    } catch (caught) {
      setError(caught.message)
    } finally {
      setSending(false)
    }
  }

  return (
    <form className="cm-reply-form" onSubmit={handleSubmit} noValidate>
      <fieldset className="cm-kinds">
        <legend className="visually-hidden">Reply type</legend>
        {REPLY_KINDS.map((option) => (
          <label key={option.id} className="cm-kind">
            <input
              type="radio"
              name={`reply-kind-${postId}`}
              value={option.id}
              checked={kind === option.id}
              onChange={() => setKind(option.id)}
            />
            {option.label}
          </label>
        ))}
      </fieldset>
      <label className="visually-hidden" htmlFor={`reply-${postId}`}>
        Your reply
      </label>
      <textarea
        id={`reply-${postId}`}
        rows={3}
        maxLength={1000}
        placeholder={kind === 'offer' ? 'How can you help? Never ask for or send money.' : 'Your suggestion…'}
        value={body}
        onChange={(event) => setBody(event.target.value)}
      />
      <div className="cm-form-row">
        <label className="cm-check">
          <input type="checkbox" checked={showName} onChange={(event) => setShowName(event.target.checked)} />
          Show my first name
        </label>
        <button type="submit" className="button button--primary" disabled={sending}>
          {sending ? 'Sending…' : 'Reply'}
        </button>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}

function ReportButton({ onReport }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [state, setState] = useState('idle') // idle | sending | sent | failed

  if (state === 'sent') return <span className="cm-muted">Reported. Thank you.</span>

  if (!open)
    return (
      <button type="button" className="cm-action cm-action--quiet" onClick={() => setOpen(true)}>
        Report
      </button>
    )

  async function send() {
    if (!reason) return
    setState('sending')
    try {
      await onReport(reason)
      setState('sent')
    } catch {
      setState('failed')
    }
  }

  return (
    <span className="cm-report">
      <select aria-label="Why are you reporting this?" value={reason} onChange={(e) => setReason(e.target.value)}>
        <option value="">Why?</option>
        {REPORT_REASONS.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
      <button type="button" className="cm-action" onClick={send} disabled={!reason || state === 'sending'}>
        Send report
      </button>
      <button type="button" className="cm-action cm-action--quiet" onClick={() => setOpen(false)}>
        Cancel
      </button>
      {state === 'failed' && <span className="form-error">Could not send. Try again.</span>}
    </span>
  )
}

export default CommunityPost
