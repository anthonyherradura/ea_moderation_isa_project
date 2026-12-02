import { config } from './config.js';
import { normalizeForModel } from './decide.js';

const pendingShadow = new Set();

async function judge({ kind, text, history }) {
  // The same slang rewrite toxic-bert gets ("goat" -> "greatest of all time"), for the
  // target and every turn. Raw "you're the goat" scored 0.75 here and, left in the room
  // history, pushed the next harmless messages ("gg wp", "nice shot man") to about 0.7.
  const turns = history.map((turn) => ({ ...turn, text: normalizeForModel(turn.text) }));
  const response = await fetch(`${config.inferenceUrl}/predict/context`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, text: normalizeForModel(text), history: turns }),
    signal: AbortSignal.timeout(config.contextTimeoutMs),
  });
  if (!response.ok) throw new Error(`context inference returned HTTP ${response.status}`);
  const { score, kind: scoredKind = 'message' } = await response.json();
  if (kind !== scoredKind || typeof score !== 'number' || !(score >= 0 && score <= 1)) {
    throw new Error('context inference returned an invalid kind or score');
  }
  return score;
}

/** Why a message does not go to the second stage, or null when it does.
 *  Room messages with a low baseline score are checked too: harmless words can be a
 *  violation in context ("keep it up" after "everyone call her names until she quits").
 *  A baseline mask stands, and at 0.8 or above the message already goes to review. */
export function contextSkipReason({ source, history, decision, topScore }) {
  if (source === 'direct') return null;
  if (decision === 'masked') return 'masked';
  if (topScore >= 0.8) return 'high_score';
  if (history.length === 0) return 'no_history';
  return null;
}

export const shouldRouteContext = (input) => contextSkipReason(input) === null;

/** Returns { decision, contextScore, contextSkipped }. In live mode contextSkipped says
 *  why there is no contextScore; off and shadow modes leave it null. */
export async function contextualDecision(input) {
  const { source, kind, decision } = input;
  const mode = source === 'direct' ? config.postContextMode : config.contextMode;
  const baseline = (contextSkipped = null) => ({ decision, contextScore: null, contextSkipped });
  if (mode === 'off') return baseline();
  const skipped = contextSkipReason(input);
  if (skipped) return baseline(mode === 'live' ? skipped : null);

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
      return baseline();
    }
    pendingShadow.add(key);
    void evaluate()
      .then((result) => console.info('context shadow', { source, kind, baseline: decision, ...result }))
      .catch((err) => console.warn(`context shadow failed: ${err.message}`))
      .finally(() => pendingShadow.delete(key));
    return baseline();
  }

  try {
    return { ...(await evaluate()), contextSkipped: null };
  } catch (err) {
    console.warn(`context inference failed: ${err.message}`);
    return baseline(err.name === 'TimeoutError' ? 'timeout' : 'error');
  }
}
