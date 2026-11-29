// Local test for the chat room: logs in 4 accounts, opens 4 WebSockets, and checks
// the room rules. Needs the dev stack running (npm run dev). Usage: node scripts/chat-test.js
import WebSocket from 'ws';

const API = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const WS = API.replace(/^http/, 'ws').replace(/\/api\/v1$/, '') + '/ws/chat';
const ORIGIN = process.env.CLIENT_ORIGIN ?? 'http://localhost:5500';

const accounts = [
  { email: 'admin@test.local', password: 'admin-test-123' },
  { email: 'mod@test.local', password: 'mod-test-123' },
  { email: 'player@test.local', password: 'player-test-123' },
  { email: 'chat4@test.local', password: 'chat4-test-123' },
];
const extra = { email: 'chat5@test.local', password: 'chat5-test-123' };

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`);
  if (!ok) failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(account) {
  const post = (path) =>
    fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(account) });
  await post('/auth/register'); // 201 the first time, 409 afterwards; both are fine
  const res = await post('/auth/login');
  if (!res.ok) throw new Error(`login failed for ${account.email}: ${res.status}`);
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('token=')).split(';')[0];
  return { ...account, cookie, name: account.email.split('@')[0] };
}

/** Opens a socket and records everything it receives. */
function connect(user, { origin = ORIGIN, cookie = user.cookie } = {}) {
  return new Promise((resolve) => {
    const headers = { Origin: origin };
    if (cookie) headers.Cookie = cookie;
    const ws = new WebSocket(WS, { headers });
    const c = { user, ws, got: [], closeCode: null, rejected: null };
    ws.on('message', (raw) => c.got.push(JSON.parse(raw)));
    ws.on('close', (code) => (c.closeCode = code));
    ws.on('unexpected-response', (req, res) => { c.rejected = res.statusCode; resolve(c); });
    ws.on('error', () => {});
    ws.on('open', () => resolve(c));
  });
}

const chats = (c) => c.got.filter((m) => m.type === 'chat');
const say = (c, text) => c.ws.send(JSON.stringify({ text }));

const users = [];
for (const a of accounts) users.push(await login(a));
const fifth = await login(extra);

// ---- Access rules ----
const noCookie = await connect(users[0], { cookie: null });
check('no cookie is rejected with 401', noCookie.rejected === 401, noCookie.rejected);
const badOrigin = await connect(users[0], { origin: 'http://evil.example' });
check('wrong Origin is rejected with 403', badOrigin.rejected === 403, badOrigin.rejected);

// ---- Four players join ----
const clients = [];
for (const u of users) clients.push(await connect(u));
await sleep(300);
const lastPresence = (cl) => cl.got.filter((m) => m.type === 'presence').at(-1);
check('all four get a presence list of 4', clients.every((cl) => lastPresence(cl)?.members.length === 4));
check('presence shows short names, not emails',
  clients.every((cl) => lastPresence(cl).members.every((m) => !m.name.includes('@'))));

// ---- Room rules ----
const five = await connect(fifth);
await sleep(300);
check('fifth player is refused (close 4001)', five.closeCode === 4001, five.closeCode);
const dup = await connect(users[0]);
await sleep(300);
check('same account again takes over the seat (old socket closed 4003)', clients[0].closeCode === 4003, clients[0].closeCode);
check('the new connection stays open', dup.ws.readyState === WebSocket.OPEN && dup.closeCode === null);
clients[0] = dup; // the admin is now this connection
check('room still has 4 after the refusal and the takeover', lastPresence(clients[0]).members.length === 4);

// ---- Moderation through the room ----
const [admin, mod, player, chat4] = clients;
say(mod, 'gg that round was close');
await sleep(1100);
say(player, 'you are such an idiot');
await sleep(1100);
say(chat4, 'kys');
await sleep(1500);

check('everyone received 3 messages', clients.every((cl) => chats(cl).length === 3), clients.map((cl) => chats(cl).length));
check('messages arrive in the order sent',
  clients.every((cl) => chats(cl).map((m) => m.name).join() === 'mod,player,chat4'));
const verdicts = (cl) => chats(cl).map((m) => m.decision).join();
check('verdicts are allowed, review, masked', verdicts(admin) === 'allowed,review,masked', verdicts(admin));
check('masked text is asterisks for everyone', clients.every((cl) => chats(cl)[2].text === '***'));
check('review text is shown to the room', chats(admin)[1].text === 'you are such an idiot');

const receipts = clients.map((cl) => chats(cl).filter((m) => m.receipt).map((m) => m.name));
check('only the sender gets a receipt', JSON.stringify(receipts) === '[[],["mod"],["player"],["chat4"]]', JSON.stringify(receipts));
check('no scores or case ids leak to other players',
  clients.every((cl) => chats(cl).every((m) => m.receipt || (!('topScore' in m) && !('caseId' in m) && !('scores' in m)))));
check('the review message got a case id for its sender', chats(player)[1].receipt.caseId > 0);
check('the masked message got a case id for its sender', chats(chat4)[2].receipt.caseId > 0);

// ---- Review case source tag ----
const api = (path, user, init = {}) =>
  fetch(API + path, { ...init, headers: { 'Content-Type': 'application/json', Cookie: user.cookie } }).then((r) => r.json());
await api('/messages/score', users[1], { method: 'POST', body: JSON.stringify({ text: 'direct idiot test' }) });
const cases = await api('/reviews', users[1]);
const fromRoom = cases.find((x) => x.text === 'you are such an idiot');
const direct = cases.find((x) => x.text === 'direct idiot test');
check('a case from the room has source chat_room', fromRoom?.source === 'chat_room', fromRoom?.source);
check('the masked room message is tagged chat_room', cases.find((x) => x.text === 'kys')?.source === 'chat_room');
check('a case from POST /messages/score has source direct', direct?.source === 'direct', direct?.source);

// ---- History ----
const hist = (cl) => cl.got.find((m) => m.type === 'history');
check('the new admin connection got an empty history (joined before any chat)', hist(clients[0])?.messages.length === 0);
const late = await connect(fifth, { cookie: fifth.cookie });
await sleep(300);
check('room is full so a late joiner is refused', late.closeCode === 4001, late.closeCode);
clients[3].ws.close();
await sleep(300);
const late2 = await connect(fifth);
await sleep(300);
check('a late joiner receives the 3 earlier messages', hist(late2)?.messages.length === 3, hist(late2)?.messages.length);
check('history has no scores or receipts',
  hist(late2).messages.every((m) => !m.receipt && !('topScore' in m) && !('caseId' in m)));
check('history keeps masked text masked', hist(late2).messages[2].text === '***');
late2.ws.close();
await sleep(300);

// ---- Limits ----
say(mod, 'one');
say(mod, 'two'); // under 1 s later: should be rate limited
await sleep(500);
check('sending twice within 1 s is rate limited', mod.got.some((m) => m.type === 'error' && /slow down/i.test(m.error)));
say(admin, 'x'.repeat(501));
await sleep(300);
check('a 501-character message is ignored', !chats(admin).some((m) => m.text.length > 500));

// ---- Leaving ----
clients[3].ws.close();
await sleep(300);
check('presence drops to 3 after someone leaves', lastPresence(clients[0]).members.length === 3);
const rejoin = await connect(fifth);
await sleep(300);
check('the freed seat can be taken', rejoin.closeCode === null && rejoin.ws.readyState === WebSocket.OPEN);

for (const cl of [...clients, rejoin]) cl.ws.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
