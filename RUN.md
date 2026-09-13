# Running Fame Detector

Every command below is run from the project root — the folder you unzipped this
into. Yours will not be the path below; that is just an example:

```
C:\tools\fame-detector
```

## First time only

```bash
npm install
cp .env.example .env      # then fill in your API keys
ollama pull llama3.1:8b   # optional, only needed for ambiguous names
```

## Every day after that

```powershell
npm run start:all
```

That single command opens a window for the analyzer API and for n8n, and then
polls until both answer. It prints green `ready` lines, the URLs, and a
ready-to-paste curl.

Ollama is **not** started unless you ask for it: `start:all` only opens an
Ollama window when `OLLAMA_ENABLED=true` is in `.env` or in the environment.
That matches the engine's own default, which is off — see below.

If you want to see what it would do without starting anything:

```powershell
npm run start:all:dry
```

Re-running it is safe. Anything already listening on its port is left alone and
reported as `already listening`; the script never kills a process.

### Starting the pieces by hand

Use this if you want each service in a terminal you control, or if you only need
part of the stack.

```bash
npm start        # analyzer API  → http://localhost:3000
npm run n8n      # n8n           → http://localhost:5678
ollama serve     # Ollama        → http://localhost:11434   (optional)
```

Order matters: n8n's workflows call the API, so start the API first.

Ollama is optional, and **off by default** (`OLLAMA_ENABLED=false`). The
pipeline works without it — ambiguous names fall back to the most notable
deterministic candidate and are labelled `resolution: "fallback"`.

Turning it on costs time, not accuracy: on a CPU-only host it made a 14-name
batch take 224.8 s instead of 25.7 s and did not change a single verdict. Only
set `OLLAMA_ENABLED=true` if the model has a GPU or is small enough to answer
in a few seconds. Pass `-NoOllama` to `start:all` to be explicit about skipping
it.

## Where to point your browser

| What           | Where                                               |
| -------------- | --------------------------------------------------- |
| Web UI         | <http://localhost:3000>                             |
| Health check   | <http://localhost:3000/health>                      |
| n8n editor     | <http://localhost:5678>                             |
| Single webhook | `POST http://localhost:5678/webhook/fame-detector`  |
| Batch webhook  | `POST http://localhost:5678/webhook/traveler-check` |

## Confirming it is actually up

```bash
curl --noproxy '*' http://localhost:3000/health
curl --noproxy '*' http://localhost:5678/healthz
```

The API answers `{"status":"ok",...}`. n8n returns HTTP 200.

`--noproxy '*'` matters whenever your shell has `HTTP_PROXY` set — without it
the proxy hijacks localhost calls and a perfectly healthy server looks dead. On
a machine with no proxy configured you can drop the flag.

## Using it

Web UI — open <http://localhost:3000>, type a name, press Enter.

Single name through the API:

```bash
curl --noproxy '*' -X POST http://localhost:3000/analyze \
  -H 'Content-Type: application/json' \
  -d '{"name":"Cristiano Ronaldo"}'
```

Single name through n8n (this is what the UI does via `/api/check`):

```bash
curl --noproxy '*' -X POST http://localhost:5678/webhook/fame-detector \
  -H 'Content-Type: application/json' \
  -d '{"name":"Cristiano Ronaldo"}'
```

Several names at once:

```bash
curl --noproxy '*' -X POST http://localhost:5678/webhook/traveler-check \
  -H 'Content-Type: application/json' \
  -d '{"travelers":[{"name":"Cristiano Ronaldo"},{"name":"Karim Benzema"},{"name":"Mildred Thistlewaite"}]}'
```

The batch route also accepts `{"names":[...]}` or a bare array. Maximum 25
names per call (`BATCH_MAX_ITEMS`), processed 3 at a time (`BATCH_CONCURRENCY`).

First call for a new name takes 30–60 seconds — it is talking to Wikidata,
Wikipedia, SerpAPI, NewsAPI and SocialCrawl. Repeat calls for the same name come
back from the in-process cache in milliseconds.

## Stopping

Close each window, or `Ctrl+C` in each terminal.

Stop n8n gracefully rather than with `Stop-Process -Force` where you can — a
forced kill skips the SQLite WAL checkpoint, and a swollen `-wal` file makes n8n
fail to register webhooks at startup.

## Before you hand anything over

```bash
npm run verify
```

Runs, in order: ESLint → Prettier check → 213 tests → secret scan → n8n
workflow validation. All five must pass. `npm run smoke` additionally exercises
the pipeline against the live APIs and costs credits.

## If something will not start

| Symptom                                        | Check                                                                                                                   |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `EADDRINUSE` on 3000 or 5678                   | A copy is already running. Re-run `start:all` — it detects this and skips it.                                           |
| API answers, but every external call times out | `HTTP_PROXY` is hijacking localhost. `NO_PROXY` is set by the launcher; set it by hand if you started the API yourself. |
| Webhook returns 404 "not registered"           | Zombie-active workflow. Restart n8n; it re-registers webhooks flagged active at startup.                                |
| n8n ready but webhooks 404 after a slow start  | Stale `-wal` file. Stop n8n, back up `database.sqlite` + `-wal` + `-shm`, then `PRAGMA wal_checkpoint(TRUNCATE)`.       |
| Ollama errors, results still look right        | Expected. Ollama is only consulted for ambiguous names; fallback labelling covers the rest.                             |

Full detail is in `DELIVERY/docs/troubleshooting.md`.
