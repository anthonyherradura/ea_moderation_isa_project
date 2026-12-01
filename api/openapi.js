// OpenAPI 3 description of the REST API, served with Swagger UI at /doc/.
// Keep it in step with the routes in auth.js, moderation.js and index.js.
// All text shown in the docs lives in messages.js (DOCS, and MSG for error messages).
import { config } from './config.js';
import { DOCS, MSG } from './messages.js';

const LABELS = ['toxic', 'severe_toxic', 'obscene', 'threat', 'insult', 'identity_hate'];
const EX = DOCS.examples;
const F = DOCS.fields;

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema, example) => ({ 'application/json': { schema, ...(example && { example }) } });
const ok = (description, schema, example) => ({ description, content: json(schema, example) });
const err = (name) => ({ $ref: `#/components/responses/${name}` });

const idPath = {
  name: 'id',
  in: 'path',
  required: true,
  description: F.caseId,
  schema: { type: 'integer', minimum: 1 },
};

const errorResponse = (description, message) => ({
  description,
  content: json(ref('Error'), { error: message }),
});

const credentialsExample = { email: EX.email, password: EX.password };

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: DOCS.title,
    version: '1.0.0',
    description: DOCS.intro(config.freeCalls, MSG.overFreeLimit(config.freeCalls)),
  },
  servers: [{ url: '/api/v1', description: DOCS.thisServer }],
  tags: Object.values(DOCS.tags),
  security: [{ cookieAuth: [] }],
  paths: {
    '/auth/register': {
      post: {
        tags: [DOCS.tags.auth.name],
        summary: DOCS.register.summary,
        description: DOCS.register.description,
        security: [],
        requestBody: {
          required: true,
          content: json(ref('RegisterBody'), credentialsExample),
        },
        responses: {
          201: ok(DOCS.register.created, ref('NewUser'), { id: 7, email: EX.email, role: 'user' }),
          400: err('BadInput'),
          409: errorResponse(DOCS.register.emailTaken, MSG.emailTaken),
          429: err('TooManyRequests'),
        },
      },
    },
    '/auth/login': {
      post: {
        tags: [DOCS.tags.auth.name],
        summary: DOCS.login.summary,
        description: DOCS.login.description,
        security: [],
        requestBody: {
          required: true,
          content: json(ref('LoginBody'), credentialsExample),
        },
        responses: {
          200: {
            description: DOCS.login.ok,
            headers: {
              'Set-Cookie': { description: DOCS.login.setCookie, schema: { type: 'string' } },
            },
            content: json(ref('Profile')),
          },
          400: err('BadInput'),
          401: errorResponse(DOCS.login.badLogin, MSG.badLogin),
          429: err('TooManyRequests'),
        },
      },
    },
    '/auth/logout': {
      post: {
        tags: [DOCS.tags.auth.name],
        summary: DOCS.logout.summary,
        description: DOCS.logout.description,
        security: [],
        responses: {
          200: ok(DOCS.logout.ok, ref('Message'), { message: MSG.loggedOut }),
          429: err('TooManyRequests'),
        },
      },
    },
    '/users/me': {
      get: {
        tags: [DOCS.tags.auth.name],
        summary: DOCS.me.summary,
        description: DOCS.me.description,
        responses: {
          200: ok(DOCS.me.ok, ref('Profile'), {
            id: 7,
            email: EX.email,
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
        tags: [DOCS.tags.moderation.name],
        summary: DOCS.score.summary,
        description: DOCS.score.description(config.reviewThreshold),
        requestBody: {
          required: true,
          content: json(ref('ScoreBody'), { text: EX.message }),
        },
        responses: {
          200: ok(DOCS.score.ok, ref('ScoreResult'), {
            decision: 'allowed',
            displayText: EX.message,
            topLabel: 'toxic',
            topScore: 0.0012,
            contextScore: null,
            contextSkipped: null,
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
        tags: [DOCS.tags.moderation.name],
        summary: DOCS.username.summary,
        description: DOCS.username.description,
        requestBody: {
          required: true,
          content: json(ref('UsernameBody'), { username: EX.username }),
        },
        responses: {
          200: ok(DOCS.username.ok, ref('UsernameResult')),
          400: err('BadInput'),
          401: err('NotLoggedIn'),
          429: err('TooManyRequests'),
        },
      },
    },
    '/reviews': {
      get: {
        tags: [DOCS.tags.reviews.name],
        summary: DOCS.listReviews.summary,
        description: DOCS.listReviews.description,
        responses: {
          200: ok(DOCS.listReviews.ok, { type: 'array', items: ref('ReviewCase') }),
          401: err('NotLoggedIn'),
          429: err('TooManyRequests'),
        },
      },
    },
    '/reviews/{id}': {
      parameters: [idPath],
      get: {
        tags: [DOCS.tags.reviews.name],
        summary: DOCS.getReview.summary,
        description: DOCS.getReview.description,
        responses: {
          200: ok(DOCS.getReview.ok, ref('ReviewCase')),
          400: err('BadInput'),
          401: err('NotLoggedIn'),
          404: err('NotFound'),
          429: err('TooManyRequests'),
        },
      },
      patch: {
        tags: [DOCS.tags.reviews.name],
        summary: DOCS.updateReview.summary,
        description: DOCS.updateReview.description,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: ref('ReviewUpdate'),
              examples: {
                decide: {
                  summary: DOCS.updateReview.decideExample,
                  value: { decision: 'overturn', note: EX.moderatorNote },
                },
                appeal: { summary: DOCS.updateReview.appealExample, value: { appealNote: EX.appealNote } },
              },
            },
          },
        },
        responses: {
          200: ok(DOCS.updateReview.ok, ref('ReviewCase')),
          400: err('BadInput'),
          401: err('NotLoggedIn'),
          403: err('Forbidden'),
          404: err('NotFound'),
          409: errorResponse(DOCS.updateReview.alreadyDecided, MSG.alreadyDecided),
          429: err('TooManyRequests'),
        },
      },
      delete: {
        tags: [DOCS.tags.reviews.name],
        summary: DOCS.deleteReview.summary,
        description: DOCS.deleteReview.description,
        responses: {
          200: ok(DOCS.deleteReview.ok, ref('Message'), { message: MSG.deleted }),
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
        tags: [DOCS.tags.admin.name],
        summary: DOCS.stats.summary,
        description: DOCS.stats.description,
        responses: {
          200: ok(DOCS.stats.ok, ref('Stats'), {
            endpoints: [{ method: 'POST', endpoint: '/api/v1/messages/score', requests: 42 }],
            users: [{ id: 7, email: EX.email, role: 'user', apiCalls: 12 }],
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
      cookieAuth: { type: 'apiKey', in: 'cookie', name: 'token', description: F.cookieAuth },
    },
    responses: {
      BadInput: {
        description: DOCS.errors.badInput,
        content: json(ref('Error'), { error: MSG.invalidInput, details: [EX.validationDetail] }),
      },
      NotLoggedIn: errorResponse(DOCS.errors.notLoggedIn, MSG.notLoggedIn),
      Forbidden: errorResponse(DOCS.errors.forbidden, MSG.forbidden),
      NotFound: errorResponse(DOCS.errors.notFound, MSG.notFound),
      TooManyRequests: errorResponse(DOCS.errors.tooManyRequests, MSG.tooManyRequests),
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string' },
          details: { type: 'array', items: { type: 'string' }, description: F.validationDetails },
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
          apiCalls: { type: 'integer', description: F.apiCalls },
          freeCalls: { type: 'integer', description: F.freeCalls },
        },
      },
      ScoreBody: {
        type: 'object',
        required: ['text'],
        properties: {
          text: { type: 'string', minLength: 1, maxLength: 500 },
          history: {
            type: 'array', maxItems: 3, description: F.history,
            items: {
              type: 'object', required: ['speaker', 'text'],
              properties: {
                speaker: { type: 'string', enum: ['self', 'other'] },
                text: { type: 'string', minLength: 1, maxLength: 500 },
              },
            },
          },
        },
      },
      UsernameBody: {
        type: 'object',
        required: ['username'],
        properties: { username: { type: 'string', minLength: 3, maxLength: 20 } },
      },
      Scores: {
        type: 'object',
        nullable: true,
        description: F.scores,
        properties: Object.fromEntries(LABELS.map((l) => [l, { type: 'number', minimum: 0, maximum: 1 }])),
      },
      Usage: {
        type: 'object',
        properties: {
          apiCalls: { type: 'integer', description: F.usageApiCalls },
          freeCalls: { type: 'integer' },
        },
      },
      Decision: { type: 'string', enum: ['allowed', 'review', 'masked'] },
      ContextSkipped: {
        type: 'string',
        enum: ['no_history', 'masked', 'high_score', 'timeout', 'error'],
        nullable: true,
        description: F.contextSkipped,
      },
      ScoreResult: {
        type: 'object',
        properties: {
          decision: ref('Decision'),
          displayText: { type: 'string', description: F.displayText },
          topLabel: { type: 'string', enum: LABELS, nullable: true },
          topScore: { type: 'number', nullable: true },
          scores: ref('Scores'),
          contextScore: { type: 'number', minimum: 0, maximum: 1, nullable: true, description: F.contextScore },
          contextSkipped: ref('ContextSkipped'),
          caseId: { type: 'integer', nullable: true, description: F.createdCaseId },
          usage: ref('Usage'),
          warnings: { type: 'array', items: { type: 'string' }, description: F.warnings },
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
          contextScore: { type: 'number', minimum: 0, maximum: 1, nullable: true, description: F.contextScore },
          contextSkipped: ref('ContextSkipped'),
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
          text: { type: 'string', description: F.originalText },
          aiDecision: { type: 'string', enum: ['review', 'masked', 'fallback'], description: F.aiDecision },
          topLabel: { type: 'string', enum: LABELS, nullable: true },
          topScore: { type: 'number', nullable: true },
          status: { type: 'string', enum: ['pending', 'upheld', 'overturned'] },
          appealNote: { type: 'string', nullable: true },
          decisionNote: { type: 'string', nullable: true },
          decidedBy: { type: 'string', format: 'email', nullable: true, description: F.decidedBy },
          decidedAt: { type: 'string', format: 'date-time', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      ReviewUpdate: {
        type: 'object',
        properties: {
          decision: { type: 'string', enum: ['uphold', 'overturn'], description: F.decision },
          note: { type: 'string', maxLength: 500, description: F.note },
          appealNote: { type: 'string', minLength: 1, maxLength: 500, description: F.appealNote },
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
