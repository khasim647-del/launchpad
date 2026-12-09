// Lists used by the Community tab. Edit these to change labels or helplines.
// Category and district values must match server/Community.cs.

export const BOARDS = [
  { id: 'civic', label: '🚧 Road & civic issues', short: 'Civic issues' },
  { id: 'help', label: '🤝 Help board', short: 'Help board' },
]

export const CATEGORIES = {
  civic: [
    { id: 'pothole', label: 'Pothole', emoji: '🕳️' },
    { id: 'dangerous-road', label: 'Dangerous road / accident spot', emoji: '⚠️' },
    { id: 'no-signboard', label: 'No sign board / speed breaker sign', emoji: '🪧' },
    { id: 'streetlight', label: 'Street light not working', emoji: '💡' },
    { id: 'power', label: 'Power cut / electrical danger', emoji: '⚡' },
    { id: 'water-drainage', label: 'Water / drainage', emoji: '🚰' },
    { id: 'garbage', label: 'Garbage', emoji: '🗑️' },
    { id: 'other', label: 'Other', emoji: '📌' },
  ],
  help: [
    { id: 'need-help', label: 'I need help', emoji: '🙏' },
    { id: 'offer-help', label: 'I can help', emoji: '🤝' },
    { id: 'idea', label: 'Idea looking for support', emoji: '💡' },
  ],
}

export const DISTRICTS = [
  'Adilabad',
  'Bhadradri Kothagudem',
  'Hanumakonda',
  'Hyderabad',
  'Jagtial',
  'Jangaon',
  'Jayashankar Bhupalpally',
  'Jogulamba Gadwal',
  'Kamareddy',
  'Karimnagar',
  'Khammam',
  'Kumuram Bheem Asifabad',
  'Mahabubabad',
  'Mahabubnagar',
  'Mancherial',
  'Medak',
  'Medchal-Malkajgiri',
  'Mulugu',
  'Nagarkurnool',
  'Nalgonda',
  'Narayanpet',
  'Nirmal',
  'Nizamabad',
  'Peddapalli',
  'Rajanna Sircilla',
  'Ranga Reddy',
  'Sangareddy',
  'Siddipet',
  'Suryapet',
  'Vikarabad',
  'Wanaparthy',
  'Warangal',
  'Yadadri Bhuvanagiri',
]

export const REPLY_KINDS = [
  { id: 'suggestion', label: '💬 Suggestion' },
  { id: 'offer', label: '🤝 I can help' },
]

export const REPORT_REASONS = [
  { id: 'spam', label: 'Spam or advertising' },
  { id: 'scam', label: 'Asks for money / looks like a scam' },
  { id: 'abusive', label: 'Abusive or hateful' },
  { id: 'personal-info', label: "Shares someone's phone, address or face" },
  { id: 'false', label: 'False or already fixed' },
  { id: 'other', label: 'Something else' },
]

// Shown on the civic board. Only numbers that are the same across the whole state:
// municipal numbers change often, so we point to the official site instead.
export const HELPLINES = [
  { label: 'Emergency', number: '112' },
  { label: 'Police', number: '100' },
  { label: 'Ambulance', number: '108' },
  { label: 'Power cut, fallen wire, shock risk (TGSPDCL / TGNPDCL)', number: '1912' },
]

// Must match FixVotesToClose in server/Community.cs.
export const FIX_VOTES_TO_CLOSE = 2

export function categoryOf(board, id) {
  return CATEGORIES[board]?.find((category) => category.id === id) ?? { id, label: id, emoji: '📌' }
}

export function resolvedLabel(board) {
  return board === 'civic' ? 'Fixed' : 'Solved'
}

export function meTooLabel(board) {
  return board === 'civic' ? 'Me too' : 'Support'
}
