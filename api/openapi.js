// OpenAPI 3 description of the REST API, served with Swagger UI at /doc/.
// Keep it in step with the routes in auth.js, moderation.js and index.js.
import { config } from './config.js';

const LABELS = ['toxic', 'severe_toxic', 'obscene', 'threat', 'insult', 'identity_hate'];

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema, example) => ({ 'application/json': { schema, ...(example && { example }) } });
const ok = (description, schema, example) => ({ description, content: json(schema, example) });
const err = (name) => ({ $ref: `#/components/responses/${name}` });

const idPath = {
  name: 'id',
  in: 'path',
  required: true,
  description: 'Review case id',
  schema: { type: 'integer', minimum: 1 },
};

const errorResponse = (description, example) => ({
  description,
  content: json(ref('Error'), { error: example }),
});

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Player Chat Moderation API',
    version: '1.0.0',
    description: `Scores chat messages and usernames for toxicity, masks clear violations,
and sends unclear cases to a human review queue. **The AI suggests; a moderator decides.**

**Logging in.** Call \`POST /auth/login\` first (use **Try it out**). The API sets an
HttpOnly cookie named \`token\`, and the browser sends it with every other request
on this page. \`POST /auth/logout\` clears it.

**Usage.** Every request to an endpoint marked with a lock counts as one API call
for the logged-in user, whatever the result. Register, login, logout, these docs and
CORS preflight (OPTIONS) requests are not counted. Every counted response has an
\`X-Api-Calls\` header with the caller's new total. Each account gets
${config.freeCalls} free calls. Once they are used up the API keeps working, and AI
responses include the warning "You have used all ${config.freeCalls} free API calls.
Your service will continue, but your free allowance has been exhausted."

**Chat room.** Players can also chat over a WebSocket at \`/ws/chat\`. OpenAPI does not
describe WebSockets, so it is not listed here. Each chat message goes through the same
scoring as \`POST /messages/score\` and counts as one API call.

Every endpoint is rate-limited to 120 requests per minute per IP address.`,
  },
  servers: [{ url: '/api/v1', description: 'This server' }],
  tags: [
    { name: 'Auth', description: 'Accounts and the login cookie' },
    { name: 'Moderation', description: 'AI scoring (toxic-bert) with the API’s own thresholds' },
    { name: 'Review cases', description: 'Messages the AI masked or sent to a human' },
    { name: 'Admin', description: 'Usage statistics (admin role only)' },
  ],
  security: [{ cookieAuth: [] }],
  paths: {
    '/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a player account',
        description: 'Creates an account with the `user` role. Only `email` and `password` are read from the body.',
        security: [],
        requestBody: {
          required: true,
          content: json(ref('RegisterBody'), { email: 'john@example.com', password: 'correct-horse' }),
        },
        responses: {
          201: ok('Account created', ref('NewUser'), { id: 7, email: 'john@example.com', role: 'user' }),
          400: err('BadInput'),
          409: errorResponse('That email is already registered', 'That email is already registered.'),
          429: err('TooManyRequests'),
        },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Log in',
        description: 'Checks the email and password and sets the `token` cookie (a JWT, valid for 1 hour).',
        security: [],
        requestBody: {
          required: true,
          content: json(ref('LoginBody'), { email: 'john@example.com', password: 'correct-horse' }),
        },
        responses: {
          200: {
            description: 'Logged in. The response sets the `token` cookie.',
            headers: {
              'Set-Cookie': {
                description: '`token=<JWT>; HttpOnly; Max-Age=3600` (also `Secure; SameSite=None` in production)',
                schema: { type: 'string' },
              },
            },
            content: json(ref('Profile')),
          },
          400: err('BadInput'),
          401: errorResponse('Wrong email or password', 'Wrong email or password.'),
          429: err('TooManyRequests'),
        },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Log out',
        description: 'Clears the `token` cookie.',
        security: [],
        responses: {
          200: ok('Logged out', ref('Message'), { message: 'Logged out.' }),
          429: err('TooManyRequests'),
        },
      },
    },
    '/users/me': {
      get: {
        tags: ['Auth'],
        summary: 'Current user',
        description: 'Profile, role and API call count. The count includes this request.',
        responses: {
          200: ok('The logged-in user', ref('Profile'), {
            id: 7,
            email: 'john@example.com',
            role: 'user',
            apiCalls: 3,
            freeCalls: config.freeCalls,
          }),
          401: err('NotLoggedIn'),
          429: err('TooManyRequests'),
        },
      },
    },
    '/messages/score': {
      post: {
        tags: ['Moderation'],
        summary: 'Score a chat message',
        description: `Scores the message with the AI model, then applies the API's thresholds:
- **masked**: a serious label is high, or swearing is aimed at someone. A review case is created and can be appealed.
- **review**: the highest score is at least ${config.reviewThreshold}. A review case is created for a moderator.
- **allowed**: otherwise.

If the model is unavailable the message goes to review with a warning, and \`scores\` is null.`,
        requestBody: {
          required: true,
          content: json(ref('ScoreBody'), { text: 'gg wp everyone' }),
        },
        responses: {
          200: ok('The decision', ref('ScoreResult'), {
            decision: 'allowed',
            displayText: 'gg wp everyone',
            topLabel: 'toxic',
            topScore: 0.0012,
            scores: { toxic: 0.0012, severe_toxic: 0.0001, obscene: 0.0002, threat: 0.0001, insult: 0.0002, identity_hate: 0.0001 },
            caseId: null,
            usage: { apiCalls: 4, freeCalls: config.freeCalls },
            warnings: [],
          }),
          400: err('BadInput'),
          401: err('NotLoggedIn'),
          429: err('TooManyRequests'),
        },
      },
    },
    '/usernames/check': {
      post: {
        tags: ['Moderation'],
        summary: 'Check a username',
        description: 'Same scoring as `/messages/score`. `acceptable` is true only when the decision is `allowed`.',
        requestBody: {
          required: true,
          content: json(ref('UsernameBody'), { username: 'NightOwl42' }),
        },
        responses: {
          200: ok('The decision', ref('UsernameResult')),
          400: err('BadInput'),
          401: err('NotLoggedIn'),
          429: err('TooManyRequests'),
        },
      },
    },
    '/reviews': {
      get: {
        tags: ['Review cases'],
        summary: 'List review cases',
        description: 'Players see their own cases. Moderators and admins see every case. Newest first.',
        responses: {
          200: ok('Review cases', { type: 'array', items: ref('ReviewCase') }),
          401: err('NotLoggedIn'),
          429: err('TooManyRequests'),
        },
      },
    },
    '/reviews/{id}': {
      parameters: [idPath],
      get: {
        tags: ['Review cases'],
        summary: 'Get one review case',
        description: 'A player can only see their own cases (others return 404).',
        responses: {
          200: ok('The case', ref('ReviewCase')),
          400: err('BadInput'),
          401: err('NotLoggedIn'),
          404: err('NotFound'),
          429: err('TooManyRequests'),
        },
      },
      patch: {
        tags: ['Review cases'],
        summary: 'Decide or appeal a case',
        description: `Send one of:
- \`decision\` (moderators and admins), with an optional \`note\`: **uphold** keeps the AI's decision, **overturn** reverses it.
- \`appealNote\` (the case owner): puts the case back in the queue as pending. A case that was already overturned cannot be appealed (409).`,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: ref('ReviewUpdate'),
              examples: {
                decide: { summary: 'Moderator decision', value: { decision: 'overturn', note: 'Friendly banter.' } },
                appeal: { summary: 'Player appeal', value: { appealNote: 'I was quoting the other player.' } },
              },
            },
          },
        },
        responses: {
          200: ok('The updated case', ref('ReviewCase')),
          400: err('BadInput'),
          401: err('NotLoggedIn'),
          403: err('Forbidden'),
          404: err('NotFound'),
          409: errorResponse('The case was already overturned', 'This case has already been overturned.'),
          429: err('TooManyRequests'),
        },
      },
      delete: {
        tags: ['Review cases'],
        summary: 'Delete a case',
        description: 'Allowed for the case owner and for admins.',
        responses: {
          200: ok('Deleted', ref('Message'), { message: 'Case deleted.' }),
          400: err('BadInput'),
          401: err('NotLoggedIn'),
          403: err('Forbidden'),
          404: err('NotFound'),
          429: err('TooManyRequests'),
        },
      },
    },
    '/admin/stats': {
      get: {
        tags: ['Admin'],
        summary: 'Usage statistics',
        description: 'Requests per endpoint (all users) and API calls per user. Admin role only.',
        responses: {
          200: ok('Statistics', ref('Stats'), {
            endpoints: [{ method: 'POST', endpoint: '/api/v1/messages/score', requests: 42 }],
            users: [{ id: 7, email: 'john@example.com', role: 'user', apiCalls: 12 }],
          }),
          401: err('NotLoggedIn'),
          403: err('Forbidden'),
          429: err('TooManyRequests'),
        },
      },
    },
  },
  components: {
    securitySchemes: {
      cookieAuth: {
        type: 'apiKey',
        in: 'cookie',
        name: 'token',
        description: 'Set by `POST /auth/login`. On this page the browser sends it for you.',
      },
    },
    responses: {
      BadInput: {
        description: 'Invalid input',
        content: json(ref('Error'), { error: 'Invalid input.', details: ['text: Invalid value'] }),
      },
      NotLoggedIn: errorResponse('Missing, invalid or expired login cookie', 'Please log in.'),
      Forbidden: errorResponse('Your role does not allow this', 'You do not have permission to do that.'),
      NotFound: errorResponse('Not found, or not yours to see', 'Not found.'),
      TooManyRequests: errorResponse('Rate limit reached (120 per minute)', 'Too many requests. Try again in a minute.'),
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string' },
          details: { type: 'array', items: { type: 'string' }, description: 'Which fields failed validation' },
        },
      },
      Message: {
        type: 'object',
        required: ['message'],
        properties: { message: { type: 'string' } },
      },
      RegisterBody: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email', maxLength: 254 },
          password: { type: 'string', minLength: 8, maxLength: 72 },
        },
      },
      LoginBody: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email', maxLength: 254 },
          password: { type: 'string', minLength: 1, maxLength: 72 },
        },
      },
      NewUser: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          email: { type: 'string', format: 'email' },
          role: { type: 'string', enum: ['user'] },
        },
      },
      Role: { type: 'string', enum: ['user', 'moderator', 'admin'] },
      Profile: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          email: { type: 'string', format: 'email' },
          role: ref('Role'),
          apiCalls: { type: 'integer', description: 'Counted API calls so far' },
          freeCalls: { type: 'integer', description: 'Free calls per account' },
        },
      },
      ScoreBody: {
        type: 'object',
        required: ['text'],
        properties: { text: { type: 'string', minLength: 1, maxLength: 500 } },
      },
      UsernameBody: {
        type: 'object',
        required: ['username'],
        properties: { username: { type: 'string', minLength: 3, maxLength: 20 } },
      },
      Scores: {
        type: 'object',
        nullable: true,
        description: 'Model probability per label (0 to 1). Null when the model was unavailable.',
        properties: Object.fromEntries(LABELS.map((l) => [l, { type: 'number', minimum: 0, maximum: 1 }])),
      },
      Usage: {
        type: 'object',
        properties: {
          apiCalls: { type: 'integer', description: 'Counted API calls, including this one' },
          freeCalls: { type: 'integer' },
        },
      },
      Decision: { type: 'string', enum: ['allowed', 'review', 'masked'] },
      ScoreResult: {
        type: 'object',
        properties: {
          decision: ref('Decision'),
          displayText: { type: 'string', description: 'The text to show: every character is `*` when masked' },
          topLabel: { type: 'string', enum: LABELS, nullable: true },
          topScore: { type: 'number', nullable: true },
          scores: ref('Scores'),
          caseId: { type: 'integer', nullable: true, description: 'Review case created (null when allowed)' },
          usage: ref('Usage'),
          warnings: {
            type: 'array',
            items: { type: 'string' },
            description: 'For example, the model was unavailable or the free calls are used up',
          },
        },
      },
      UsernameResult: {
        type: 'object',
        properties: {
          decision: ref('Decision'),
          acceptable: { type: 'boolean' },
          topLabel: { type: 'string', enum: LABELS, nullable: true },
          topScore: { type: 'number', nullable: true },
          scores: ref('Scores'),
          caseId: { type: 'integer', nullable: true },
          usage: ref('Usage'),
          warnings: { type: 'array', items: { type: 'string' } },
        },
      },
      ReviewCase: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          userId: { type: 'integer' },
          userEmail: { type: 'string', format: 'email' },
          kind: { type: 'string', enum: ['message', 'username'] },
          source: { type: 'string', enum: ['direct', 'chat_room'] },
          text: { type: 'string', description: 'The original text, as typed' },
          aiDecision: {
            type: 'string',
            enum: ['review', 'masked', 'fallback'],
            description: '`fallback`: the model was unavailable',
          },
          topLabel: { type: 'string', enum: LABELS, nullable: true },
          topScore: { type: 'number', nullable: true },
          status: { type: 'string', enum: ['pending', 'upheld', 'overturned'] },
          appealNote: { type: 'string', nullable: true },
          decisionNote: { type: 'string', nullable: true },
          decidedBy: { type: 'string', format: 'email', nullable: true, description: 'Moderator who decided' },
          decidedAt: { type: 'string', format: 'date-time', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      ReviewUpdate: {
        type: 'object',
        properties: {
          decision: { type: 'string', enum: ['uphold', 'overturn'], description: 'Moderators and admins' },
          note: { type: 'string', maxLength: 500, description: 'Optional, with `decision`' },
          appealNote: { type: 'string', minLength: 1, maxLength: 500, description: 'Case owner' },
        },
      },
      Stats: {
        type: 'object',
        properties: {
          endpoints: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                method: { type: 'string' },
                endpoint: { type: 'string' },
                requests: { type: 'integer' },
              },
            },
          },
          users: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'integer' },
                email: { type: 'string', format: 'email' },
                role: ref('Role'),
                apiCalls: { type: 'integer' },
              },
            },
          },
        },
      },
    },
  },
};
