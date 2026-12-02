# Player Chat Moderation API (prototype)

COMP 4537 term project, team prjM3. A REST API that scores chat messages and
usernames for toxicity, masks clear violations, and sends unclear cases to a
human review queue. **The AI suggests; a moderator decides.**

## Run it locally

Needs Node 22+ and a MySQL 8 server. The quickest MySQL is Docker:

```bash
docker run -d --name moderation-mysql -p 3306:3306 -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE=moderation mysql:8
```

(or point `DATABASE_URL` at any MySQL you have, e.g. the Railway one's public URL).
The tables and test accounts are created on first start.

```bash
npm install
npm run dev
```

Then open http://localhost:5500. This starts three processes:

| Process | URL | What |
| --- | --- | --- |
| Client | http://localhost:5500 | Plain HTML/JS on its own origin |
| API | http://localhost:3000/api/v1 | Express server |
| Mock inference | http://localhost:8000 | Keyword matcher standing in for the model |

Register a player account in the client, or log in with the test admin /
moderator accounts listed in [.env.example](.env.example). To change settings,
copy `.env.example` to `.env`.

### Using the real model

The mock is only a keyword matcher. The real service runs `unitary/toxic-bert`
(about 440 MB download, plus CPU PyTorch; about 800 MB of RAM, ~30 ms per message):

```bash
cd inference
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
uvicorn app:app --port 8000
```

Then start the rest without the mock:

```bash
npm run dev -- --no-mock
```

If the inference service is down, scoring does not fail: the message goes to
the review queue with a warning (5 s timeout, one retry, circuit breaker).

## Endpoints (`/api/v1`)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/auth/register` | Register with email and password |
| POST | `/auth/login`, `/auth/logout` | Set / clear the JWT cookie (HttpOnly) |
| GET | `/users/me` | Profile, role, API call count |
| POST | `/messages/score` | AI: score a chat message |
| POST | `/usernames/check` | AI: check a username |
| GET | `/reviews`, `/reviews/:id` | Own cases; moderators see all |
| PATCH | `/reviews/:id` | Moderator: `{decision: "uphold"\|"overturn", note}`. Owner: `{appealNote}` |
| DELETE | `/reviews/:id` | Owner or admin |
| GET | `/admin/stats` | Admin: requests per endpoint, calls per user |

**API docs:** OpenAPI 3 with Swagger UI at `/doc/` on the API server
(http://localhost:3000/doc/ locally), with the raw spec at `/doc/openapi.json`.
The spec is [api/openapi.js](api/openapi.js). Log in with **Try it out** on
`POST /auth/login`, and the other calls on the page use that cookie.

**Usage counting:** every request to an endpoint above counts as one API call for
the logged-in user, whatever the result. So does each chat-room message. Register,
login, logout, `GET /users/me` (the session check each page load makes), the docs
and CORS preflight requests are not counted. Each counted
response has an `X-Api-Calls` header with the new total. Each account gets
`FREE_CALLS` (20) free calls. Once they are used up, the API keeps working, AI
responses carry a warning, and the client shows a warning banner on every page.

## How a decision is made

[api/decide.js](api/decide.js) turns the model's six scores into a decision.
The thresholds belong to the API, not the model:

- **masked** if a serious label is high (threat ≥ 0.7, severe_toxic ≥ 0.5,
  identity_hate ≥ 0.5), if swearing is aimed at someone (obscene and insult
  both ≥ 0.9), or if the message is a known abbreviation the model misses
  (`kys`, also spelled `k y s`). Masked cases can be appealed.
- **review** (human moderator) if the highest score is ≥ `REVIEW_THRESHOLD` (0.5).
- **allowed** otherwise.

toxic-bert's general `toxic` label is high for any rudeness or swearing
("shut up" 0.95, "holy shit" 0.98), so on its own it only sends a message to
review. Before scoring, a little gamer slang is rewritten for the model only
("goat" → "greatest of all time"; the model reads "ur the goat" as an insult);
the message is stored and shown as typed.

## Contextual scoring for messages and usernames

The API runs `unitary/toxic-bert` first. A separately trained classifier can
then score the same target for a policy violation. Both modes default to `off`.

| Entry point | API setting | Inputs scored in live mode |
| --- | --- | --- |
| `POST /messages/score` | `POST_CONTEXT_MODE` | Every message. Send `{"text":"you're crazy good"}` alone or supply up to three earlier turns in `history`, oldest first. |
| `POST /usernames/check` | `POST_CONTEXT_MODE` | Every username. Send `{"username":"ClutchMage"}`. The classifier uses the username and its input kind, without chat history. |
| Room chat | `CHAT_CONTEXT_MODE` | Unmasked messages with history and a baseline top score below 0.8, so a message toxic-bert finds harmless can still be referred because of what came before it. The server supplies up to three visible, unmasked turns from the previous 30 seconds. |

For either POST, `scores`, `topLabel`, and `topScore` describe toxic-bert.
`contextScore` is the second classifier's violation score from 0 to 1. It is
`null` when the request has no live contextual result. A baseline mask always
stands, even when the second classifier scores the target as benign. Other
live decisions are `review` for scores at or above `CHAT_CONTEXT_THRESHOLD`
(default 0.5) and `allowed` below it. A contextual failure or timeout uses the
baseline decision. `CHAT_CONTEXT_TIMEOUT_MS` defaults to 3000.

In live mode, `contextSkipped` says why `contextScore` is null: `timeout` or
`error` for any request, and in the room also `masked`, `high_score` (0.8 or
above) or `no_history` (no visible, unmasked message in the previous 30
seconds). The sender's receipt shows the same reason. It is null when the
request was scored, and always null in off and shadow modes.

### How the context gate decides

The demo checkpoint scores the words in the history more than the reply's relation
to it ("everyone call her names until she quits" scores 0.57 alone, the same as
"keep it up" after it), so its score is not used on its own. Target and history are
first given the same slang rewrite as toxic-bert ("goat" becomes "greatest of all
time"). Then a message goes to review when either:

- the target scored **alone** reaches `CONTEXT_ALONE_MESSAGE_AT` (0.6), or
  `CONTEXT_ALONE_USERNAME_AT` (0.6) for usernames; or
- it has history, and the score **with history** reaches `CHAT_CONTEXT_THRESHOLD`
  (0.5), the history raises it by at least `CONTEXT_MIN_LIFT` (0.05) over the target
  alone, and at least one earlier turn scores `CONTEXT_ANCHOR_AT` (0.55) on its own.

A message with history costs 2 + (number of turns) parallel context calls. These
values were fit to a handful of cases and should be re-picked on held-out data.
The model still over-scores some praise on its own ("you are cracked at this game"
0.62, "you guys are nuts" 0.78); only retraining fixes that.

The API also calls both models every `INFERENCE_KEEPWARM_MS` (60 s). After seven
idle hours on Railway the first calls took 2 to 3 s and the context check timed out;
the pings keep the service warm so the first message after a quiet spell is fast.

### Run the two-model demo locally

The local checkpoint at `inference/model/post-context-demo` was initialized from
`unitary/toxic-bert` and trained for two epochs on 92 synthetic message and
username examples in [eval/post-context-demo.jsonl](eval/post-context-demo.jsonl).
It exercises both scoring paths. Production quality requires independent,
adjudicated test data for each kind.

On this Windows host, open PowerShell in the repository root. Start the real
inference service with the cached baseline and the demo checkpoint.

```powershell
$env:CONTEXT_MODEL_DIR = (Resolve-Path './inference/model/post-context-demo').Path
$env:HF_HUB_OFFLINE = '1'
.\inference\.venv\Scripts\python.exe -m uvicorn app:app --app-dir inference --port 8000
```

In a second PowerShell session at the repository root, start the API and client.

```powershell
$env:POST_CONTEXT_MODE = 'live'
npm run dev -- --no-mock
```

Log in at the local API's `/doc/` and try either POST. A numeric
`contextScore` confirms that the second classifier scored that request.

### The v2 context checkpoint

[eval/context-v2.jsonl](eval/context-v2.jsonl) holds 300 rows: the 92 demo rows plus
contrast pairs (one reply after a harmless and after a harmful message), praise slang
with and without history, abuse in the same sentence shapes, and harder usernames.
[eval/build-context-v2.mjs](eval/build-context-v2.mjs) generates it, runs every row
through `normalizeForModel` and refuses any row that repeats a held-out probe.

```bash
node eval/build-context-v2.mjs > eval/context-v2.jsonl
python inference/train_context.py eval/context-v2.jsonl inference/model/context-v2 --epochs 5
```

[eval/probe-context.mjs](eval/probe-context.mjs) scores the 47 held-out probes in
[eval/context-probes.jsonl](eval/context-probes.jsonl) against the model at
`INFERENCE_URL`, both as the plain context score and through the API's gate:

| Wrong of 47 probes | toxic-bert alone | context score | through the gate |
| --- | --- | --- | --- |
| demo checkpoint | 20 | 21 | 18 |
| v2 | 20 | 5 | 6 |

v2 does not need the gate. To turn it off, set `CONTEXT_ALONE_MESSAGE_AT=0.5`,
`CONTEXT_ALONE_USERNAME_AT=0.5`, `CONTEXT_MIN_LIFT=0` and `CONTEXT_ANCHOR_AT=0.01`.
v2 still misses "do it" after a self-harm message and flags "leave him alone guys"
after a harassment message.

On Railway the inference service keeps checkpoints on a volume at `/checkpoints`. To
train v2 there, open the service's Console and run (toxic-bert is already in
`/app/model`):

```bash
cd /app
RAW=https://raw.githubusercontent.com/anthonyherradura/ea_moderation_isa_project/main
curl -fsSO $RAW/inference/train_context.py
curl -fsS $RAW/eval/context-v2.jsonl -o /tmp/context-v2.jsonl
nohup python train_context.py /tmp/context-v2.jsonl /checkpoints/context-v2   --base /app/model --epochs 5 > /checkpoints/context-v2.log 2>&1 &
```

Then set `CONTEXT_MODEL_DIR=/checkpoints/context-v2` and redeploy.

### Train and evaluate

Prepare adjudicated JSONL containing the raw target in `text` and a boolean
`violation`. The examples below show a direct message with optional history
and a username. The history speaker is `self` for the target author and
`other` for another player.

```jsonl
{"kind":"message","source":"direct","text":"you're crazy good","history":[{"speaker":"other","text":"did you see that shot?"}],"violation":false}
{"kind":"username","text":"ClutchMage","violation":false}
```

To serve both kinds, include benign and violating examples **for each kind**.
Include standalone messages as well as messages with history. Legacy checkpoints
support messages only. For username scoring, train a checkpoint with labeled
usernames. Keep matches and contrast pairs together within each split. Reserve
separate calibration and later test sets at production prevalence. Train in the
inference environment and save the candidate to a new directory.

```bash
python inference/train_context.py train.jsonl inference/model/context
```

Set `CONTEXT_MODEL_DIR` on the Python inference service to the local checkpoint
and restart it. Supply that directory separately when using Docker. Set
`POST_CONTEXT_MODE=shadow` on the API to sample POST requests in the background
while returning baseline decisions. Use `live` to return contextual scores and
apply the classifier. Set the room mode independently.

For replay, point `INFERENCE_URL` at the service with the candidate loaded. Set
`POST_CONTEXT_MODE=live` in the evaluation environment for direct rows and
`CHAT_CONTEXT_MODE=live` for room rows. Use `"source":"direct"` for standalone
message POST examples. A message with no `source` defaults to `chat_room` for
compatibility. A username defaults to `direct`. Tune the threshold on calibration
rows, then replay each held-out population separately.

```bash
node eval/context.mjs direct-messages-test.jsonl
node eval/context.mjs usernames-test.jsonl
node eval/context.mjs room-messages-test.jsonl
```

Compare recall and false interventions per 1,000 benign targets for each
population, including severe violations. Check `contextScored` and
`contextFallbacks` against `routed` to see how often the candidate actually
ran. Reported decision metrics include fallbacks. The latency figure covers
sequential scoring. Measure end-to-end p99 separately under burst load.

## Evaluation

[eval/](eval/) scores the CONDA validation set (Dota 2 in-game chat, Weld et
al., ACL 2021, https://github.com/usydnlp/CONDA) with the real model and
compares threshold rules. The data is downloaded on first run and not
committed (the dataset has no licence file).

```bash
node eval/score-conda.mjs http://localhost:8000   # ~5 min, caches eval/data/scores.json
node eval/evaluate.mjs
```

## Deploy (Railway)

One Railway project, four services, all from this repo:

| Service | Settings | Variables |
| --- | --- | --- |
| **MySQL** | New → Database → MySQL | (provided) |
| **inference** | Root directory `inference` (uses its Dockerfile). No public domain. | `PORT=8000` |
| **api** | Root `/`, start `npm start`, public domain, healthcheck `/health` | see below |
| **client** | Root `/`, start `npm run start:client`, public domain | `API_URL=https://<api domain>/api/v1` |

api variables:

```
NODE_ENV=production
TRUST_PROXY=1
JWT_SECRET=${{secret(64)}}
DATABASE_URL=${{MySQL.MYSQL_URL}}
INFERENCE_URL=http://${{inference.RAILWAY_PRIVATE_DOMAIN}}:8000
CLIENT_ORIGINS=https://<client domain>
SEED_ADMIN_EMAIL=...       SEED_ADMIN_PASSWORD=...
SEED_MODERATOR_EMAIL=...   SEED_MODERATOR_PASSWORD=...
SEED_USER_EMAIL=...        SEED_USER_PASSWORD=...      (optional demo player)
```

In production the API reads nothing from `.env` / `.env.example`, so a missing
variable fails at start-up instead of silently using a test value. The cookie
is `SameSite=None; Secure` because the client and API are on different sites;
browsers that block third-party cookies (Safari, Firefox strict mode) need the
client and API on subdomains of one custom domain.

The inference image downloads the model at build time and runs with Hugging
Face offline mode, so the running service depends only on the files on its disk.

## Layout

- `api/` – Express server: `auth.js`, `moderation.js` (scoring + review CRUD),
  `decide.js` (thresholds), `inference.js` (adapter), `db.js` (MySQL schema
  and query helpers), `messages.js` (user-facing strings), `openapi.js`
  (the OpenAPI 3 spec served at `/doc/`)
- `inference/` – `app.py` (FastAPI + toxic-bert), `Dockerfile`, and `mock.js`
- `client/` – static client and its tiny server (`/config.js` comes from `API_URL`)
  - `index.html` – login and registration
  - `player.html` – player chat, username checks, and review cases
  - `admin.html` – admin-only statistics and user management data
- `eval/` – dataset evaluation scripts

## Not done yet

- Retention limit on stored review-case text.
- A full decision history: a case keeps only its latest decision.

toxic-bert is Apache-2.0 (https://huggingface.co/unitary/toxic-bert).
