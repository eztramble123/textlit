# Textlit — Text It. Build It.

**Text an idea. Get a presentation, animation, website, or working app.**

Textlit is an iPhone-first personal prototype: you message a Sendblue-powered
number from Apple Messages in plain English, and Textlit turns the request into a
Replit creation — slides, an animation, a web app, or a mobile app — then texts
you back a short summary, a preview image, and a shareable link. No coding
knowledge and no Replit account required.

> Initial release serves a single owner's iPhone. The architecture keeps the
> channel and Replit behind adapters so an invite-only expansion is a config
> change, not a rewrite.

---

## How it feels to use

```
You → "make me a presentation about the water cycle"
Textlit → "On it — building your presentation now. I'll text you the moment it's ready. ✨"
Textlit → [preview image] "✨ Your presentation is ready!  Built a presentation: …  https://replit.com/@textlit/…"

You → "add a slide about evaporation"            ← follow-ups revise the active creation
Textlit → "Got it — updating your presentation. One sec…"
```

Ambiguous requests get **one** category question. Sensitive actions (publishing
with cost, payments, secrets, deleting, external integrations) get **one** scoped
confirmation. Optional controls: `NEW`, `PROJECTS`, `USE <n>`, `STATUS`, `HELP`.

---

## Architecture

A single TypeScript/Node service. It runs the HTTP webhook server and a durable
background worker in one process on a Reserved VM. External systems sit behind
adapters; everything in between speaks a channel-independent internal format.

```
 iPhone (Apple Messages)
        │  iMessage
        ▼
   Sendblue  ──POST /webhooks/sendblue/receive──►  ┌──────────────────────────┐
        ▲    ──POST /webhooks/sendblue/status───►  │  HTTP server (node:http) │
        │                                          └─────────────┬────────────┘
        │  Sendblue send API                                     │ verified, normalized
        │                                                        ▼
        │                                          ┌──────────────────────────┐
        └───────── Notifier ◄───────────────────── │   InboundPipeline        │
                                                   │   auth · dedup · route   │
                                                   │   classify · clarify ·   │
                                                   │   confirm                │
                                                   └───────┬──────────────────┘
                                                           │ enqueue durable job
                                                           ▼
                                            ┌───────────────────────────────┐
                                            │  Store (Postgres / in-memory)  │
                                            │  projects · jobs · dedup ·     │
                                            │  owner_state · deliveries      │
                                            └───────────────┬────────────────┘
                                                            │ claim (1 per project)
                                                            ▼
                                            ┌───────────────────────────────┐
                                            │  JobWorker                     │
                                            │  timeout→unknown · no blind    │
                                            │  retry · progress · completion │
                                            └───────────────┬────────────────┘
                                                            ▼
                                                   Replit adapter (MCP | fake)
                                                   create · revise · inspect · url
```

### Module map

| Path | Responsibility |
|------|----------------|
| `src/config.ts` | Validated env config (zod), phone normalization |
| `src/domain/` | Channel-independent core: `artifact` routing, `commands`, `confirmation`, `prompt` enrichment, `messages` (all user copy), `types` |
| `src/channel/` | `ChannelProvider` interface + Sendblue impl (`signature`, `payloads`, `client`, `provider`) + a `FakeChannelProvider` |
| `src/replit/` | `ReplitAdapter` interface + `mcp` (MCP-over-HTTP) + deterministic `fake` |
| `src/store/` | `Store` interface + `postgres` + `memory`, `schema.sql`, `migrate` |
| `src/worker/` | `JobWorker` — durable queue consumer |
| `src/app/` | `pipeline` (routing brain), `service` (webhook handlers + worker), `notifier` |
| `src/http/` | `node:http` server (raw-body access for signature verification) |
| `src/index.ts` | Production entrypoint (migrate → server → worker → graceful shutdown) |

### Why these choices

- **No build step.** Node 24 executes TypeScript natively; `tsconfig` enforces
  `erasableSyntaxOnly` so the source always stays strip-compatible. `npm start`
  is literally `node src/index.ts`.
- **`node:http`, not a framework.** Signature verification needs the *exact* raw
  request body; frameworks that re-serialize JSON would break it.
- **Adapters + an in-memory store twin.** The whole pipeline and worker are
  exercised offline against fakes, so the spec's behaviors are unit-testable
  without Sendblue, Replit, or Postgres.

---

## Safety model

- **Authorization** — only `OWNER_PHONE` is served; other numbers are silently
  dropped (HTTP 200, no creation, no reply).
- **Signature** — every webhook is verified against `SENDBLUE_SIGNING_SECRET`
  (shared-secret in the `sb-signing-secret` header by default; HMAC-SHA256 mode
  available). Unsigned/invalid → 401.
- **Deduplication** — inbound is recorded once by Sendblue `message_handle`;
  duplicate webhooks do nothing. Job enqueue is independently idempotent.
- **One mutation per project** — the worker claims at most one running job per
  project (Postgres row locks / in-memory equivalent).
- **Never blindly retry uncertain mutations** — a Replit call that times out or
  is otherwise unconfirmed becomes **`unknown`** and is *not* retried; the user
  is told and can ask to try again. Only provably-unapplied failures are
  retry-eligible.
- **Scoped confirmation** — required only for destructive actions, publishing
  with costs, secrets, payments, or external integrations; the prompt names the
  specific action.

---

## Setup

Requires **Node ≥ 22.18** (Node 24 recommended).

```bash
npm install
cp .env.example .env        # fill in OWNER_PHONE and Sendblue secrets
npm test                    # 63 tests, no network/DB required
npm run typecheck
npm start                   # starts server + worker
```

With no `DATABASE_URL`, the service uses the in-memory store (great for local
dev; **not durable**). For production set `DATABASE_URL` — migrations run
automatically at boot.

### Environment

See `.env.example` for the full list. Key variables:

| Variable | Purpose |
|----------|---------|
| `OWNER_PHONE` | The only authorized sender (E.164) |
| `SENDBLUE_SIGNING_SECRET` | Verifies inbound webhooks |
| `SENDBLUE_API_KEY` / `SENDBLUE_API_SECRET` | Send replies (`sb-api-key-id` / `sb-api-secret-key`) |
| `DATABASE_URL` | Postgres; unset ⇒ in-memory store |
| `REPLIT_ADAPTER` | `fake` (default, offline) or `mcp` |
| `REPLIT_MCP_URL` | Replit MCP server (default correct) |
| `REPLIT_OAUTH_CLIENT_ID` / `REPLIT_OAUTH_REFRESH_TOKEN` | Headless MCP auth (from `npm run replit:auth`) |
| `JOB_TIMEOUT_MS` | Mutation deadline before a job becomes `unknown` |

### Sendblue configuration

Point your Sendblue number's webhooks at the deployed service:

- Receive: `POST {PUBLIC_BASE_URL}/webhooks/sendblue/receive`
- Status:  `POST {PUBLIC_BASE_URL}/webhooks/sendblue/status`

Set the webhook secret to `SENDBLUE_SIGNING_SECRET`. Outbound sends include a
`status_callback` so delivery state (and SMS downgrades) flow back to the status
webhook.

### Replit MCP

The default `fake` adapter is deterministic and offline (used by the whole test
suite). Replit's public MCP server is currently in beta at:

```bash
REPLIT_MCP_URL=https://replit-mcp.com/server/mcp
```

The server authenticates with **OAuth 2.1 + PKCE** via OIDC
(`https://replit.com/oidc`, scopes `openid offline_access apps:read apps:write`)
— there is no static API token. Because `offline_access` yields a refresh token,
Textlit runs headless after a **one-time consent**:

```bash
npm run replit:auth     # opens Replit consent, registers a client (DCR),
                        # prints REPLIT_OAUTH_CLIENT_ID + REPLIT_OAUTH_REFRESH_TOKEN
```

Set those two values (plus `REPLIT_ADAPTER=mcp`) in your Secrets/.env. At runtime
the service silently exchanges the refresh token for short-lived access tokens
(`src/replit/oauth.ts`) and sends them as the MCP bearer; rotated refresh tokens
are surfaced via a log warning. `REPLIT_MCP_TOKEN` remains a static-bearer
override for testing only. Do not scrape private Replit APIs or reuse unrelated
Replit session cookies.

> **Cost note:** each build/revision runs **Replit Agent on the authorizing
> account**, which consumes that account's Agent credits. Budget accordingly.

Tool names default to the Replit MCP tools Textlit needs:

| Textlit action | Replit MCP tool |
|----------------|-----------------|
| create | `create_app_from_prompt` |
| revise | `update_app_using_prompt` |
| inspect / URL lookup | `ask_question` |

The adapter maps Textlit artifact types to Replit `app_stack` values:
`app → react_website`, `mobile_app → mobile_app`, `slides → slides`,
`animation → animation`. Tool names can still be overridden with
`REPLIT_MCP_TOOLS` (`create=…,revise=…,inspect=…,url=…`) if the beta contract
changes. Result-field extraction is intentionally tolerant (`structuredContent`,
JSON-in-text, or a bare URL).

### Replit platform API notes

Replit's old hosted code-execution API is retired. Its own API blog post now
warns that the API was retired in October 2022, so references to `api.repl.it`,
`replit-client`, or old token generators should be treated as historical.

Other public Replit surfaces are useful, but not substitutes for Textlit's live
build flow:

- **MCP server** — supported path for external creation/revision of Agent-built
  apps. Use this for Textlit.
- **External access tokens** — bearer tokens for calling a specific private
  development or production Replit App URL. Useful for webhooks/CI/private API
  traffic into an app you already own, not for creating Replit Apps.
- **Extensions API** — browser/workspace extension SDK. It is scoped to Replit
  extensions running inside the workspace, not a general server-side app
  creation API.
- **Community GraphQL wrappers** — unofficial and mostly read-only. Avoid for
  core mutations because contracts/auth can change without notice.

Live `tools/list` also currently advertises `resolve_app_by_name`, which can map
an exact existing Replit App name to a `replId`. Textlit does not use it yet
because this prototype only revises projects it created and stored locally. The
server also advertises internal `replit_widget_*` tools; those are for Replit's
embedded app UI and should not be called by this service.

If Replit's beta MCP contract changes, the safe discovery path is to connect with
an MCP SDK/client and call `tools/list`, then update `REPLIT_MCP_TOOLS` and the
adapter argument mapping. Do not scrape private browser endpoints or reuse
Replit web session cookies.

---

## Deploying to a Replit Reserved VM

1. Import the repo into Replit. `replit.nix` pins Node 24; `.replit` targets a
   **Reserved VM** (`deploymentTarget = "vm"`) so the worker stays always-on.
2. Add a Replit **PostgreSQL** database (provides `DATABASE_URL`).
3. Add Secrets: `OWNER_PHONE`, `SENDBLUE_SIGNING_SECRET`, `SENDBLUE_API_KEY`,
   `SENDBLUE_API_SECRET`, `PUBLIC_BASE_URL`, and (for live builds)
   `REPLIT_ADAPTER=mcp` + `REPLIT_OAUTH_CLIENT_ID` / `REPLIT_OAUTH_REFRESH_TOKEN`
   (from `npm run replit:auth`).
4. Deploy. On boot the service migrates the schema, starts the HTTP server on
   `PORT`, and launches the worker. `GET /healthz` returns `{"status":"ok"}`.
5. Set the Sendblue webhook URLs (above) to the deployment domain.

---

## Tests

`npm test` runs 63 tests via Node's built-in runner — no network, DB, or device
needed. Each requirement in the spec maps to automated coverage:

| Spec acceptance test | Automated test(s) |
|----------------------|-------------------|
| iMessage in → blue reply | `acceptance` › *blue reply*; `http` › *correctly signed inbound* |
| Routes to slides / animation / app | `pipeline` › *natural-language requests route…*; `domain` › classify* |
| Ambiguous → category question | `pipeline` › *ambiguous requests receive a category question* |
| Each type → project + shareable URL | `worker` › *each artifact type produces…*; `acceptance` › *all four types* |
| Follow-up revises, type unchanged | `pipeline` › *follow-up messages revise…* |
| Duplicate webhooks → one creation | `pipeline` › *duplicate webhooks…*; `acceptance` › *duplicate Sendblue webhooks* |
| Unauthorized rejected | `pipeline` › *unauthorized phone numbers…*; `acceptance` › *unauthorized number* |
| Preview failure → summary + link | `worker` › *preview failure…* and *preview send failure…* |
| MCP timeout → unknown, no duplicate | `worker` › *MCP timeout enters 'unknown'…* |
| Worker restart preserves queued work | `worker` › *worker restart preserves queued work* |
| SMS fallback detected | `sendblue` › *parseStatus surfaces SMS fallback*; `acceptance`; `http` |

**Physical-iPhone acceptance (manual, post-deploy):** from the owner's iPhone,
text the Sendblue number "make me a presentation about the water cycle" and
confirm a blue-bubble acknowledgement, then a completion with preview + link;
send a follow-up and confirm it revises the same creation. The automated
`acceptance`/`http` suites are faithful stand-ins for this flow (real Sendblue
parsing, signature, and send-API path over a recording transport).

---

## Assumptions & limitations

- Single owner; projects are owned/hosted by Textlit's Replit account.
- Preview-image + shareable link are guaranteed; PPTX/PDF/MP4 exports are not.
- Sendblue and Replit MCP remain external dependencies.
- Control commands are recognized only as whole-message keywords (or
  `USE <token>`) so ordinary prompts like "Status dashboard for my team" are not
  hijacked.
