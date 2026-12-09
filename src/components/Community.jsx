import { useCallback, useEffect, useState } from 'react'
import { SignedOutError } from '../api.js'
import { getCommunityMe, listPosts, toggleMeToo } from '../community.js'
import { BOARDS, CATEGORIES, DISTRICTS, HELPLINES, resolvedLabel } from '../communityData.js'
import CommunityAdmin from './CommunityAdmin.jsx'
import CommunityPost from './CommunityPost.jsx'
import CommunityPostForm from './CommunityPostForm.jsx'

const NO_FILTERS = { category: '', district: '', status: '', sort: 'new', q: '' }

// The Community tab: Telangana road & civic issues, and a help board.
// Anyone can read; posting, replying, "me too" and reporting need Google sign-in.
function Community({ token, signedIn, onSignedOut }) {
  const [board, setBoard] = useState('civic')
  const [filters, setFilters] = useState(NO_FILTERS)
  const [searchText, setSearchText] = useState('')
  const [posts, setPosts] = useState([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  // The query whose first page has arrived; until it matches, the page is loading.
  const [loadedKey, setLoadedKey] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [admin, setAdmin] = useState({ token: null, isAdmin: false })
  const [reloadCount, setReloadCount] = useState(0)

  const fail = useCallback(
    (caught) => {
      if (caught instanceof SignedOutError) onSignedOut()
      setError(caught.message || 'Could not reach the server.')
    },
    [onSignedOut],
  )

  const queryKey = JSON.stringify([token, board, filters, reloadCount])
  const loading = loadedKey !== queryKey
  const isAdmin = token !== null && admin.token === token && admin.isAdmin

  // Load the first page whenever the board, the filters or the signed-in user change.
  useEffect(() => {
    let cancelled = false
    listPosts(token, { board, ...filters, page: 1 })
      .then((result) => {
        if (cancelled) return
        setPosts(result.posts)
        setHasMore(result.hasMore)
        setPage(1)
        setError('')
      })
      .catch((caught) => {
        if (!cancelled) fail(caught)
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(queryKey)
      })
    return () => {
      cancelled = true
    }
  }, [queryKey, token, board, filters, fail])

  // Admins get a button to review hidden posts.
  useEffect(() => {
    if (!token) return
    getCommunityMe(token)
      .then((me) => setAdmin({ token, isAdmin: me.isAdmin }))
      .catch(() => {})
  }, [token])

  async function loadMore() {
    try {
      const result = await listPosts(token, { board, ...filters, page: page + 1 })
      setPosts((current) => [...current, ...result.posts.filter((p) => !current.some((c) => c.id === p.id))])
      setHasMore(result.hasMore)
      setPage(page + 1)
    } catch (caught) {
      fail(caught)
    }
  }

  function switchBoard(id) {
    setBoard(id)
    setShowForm(false)
    setSearchText('')
    setFilters(NO_FILTERS)
  }

  function setFilter(name, value) {
    setFilters((current) => ({ ...current, [name]: value }))
  }

  function handleCreated(post) {
    setShowForm(false)
    setNotice('')
    setPosts((current) => [post, ...current])
  }

  // From the duplicate check: add a "me too" to the existing report instead of posting a copy.
  async function handleMeTooExisting(post) {
    try {
      const result = post.meToo ? {} : await toggleMeToo(token, post.id)
      const updated = { ...post, ...result }
      setPosts((current) => [updated, ...current.filter((p) => p.id !== post.id)])
      setShowForm(false)
      setNotice('Thanks! Your "me too" was added to the existing report. It is shown at the top.')
    } catch (caught) {
      fail(caught)
    }
  }

  const updatePost = (id, changes) =>
    setPosts((current) => current.map((post) => (post.id === id ? { ...post, ...changes } : post)))
  const removePost = (id) => setPosts((current) => current.filter((post) => post.id !== id))

  const categories = CATEGORIES[board]

  return (
    <div className="community">
      <section className="section" aria-labelledby="community-heading">
        <div className="section-header">
          <div>
            <h2 id="community-heading">Community</h2>
            <p className="section-note">
              {board === 'civic'
                ? 'Report potholes, dangerous roads, missing sign boards, dark streets and power problems in Telangana, so neighbours and officials can see them.'
                : 'Ask for help, offer help, or share an idea that needs support. Launchpad never handles money.'}
            </p>
          </div>
          {signedIn && !showForm && (
            <button type="button" className="button button--primary" onClick={() => setShowForm(true)}>
              + {board === 'civic' ? 'Report an issue' : 'New post'}
            </button>
          )}
        </div>

        <div className="cm-boards" role="tablist" aria-label="Boards">
          {BOARDS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={board === item.id}
              className={`cm-board ${board === item.id ? 'cm-board--active' : ''}`}
              onClick={() => switchBoard(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {board === 'civic' ? (
          <aside className="cm-notice" aria-label="Official helplines">
            <p>
              <strong>Danger to life? Call first, then post.</strong> Posting here is not an official complaint.
            </p>
            <ul className="cm-helplines">
              {HELPLINES.map((line) => (
                <li key={line.number}>
                  <a href={`tel:${line.number}`}>{line.number}</a> {line.label}
                </li>
              ))}
              <li>
                Roads, street lights, garbage: your municipality&apos;s official app or website, e.g.{' '}
                <a href="https://www.ghmc.gov.in/" target="_blank" rel="noopener noreferrer">
                  GHMC
                </a>
              </li>
            </ul>
          </aside>
        ) : (
          <aside className="cm-notice cm-notice--warning" aria-label="Stay safe">
            <p>
              <strong>Stay safe.</strong> Launchpad never asks for or handles money. Never send money, UPI payments or
              OTPs to anyone you meet here. Don&apos;t post phone numbers, home addresses or children&apos;s faces. Meet
              in public places.
            </p>
          </aside>
        )}

        {!signedIn && (
          <p className="cm-signin-note">Sign in with Google (top right) to post, reply or say &quot;me too&quot;.</p>
        )}

        {showForm && (
          <CommunityPostForm
            board={board}
            token={token}
            onCreated={handleCreated}
            onMeTooExisting={handleMeTooExisting}
            onCancel={() => setShowForm(false)}
            onSignedOut={onSignedOut}
          />
        )}

        {isAdmin && <CommunityAdmin token={token} onError={fail} onRestored={() => setReloadCount((n) => n + 1)} />}

        <form
          className="cm-filters"
          role="search"
          onSubmit={(event) => {
            event.preventDefault()
            setFilter('q', searchText.trim())
          }}
        >
          <input
            type="search"
            aria-label="Search posts"
            placeholder={board === 'civic' ? 'Search, e.g. Ameerpet' : 'Search posts'}
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            maxLength={100}
          />
          <select
            aria-label="Category"
            value={filters.category}
            onChange={(e) => setFilter('category', e.target.value)}
          >
            <option value="">All {board === 'civic' ? 'issues' : 'posts'}</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.emoji} {category.label}
              </option>
            ))}
          </select>
          <select
            aria-label="District"
            value={filters.district}
            onChange={(e) => setFilter('district', e.target.value)}
          >
            <option value="">All districts</option>
            {DISTRICTS.map((district) => (
              <option key={district} value={district}>
                {district}
              </option>
            ))}
          </select>
          <select aria-label="Status" value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
            <option value="">Open and {resolvedLabel(board).toLowerCase()}</option>
            <option value="open">Open only</option>
            <option value="resolved">{resolvedLabel(board)} only</option>
          </select>
          <select aria-label="Sort" value={filters.sort} onChange={(e) => setFilter('sort', e.target.value)}>
            <option value="new">Newest first</option>
            <option value="top">{board === 'civic' ? 'Most "me too"' : 'Most supported'}</option>
          </select>
          <button type="submit" className="button button--ghost">
            Search
          </button>
        </form>

        {notice && (
          <div className="cm-notice cm-notice--success" role="status">
            <span>{notice}</span>{' '}
            <button type="button" className="button button--ghost" onClick={() => setNotice('')}>
              OK
            </button>
          </div>
        )}

        {error && (
          <div className="account-error" role="alert">
            <span>{error}</span>
            <button type="button" className="button button--ghost" onClick={() => setError('')}>
              Dismiss
            </button>
          </div>
        )}

        {loading ? (
          <p className="empty-message" role="status">
            Loading posts…
          </p>
        ) : posts.length === 0 ? (
          <p className="empty-message">
            {filters === NO_FILTERS
              ? board === 'civic'
                ? 'No issues reported yet. Seen a pothole or a dark street? Be the first to report it.'
                : 'No posts yet. Ask for help or offer some.'
              : 'Nothing matches these filters.'}
          </p>
        ) : (
          <ul className="cm-list">
            {posts.map((post) => (
              <CommunityPost
                key={post.id}
                post={post}
                token={token}
                signedIn={signedIn}
                isAdmin={isAdmin}
                onChange={(changes) => updatePost(post.id, changes)}
                onRemove={() => removePost(post.id)}
                onError={fail}
              />
            ))}
          </ul>
        )}

        {hasMore && !loading && (
          <button type="button" className="button button--ghost show-more" onClick={loadMore}>
            Show more
          </button>
        )}
      </section>
    </div>
  )
}

export default Community
