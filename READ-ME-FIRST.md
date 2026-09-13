# Fame Detector — handover

This folder is the complete project: source code, n8n workflows, tests, and
the delivery documentation.

## Read in this order

| If you are…                       | Open                                                   |
| --------------------------------- | ------------------------------------------------------ |
| Evaluating whether to accept this | `DELIVERY/PROJECT-HANDOVER.md` — scope, gaps, sign-off |
| Installing it                     | `DELIVERY/docs/setup.md`                               |
| Just running it                   | `RUN.md`                                               |
| Trying to understand it           | `DELIVERY/docs/architecture.md`                        |
| Scoring looks wrong               | `DELIVERY/docs/troubleshooting.md`, §13                |

`README.md` is the technical overview. `DELIVERY/README.md` mirrors it for
the delivered set.

## Getting it running

```bash
npm install
npm run verify            # lint + format + 213 tests + secret scan + workflows
npm run start:all         # Ollama + API + n8n, one command
```

Open <http://localhost:3000>.

## Three things to know before you start

1. **You need your own API keys for full results — but not to try it.** None
   are included; SerpAPI, NewsAPI and SocialCrawl all require an account (see
   `DELIVERY/PROJECT-HANDOVER.md` §5). The delivered `.env.example` lists every
   variable with its default.

   Wikidata and Wikipedia need no key and no account, so a well-known name
   returns a real verdict straight out of the box. With **no keys configured at
   all**, `Novak Djokovic` scores 97/100 (`global_fame`). The incompleteness is
   reported honestly rather than hidden: `fame.coverage` 0.35,
   `fame.reliable: false`, `decision.needsReview: true`, and the four key-gated
   signals named in `fame.degradedSources`. Add `cp .env.example .env` with your
   keys to switch them on.

   An obscure name will **not** work this way. Those are exactly the cases the
   paid signals exist for.

2. **There is no authentication.** No login, no rate limiting, no TLS. It is
   built for localhost or a trusted network. Read `DELIVERY/docs/security.md`
   §5 before putting it anywhere reachable.

3. **`node_modules/` is not included.** Run `npm install` first.

## What is deliberately absent

Production hosting config, authentication, persistent storage, user accounts,
alerting, and a `LICENSE` file. The full list is in `DELIVERY/PROJECT-HANDOVER.md`
§2 under "Explicitly not delivered".
