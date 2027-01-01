# Agent integration guide

This guide is for developers who build an MCP client or an agent product on
top of Paxaver. It covers the machine-readable contract: endpoint, discovery,
sign-in, scopes, gating, confirmation and idempotency. The
[README](./README.md) holds the user-facing connect instructions, the tool
catalogue and the scope table; this guide does not repeat them.

The production endpoint is:

```text
https://mcp.paxaver.com/mcp
```

The staging endpoint is `https://mcp.paxaver.dev/mcp`. Both speak MCP protocol
`2025-06-18` over Streamable HTTP (`POST` JSON-RPC). `server/discover` also
advertises `2026-07-28`. The server accepts a bare `POST /` as `POST /mcp` for
clients that register only an origin. Every call that requires a token returns
`401` with a `WWW-Authenticate` header that names the protected-resource
metadata URL — use it to start the sign-in flow. `server/discover`,
`/.well-known/*`, the OAuth endpoints and `/health` are public by design.

## Discovery chain

Do not hard-code endpoint URLs. Resolve them in this order:

1. `GET /.well-known/oauth-protected-resource` (RFC 9728; the `/mcp` path
   variants are also served). The response gives `resource`,
   `authorization_servers`, `scopes_supported`,
   `bearer_methods_supported: ["header"]` and
   `resource_parameter_supported: true`.
2. `GET /.well-known/oauth-authorization-server` or
   `GET /.well-known/openid-configuration` on each authorization server. The
   response gives `authorization_endpoint`, `token_endpoint`,
   `revocation_endpoint`, `registration_endpoint`, `jwks_uri`, the supported
   grant types (`authorization_code`, `refresh_token`), response type (`code`),
   token endpoint auth methods (`none`, `client_secret_basic`,
   `client_secret_post`), `code_challenge_methods_supported: ["S256"]`,
   `require_pkce: true`, `resource_parameter_supported: true` and
   `scopes_supported`.
3. `GET /.well-known/mcp/server-card.json` returns an unauthenticated snapshot
   of every tool's input schema and every prompt's arguments. Use it to
   inspect the
   contract before sign-in; for the live, role- and scope-filtered catalogue
   call `tools/list` after authentication.

## Registration and sign-in

1. Register the client with `POST /oauth/register` (RFC 7591 dynamic client
   registration). The facade registers the client with every regional Paxaver
   auth server and returns one composite `client_id` — and a composite
   `client_secret` when the metadata asks for one. Public clients (token
   endpoint auth method `none`) and confidential clients are both supported.
   If any region rejects the registration, the whole registration fails.
2. Send the user to `authorization_endpoint` (`GET /oauth/authorize`) with the
   usual OAuth parameters: `response_type=code`, `client_id`, `redirect_uri`,
   `scope`, `state`, a PKCE `code_challenge` (method `S256` — required), and
   the `resource` parameter set to the `resource` value from step 1 of the
   discovery chain. The facade shows a region picker; the user picks their
   Paxaver region and signs in on that region's auth server, which performs
   every OAuth check.
3. Exchange the authorization code at `token_endpoint` (`POST
/oauth/token`). Access tokens are regional ML-DSA-44 JWTs validated
   through the regional JWKS; the `iss` claim identifies the region. The
   refresh token grant is supported; revoke tokens at `revocation_endpoint`
   (`POST /oauth/revoke`).

## Scopes and re-authorization

The live scope vocabulary is `scopes_supported` in the protected-resource
metadata — read it there rather than from this document. A connection that
asks for the legacy `tools` scope keeps every tool it had before, until the
sunset announced for legacy tokens. A connection that names narrow scopes sees
only the tools those scopes cover in `tools/list`, and a call the grant does
not cover is refused with HTTP `403` and
`WWW-Authenticate: Bearer error="insufficient_scope", scope="<missing>"`. A
client that supports re-authorization should treat that response as a signal
to run the sign-in flow again with the missing scopes added.

## Subscription and role gating

Every tool and prompt call requires an active Paxaver subscription (Parent AI
or PAC AI), with two exceptions. `sign_out` needs a signed-in session but no
subscription. The five public tools (`find_school`, `school_profile`,
`public_school_events`, `school_food_programs`, `how_to_join`) need no token,
subscription or scope. Role-gated school write tools additionally need the PAC
AI `full` tool level; the role-gated staff read tools need only an active
subscription. An unsigned or unsubscribed connection gets a subscription
error, not a scope error; the two are distinct.

## Tool contract for clients

- Call `tools/list` for the live catalogue: it is filtered by the caller's
  roles and granted scopes, and every call is re-authorized before dispatch.
- Financial and destructive tools are labelled for confirmation. Lunch
  ordering is draft → review → pay: `create_lunch_order_draft`,
  `update_lunch_order_draft`, `pay_lunch_order_draft`.
- Writes are idempotent inside a 10-minute window. Every write tool accepts an
  optional `request_id`; the same value is the same write, a new value is a
  new write. Do not reuse a `request_id` for a different write — the backend
  rejects it with a conflict error. Details in the README's "Retrying writes".
- When the backend parks an action for approval, it answers `202` with a
  `confirmation_required` result. The server shows the summary in a
  confirmation form for clients that support MCP elicitation. A client without elicitation
  gets a pending result that says the action was not completed — nothing was
  charged or changed — and that the user can do it directly in Paxaver, on the
  website or in the app. Poll
  `get_confirmation_status` for the outcome — pass the pending id as
  `confirmation_id`, and the result's `schoolSlug`, when present, as
  `school_slug`. (`get_operation_status` is unrelated: it polls
  announcement drafts and is staff-role-gated.)

## Errors and privacy

Errors are sanitized before they reach the client: no backend internals, no
secrets, no stack traces. The MCP server does not log user data. The only
contact information a tool returns is the caller's own sign-in email. Student
data is limited to IDs, names and school slugs; allergies, notes and other PII
are not exposed in read responses. A parent-issued child credential is
read-only: it sees only `get_my_context`, `get_lunch_menu` and
`list_my_lunch_orders`, and `get_my_context` reports
`assistantMode: 'child'` with `assistantWalletSpend: false`.

## Self-hosting note

Self-hosted and local (Miniflare) instances perform no token-revocation
check: a revoked token stays valid until it expires. Tokens are still
verified by signature, expiry and a live user-context load.

## Skills

The repository ships three agent skills under `skills/` — `paxaver-parent`,
`paxaver-child` and `paxaver-school`. They are end-user workflow packs that
walk a person through common tasks. They are not client SDKs and contain no
transport or OAuth code; use this guide and the MCP specification for the
client side.
