// Scores the held-out probes against the context model at INFERENCE_URL, two ways:
// "plain" = the model's with-history score at CHAT_CONTEXT_THRESHOLD, and "gated" = the
// API's live decision (contextualDecision, with the gate in chat-context.js).
// Usage: CHAT_CONTEXT_MODE=live POST_CONTEXT_MODE=live INFERENCE_URL=... \
//        node eval/probe-context.mjs [eval/context-probes.jsonl]
import { readFile } from 'node:fs/promises';
import { config } from '../api/config.js';
import { contextualDecision } from '../api/chat-context.js';
import { decide, normalizeForModel } from '../api/decide.js';
import { predict } from '../api/inference.js';

const path = process.argv[2] ?? new URL('./context-probes.jsonl', import.meta.url);
const probes = (await readFile(path, 'utf8')).split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));

async function plainScore({ kind, text, history }) {
  const res = await fetch(`${config.inferenceUrl}/predict/context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind, text: normalizeForModel(text),
      history: history.map((h) => ({ ...h, text: normalizeForModel(h.text) })),
    }),
  });
  return (await res.json()).score;
}

const rows = [];
const wrong = { plain: 0, gated: 0, baseline: 0 };
for (const { kind = 'message', source, text, history = [], violation } of probes) {
  const scores = await predict(normalizeForModel(text));
  const { decision, topScore } = decide(text, scores, config.reviewThreshold);
  const score = await plainScore({ kind, text, history });
  const plain = decision === 'masked' ? 'masked' : score >= config.contextThreshold ? 'review' : 'allowed';
  const gated = (await contextualDecision({ source, kind, text, history, decision, topScore })).decision;
  const mark = (d, k) => {
    const ok = (d !== 'allowed') === violation;
    if (!ok) wrong[k]++;
    return ok ? d : `${d} ✗`;
  };
  rows.push({
    want: violation ? 'flag' : 'allow',
    text: (kind === 'username' ? '@' : '') + text.slice(0, 34),
    hist: history.length ? history.at(-1).text.slice(0, 26) : '',
    bert: mark(decision, 'baseline'),
    ctx: +score.toFixed(2),
    plain: mark(plain, 'plain'),
    gated: mark(gated, 'gated'),
  });
}
console.table(rows);
console.log(`wrong of ${probes.length}: toxic-bert alone ${wrong.baseline}, plain context ${wrong.plain}, gated ${wrong.gated}`);
