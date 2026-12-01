// User-facing strings, kept out of the route code.
export const MSG = {
  invalidInput: 'Invalid input.',
  emailTaken: 'That email is already registered.',
  badLogin: 'Wrong email or password.',
  notLoggedIn: 'Please log in.',
  forbidden: 'You do not have permission to do that.',
  notFound: 'Not found.',
  loggedOut: 'Logged out.',
  nothingToUpdate: 'Send a decision (moderators) or an appealNote (case owner).',
  alreadyDecided: 'This case has already been overturned.',
  deleted: 'Case deleted.',
  tooManyRequests: 'Too many requests. Try again in a minute.',
  serverError: 'Something went wrong.',
  overFreeLimit: (limit) =>
    `You have used all ${limit} free API calls. Your service will continue, but your free allowance has been exhausted.`,
  inferenceDown: 'The AI model is unavailable, so this was sent to a human moderator.',
  // Chat room (WebSocket) errors.
  chatReplaced: 'You joined from another tab or window.',
  roomFull: (max) => `The room is full (${max} players max).`,
  chatTooFast: 'Slow down a little.',
  chatSendFailed: 'Could not send that message.',
};

// Text for the API docs at /doc/ (api/openapi.js), shown in Swagger UI. Markdown is allowed.
// Error examples in the docs use the MSG strings above, so they always match the API.
export const DOCS = {
  siteTitle: 'Moderation API docs',
  title: 'Player Chat Moderation API',
  intro: (freeCalls, warning) => `Scores chat messages and usernames for toxicity, masks clear violations,
and sends unclear cases to a human review queue. **The AI suggests; a moderator decides.**

**Logging in.** Call \`POST /auth/login\` first (use **Try it out**). The API sets an
HttpOnly cookie named \`token\`, and the browser sends it with every other request
on this page. \`POST /auth/logout\` clears it.

**Usage.** Every request to an endpoint marked with a lock counts as one API call
for the logged-in user, whatever the result, except \`GET /users/me\` (the session
check each page load makes). Register, login, logout, these docs and CORS preflight
(OPTIONS) requests are not counted either. Every counted response has an
\`X-Api-Calls\` header with the caller's new total. Each account gets
${freeCalls} free calls. Once they are used up the API keeps working, and AI
responses include the warning "${warning}"

**Chat room.** Players can also chat over a WebSocket at \`/ws/chat\`. OpenAPI does not
describe WebSockets, so it is not listed here. Each chat message goes through the same
baseline scoring as \`POST /messages/score\` and counts as one API call.

Every endpoint is rate-limited to 120 requests per minute per IP address.`,
  thisServer: 'This server',

  tags: {
    auth: { name: 'Auth', description: 'Accounts and the login cookie' },
    moderation: { name: 'Moderation', description: 'AI scoring (toxic-bert) with the API’s own thresholds' },
    reviews: { name: 'Review cases', description: 'Messages the AI masked or sent to a human' },
    admin: { name: 'Admin', description: 'Usage statistics (admin role only)' },
  },

  // One entry per operation: its summary, description, and response descriptions.
  register: {
    summary: 'Register a player account',
    description: 'Creates an account with the `user` role. Only `email` and `password` are read from the body.',
    created: 'Account created',
    emailTaken: 'That email is already registered',
  },
  login: {
    summary: 'Log in',
    description: 'Checks the email and password and sets the `token` cookie (a JWT, valid for 1 hour).',
    ok: 'Logged in. The response sets the `token` cookie.',
    setCookie: '`token=<JWT>; HttpOnly; Max-Age=3600` (also `Secure; SameSite=None` in production)',
    badLogin: 'Wrong email or password',
  },
  logout: { summary: 'Log out', description: 'Clears the `token` cookie.', ok: 'Logged out' },
  me: {
    summary: 'Current user',
    description: 'Profile, role and API call count. The client calls this on every page load to restore the session, so it is not counted as an API call.',
    ok: 'The logged-in user',
  },
  score: {
    summary: 'Score a chat message',
    description: (reviewThreshold) => `Scores the message with the AI model, then applies the API's thresholds:
- **masked**: a serious label is high, or swearing is aimed at someone. A review case is created and can be appealed.
- **review**: the highest score is at least ${reviewThreshold}. A review case is created for a moderator.
- **allowed**: otherwise.

In live POST mode the second classifier scores the original message and optional history. It selects allowed or review for unmasked messages. If it times out, the baseline decision applies.

If the baseline model is unavailable the message goes to review with a warning, and \`scores\` is null.`,
    ok: 'The decision',
  },
  username: {
    summary: 'Check a username',
    description: 'Scores the name with toxic-bert. In live POST mode a username-trained classifier also scores it under the naming policy. `acceptable` is true only when the final decision is `allowed`.',
    ok: 'The decision',
  },
  listReviews: {
    summary: 'List review cases',
    description: 'Players see their own cases. Moderators and admins see every case. Newest first.',
    ok: 'Review cases',
  },
  getReview: {
    summary: 'Get one review case',
    description: 'A player can only see their own cases (others return 404).',
    ok: 'The case',
  },
  updateReview: {
    summary: 'Decide or appeal a case',
    description: `Send one of:
- \`decision\` (moderators and admins), with an optional \`note\`: **uphold** keeps the AI's decision, **overturn** reverses it.
- \`appealNote\` (the case owner): puts the case back in the queue as pending. A case that was already overturned cannot be appealed (409).`,
    ok: 'The updated case',
    alreadyDecided: 'The case was already overturned',
    decideExample: 'Moderator decision',
    appealExample: 'Player appeal',
  },
  deleteReview: { summary: 'Delete a case', description: 'Allowed for the case owner and for admins.', ok: 'Deleted' },
  stats: {
    summary: 'Usage statistics',
    description: 'Requests per endpoint (all users) and API calls per user. Admin role only.',
    ok: 'Statistics',
  },

  // Shared error responses.
  errors: {
    badInput: 'Invalid input',
    notLoggedIn: 'Missing, invalid or expired login cookie',
    forbidden: 'Your role does not allow this',
    notFound: 'Not found, or not yours to see',
    tooManyRequests: 'Rate limit reached (120 per minute)',
  },

  // Descriptions of the path parameter, the login cookie and schema fields.
  fields: {
    caseId: 'Review case id',
    cookieAuth: 'Set by `POST /auth/login`. On this page the browser sends it for you.',
    validationDetails: 'Which fields failed validation',
    apiCalls: 'Counted API calls so far',
    freeCalls: 'Free calls per account',
    history: 'Optional prior turns, oldest first. Speaker is relative to the author of the target message.',
    contextScore: 'Second-stage policy violation score. Null when no live contextual score was obtained.',
    contextSkipped:
      'Why `contextScore` is null in live mode: `timeout` or `error` for any request; ' +
      '`no_history`, `masked` or `high_score` only in the chat room. Null when scored, or when contextual scoring is off or in shadow mode.',
    scores: 'Baseline toxic-bert probability per label (0 to 1). Null when the model was unavailable.',
    usageApiCalls: 'Counted API calls, including this one',
    displayText: 'The text to show: every character is `*` when masked',
    createdCaseId: 'Review case created (null when allowed)',
    warnings: 'For example, the model was unavailable or the free calls are used up',
    originalText: 'The original text, as typed',
    aiDecision: '`fallback`: the model was unavailable',
    decidedBy: 'Moderator who decided',
    decision: 'Moderators and admins',
    note: 'Optional, with `decision`',
    appealNote: 'Case owner',
  },

  // Sample values used in the request and response examples.
  examples: {
    email: 'john@example.com',
    password: 'correct-horse',
    message: 'gg wp everyone',
    username: 'NightOwl42',
    validationDetail: 'text: Invalid value',
    moderatorNote: 'Friendly banter.',
    appealNote: 'I was quoting the other player.',
  },
};
