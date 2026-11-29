import { WebSocketServer } from 'ws';
import jwt from 'jsonwebtoken';
import { parseCookie } from 'cookie';
import { config } from './config.js';
import { one } from './db.js';
import { moderate } from './moderation.js';

// Multi-player chat room over a WebSocket at /ws/chat. Every message goes through
// the same moderate() pipeline as POST /messages/score before other players see it.
export const MAX_USERS = 4;
const MIN_GAP_MS = 1000;

// One room for now. clients: ws -> user. queue keeps messages in order.
const room = { clients: new Map(), queue: Promise.resolve() };

const shortName = (email) => email.split('@')[0]; // never show full emails to other players
const send = (ws, obj) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(obj));
const members = () => [...room.clients.values()].map((u) => ({ id: u.id, name: shortName(u.email) }));
const broadcastPresence = () =>
  room.clients.forEach((_, ws) => send(ws, { type: 'presence', members: members(), max: MAX_USERS }));

export function attachChat(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });

  server.on('upgrade', async (req, socket, head) => {
    const refuse = (code, text) => {
      socket.write(`HTTP/1.1 ${code} ${text}\r\n\r\n`);
      socket.destroy();
    };

    if (new URL(req.url, 'http://x').pathname !== '/ws/chat') return refuse(404, 'Not Found');
    // CORS does not apply to WebSockets, so without this check any website could
    // open a socket using a logged-in user's cookie.
    if (!config.clientOrigins.includes(req.headers.origin)) return refuse(403, 'Forbidden');

    let user;
    try {
      const { token } = parseCookie(req.headers.cookie ?? '');
      const { sub } = jwt.verify(token, config.jwtSecret);
      user = await one('SELECT id, email, role, api_calls FROM users WHERE id = ?', [sub]);
    } catch {
      // not logged in
    }
    if (!user) return refuse(401, 'Unauthorized');

    wss.handleUpgrade(req, socket, head, (ws) => onConnect(ws, user));
  });

  // Ping every 30 s; drop connections that never answer.
  setInterval(() => {
    room.clients.forEach((_, ws) => {
      if (!ws.isAlive) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
  }, 30_000).unref();
}

function onConnect(ws, user) {
  // Check this first so a second tab gets the accurate message even when the room is full.
  if ([...room.clients.values()].some((u) => u.id === user.id)) {
    send(ws, { type: 'error', error: 'You are already in this room.' });
    return ws.close(4002, 'already joined');
  }
  if (room.clients.size >= MAX_USERS) {
    send(ws, { type: 'error', error: 'The room is full (4 players max).' });
    return ws.close(4001, 'room full');
  }

  room.clients.set(ws, user);
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  broadcastPresence();

  let lastSent = 0;
  ws.on('message', (raw) => {
    const now = Date.now();
    if (now - lastSent < MIN_GAP_MS) return send(ws, { type: 'error', error: 'Slow down a little.' });
    lastSent = now;

    let text;
    try {
      text = String(JSON.parse(raw).text ?? '').trim();
    } catch {
      return;
    }
    if (text.length < 1 || text.length > 500) return;

    // Chain on the room's queue so a slow model call cannot reorder messages.
    room.queue = room.queue.then(async () => {
      try {
        const r = await moderate(user, 'message', text, 'chat_room');
        user.api_calls = r.usage.apiCalls; // keep the in-memory copy current
        const base = {
          type: 'chat',
          userId: user.id,
          name: shortName(user.email),
          text: r.displayText,
          decision: r.decision,
          at: Date.now(),
        };
        for (const [client, u] of room.clients) {
          // Only the sender gets scores, the case number, usage and warnings.
          send(
            client,
            u.id === user.id
              ? {
                  ...base,
                  receipt: {
                    decision: r.decision,
                    topLabel: r.topLabel,
                    topScore: r.topScore,
                    caseId: r.caseId,
                    usage: r.usage,
                    warnings: r.warnings,
                  },
                }
              : base
          );
        }
      } catch (err) {
        console.error('chat moderation failed:', err.message);
        send(ws, { type: 'error', error: 'Could not send that message.' });
      }
    });
  });

  ws.on('close', () => {
    room.clients.delete(ws);
    broadcastPresence();
  });
}
