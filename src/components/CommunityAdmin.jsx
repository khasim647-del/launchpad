import { useState } from 'react'
import { getHidden, setHidden } from '../community.js'

// Only for admins (emails in the API's Admin:Emails setting): posts and replies that
// were hidden by reports or by an admin, with a button to bring each one back.
function CommunityAdmin({ token, onError, onRestored }) {
  const [hidden, setHiddenItems] = useState(null)

  async function load() {
    try {
      setHiddenItems(await getHidden(token))
    } catch (caught) {
      onError(caught)
    }
  }

  async function restore(type, id) {
    try {
      await setHidden(token, type, id, false)
      setHiddenItems((current) => ({
        posts: type === 'post' ? current.posts.filter((p) => p.id !== id) : current.posts,
        replies: type === 'reply' ? current.replies.filter((r) => r.id !== id) : current.replies,
      }))
      onRestored()
    } catch (caught) {
      onError(caught)
    }
  }

  if (hidden === null)
    return (
      <div className="cm-admin">
        <button type="button" className="button button--ghost" onClick={load}>
          🛡️ Admin: review hidden posts
        </button>
      </div>
    )

  const empty = hidden.posts.length === 0 && hidden.replies.length === 0

  return (
    <div className="cm-admin" aria-label="Hidden posts and replies">
      <div className="cm-form-row">
        <strong>🛡️ Hidden by reports or by an admin</strong>
        <button type="button" className="button button--ghost" onClick={() => setHiddenItems(null)}>
          Close
        </button>
      </div>
      {empty && <p className="cm-muted">Nothing is hidden.</p>}
      <ul>
        {hidden.posts.map((post) => (
          <li key={`p${post.id}`}>
            Post: <strong>{post.title}</strong> — {post.body.slice(0, 140)}{' '}
            <button type="button" className="cm-action" onClick={() => restore('post', post.id)}>
              Restore
            </button>
          </li>
        ))}
        {hidden.replies.map((reply) => (
          <li key={`r${reply.id}`}>
            Reply on post #{reply.postId}: {reply.body.slice(0, 140)}{' '}
            <button type="button" className="cm-action" onClick={() => restore('reply', reply.id)}>
              Restore
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default CommunityAdmin
