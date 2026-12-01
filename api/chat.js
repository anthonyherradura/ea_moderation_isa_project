import { WebSocketServer } from 'ws';
import jwt from 'jsonwebtoken';
import { parseCookie } from 'cookie';
import { config } from './config.js';
import { one } from './db.js';
import { addApiCall } from './auth.js';
import { MSG } from './messages.js';
import { moderate } from './moderation.js';

// Multi-player chat room over a WebSocket at /ws/chat. Every message goes through
// the same moderate() pipeline as POST /messages/score before other players see it.
export const MAX_USERS = 4;
const MIN_GAP_MS = 1000;

// One room for now. clients: ws -> user. queue keeps messages in order.
// history holds the last messages in their public form (no scores), so a player who
// joins or comes back sees what was said. It lives in memory and resets on restart.
const HISTORY_SIZE = 50;
const room = { clients: new Map(), queue: Promise.resolve(), history: [] };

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
  // The same account joining again (a second tab, or a page reload whose old socket
  // has not closed yet) takes over the seat instead of being refused.
  for (const [old, u] of room.clients) {
    if (u.id !== user.id) continue;
    room.clients.delete(old);
    send(old, { type: 'error', error: MSG.chatReplaced });
    old.close(4003, 'replaced');
  }
  if (room.clients.size >= MAX_USERS) {
    send(ws, { type: 'error', error: MSG.roomFull(MAX_USERS) });
    return ws.close(4001, 'room full');
  }

  room.clients.set(ws, user);
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  send(ws, { type: 'history', messages: room.history });
  broadcastPresence();

  let lastSent = 0;
  ws.on('message', (raw) => {
    const now = Date.now();
    if (now - lastSent < MIN_GAP_MS) return send(ws, { type: 'error', error: MSG.chatTooFast });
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
        await addApiCall(user); // one API call per chat message, like POST /messages/score
        const history = config.contextMode === 'off' ? [] : room.history
          .filter((message) => message.decision !== 'masked' && message.at <= now && now - message.at <= 30_000)
          .slice(-3)
          .map((message) => ({
            speaker: message.userId === user.id ? 'self' : 'other',
            text: message.text,
          }));
        const r = await moderate(user, 'message', text, 'chat_room', history);
        const base = {
          type: 'chat',
          userId: user.id,
          name: shortName(user.email),
          text: r.displayText,
          decision: r.decision,
          at: Date.now(),
        };
        room.history.push(base);
        if (room.history.length > HISTORY_SIZE) room.history.shift();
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
                    contextScore: r.contextScore,
                    contextSkipped: r.contextSkipped,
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
        send(ws, { type: 'error', error: MSG.chatSendFailed });
      }
    });
  });

  ws.on('close', () => {
    room.clients.delete(ws);
    broadcastPresence();
  });
}
