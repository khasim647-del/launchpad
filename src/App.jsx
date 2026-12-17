import { Suspense, lazy, useEffect, useState } from 'react'
import Header from './components/Header.jsx'
import SearchBox from './components/SearchBox.jsx'
import Bookmarks from './components/Bookmarks.jsx'
import SearchHistory from './components/SearchHistory.jsx'
import TopSites from './components/TopSites.jsx'
import Footer from './components/Footer.jsx'
import { DEFAULT_BOOKMARKS } from './data.js'
import { accountsEnabled, wakeServer } from './api.js'
import { useAccount } from './useAccount.js'
import { buildSearchUrl, loadFromStorage, saveToStorage } from './utils.js'
import { loadVoiceVent } from './voicevent/load.js'

const VoiceVent = lazy(loadVoiceVent)
const VOICE_VENT = '#voice-vent'

// Which page the address points at: the start page, or Voice Vent at #voice-vent.
function useRoute() {
  const [hash, setHash] = useState(() => window.location.hash)
  useEffect(() => {
    const onChange = () => setHash(window.location.hash)
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return hash === VOICE_VENT ? 'voice-vent' : 'home'
}

// Pick the starting theme: the saved one, or the computer's own setting.
function getInitialTheme() {
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches
  return loadFromStorage('mystart-theme', prefersDark ? 'dark' : 'light')
}

function App() {
  const [theme, setTheme] = useState(getInitialTheme)
  const [bookmarks, setBookmarks] = useState(() =>
    loadFromStorage('mystart-bookmarks', DEFAULT_BOOKMARKS),
  )
  const account = useAccount()
  const signedIn = account.user !== null
  const route = useRoute()

  // The free API server sleeps when idle and takes several seconds to wake up.
  // Start waking it now, so signing in is quick when the visitor gets to it.
  useEffect(() => {
    if (accountsEnabled && !signedIn) wakeServer()
  }, [signedIn])

  // Whenever the theme changes, apply it to the page and remember it.
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    saveToStorage('mystart-theme', theme)
  }, [theme])

  // Whenever the bookmarks change, remember them.
  useEffect(() => {
    saveToStorage('mystart-bookmarks', bookmarks)
  }, [bookmarks])

  function toggleTheme() {
    setTheme(theme === 'dark' ? 'light' : 'dark')
  }

  function addBookmark(name, url) {
    const newBookmark = { id: Date.now().toString(), name, url }
    setBookmarks([...bookmarks, newBookmark])
  }

  function deleteBookmark(id) {
    setBookmarks(bookmarks.filter((bookmark) => bookmark.id !== id))
  }

  function searchAgain(engine, query) {
    window.open(buildSearchUrl(engine, query), '_blank', 'noopener,noreferrer')
    account.recordSearch(engine, query)
  }

  if (route === 'voice-vent') {
    return (
      <Suspense fallback={<div className="vv-loading" role="status">Opening the void…</div>}>
        <VoiceVent />
      </Suspense>
    )
  }

  return (
    <div className="app">
      <Header
        theme={theme}
        onToggleTheme={toggleTheme}
        accountsEnabled={accountsEnabled}
        user={account.user}
        signingIn={account.signingIn}
        onSignIn={account.signIn}
        onSignOut={account.signOut}
      />

      {account.error && (
        <div className="account-error" role="alert">
          <span>{account.error}</span>
          <button type="button" className="button button--ghost" onClick={account.dismissError}>
            Dismiss
          </button>
        </div>
      )}

      <main className="main">
        <SearchBox onSearch={account.recordSearch} />
        <Bookmarks bookmarks={bookmarks} onAdd={addBookmark} onDelete={deleteBookmark} />

        {account.user && (
          <>
            <Bookmarks
              id="private"
              title="🔒 My private bookmarks"
              note="Only you can see these. They follow your Google account to any device."
              emptyMessage="Nothing here yet. Add websites only you should see."
              bookmarks={account.privateLinks}
              loading={account.loading}
              onAdd={account.addPrivateLink}
              onDelete={account.deletePrivateLink}
            />
            <SearchHistory
              history={account.history}
              loading={account.loading}
              onSearchAgain={searchAgain}
              onDelete={account.deleteSearch}
              onClear={account.clearHistory}
            />
          </>
        )}

        {accountsEnabled && !account.user && (
          <p className="empty-message">
            Sign in with Google to get your own private bookmarks and search history.
          </p>
        )}

        <TopSites />
      </main>

      <Footer />
    </div>
  )
}

export default App
