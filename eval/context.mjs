// Replay adjudicated room messages, direct messages, or usernames through live scoring.
import { readFile } from 'node:fs/promises';
import { config } from '../api/config.js';
import { contextualDecision, shouldRouteContext } from '../api/chat-context.js';
import { decide, normalizeForModel } from '../api/decide.js';
import { predict } from '../api/inference.js';

const path = process.argv[2];
if (!path) throw new Error('Usage: node eval/context.mjs <held-out.jsonl>');

function parseRow(line) {
  const { kind = 'message', text, history = [], violation, source = kind === 'username' ? 'direct' : 'chat_room' } = JSON.parse(line);
  if (!['message', 'username'].includes(kind) || !['chat_room', 'direct'].includes(source)) {
    throw new Error('Invalid evaluation kind or source');
  }
  if (typeof violation !== 'boolean' || typeof text !== 'string' || !text.trim() || !Array.isArray(history) || history.length > 3) {
    throw new Error('Each row needs target text, a boolean violation, and at most three history turns');
  }
  if (kind === 'username' && (source !== 'direct' || history.length)) {
    throw new Error('Username rows must be direct and have no history');
  }
  const direct = source === 'direct';
  if ((direct ? config.postContextMode : config.contextMode) !== 'live') {
    throw new Error(`Set ${direct ? 'POST_CONTEXT_MODE' : 'CHAT_CONTEXT_MODE'}=live to evaluate ${source} rows`);
  }
  return { kind, text, history, violation, source };
}

const rows = (await readFile(path, 'utf8')).split(/\r?\n/).filter((line) => line.trim()).map(parseRow);
if (!rows.some((row) => row.violation === true) || !rows.some((row) => row.violation === false)) {
  throw new Error('Evaluation requires benign and violating messages');
}

const counts = {
  benign: 0, violations: 0, routed: 0, contextScored: 0, contextFallbacks: 0,
  routedBaselineFP: 0, routedBaselineFN: 0,
};
const baseline = { tp: 0, fp: 0 };
const candidate = { tp: 0, fp: 0 };
const latencies = [];
for (const row of rows) {
  const { text, history, violation, kind, source } = row;
  const start = performance.now();
  const scores = await predict(normalizeForModel(text));
  const { decision, topScore } = decide(text, scores, config.reviewThreshold);
  const input = { text, history, decision, topScore, kind, source };
  const { decision: outcome, contextScore } = await contextualDecision(input);
  latencies.push(performance.now() - start);
  counts[violation ? 'violations' : 'benign']++;
  if (decision !== 'allowed') baseline[violation ? 'tp' : 'fp']++;
  if (outcome !== 'allowed') candidate[violation ? 'tp' : 'fp']++;
  if (shouldRouteContext(input)) {
    counts.routed++;
    counts[contextScore === null ? 'contextFallbacks' : 'contextScored']++;
    // A direct request receives a contextual score even when its mask is binding.
    if (!violation && decision === 'review') counts.routedBaselineFP++;
    if (violation && decision === 'allowed') counts.routedBaselineFN++;
  }
}

latencies.sort((a, b) => a - b);
const summary = ({ tp, fp }) => ({
  recall: tp / counts.violations,
  falseInterventionsPer1000Benign: 1000 * fp / counts.benign,
});
console.log(JSON.stringify({
  counts,
  baseline: summary(baseline),
  candidate: summary(candidate),
  eligibleBaselineFalsePositives: [counts.routedBaselineFP, baseline.fp],
  eligibleBaselineFalseNegatives: [counts.routedBaselineFN, counts.violations - baseline.tp],
  sequentialScoringP95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
}, null, 2));
