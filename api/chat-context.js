import { config } from './config.js';

const pendingShadow = new Set();

async function judge({ kind, text, history }) {
  const response = await fetch(`${config.inferenceUrl}/predict/context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, text, history }),
    signal: AbortSignal.timeout(config.contextTimeoutMs),
  });
  if (!response.ok) throw new Error(`context inference returned HTTP ${response.status}`);
  const { score, kind: scoredKind = 'message' } = await response.json();
  if (kind !== scoredKind || typeof score !== 'number' || !(score >= 0 && score <= 1)) {
    throw new Error('context inference returned an invalid kind or score');
  }
  return score;
}

export function shouldRouteContext({ source, history, decision, topScore }) {
  if (source === 'direct') return true;
  return history.length > 0 && decision !== 'masked' && topScore >= 0.4 && topScore < 0.8;
}

export async function contextualDecision(input) {
  const { source, kind, decision } = input;
  const baseline = { decision, contextScore: null };
  const mode = source === 'direct' ? config.postContextMode : config.contextMode;
  if (mode === 'off' || !shouldRouteContext(input)) return baseline;

  async function evaluate() {
    const contextScore = await judge(input);
    const candidate = decision === 'masked' ? 'masked'
      : contextScore >= config.contextThreshold ? 'review' : 'allowed';
    return { decision: candidate, contextScore };
  }

  if (mode === 'shadow') {
    const key = `${source}/${kind}`;
    if (pendingShadow.has(key)) {
      console.info('context shadow skipped: busy', { source, kind });
      return baseline;
    }
    pendingShadow.add(key);
    void evaluate()
      .then((result) => console.info('context shadow', { source, kind, baseline: decision, ...result }))
      .catch((err) => console.warn(`context shadow failed: ${err.message}`))
      .finally(() => pendingShadow.delete(key));
    return baseline;
  }

  try {
    return await evaluate();
  } catch (err) {
    console.warn(`context inference failed: ${err.message}`);
    return baseline;
  }
}
