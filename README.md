# Open WebUI for Pollinations

[![Made with Pollinations](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai)

Pollinations deployment and integration for upstream Open WebUI. The runtime
image, database, accounts, chat history, OAuth registration and current domains
are retained from the monorepo deployment.

Hosted [Open WebUI](https://github.com/open-webui/open-webui) with Pollinations
as its **only** login provider. Users sign in with their Pollinations account;
the consent screen mints a budgeted `sk_` which Open WebUI forwards to
`gen.pollinations.ai` per user (`auth_type: system_oauth`), so every chat is
paid from the signed-in user's own wallet.

- Public: https://openwebui.pollinations.app
- Legacy: https://openwebui.pollinations.ai and https://openwebui.myceli.ai
  redirect there (Cloudflare redirect rules).
- Staging: https://openwebui-staging.braverock-ffa107ac.swedencentral.azurecontainerapps.io
- Login: OAuth 2.1 code + PKCE against the environment's Enter URL. Public
  client, no secret. Discovery is the RFC 8414 document; Pollinations serves no
  `openid-configuration` alias.

## Layout

| File | Role |
|------|------|
| `config.js` | Both targets and the Container App: every Open WebUI setting as env vars |
| `ui-defaults.js` | Pinned models and prompt suggestions new users see first |
| `scripts/deploy.mjs` | Create or update the Container App and its Blob Storage role |
| `scripts/apply-ui-defaults.mjs` | Write those defaults into an existing database through the admin API |
| `scripts/azure-setup.sh` | One-time network, storage and environment setup (already done) |
| `scripts/verify.mjs` | Checks production health and the legacy redirects |

No Dockerfile: Azure Container Apps pulls the upstream
`ghcr.io/open-webui/open-webui` image named in `config.js`.

## State

Everything runs in Azure Sweden Central, in one Container Apps environment
(`cae-openwebui`) on the `vnet-openwebui` network. The apps reach both
PostgreSQL servers through private endpoints, so the database firewalls never
need an app address.

- Users, chats, configuration and pgvector indexes: Azure PostgreSQL
  (`pollinations-openwebui-prod`, staging on `pollinations-openwebui-canary`).
- Uploaded files: Blob Storage (`stopenwebuisweden`, one container per
  target), written with the app's managed identity, so there is no storage key.
- One replica, always on: Open WebUI keeps websocket state in memory.

RAG embeds locally with the bundled `sentence-transformers/all-MiniLM-L6-v2`
(`RAG_EMBEDDING_ENGINE` unset). RAG, image and audio all authenticate with a
single static key rather than the per-user OAuth token the chat connection uses,
so pointing them at gen would bill every user's documents to one wallet.

Runtime secrets live encrypted in `secrets/secrets.vars.json` (sops), with
separate production and staging sections, and become Container App secrets on
deploy:

- `WEBUI_SECRET_KEY`: session signing key. Changing it logs everyone out.
- `DATABASE_URL`: Postgres connection string (staging uses its own database).

## Config vars are seeded once, not on every boot

Production uses Chat Completions; staging uses Responses with
`ENABLE_RESPONSES_API_STATEFUL=false`. Staging connects only to staging Gen
and staging Enter, and has no external MCP tool server. Both discover the full
model catalog (`MODEL_IDS=[]`). Managed agents' own configured MCP tools are independent of Open
WebUI's external tool servers.

Titles, tags and follow-up suggestions use `openai/gpt-5-nano`, not the selected
chat model. For existing databases, set `task.model.external` to that ID; this
global setting applies to existing users too.

On an existing staging database, also update `openai.api_base_urls`,
`openai.api_configs` (`api_type` and `model_ids`), and
`tool_server.connections` to match the staging configuration. Preserve
users/chats and unrelated settings. Restart the staging container to apply
the new OAuth environment. Its `OAUTH_CLIENT_ID` must be registered in staging
Enter; production client registrations do not exist in staging automatically.

Every setting in `DEFAULT_CONFIG` (`OPENAI_API_CONFIGS`, `TOOL_SERVER_CONNECTIONS`,
...) is written to the Postgres `config` table only when the key is *missing*:
`Config.seed_defaults` inserts new keys and `Config.get` reads the stored row
first. Editing one of those env vars on a database that has already booted does
nothing. Change the stored row instead, or use the admin API where one exists
(`POST /api/v1/retrieval/embedding/update` both writes the config and rebuilds
the in-memory embedding function, which a bare `UPDATE` does not):

The database only accepts connections from inside the Azure network. Run SQL
from the app itself, for example `az containerapp exec -g rg-openwebui-production
-n openwebui --command bash`, then Python with `psycopg2` and `DATABASE_URL`.

## What a new user sees

The catalog behind the connection has 300+ entries, media and community models
included, so the defaults in [`ui-defaults.js`](ui-defaults.js) shape the first
minute:

- Four everyday models that need no paid balance are pinned for users who have
  not pinned any, and new chats open on `openai/gpt-5.4-nano`. The rest of the
  picker keeps the order gen serves it in.
- Four prompt suggestions replace the upstream ones.
- No "share to Open WebUI Community" button (it uploads chats to openwebui.com)
  and no arena models.

Edit `ui-defaults.js` to change them. `config.js` seeds them as env vars, which
Open WebUI reads only while the setting is missing (see above), so a database
that has already booted keeps the old values. Apply them with the admin API
instead; an admin key or JWT is needed, and the script reads each form before
changing it so `DEFAULT_MODEL_METADATA` (builtin tools off) is not reset:

```bash
OWUI_URL=https://openwebui.pollinations.app OWUI_TOKEN=<admin key> node scripts/apply-ui-defaults.mjs
```

No restart is needed; users see the change on their next page load. A user's
own pins and settings are not overwritten.

## Restarting the app

A deploy that changes the app's settings or image starts a new revision; the
old one keeps serving until the new one passes its health check. A deploy that
changes only a secret does not restart anything. Restart the revision then:

```bash
az containerapp revision restart -g rg-openwebui-production -n openwebui \
  --revision "$(az containerapp show -g rg-openwebui-production -n openwebui \
  --query properties.latestRevisionName -o tsv)"
```

## Tool servers

`https://mcp.pollinations.ai/` (the endpoint is the root path; `/mcp` 404s) is
registered as an MCP tool server with `auth_type: system_oauth`, the same
per-user consent key as the model connection, so a generation started from a
tool call is billed to the signed-in user. Two fields are easy to miss:
`config.enable` must be true, and `config.access_grants` must carry an explicit
public read grant — an empty grant list means admin-only, not everyone.

That MCP server is opt-in per chat. Open WebUI's *builtin* tools are not: it
appends their specs to every request coming from its UI unless the model sets
`meta.capabilities.builtin_tools` false (`utils/middleware.py`). Models fetched
from a connection have no row in the `model` table, so the only lever is the
global default, `DEFAULT_MODEL_METADATA` / `models.default_metadata`, which
`utils/models.py` applies to them wholesale. We set it to
`{"capabilities": {"builtin_tools": false}}` — without it, managed agents and
community models that reject a `tools` field 400 on every UI chat.

`models.base_models_cache` is false and `Config.get_many` reads the row per
request, so changing that config row takes effect immediately, for existing
chats and users too. No container restart, no per-chat migration.

## Update the image

Bump `IMAGE` in `config.js`, deploy staging, check it, then deploy production.

## Development and deployment

```bash
npm test
npm run deploy:staging    # needs sops and az, logged in to the subscription
npm run deploy            # production
npm run verify            # read-only production checks
```

Changes go through a pull request into `main`; CI runs `npm test`. Deploys run
from a maintainer machine with the Azure CLI until a CI identity exists. Deploy
staging first and check `/health`, `/health/db`, sign-in, a chat and a file
upload.

The custom domain `openwebui.pollinations.app` is bound to the production
Container App with a managed certificate. Its Cloudflare DNS record is proxied;
the `pollinations.app` zone keeps an exact `openwebui.pollinations.app/*` route
with no Worker so Gen's wildcard route does not catch it.

### Rolling back

- **A bad change on Azure:** check out the last good commit of this repository
  and run `npm run deploy` (or `deploy:staging`) again. Don't reactivate old
  revisions: the first one, made by `az containerapp create`, has no settings
  or secrets.
- **Back to Cloudflare** (only while the old `openwebui` Worker still exists and
  the database still allows its egress IPs): in the `pollinations.app` zone delete
  the `openwebui` CNAME, then add `openwebui.pollinations.app` back as a custom
  domain of the Worker. Data is shared, so nothing needs copying. The Worker runs
  0.11.3; 0.11.4 has no database migrations, so both read the same schema.
- Once the Worker is deleted and the database is private (below), Azure is the
  only way back; roll back by redeploying an earlier commit.

### After the cutover

When production has been quiet for a day, delete the Cloudflare Worker and close
public access to both databases; the apps reach them through the private
endpoints. Commands are at the end of `scripts/azure-setup.sh`.

## Login requirements on the Pollinations side

- The production App Key (`pk_`) needs the exact callback URI
  `https://openwebui.pollinations.app/oauth/oidc/callback`. Staging has its own
  App Key and callback.
- `OAUTH_CLIENT_SECRET` stays empty. With a secret, authlib switches to Basic
  auth and drops `client_id` from the token request, which the Pollinations
  token endpoint rejects.
- `OAUTH_SCOPES=profile`: email is only returned with that scope. A user who
  unticks "profile" on the consent screen cannot log in.
- There is no refresh grant. The consent key expiry (`OAUTH_AUTHORIZE_PARAMS`)
  is the re-login interval for API access.

## Source and attribution

Extracted from [Pollinations’ Open WebUI integration at `7689807758`](https://github.com/pollinations/pollinations/tree/76898077586a6047046772e3566fcb27307cc1ae/apps/openwebui).
[Earlier integration history and contributors](https://github.com/pollinations/pollinations/commits/76898077586a6047046772e3566fcb27307cc1ae/apps/openwebui)
remain available in the original repository. This integration is MIT licensed;
[upstream Open WebUI](https://github.com/open-webui/open-webui) retains its own
license and attribution. This repository consumes its pre-built image.
