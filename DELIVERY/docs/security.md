# Security

This document states the **actual** security posture of the system as
delivered — including what is _not_ protected. Read §5 before exposing this
service to anything beyond localhost.

---

## 1. Secret management

### 1.1 Where secrets live

Exactly one place: a `.env` file in the project root, read by `dotenv` in
`src/config.js`. `src/config.js` is the **only** module in the application
that reads `process.env`, so the credential inventory is complete and short:

| Secret          | Variable              | Used by                     | Format on the reference machine |
| --------------- | --------------------- | --------------------------- | ------------------------------- |
| SerpAPI key     | `SERPAPI_KEY`         | `services/search.js`        | 64-char hex                     |
| NewsAPI key     | `NEWS_API_KEY`        | `services/news.js`          | 32-char hex                     |
| SocialCrawl key | `SOCIALCRAWL_API_KEY` | `services/socialMetrics.js` | `sc_` + 44 chars                |

No other credential, token, password or private key is used anywhere in the
project.

### 1.2 How the secret is transmitted

| Service     | Mechanism                     |
| ----------- | ----------------------------- |
| SerpAPI     | `api_key` **query parameter** |
| NewsAPI     | `apiKey` **query parameter**  |
| SocialCrawl | `x-api-key` **header**        |

> **Query-parameter credentials are a real weakness.** SerpAPI and NewsAPI
> keys travel in the URL, which means they can appear in proxy logs, server
> access logs and `Referer` headers. This is imposed by those two providers'
> APIs — there is no header alternative. Mitigations:
>
> - Terminate TLS and never log full upstream URLs at `debug` level in
>   production.
> - Restrict the keys by IP or referrer in each provider's dashboard where the
>   option exists.
> - Rotate on the schedule in §8.

### 1.3 Automated protection

```bash
npm run check:secrets
```

`scripts/check-secrets.js` scans tracked files for AWS access keys,
OpenAI-style keys, PEM private key blocks, JWTs, and long literals assigned
to key-shaped names. It skips binary files, `node_modules`, and
documentation placeholders (`your-`, `example`, `redacted`, …). A false
positive can be silenced on one line with `// pragma: allow-secret`.

It is wired into:

- the **pre-commit Husky hook** (via lint-staged),
- **CI** (`.github/workflows/ci.yml`, quality job),
- `npm run verify`.

**Last run:** 94 files scanned, **0 findings**.

### 1.4 Known gap — the tree is not a git repository

> ⚠️ **The delivered tree has no `.git` directory.** `.gitignore` exists and
> correctly lists `.env`, but nothing enforces it until you run `git init`.
> Until then, a `git add -A` in a newly initialised repo is the only thing
> standing between a key and version control — and the Husky hook will not
> exist to catch it on the very first commit.

**Action before the first commit:**

```bash
git init
npm install          # installs the Husky hooks via `prepare`
npm run check:secrets
git add .gitignore && git commit -m "chore: initialise repository"
# only now add the rest
```

Also: `scripts/check-secrets.js` deliberately skips `.env` itself (it emits an
advisory instead), so **`.env` being git-ignored is the only thing protecting
it.** Verify with `git check-ignore -v .env` after `git init`.

### 1.5 What was verified during delivery

A full-tree audit was performed immediately before packaging:

| Check                                            | Result                                                      |
| ------------------------------------------------ | ----------------------------------------------------------- |
| Credential values in source files                | **None**                                                    |
| Credential values in `n8n/*.json`                | **None**                                                    |
| Credential values in tests                       | **None** (tests use the literal string `test-key`)          |
| Credential values in documentation               | **None**                                                    |
| Credential values in log files                   | **None**                                                    |
| `npm run check:secrets`                          | Clean, 94 files                                             |
| Credentials in the delivered `DELIVERY/` package | **None** — `DELIVERY/.env.example` ships empty placeholders |

---

## 2. n8n credentials

**The n8n workflows contain no credentials at all.**

```
$ grep -c "credentials" n8n/fame-detector.json n8n/traveler-workflow.json
n8n/fame-detector.json:0
n8n/traveler-workflow.json:0
```

Both workflows only ever call `http://localhost:3000`, and the analyzer holds
every key. Nothing is stored in n8n's credential store, so:

- importing a workflow cannot leak or require a credential;
- there is no n8n-side secret to rotate or revoke.

**Consequence:** the API URL is hardcoded in the workflow JSON. n8n blocks
`$env` access inside node expressions (`N8N_BLOCK_ENV_ACCESS_IN_NODE` defaults
to `true`), so it cannot be parameterised from within a node. If the analyzer
moves hosts, you must edit the URL in the workflow before activating it.

### n8n's own security

| Setting             | Value                               | Note                                                                             |
| ------------------- | ----------------------------------- | -------------------------------------------------------------------------------- |
| `N8N_SECURE_COOKIE` | `false` (set by the launchers)      | Required for plain-HTTP localhost. **Change this if you expose n8n over HTTPS.** |
| Authentication      | Owner account created on first run  | The n8n editor has an owner login; the **webhooks do not** (see §5).             |
| `callerPolicy`      | `workflowsFromSameOwner`            | Set on both workflows.                                                           |
| Encryption key      | Auto-generated in `N8N_USER_FOLDER` | Back it up — losing it means losing any n8n-stored credential.                   |

---

## 3. Environment variables — what must never be committed

| File                                   | Commit?   | Why                                                      |
| -------------------------------------- | --------- | -------------------------------------------------------- |
| `.env`                                 | **Never** | Holds all three keys. Listed in `.gitignore`.            |
| `.env.example`                         | Yes       | Placeholders only; every value is blank or non-secret.   |
| `n8n.log`, `server.log`, `result.json` | No        | Listed in `.gitignore`. Logs may contain names (see §4). |
| `n8n/*.json`                           | Yes       | No credentials, verified above.                          |

`utils/http.js` never logs a request URL containing credentials at `info`
level, but **query-parameter keys will appear in any `debug`-level log**. Keep
`LOG_LEVEL=info` or lower in production.

---

## 4. What data leaves the machine, and what is stored

### 4.1 Data sent to external services

| Destination                                                  | Data sent                                                                                                                                                  | Purpose                                          |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Wikidata** (`wikidata.org`)                                | The person's name                                                                                                                                          | Entity search, claims, social-account properties |
| **Wikipedia / Wikimedia** (`wikipedia.org`, `wikimedia.org`) | The person's name; the resolved article title                                                                                                              | Article existence, pageview counts               |
| **SerpAPI** (`serpapi.com`)                                  | The person's name                                                                                                                                          | Google result count, Knowledge Graph             |
| **NewsAPI** (`newsapi.org`)                                  | The person's name                                                                                                                                          | Recent article count and headlines               |
| **SocialCrawl** (`www.socialcrawl.dev`)                      | Platform **handles** (e.g. `therock`), never the person's name                                                                                             | Follower counts, verification status             |
| **Ollama** (`localhost:11434`)                               | The person's name **plus candidate evidence**: Wikidata labels and descriptions, up to 5 Wikipedia titles and snippets, up to 5 Google titles and snippets | Identity disambiguation                          |

### 4.2 The important distinction

**Ollama runs locally.** Name and candidate evidence go to
`localhost:11434` — they do **not** leave the machine. Setting
`OLLAMA_ENABLED=false` removes that hop entirely at the cost of more
`ambiguous` results.

Everything else in the table above is a third party. Sending a name to
SerpAPI or NewsAPI is inherent to the product; there is no way to score public
presence without asking public sources.

### 4.3 Sensitive data

> ⚠️ **The input is a person's name.** In most jurisdictions that is personal
> data (GDPR Art. 4, and equivalents). If you process traveler manifests, you
> are processing personal data, and this tool is one of your processors.

What the system does with it:

| Behaviour                 | Reality                                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Persistence**           | **None.** There is no database, no history table, no audit trail, no result file written by the API. Results exist only in the HTTP response.                             |
| **Caching**               | An **in-process `Map`** (`services/cache.js`), TTL 6 h (`CACHE_TTL_MS`). Cache keys include the person's name. It is per-process, **not shared**, and is lost on restart. |
| **Logging**               | `utils/logger.js` writes to stdout. Error paths log the name being analysed (e.g. `Analysis failed for "First Last"`). At `debug` level, more.                            |
| **Third-party retention** | Outside this system's control. Each provider's retention policy governs what happens to the name you sent.                                                                |

**Consequences you must handle:**

1. **Log retention is your responsibility.** The API writes to stdout;
   whatever captures it (systemd journal, a container runtime, a file) is
   where names end up. `n8n.log` and `server.log` are git-ignored but are
   **not** automatically rotated or purged.
2. **`n8n` does persist executions.** The n8n SQLite database in
   `N8N_USER_FOLDER` stores execution records, including webhook payloads —
   which contain names. This is the **only** place the system writes personal
   data to disk, and it is n8n's doing, not the analyzer's. Configure n8n's
   execution pruning (see [maintenance.md](maintenance.md)).
3. **Cross-border transfer.** SerpAPI, NewsAPI and SocialCrawl are US-based.
   Assess this under your transfer mechanism.
4. **Lawful basis and transparency.** If these are your customers or
   employees, check that "we screen names against public sources" is covered
   by your privacy notice.

> **TODO — Requires confirmation:** no Data Protection Impact Assessment,
> retention schedule, or data-processing agreement with the three providers
> has been produced. That is a company-side obligation this delivery cannot
> discharge.

### 4.4 The tool makes no identity claim

The system decides whether a _name_ is publicly documented. It does **not**
assert that the person you asked about _is_ that public figure. Any
"this passenger is a celebrity" conclusion drawn from a `FAMOUS` verdict is
an inference the operator makes, not a finding the tool makes. Treat it
accordingly — see [user-guide.md §2](user-guide.md#2-what-it-does-not-do).

---

## 5. Access control — the biggest gap

> ⚠️ **As delivered, this system has no authentication, no authorisation, no
> rate limiting, and no transport encryption.**

| Surface                       | Protection                                             |
| ----------------------------- | ------------------------------------------------------ |
| `POST /analyze`               | **None**                                               |
| `POST /analyze/batch`         | **None**                                               |
| `POST /api/check`             | **None**                                               |
| `GET /health`                 | **None** (leaks uptime, cache size and two thresholds) |
| `GET /` (web UI)              | **None** — `express.static` on `public/`               |
| n8n webhooks (`/webhook/*`)   | **None** — n8n webhooks are unauthenticated by design  |
| n8n editor (`localhost:5678`) | Owner account                                          |
| Ollama (`localhost:11434`)    | **None**                                               |

This is acceptable for a single-user localhost deployment. It is **not**
acceptable the moment any of these is reachable from a network.

### 5.1 Production hardening — minimum viable

Do at least these before exposing the service:

1. **Bind to localhost only.** Today the server listens on all interfaces
   (Express default). There is no `HOST` configuration variable — binding to
   `127.0.0.1` requires a one-line change in `api/server.js`, or a reverse
   proxy in front of it.
2. **Put a reverse proxy in front** (nginx, Caddy, Traefik) providing:
   - TLS termination;
   - authentication (basic auth, mTLS, or your SSO gateway);
   - rate limiting — this is the **most important** control, because every
     request spends SerpAPI quota and SocialCrawl credits. An
     unauthenticated `/analyze` is a free way to drain your API budget.
3. **Restrict by network.** Firewall the port to known subnets. n8n and the
   analyzer only ever talk to each other over localhost, so neither needs to
   be exposed — expose only the reverse proxy.
4. **Do not expose `/health` publicly.** It leaks configuration.
5. **Do not expose the n8n editor.** Keep it on localhost; use SSH tunnelling
   for administration.
6. **Lock down Ollama** if the host has more than one user — port 11434 is
   unauthenticated and accepts arbitrary prompts.
7. **Set `N8N_SECURE_COOKIE=true`** if you ever put n8n behind HTTPS.
8. **Run the API as a non-privileged user** under a process manager
   (systemd, PM2, or a container) so it restarts and its logs are captured
   and rotated.

### 5.2 Not implemented — do not assume otherwise

| Control                                                     | Status                                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Authentication / API keys on our own endpoints              | **Not implemented**                                                                                                            |
| Rate limiting                                               | **Not implemented**                                                                                                            |
| HTTPS                                                       | **Not implemented**                                                                                                            |
| CORS policy                                                 | **Not implemented** (no `cors` middleware; n8n's preflight only advertises `OPTIONS`, which is why the UI proxies server-side) |
| CSRF protection                                             | **Not implemented**                                                                                                            |
| Security headers (helmet)                                   | **Not implemented**                                                                                                            |
| Input sanitisation beyond `express.json({ limit: '64kb' })` | **Not implemented**                                                                                                            |
| Audit logging                                               | **Not implemented**                                                                                                            |
| Rate-limit-aware backoff on quota exhaustion                | Partially — `utils/http.js` retries 429s with backoff, but there is no circuit breaker                                         |

The **64 KB body limit** is the only built-in abuse control.

---

## 6. Dependency security

```bash
npm audit
npm outdated
```

Runtime dependencies are deliberately minimal — **three**:

| Package   | Version   | Why it is trusted |
| --------- | --------- | ----------------- |
| `axios`   | `^1.20.0` | HTTP client       |
| `dotenv`  | `^17.4.2` | `.env` loading    |
| `express` | `^5.2.1`  | HTTP server       |

Development dependencies: `eslint`, `eslint-plugin-n`, `globals`, `husky`,
`lint-staged`, `nock`, `prettier`.

A small dependency tree is a security control in itself. `package-lock.json`
is committed — **use `npm ci`, not `npm install`, in any deployment** so you
get exactly the audited tree.

> **TODO — Requires confirmation:** no SCA/dependency-scanning tool
> (Dependabot, Snyk, `npm audit` in CI) is configured. `npm audit` is not
> part of `npm run verify` and does not run in CI.

---

## 7. Credential rotation

| Credential         | How to rotate                                                | Blast radius if leaked                                                          |
| ------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| SerpAPI            | Dashboard → regenerate key → update `.env` → restart the API | Quota theft; the attacker spends your searches. No data exposure.               |
| NewsAPI            | Dashboard → regenerate → `.env` → restart                    | Same: quota theft.                                                              |
| SocialCrawl        | Dashboard → regenerate → `.env` → restart                    | Credit theft. SocialCrawl sees only handles, never names.                       |
| n8n owner password | n8n UI → Settings                                            | Full access to the n8n editor and its execution history (which contains names). |
| n8n encryption key | Regenerating **invalidates** stored credentials              | None here — the workflows store no credentials.                                 |

Rotation is a **restart**, not a redeploy: `dotenv` is read once at process
start.

**Recommended rotation cadence:** every 90 days, and immediately on any
suspected exposure. Because the keys only buy API quota and expose no stored
data, the impact of a leak is financial rather than a data breach — but an
unthrottled attacker can exhaust your quota and take the service down.

---

## 8. Backups

| What                                      | Where          | Contains                                                                              | Recommendation                                                                                      |
| ----------------------------------------- | -------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `.env`                                    | Project root   | **All three keys**                                                                    | Back up **encrypted**, or better: reconstruct from your secret manager and do not back up the file. |
| `N8N_USER_FOLDER` (default `D:\n8n-data`) | n8n's data dir | SQLite DB (workflows, execution history containing **names**), config, encryption key | Back up the whole folder **with n8n stopped**. Encrypt it — it contains personal data.              |
| `n8n/*.json`                              | Project        | Workflow definitions, no secrets                                                      | Commit to version control; also shipped in `DELIVERY/workflows/`.                                   |
| Source code                               | Project        | No secrets                                                                            | Version control.                                                                                    |
| Logs (`n8n.log`, `server.log`)            | Project root   | Names                                                                                 | Usually **exclude** from backups, or apply the same retention as your log store.                    |

There is no application database to back up — see §4.3.

---

## 9. Incident response — first 30 minutes

1. **Revoke first, investigate second.** Regenerate the exposed key in the
   provider's dashboard. Rotation costs one restart; a leaked key costs your
   entire quota.
2. Replace the value in `.env` and restart the API.
3. Check the provider's usage dashboard for anomalous volume.
4. If `.env` was committed to version control, revoking is **not** enough —
   the key is in git history. Rotate _and_ plan a history rewrite
   (`git filter-repo` or BFG); then force-push and have every clone re-cloned.
5. If `N8N_USER_FOLDER` was exposed, treat it as a **personal-data** incident:
   it contains execution history with traveler names. Follow your breach
   procedure.
6. Run `npm run check:secrets` across the repo to confirm nothing else leaked.

---

## 10. Summary

| Area                                    | Status                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------- |
| Secret storage                          | ✅ Single `.env`, git-ignored, scanner in pre-commit + CI                  |
| Secrets in code, workflows, tests, docs | ✅ None — verified immediately before packaging                            |
| n8n credentials                         | ✅ None — by design                                                        |
| Data sent to third parties              | ⚠️ Names to 5 external services; handles to SocialCrawl. No way around it. |
| LLM data exposure                       | ✅ Local only (Ollama on localhost)                                        |
| Application data persistence            | ✅ None — but n8n persists execution history containing names              |
| **Authentication / authorisation**      | ❌ **None**                                                                |
| **Rate limiting**                       | ❌ **None**                                                                |
| **Transport encryption**                | ❌ **None**                                                                |
| Audit logging                           | ❌ None                                                                    |
| Dependency scanning in CI               | ❌ Not configured                                                          |
| Version control enforcement             | ⚠️ `.gitignore` present but the tree is not a git repo                     |

**The single highest-priority action before any non-localhost deployment is
§5.1 — put an authenticating, rate-limiting TLS reverse proxy in front of the
service and bind the API to localhost.**
