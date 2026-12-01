// Plain JS client. Every piece of server or user text is rendered with
// textContent (never innerHTML), so stored chat text cannot inject markup.

const $ = (id) => document.getElementById(id);
const page = document.body.dataset.page;
let me = null;
let socket = null;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setStatus(text, isError = false) {
  if (!$('status')) return;
  $('status').textContent = text;
  $('status').className = isError ? 'error' : '';
}

/** Calls the API with the auth cookie. Returns the JSON body, or null on error. */
async function api(method, path, body) {
  setStatus(STR.loading);
  try {
    const res = await fetch(API + path, {
      method,
      credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    // Every counted request (even a rejected one) reports the new total in this header.
    const used = res.headers.get('X-Api-Calls');
    if (used !== null && me) showUsage(Number(used), me.freeCalls);
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401 && me) showLoggedOut();
      setStatus([data.error, ...(data.details ?? [])].join(' '), true);
      return null;
    }
    setStatus('');
    return data;
  } catch {
    setStatus(STR.networkError, true);
    return null;
  }
}

// ---- Session and role routing ----------------------------------------------

function showLoggedOut() {
  me = null;
  sessionStorage.removeItem('inRoom');
  if (typeof socket !== 'undefined' && socket) socket.close();
  if (page !== 'login') location.replace('index.html');
  if ($('auth')) $('auth').hidden = false;
  if ($('app')) $('app').hidden = true;
  if ($('session')) $('session').hidden = true;
}

function showUsage(used, free) {
  const exhausted = used >= free;
  if ($('usage')) {
    $('usage').textContent = STR.usage(used, free);
    $('usage').className = exhausted ? 'error' : '';
  }
  const warning = $('quotaWarning');
  if (warning) {
    // Set the text only when it changes, so screen readers announce it once.
    if (exhausted && warning.textContent !== STR.overFreeLimit(free)) warning.textContent = STR.overFreeLimit(free);
    warning.hidden = !exhausted;
  }
}

function showLoggedIn(user) {
  me = user;

  if (page === 'login') {
    location.replace(user.role === 'admin' ? 'admin.html' : 'player.html');
    return;
  }

  if (page === 'admin' && user.role !== 'admin') {
    location.replace('player.html');
    return;
  }

  if ($('auth')) $('auth').hidden = true;
  if ($('app')) $('app').hidden = false;
  if ($('session')) $('session').hidden = false;
  if ($('who')) $('who').textContent = `${user.email} (${user.role})`;
  showUsage(user.apiCalls, user.freeCalls);

  if ($('adminNav')) $('adminNav').hidden = user.role !== 'admin';
  if ($('chatLog')) $('chatLog').replaceChildren();
  if ($('nameResult')) $('nameResult').textContent = '';
  if ($('nameText')) $('nameText').value = '';
  if ($('chatText')) $('chatText').value = '';

  if ($('roomJoin') && sessionStorage.getItem(IN_ROOM)) joinRoom();

  if (page === 'player') {
    if ($('reviewTitle')) {
      $('reviewTitle').textContent = isModerator() ? STR.reviewTitleAll : STR.reviewTitleMine;
    }
    loadReviews();
  } else if (page === 'admin') {
    loadStats();
  }
}

const isModerator = () => me && (me.role === 'moderator' || me.role === 'admin');
const credentials = () => ({ email: $('email').value, password: $('password').value });

if ($('authForm')) {
  $('authForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const user = await api('POST', '/auth/login', credentials());
    if (user) {
      $('password').value = '';
      showLoggedIn(user);
    }
  });
}

if ($('register')) {
  $('register').addEventListener('click', async () => {
    if (!$('authForm').reportValidity()) return;
    if ($('password').value.length < 8) return setStatus(STR.passwordTooShort, true);
    if (await api('POST', '/auth/register', credentials())) setStatus(STR.registered);
  });
}

if ($('logout')) {
  $('logout').addEventListener('click', async () => {
    await api('POST', '/auth/logout');
    showLoggedOut();
  });
}

// ---- Scoring ---------------------------------------------------------------

function scoreSummary(result) {
  const parts = [STR.decision[result.decision]];
  if (result.topLabel) parts.push(STR.score(result.topLabel, result.topScore));
  if (result.contextScore != null) parts.push(STR.contextScore(result.contextScore));
  else if (STR.contextSkipped[result.contextSkipped]) parts.push(STR.contextSkipped[result.contextSkipped]);
  return parts.concat(result.warnings).join(' · ');
}

if ($('chatForm')) {
  $('chatForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = await api('POST', '/messages/score', { text: $('chatText').value });
    if (!result) return;
    $('chatText').value = '';
    const item = el('li', null, result.decision);
    item.append(el('span', result.displayText), el('small', scoreSummary(result)));
    $('chatLog').prepend(item);
    showUsage(result.usage.apiCalls, result.usage.freeCalls);
    if (result.caseId) loadReviews();
  });
}

// ---- Chat room (WebSocket) -------------------------------------------------

const WS_URL = API.replace(/^http/, 'ws').replace(/\/api\/v1$/, '') + '/ws/chat';

function setRoomUi(joined) {
  $('roomJoin').hidden = joined;
  $('roomLeave').hidden = !joined;
  $('roomForm').hidden = !joined;
  if (!joined) $('roomMembers').textContent = STR.roomEmpty;
}

function addRoomMessage(m) {
  const mine = m.userId === me.id;
  const item = el('li', null, `${m.decision}${mine ? ' mine' : ''}`);
  item.append(el('span', `${mine ? STR.you : m.name}: ${m.text}`));
  if (m.decision !== 'allowed') item.append(el('small', STR.decision[m.decision]));
  if (mine && m.receipt) {
    // Scores and the case number are private to the sender.
    item.append(el('small', scoreSummary(m.receipt), 'priv'));
    showUsage(m.receipt.usage.apiCalls, m.receipt.usage.freeCalls);
    if (m.receipt.caseId) loadReviews();
  }
  $('roomLog').append(item);
  item.scrollIntoView({ block: 'nearest' });
}

// Remembered per tab, so coming back to this page rejoins the room you were in.
const IN_ROOM = 'inRoom';

function joinRoom() {
  if (socket) return;
  const ws = new WebSocket(WS_URL); // the auth cookie is sent automatically
  socket = ws;
  ws.onopen = () => {
    $('roomLog').replaceChildren();
    sessionStorage.setItem(IN_ROOM, '1');
    setRoomUi(true);
    setStatus('');
  };
  ws.onclose = (event) => {
    if (socket === ws) socket = null;
    if (event.code === 4003 || event.code === 4001) sessionStorage.removeItem(IN_ROOM); // replaced or room full
    setRoomUi(false);
  };
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.type === 'history') m.messages.forEach(addRoomMessage);
    else if (m.type === 'chat') addRoomMessage(m);
    else if (m.type === 'presence') $('roomMembers').textContent = STR.members(m.members.map((x) => x.name), m.max);
    else if (m.type === 'error') setStatus(m.error, true);
  };
}

if ($('roomJoin')) {
  $('roomTitle').textContent = STR.roomTitle;
  $('roomJoin').textContent = STR.join;
  $('roomLeave').textContent = STR.leave;
  $('roomSend').textContent = STR.send;
  $('roomText').placeholder = STR.roomPlaceholder;
  setRoomUi(false);

  $('roomJoin').addEventListener('click', joinRoom);

  $('roomLeave').addEventListener('click', () => {
    sessionStorage.removeItem(IN_ROOM); // leaving on purpose: do not rejoin on the next visit
    if (socket) socket.close();
  });

  $('roomForm').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ text: $('roomText').value }));
    $('roomText').value = '';
  });
}

if ($('nameForm')) {
  $('nameForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = await api('POST', '/usernames/check', { username: $('nameText').value });
    if (!result) return;
    $('nameResult').textContent = `${result.acceptable ? STR.nameOk : STR.nameNotOk} (${scoreSummary(result)})`;
    $('nameResult').className = result.decision;
    showUsage(result.usage.apiCalls, result.usage.freeCalls);
    if (result.caseId) loadReviews();
  });
}

// ---- Review cases ----------------------------------------------------------

function renderCase(c) {
  const card = el('article', null, `case ${c.status}`);
  const head = el('div', null, 'row spread');
  const badges = el('span', null, 'badges');
  if (c.source === 'chat_room') badges.append(el('span', STR.fromChatRoom, 'badge tag'));
  badges.append(el('span', c.status, 'badge'));
  head.append(el('strong', STR.caseHeader(c)), badges);
  card.append(head, el('p', c.text, 'quote'));

  const ai = [STR.aiDecision[c.aiDecision]];
  if (c.topLabel) ai.push(STR.score(c.topLabel, c.topScore));
  card.append(el('small', ai.join(' · ')));
  if (c.appealNote) card.append(el('p', STR.appealLabel + c.appealNote));
  if (c.decisionNote) card.append(el('p', STR.noteLabel + c.decisionNote));

  const actions = el('div', null, 'row');
  const patch = async (body) => (await api('PATCH', `/reviews/${c.id}`, body)) && loadReviews();

  if (isModerator()) {
    const note = el('input');
    note.placeholder = STR.notePlaceholder;
    note.maxLength = 500;
    const uphold = el('button', STR.uphold);
    const overturn = el('button', STR.overturn, 'secondary');
    uphold.onclick = () => patch({ decision: 'uphold', note: note.value });
    overturn.onclick = () => patch({ decision: 'overturn', note: note.value });
    actions.append(note, uphold, overturn);
  } else if (c.status !== 'overturned') {
    const appealText = el('input');
    appealText.placeholder = STR.appealPlaceholder;
    appealText.maxLength = 500;
    const appeal = el('button', STR.appeal);
    appeal.onclick = () => appealText.value.trim() && patch({ appealNote: appealText.value });
    actions.append(appealText, appeal);
  }
  if (c.userId === me.id || me.role === 'admin') {
    const remove = el('button', STR.remove, 'danger');
    remove.onclick = async () => (await api('DELETE', `/reviews/${c.id}`)) && loadReviews();
    actions.append(remove);
  }
  card.append(actions);
  return card;
}

async function loadReviews() {
  if (!$('reviews')) return;
  const cases = await api('GET', '/reviews');
  if (!cases) return;
  $('reviews').replaceChildren(...(cases.length ? cases.map(renderCase) : [el('p', STR.noCases, 'muted')]));
}

// ---- Admin -----------------------------------------------------------------

function fillTable(table, headers, rows) {
  if (!table) return;
  const head = el('tr');
  head.append(...headers.map((h) => el('th', h)));
  table.replaceChildren(head, ...rows.map((cells) => {
    const row = el('tr');
    row.append(...cells.map((cell) => el('td', String(cell))));
    return row;
  }));
}

async function loadStats() {
  if (!$('endpointTable')) return;
  const stats = await api('GET', '/admin/stats');
  if (!stats) return;
  fillTable($('endpointTable'), STR.endpointHeaders, stats.endpoints.map((e) => [e.method, e.endpoint, e.requests]));
  fillTable($('userTable'), STR.userHeaders, stats.users.map((u) => [u.email, u.role, u.apiCalls]));
}

// ---- Start -----------------------------------------------------------------

const pageTitles = {
  login: STR.loginPageTitle,
  player: STR.playerPageTitle,
  chat: STR.chatPageTitle,
  admin: STR.adminPageTitle,
};
document.title = pageTitles[page];

for (const [id, text] of Object.entries({
  title: STR.title, authTitle: STR.authTitle, emailLabel: STR.email, passwordLabel: STR.password,
  login: STR.login, register: STR.register, logout: STR.logout, privacy: STR.privacy,
  chatTitle: STR.chatTitle, chatSend: STR.send, nameTitle: STR.nameTitle, nameSend: STR.check,
  reviewRefresh: STR.refresh, adminTitle: STR.adminTitle, adminRefresh: STR.refresh,
  playerTitle: STR.playerTitle, playerNav: STR.playerNav, chatNav: STR.chatNav, adminNav: STR.adminNav,
})) if ($(id)) $(id).textContent = text;

if ($('chatText')) $('chatText').placeholder = STR.chatPlaceholder;
if ($('nameText')) $('nameText').placeholder = STR.namePlaceholder;
if ($('reviewRefresh')) $('reviewRefresh').onclick = loadReviews;
if ($('adminRefresh')) $('adminRefresh').onclick = loadStats;

document.querySelectorAll('#navigation a[aria-disabled="true"]').forEach((link) => {
  link.addEventListener('click', (event) => event.preventDefault());
});

// Restore the session if the cookie is still valid.
fetch(`${API}/users/me`, { credentials: 'include' })
  .then((res) => (res.ok ? res.json() : null))
  .then((user) => user ? showLoggedIn(user) : showLoggedOut())
  .catch(() => setStatus(STR.networkError, true));
