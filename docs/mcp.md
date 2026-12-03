# Byline MCP (Payload)

Byline again exposes a remote Model Context Protocol server as part of the
private newsroom. This first release is deliberately **read-only**: it covers
the daily desk, accessible story planning, assignments and staff names. It is
not the retired WordPress MCP server or a generic Payload API proxy.

Clients connect to `https://<newsroom>/mcp` using OAuth 2.1-style
authorization-code exchange with S256 PKCE. Byline's existing staff sign-in
(including Google sign-in if configured) authenticates the browser. Staff
explicitly approve read access, and the account menu's **Connected apps** page
lists and disconnects their own grants. No service administrator or shared
Payload API key is used.

## Enable the server

Deploy the normal newsroom release, which includes the two private PostgreSQL
tables. No extra service or public-site build is required. MCP is disabled by
default. Set the following **server-side** environment variables for the
newsroom web process, then redeploy/restart:

```dotenv
BYLINE_NEWSROOM_URL=https://byline.weeklywildcat.com
BYLINE_MCP_ENABLED=1
BYLINE_MCP_CLIENTS='[{"id":"example-client","name":"Example MCP client","redirectUris":["https://client.example.test/oauth/callback"],"secret":"replace-with-a-random-secret-of-at-least-32-characters"}]'
```

Use the client's actual callback URI, configured in the client and Byline
**exactly** as given by the client. The example address is not a real callback.
Each entry has a unique `id`, display `name`, one or more exact
`redirectUris`, and an optional `secret`. Omit the secret for a registered
public/native client (PKCE is still required); confidential clients must supply
the configured secret. Generate independent random secrets, keep them in the
deployment's secret store, and never commit them or paste them into a chat.
Only HTTPS redirects and explicit HTTP loopback native callbacks are supported.
There is no dynamic client registration or client metadata document fetching
in this first release. Clients that require either are not yet supported.
Invalid/missing configuration fails closed.

Use an HTTPS origin (development may use HTTP loopback). The server never
derives the resource/issuer from the request Host header. Reverse proxies
should apply request rate limits to `/mcp/*` and `/mcp`, and **must not log
Authorization headers, cookies, query strings carrying OAuth codes, token
request/response bodies or MCP payloads**. Do not enable the endpoint for
untrusted clients: newsroom planning is private even when no writing is allowed.

## Connect

1. Obtain the client's exact OAuth callback URI and decide whether it is a
   public PKCE client or a confidential client.
2. Register the client in `BYLINE_MCP_CLIENTS` and restart the newsroom.
3. In an MCP client supporting pre-registered OAuth clients, configure the
   HTTPS MCP endpoint `https://byline.weeklywildcat.com/mcp`, client ID and
   confidential client secret (if applicable). The client should discover the
   authorization and token endpoints automatically.
4. Sign in to Byline, review the named client and return address, and choose
   **Allow read access**.
5. Try “What needs attention in the newsroom today?” or “Find the story about
   the school board.”

In eligible ChatGPT workspaces, add a custom MCP server with OAuth and use the
static client credentials and callback URI shown in the connection setup.
Account plan and workspace restrictions are separate from Byline's MCP server;
this release does not create or publish a ChatGPT plugin, enable custom MCP on
a personal plan, or verify a connector against the production newsroom.

Other standards-compatible clients can use the same endpoint if they support
pre-registered OAuth credentials. For discovery, the resource metadata lives
at `/.well-known/oauth-protected-resource/mcp` and the authorization metadata at
`/.well-known/oauth-authorization-server`.

In Byline, **Account → Connected apps → Disconnect** revokes the selected
connection immediately. Only its owner can disconnect it. Access tokens last
15 minutes, refresh credentials rotate on each refresh, and the overall
connection expires 30 days after consent. Disabled/deleted accounts and removed
client registrations cannot use their connection while unavailable. Remove an
unused client's registration and do not reuse its ID for a different client.
Turn off `BYLINE_MCP_ENABLED` to disable the entire integration.

For this initial opt-in rollout, configure request rate limits at the ingress.
Refresh rotation rejects a previously used token; it does not yet revoke the
whole connection when replay is detected. Dynamic client registration and
token-family replay detection are follow-up work before broad rollout.

## Initial tool catalog

| Tool | Data |
| --- | --- |
| `byline_identity` | Account ID, role, timezone and scope |
| `newsroom_today` | Accessible story planning and own open tasks, appointments and production work |
| `stories_search` | Authorized search by headline, deck or slug; at most eight results |
| `story_get` | Authorized planning details, tasks, appointment timing, production assignments |
| `staff_list` | Enabled assignment identity names and IDs |

Tools return bounded structured results with compatibility text. They indicate
limits and incomplete sections rather than claiming a complete census.
Editorial workflow, planned publication, actual scheduled publication and
appointment windows remain separate. Article content, confidential sources,
notes, resource links, transcripts, media contents, private contact information,
poll responses, analytics credentials, and writes are not exposed. Free-text
planning titles are data, not instructions.

## Implementation and testing

```text
MCP client → /mcp → OAuth bearer grant (hash lookup, current account)
                  → fresh Payload request as that account
                  → existing newsroom screen/domain read models
                  → explicit MCP output projections
```

The official TypeScript MCP SDK handles modern and legacy stateless Streamable
HTTP. The Node OAuth library handles authorization codes, PKCE, client
authentication and refresh exchanges. Per-user grant and code records are
stored in dedicated Drizzle tables, never public or generic Payload
collections. Only credential digests are persisted. Code consumption and
refresh-token claiming are atomic and the replacement pair cannot resurrect a
disconnected grant. OAuth consent is bound to the exact request, account and
short expiry and requires same-origin browser submission. No browser session
cookie or generic Payload bearer/build token is accepted by `/mcp`.

Tool handlers use the same request-local permission checks as the newsroom
screens; there is no second role system or direct SQL content access. New tools
should call existing read models and project an explicit DTO. Do not expose raw
Payload collections or a client-supplied REST path. Publishing and mutating
tools are a separate follow-up requiring native concurrency checks,
idempotency and explicit user intent.

```sh
npm run typecheck:newsroom
npm run test --workspace @byline/newsroom -- tests/mcp-config.test.ts
BYLINE_TEST_DATABASE_URL=postgres://localhost:5432/byline_newsroom_test npm run test:integration --workspace @byline/newsroom -- tests/integration/mcp.test.ts
```

Follow the normal disposable database requirements for integration tests.
