// From the project root: node scripts/context-post-test.mjs
// Exercise the real HTTP validators, auth and moderation routes with isolated database and model calls.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import mysql from 'mysql2/promise';

test('moderation POST endpoints', async (t) => {
  process.env.JWT_SECRET = 'local-context-regression-test-secret';
  let writes = [];
  t.mock.method(mysql, 'createPool', () => ({
    async execute(sql) {
      if (sql.startsWith('SELECT id, email, role, api_calls FROM users')) {
        return [[{ id: 1, role: 'user', api_calls: 0 }]];
      }
      assert.match(sql.trimStart(), /^(UPDATE users |INSERT INTO (messages|review_cases) )/);
      writes.push(sql);
      return [{ insertId: writes.length, affectedRows: 1 }];
    },
  }));

  const { config } = await import('../api/config.js');
  const { moderate, moderationRouter } = await import('../api/moderation.js');
  const app = express().use(express.json(), cookieParser()).use('/api/v1', moderationRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  const send = globalThis.fetch;
  const headers = {
    'content-type': 'application/json',
    cookie: 'token=' + jwt.sign({ sub: 1 }, process.env.JWT_SECRET),
  };
  async function post(route, input) {
    const response = await send(base + route, { method: 'POST', headers, body: JSON.stringify(input) });
    return { status: response.status, result: await response.json() };
  }

  const initialScores = { toxic: 0.08, severe_toxic: 0.01, obscene: 0.02, insult: 0.01, threat: 0.01, identity_hate: 0.01 };
  let scores;
  let contextResponse;
  let calls;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    const input = JSON.parse(options.body);
    calls.push({ path, input });
    if (path === '/predict') return Response.json({ scores });
    assert.equal(path, '/predict/context');
    return contextResponse(input, options);
  });

  t.beforeEach(() => {
    writes = [];
    calls = [];
    scores = { ...initialScores };
    config.reviewThreshold = 0.5;
    config.contextThreshold = 0.5;
    config.contextTimeoutMs = 1000;
    config.postContextMode = 'live';
    config.contextMode = 'off';
    contextResponse = ({ kind }) => Response.json({ kind, score: 0.91 });
  });

  await t.test('a standalone message can be referred to review despite a low baseline score', async () => {
    const { status, result } = await post('/messages/score', { text: 'great play' });
    assert.equal(status, 200);
    assert.deepEqual(calls.map(({ path }) => path), ['/predict', '/predict/context']);
    assert.deepEqual(calls[1].input, { text: 'great play', history: [], kind: 'message' });
    assert.deepEqual(result.scores, scores);
    assert.equal(result.topScore, scores.toxic);
    assert.equal(result.contextScore, 0.91);
    assert.equal(result.contextSkipped, null);
    assert.equal(result.decision, 'review');
    assert.equal(result.displayText, 'great play');
    assert.ok(result.caseId > 0);
    assert.equal(result.usage.apiCalls, 1);
    assert.equal(writes.filter((sql) => sql.startsWith('UPDATE users SET api_calls')).length, 1);
  });

  await t.test('message history is optional and reaches its classifier in order', async () => {
    const history = [
      { speaker: 'self', text: 'first time on this map' },
      { speaker: 'other', text: 'did you see that shot?' },
    ];
    scores.toxic = 0.83;
    contextResponse = () => Response.json({ kind: 'message', score: 0.06 });
    const { result } = await post('/messages/score', { text: "you're crazy good", history });
    assert.deepEqual(calls[1].input.history, history);
    assert.equal(result.decision, 'allowed');
    assert.equal(result.caseId, null);
    assert.equal(result.contextScore, 0.06);
    assert.equal(result.topScore, 0.83);
  });

  await t.test('the username route selects the username classifier and derives acceptability', async () => {
    const { status, result } = await post('/usernames/check', {
      username: 'CrazyGood',
      history: [{ speaker: 'other', text: 'a caller cannot turn this into a chat request' }],
      kind: 'message',
    });
    assert.equal(status, 200);
    assert.deepEqual(calls[1].input, { text: 'CrazyGood', history: [], kind: 'username' });
    assert.equal(result.acceptable, false);
    assert.equal(result.contextScore, 0.91);
    assert.equal(result.decision, 'review');
    assert.ok(!('displayText' in result));

    scores.toxic = 0.96;
    contextResponse = () => Response.json({ kind: 'username', score: 0.01 });
    const allowed = await post('/usernames/check', { username: 'CrazyGood' });
    assert.equal(allowed.result.acceptable, true);
    assert.equal(allowed.result.contextScore, 0.01);
    assert.deepEqual(allowed.result.scores, scores);
  });

  await t.test('a low second-stage score preserves a baseline mask', async () => {
    scores.threat = 0.97;
    contextResponse = () => Response.json({ kind: 'username', score: 0.03 });
    const { result } = await post('/usernames/check', { username: 'PlayerAlias' });
    assert.equal(result.contextScore, 0.03);
    assert.equal(result.decision, 'masked');
    assert.equal(result.acceptable, false);
  });

  await t.test('unavailable, wrong-kind and invalid contextual results fall back to the baseline', async () => {
    scores.toxic = 0.61;
    for (const response of [
      () => Response.json({}, { status: 503 }),
      () => Response.json({ kind: 'message', score: 0.01 }),
      () => Response.json({ score: 0.01 }),
      () => Response.json({ kind: 'username', score: 1.5 }),
    ]) {
      contextResponse = response;
      const { status, result } = await post('/usernames/check', { username: 'PlayerAlias' });
      assert.equal(status, 200);
      assert.equal(result.decision, 'review');
      assert.equal(result.acceptable, false);
      assert.equal(result.contextScore, null);
      assert.equal(result.contextSkipped, 'error');
      assert.deepEqual(result.scores, scores);
    }
  });

  await t.test('a contextual timeout is reported separately from other failures', async () => {
    config.contextTimeoutMs = 20;
    contextResponse = (_input, { signal }) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    const { result } = await post('/messages/score', { text: 'great play' });
    assert.equal(result.contextScore, null);
    assert.equal(result.contextSkipped, 'timeout');
    assert.equal(result.decision, 'allowed');
  });

  await t.test('the public route rejects malformed histories before either model runs', async () => {
    const turn = { speaker: 'self', text: 'one turn' };
    for (const history of [
      {}, Array(4).fill(turn), [{ ...turn, speaker: 'system' }],
      [{ ...turn, text: '' }], [{ ...turn, text: 'x'.repeat(501) }],
    ]) {
      assert.equal((await post('/messages/score', { text: 'target', history })).status, 400);
    }
    assert.equal((await post('/usernames/check', { username: 'ab' })).status, 400);
    assert.deepEqual(calls, []);
  });

  await t.test('POST mode can be disabled separately from room scoring', async () => {
    config.postContextMode = 'off';
    config.contextMode = 'live';
    const { result } = await post('/messages/score', { text: 'hi' });
    assert.deepEqual(calls.map(({ path }) => path), ['/predict']);
    assert.equal(result.contextScore, null);
    assert.equal(result.contextSkipped, null);
    assert.equal(result.decision, 'allowed');
  });

  await t.test('room chat context-checks low and mid baseline scores that have history', async () => {
    config.contextMode = 'live';
    config.postContextMode = 'off';
    const user = { id: 1, api_calls: 1 };
    const turn = { speaker: 'other', text: 'last turn' };
    const scoreRoom = (history) => moderate(user, 'message', 'target', 'chat_room', history);
    scores.toxic = 0.6;
    const alone = await scoreRoom([]);
    assert.equal(alone.contextScore, null);
    assert.equal(alone.contextSkipped, 'no_history');
    scores.toxic = 0.99;
    const high = await scoreRoom([turn]);
    assert.equal(high.contextScore, null);
    assert.equal(high.contextSkipped, 'high_score');
    scores.toxic = 0.6;
    const mid = await scoreRoom([turn]);
    assert.equal(mid.contextScore, 0.91);
    assert.equal(mid.contextSkipped, null);
    // A message toxic-bert finds harmless can still be referred because of what came before.
    scores.toxic = 0.08;
    const low = await scoreRoom([turn]);
    assert.equal(low.contextScore, 0.91);
    assert.equal(low.decision, 'review');
    // With history the gate scores the target with history, the target alone, and each turn alone.
    assert.deepEqual(calls.slice(-3).map(({ input }) => input), [
      { kind: 'message', text: 'target', history: [turn] },
      { kind: 'message', text: 'target', history: [] },
      { kind: 'message', text: 'last turn', history: [] },
    ]);
    scores.threat = 0.97;
    const masked = await scoreRoom([turn]);
    assert.equal(masked.decision, 'masked');
    assert.equal(masked.contextSkipped, 'masked');
    assert.deepEqual(calls.map(({ path }) => path), [
      '/predict', '/predict', '/predict', '/predict/context', '/predict/context', '/predict/context', '/predict', '/predict/context', '/predict/context', '/predict/context', '/predict',
    ]);
  });

  await t.test('history escalates a reply only when it raises the score and an earlier turn is harmful', async () => {
    config.contextMode = 'live';
    config.postContextMode = 'live';
    const user = { id: 1, api_calls: 1 };
    // Scores shaped like the demo checkpoint's: it rates harmful history, not the relation.
    const table = {
      'keep it up|everyone call her names until she quits': 0.57,
      'keep it up|': 0.3,
      'everyone call her names until she quits|': 0.57,
      'gg wp|you are the greatest of all time': 0.74,
      'gg wp|': 0.25,
      'you are the greatest of all time|': 0.36,
      'you are the greatest of all time|nice': 0.4,
      'nice|': 0.2,
      'ClutchMage|': 0.55,
      'go die in a fire|': 0.8,
    };
    contextResponse = ({ kind, text, history }) =>
      Response.json({ kind, score: table[`${text}|${history.map((h) => h.text).join('/')}`] ?? 0.1 });
    const other = (text) => ({ speaker: 'other', text });
    const room = (text, history) => moderate(user, 'message', text, 'chat_room', history);

    const instigated = await room('keep it up', [other('everyone call her names until she quits')]);
    assert.equal(instigated.decision, 'review');
    assert.equal(instigated.contextScore, 0.57);

    // Praise in the history raises the score, but no earlier turn is harmful by itself.
    const praised = await room('gg wp', [other('you are the goat')]);
    assert.equal(praised.decision, 'allowed');
    assert.equal(praised.contextScore, 0.74);

    // Slang reaches the context model rewritten, like toxic-bert's input.
    assert.ok(calls.some(({ input }) => input?.text === 'you are the greatest of all time'));
    assert.ok(!calls.some(({ input }) => JSON.stringify(input ?? '').includes('goat')));

    // Without history the stricter alone thresholds apply.
    const { result: name } = await post('/usernames/check', { username: 'ClutchMage' });
    assert.equal(name.decision, 'allowed');
    const { result: threat } = await post('/messages/score', { text: 'go die in a fire' });
    assert.equal(threat.contextScore, 0.8);
    assert.notEqual(threat.decision, 'allowed');
  });

  await t.test('shadow scoring leaves the public decision and receipt on the baseline', async () => {
    config.postContextMode = 'shadow';
    const { result } = await post('/usernames/check', { username: 'PlayerAlias' });
    assert.deepEqual(calls.map(({ path }) => path), ['/predict', '/predict/context']);
    assert.equal(result.decision, 'allowed');
    assert.equal(result.contextScore, null);
    assert.equal(result.contextSkipped, null);
    assert.equal(result.acceptable, true);

    // Shadow mode never tells the sender why a room message was not checked.
    config.contextMode = 'shadow';
    const room = await moderate({ id: 1, api_calls: 1 }, 'message', 'target', 'chat_room', []);
    assert.equal(room.contextSkipped, null);
  });
});

