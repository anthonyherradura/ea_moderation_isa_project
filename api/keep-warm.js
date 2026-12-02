import { config } from './config.js';

// Calls both models every minute so the inference service stays awake and its weights
// stay in memory. Without this, the first room messages after an idle spell timed out
// on the context model (2 s) while the service woke up. INFERENCE_KEEPWARM_MS=0 turns it off.
const INTERVAL_MS = Number(process.env.INFERENCE_KEEPWARM_MS ?? 60_000);

async function post(path, body) {
  const started = Date.now();
  const res = await fetch(`${config.inferenceUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  await res.arrayBuffer();
  return { path, status: res.status, ms: Date.now() - started };
}

async function ping() {
  try {
    const calls = [await post('/predict', { text: 'hello' })];
    if (config.contextMode !== 'off' || config.postContextMode !== 'off') {
      calls.push(await post('/predict/context', {
        kind: 'message', text: 'hello', history: [{ speaker: 'other', text: 'hi' }],
      }));
    }
    const slow = calls.filter((c) => c.ms > 1000);
    if (slow.length) console.warn('inference keep-warm slow', slow);
  } catch (err) {
    console.warn(`inference keep-warm failed: ${err.message}`);
  }
}

export function startKeepWarm() {
  if (!(INTERVAL_MS > 0)) return;
  void ping();
  setInterval(ping, INTERVAL_MS).unref();
}
