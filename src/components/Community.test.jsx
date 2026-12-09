import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import Community from './Community.jsx'
import { timeAgo } from '../community.js'

function makePost(overrides = {}) {
  return {
    id: 1,
    board: 'civic',
    category: 'pothole',
    title: 'Deep pothole at Ameerpet',
    body: 'Bikes fall here at night.',
    district: 'Hyderabad',
    area: 'Ameerpet',
    latitude: 17.4375,
    longitude: 78.4483,
    author: null,
    hasPhoto: false,
    resolved: false,
    hidden: false,
    meTooCount: 2,
    replyCount: 0,
    fixVoteCount: 0,
    fixVote: false,
    resolvedAt: null,
    meToo: false,
    mine: false,
    createdAt: new Date().toISOString(),
    ...overrides,
  }
}

// A fake API: `routes` maps "METHOD path-start" to a response body (or a function of the request).
function mockApi(routes) {
  const fetchMock = vi.fn(async (url, options = {}) => {
    const method = options.method ?? 'GET'
    const path = url.replace('http://api.test', '')
    const key = Object.keys(routes).find((route) => {
      const [routeMethod, routePath] = route.split(' ')
      return routeMethod === method && path.startsWith(routePath)
    })
    if (!key) return { ok: false, status: 404, json: async () => null }
    const body = typeof routes[key] === 'function' ? routes[key](path, options) : routes[key]
    return { ok: true, status: 200, json: async () => body }
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function renderCommunity(props = {}) {
  const onSignedOut = vi.fn()
  render(<Community token={null} signedIn={false} onSignedOut={onSignedOut} {...props} />)
  return { onSignedOut }
}

describe('Community', () => {
  it('shows civic issues and the official helplines to everyone', async () => {
    const fetchMock = mockApi({ 'GET /api/community/posts': { posts: [makePost()], hasMore: false } })
    renderCommunity()

    expect(await screen.findByRole('heading', { name: 'Deep pothole at Ameerpet' })).toBeInTheDocument()
    expect(screen.getByText('📍 Ameerpet, Hyderabad')).toBeInTheDocument()
    expect(screen.getByText('Anonymous neighbour')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '1912' })).toHaveAttribute('href', 'tel:1912')
    expect(screen.getByRole('link', { name: /Map/ })).toHaveAttribute(
      'href',
      'https://www.google.com/maps?q=17.4375,78.4483',
    )
    expect(fetchMock.mock.calls[0][0]).toBe('http://api.test/api/community/posts?board=civic&sort=new&page=1')
  })

  it('asks signed-out visitors to sign in and hides the post buttons', async () => {
    mockApi({ 'GET /api/community/posts': { posts: [makePost()], hasMore: false } })
    renderCommunity()

    await screen.findByRole('heading', { name: 'Deep pothole at Ameerpet' })
    expect(screen.getByText(/Sign in with Google \(top right\) to post/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Report an issue/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Me too/ })).not.toBeInTheDocument()
    expect(screen.getByText(/2 me too/)).toBeInTheDocument()
  })

  it('switches to the help board with its money-safety warning', async () => {
    const fetchMock = mockApi({ 'GET /api/community/posts': { posts: [], hasMore: false } })
    renderCommunity()
    await screen.findByText(/No issues reported yet/)

    await userEvent.click(screen.getByRole('tab', { name: /Help board/ }))

    expect(await screen.findByText(/No posts yet/)).toBeInTheDocument()
    expect(screen.getByText(/Never send money, UPI payments or OTPs/)).toBeInTheDocument()
    expect(fetchMock.mock.calls.at(-1)[0]).toContain('board=help')
  })

  it('filters by district', async () => {
    const fetchMock = mockApi({ 'GET /api/community/posts': { posts: [], hasMore: false } })
    renderCommunity()
    await screen.findByText(/No issues reported yet/)

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'District' }), 'Warangal')

    expect(await screen.findByText('Nothing matches these filters.')).toBeInTheDocument()
    expect(fetchMock.mock.calls.at(-1)[0]).toContain('district=Warangal')
  })

  it('lets a signed-in user report an issue', async () => {
    const created = makePost({
      id: 7,
      title: 'No street lights on ORR service road',
      category: 'streetlight',
      mine: true,
    })
    const fetchMock = mockApi({
      'GET /api/community/posts': { posts: [], hasMore: false },
      'GET /api/community/me': { isAdmin: false },
      'GET /api/community/similar': [],
      'POST /api/community/posts': created,
    })
    renderCommunity({ token: 't', signedIn: true })
    await screen.findByText(/No issues reported yet/)

    await userEvent.click(screen.getByRole('button', { name: /Report an issue/ }))
    const form = screen.getByRole('form', { name: 'New post' })
    await userEvent.selectOptions(within(form).getByLabelText('What is the problem?'), 'streetlight')
    await userEvent.selectOptions(within(form).getByLabelText('District'), 'Ranga Reddy')
    await userEvent.type(within(form).getByLabelText('Title'), 'No street lights on ORR service road')
    await userEvent.type(within(form).getByLabelText('Details'), 'Completely dark after 7 pm.')
    await userEvent.click(within(form).getByRole('button', { name: 'Post' }))

    expect(await screen.findByRole('heading', { name: 'No street lights on ORR service road' })).toBeInTheDocument()
    const [, options] = fetchMock.mock.calls.find(([, o]) => o?.method === 'POST')
    expect(JSON.parse(options.body)).toEqual({
      board: 'civic',
      category: 'streetlight',
      title: 'No street lights on ORR service road',
      body: 'Completely dark after 7 pm.',
      district: 'Ranga Reddy',
      area: null,
      latitude: null,
      longitude: null,
      showName: false,
      photo: null,
      thumb: null,
    })
    expect(options.headers.Authorization).toBe('Bearer t')
    expect(screen.getByRole('button', { name: 'Mark fixed' })).toBeInTheDocument()
  })

  it('needs a district before posting a civic issue', async () => {
    mockApi({ 'GET /api/community/posts': { posts: [], hasMore: false }, 'GET /api/community/me': { isAdmin: false } })
    renderCommunity({ token: 't', signedIn: true })
    await screen.findByText(/No issues reported yet/)

    await userEvent.click(screen.getByRole('button', { name: /Report an issue/ }))
    const form = screen.getByRole('form', { name: 'New post' })
    await userEvent.selectOptions(within(form).getByLabelText('What is the problem?'), 'pothole')
    await userEvent.type(within(form).getByLabelText('Title'), 'Pothole')
    await userEvent.type(within(form).getByLabelText('Details'), 'Big one')
    await userEvent.click(within(form).getByRole('button', { name: 'Post' }))

    expect(screen.getByRole('alert')).toHaveTextContent('Pick the district')
  })

  it('says "me too" and shows the new count', async () => {
    mockApi({
      'GET /api/community/posts': { posts: [makePost()], hasMore: false },
      'GET /api/community/me': { isAdmin: false },
      'POST /api/community/posts/1/me-too': { meToo: true, meTooCount: 3 },
    })
    renderCommunity({ token: 't', signedIn: true })

    await userEvent.click(await screen.findByRole('button', { name: /Me too · 2/ }))

    expect(await screen.findByRole('button', { name: /Me too · 3/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('opens replies and sends an offer to help', async () => {
    const fetchMock = mockApi({
      'GET /api/community/posts/1': {
        post: makePost({ board: 'help', category: 'need-help' }),
        replies: [
          {
            id: 5,
            kind: 'suggestion',
            body: 'Try the library.',
            author: 'Sita',
            mine: false,
            createdAt: new Date().toISOString(),
          },
        ],
      },
      'GET /api/community/posts': {
        posts: [makePost({ board: 'help', category: 'need-help', title: 'Need books', replyCount: 1 })],
        hasMore: false,
      },
      'GET /api/community/me': { isAdmin: false },
      'POST /api/community/posts/1/replies': {
        id: 6,
        kind: 'offer',
        body: 'I have class 8 books.',
        author: null,
        mine: true,
        createdAt: new Date().toISOString(),
      },
    })
    renderCommunity({ token: 't', signedIn: true })

    await userEvent.click(await screen.findByRole('button', { name: '💬 1 reply' }))
    expect(await screen.findByText('Try the library.')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('radio', { name: /I can help/ }))
    await userEvent.type(screen.getByLabelText('Your reply'), 'I have class 8 books.')
    await userEvent.click(screen.getByRole('button', { name: 'Reply' }))

    expect(await screen.findByText('I have class 8 books.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '💬 2 replies' })).toBeInTheDocument()
    const [, options] = fetchMock.mock.calls.find(([url]) => url.endsWith('/replies'))
    expect(JSON.parse(options.body)).toEqual({ kind: 'offer', body: 'I have class 8 books.', showName: false })
  })

  it('shows the admin review button only to admins', async () => {
    mockApi({ 'GET /api/community/posts': { posts: [], hasMore: false }, 'GET /api/community/me': { isAdmin: true } })
    renderCommunity({ token: 't', signedIn: true })

    expect(await screen.findByRole('button', { name: /Admin: review hidden posts/ })).toBeInTheDocument()
  })

  async function fillCivicForm(title = 'Pothole at Ameerpet metro') {
    await userEvent.click(screen.getByRole('button', { name: /Report an issue/ }))
    const form = screen.getByRole('form', { name: 'New post' })
    await userEvent.selectOptions(within(form).getByLabelText('What is the problem?'), 'pothole')
    await userEvent.selectOptions(within(form).getByLabelText('District'), 'Hyderabad')
    await userEvent.type(within(form).getByLabelText('Title'), title)
    await userEvent.type(within(form).getByLabelText('Details'), 'Very deep')
    await userEvent.click(within(form).getByRole('button', { name: 'Post' }))
  }

  it('offers "me too" on an existing report instead of posting a duplicate', async () => {
    const existing = makePost({ id: 9, title: 'Deep pothole at Ameerpet metro', meTooCount: 4 })
    const fetchMock = mockApi({
      'GET /api/community/posts': { posts: [], hasMore: false },
      'GET /api/community/me': { isAdmin: false },
      'GET /api/community/similar': [{ post: existing, distanceMeters: 60 }],
      'POST /api/community/posts/9/me-too': { meToo: true, meTooCount: 5 },
    })
    renderCommunity({ token: 't', signedIn: true })
    await screen.findByText(/No issues reported yet/)

    await fillCivicForm()
    const panel = await screen.findByRole('region', { name: 'Already reported' })
    expect(within(panel).getByText(/about 60 m away/)).toBeInTheDocument()

    await userEvent.click(within(panel).getByRole('button', { name: /Me too, it's this one/ }))

    expect(await screen.findByText(/Your "me too" was added/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Me too · 5/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('form', { name: 'New post' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([url, o]) => url.endsWith('/api/community/posts') && o?.method === 'POST')).toBe(
      false,
    )
  })

  it('still posts when the person says it is a different problem', async () => {
    const created = makePost({ id: 10, title: 'Pothole at Ameerpet metro', mine: true })
    mockApi({
      'GET /api/community/posts': { posts: [], hasMore: false },
      'GET /api/community/me': { isAdmin: false },
      'GET /api/community/similar': [{ post: makePost({ id: 9 }), distanceMeters: 150 }],
      'POST /api/community/posts': created,
    })
    renderCommunity({ token: 't', signedIn: true })
    await screen.findByText(/No issues reported yet/)

    await fillCivicForm()
    await userEvent.click(await screen.findByRole('button', { name: /different problem/ }))

    expect(await screen.findByRole('heading', { name: 'Pothole at Ameerpet metro' })).toBeInTheDocument()
  })

  it('lets neighbours confirm an issue is fixed', async () => {
    mockApi({
      'GET /api/community/posts': { posts: [makePost({ fixVoteCount: 1 })], hasMore: false },
      'GET /api/community/me': { isAdmin: false },
      'POST /api/community/posts/1/fixed-vote': {
        fixVote: true,
        fixVoteCount: 2,
        resolved: true,
        resolvedAt: new Date().toISOString(),
      },
    })
    renderCommunity({ token: 't', signedIn: true })

    expect(await screen.findByText("1 of 2 say it's fixed")).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /It's fixed/ }))

    expect(await screen.findByText(/✓ Fixed just now/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /It's fixed/ })).not.toBeInTheDocument()
  })

  it('does not offer "it\'s fixed" on your own post', async () => {
    mockApi({
      'GET /api/community/posts': { posts: [makePost({ mine: true })], hasMore: false },
      'GET /api/community/me': { isAdmin: false },
    })
    renderCommunity({ token: 't', signedIn: true })

    expect(await screen.findByRole('button', { name: 'Mark fixed' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /It's fixed/ })).not.toBeInTheDocument()
  })
})

describe('timeAgo', () => {
  it('describes how long ago something happened', () => {
    const now = Date.parse('2026-12-09T12:00:00Z')

    expect(timeAgo('2026-12-09T11:59:30Z', now)).toBe('just now')
    expect(timeAgo('2026-12-09T11:55:00Z', now)).toBe('5 minutes ago')
    expect(timeAgo('2026-12-06T12:00:00Z', now)).toBe('3 days ago')
  })
})
