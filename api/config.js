import { existsSync } from 'node:fs';

const production = process.env.NODE_ENV === 'production';

// Imported first by every module, so the env file is loaded before anything reads it.
// Values already in the environment win. In production nothing is loaded from disk:
// every setting must come from the host, so a forgotten variable can never fall
// back to the test values in .env.example (e.g. the seed admin password).
if (!production) {
  const envFile = existsSync('.env') ? '.env' : '.env.example';
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

const env = process.env;

function required(name) {
  if (!env[name]) throw new Error(`${name} must be set`);
  return env[name];
}

if (production && (!env.JWT_SECRET || env.JWT_SECRET.length < 32 || env.JWT_SECRET.startsWith('dev-only'))) {
  throw new Error('JWT_SECRET must be set to a real secret (32+ characters) in production');
}

const contextMode = env.CHAT_CONTEXT_MODE ?? 'off';
const postContextMode = env.POST_CONTEXT_MODE ?? 'off';
const contextThreshold = Number(env.CHAT_CONTEXT_THRESHOLD ?? 0.5);
const contextTimeoutMs = Number(env.CHAT_CONTEXT_TIMEOUT_MS ?? 3000);
// Gates on the context model (see contextVerdict in chat-context.js). Interim values
// fit to the demo checkpoint's scores on a handful of cases; tune on held-out data.
const contextAloneAt = {
  message: Number(env.CONTEXT_ALONE_MESSAGE_AT ?? 0.6),
  username: Number(env.CONTEXT_ALONE_USERNAME_AT ?? 0.6),
};
const contextMinLift = Number(env.CONTEXT_MIN_LIFT ?? 0.05);
const contextAnchorAt = Number(env.CONTEXT_ANCHOR_AT ?? 0.55);

if (!['off', 'shadow', 'live'].includes(contextMode)) {
  throw new Error('CHAT_CONTEXT_MODE must be off, shadow, or live');
}
if (!['off', 'shadow', 'live'].includes(postContextMode)) {
  throw new Error('POST_CONTEXT_MODE must be off, shadow, or live');
}
if (!(contextThreshold > 0 && contextThreshold < 1)) {
  throw new Error('CHAT_CONTEXT_THRESHOLD must be between 0 and 1');
}
for (const [name, value] of Object.entries({
  CONTEXT_ALONE_MESSAGE_AT: contextAloneAt.message,
  CONTEXT_ALONE_USERNAME_AT: contextAloneAt.username,
  CONTEXT_ANCHOR_AT: contextAnchorAt,
})) {
  if (!(value > 0 && value < 1)) throw new Error(`${name} must be between 0 and 1`);
}
if (!(contextMinLift >= 0 && contextMinLift < 1)) {
  throw new Error('CONTEXT_MIN_LIFT must be from 0 to below 1');
}
if (!Number.isSafeInteger(contextTimeoutMs) || contextTimeoutMs < 1 || contextTimeoutMs > 5000) {
  throw new Error('CHAT_CONTEXT_TIMEOUT_MS must be an integer from 1 to 5000');
}

export const config = {
  contextMode,
  postContextMode,
  contextThreshold,
  contextTimeoutMs,
  contextAloneAt,
  contextMinLift,
  contextAnchorAt,
  production,
  port: Number(env.PORT ?? 3000),
  clientOrigins: required('CLIENT_ORIGINS').split(',').map((s) => s.trim()),
  jwtSecret: env.JWT_SECRET,
  tokenTtlSeconds: 60 * 60,
  databaseUrl: required('DATABASE_URL'),
  inferenceUrl: required('INFERENCE_URL'),
  inferenceTimeoutMs: 5000,
  reviewThreshold: Number(env.REVIEW_THRESHOLD ?? 0.5),
  freeCalls: Number(env.FREE_CALLS ?? 20),
  // Number of reverse proxies in front of the API (1 on Railway), so the rate
  // limiter sees the real client IP instead of the proxy's.
  trustProxy: Number(env.TRUST_PROXY ?? 0),
  seeds: [
    { email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD, role: 'admin' },
    { email: env.SEED_MODERATOR_EMAIL, password: env.SEED_MODERATOR_PASSWORD, role: 'moderator' },
    { email: env.SEED_USER_EMAIL, password: env.SEED_USER_PASSWORD, role: 'user' },
  ],
};
