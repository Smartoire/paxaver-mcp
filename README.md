# Paxaver MCP Server

> AI-facing adapter over the [Paxaver](https://paxaver.com) school community platform.
> Implements the Model Context Protocol (MCP) on Cloudflare Workers with ML-DSA-44
> JWT validation, capability-first authorization, and Streamable HTTP transport.

[![npm version](https://img.shields.io/npm/v/@paxaver/mcp.svg)](https://www.npmjs.com/package/@paxaver/mcp)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](./LICENSE)
[![MCP Badge](https://lobehub.com/badge/mcp/paxaver)](https://lobehub.com/mcp/paxaver)
[![Paxaver MCP Server MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/Smartoire/paxaver-mcp/badges/score.svg)](https://glama.ai/mcp/servers/Smartoire/paxaver-mcp)
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/smartoire/paxaver-mcp)
[![Wellknown](https://wellknown.network/agents/paxaver-mcp/badge.svg)](https://wellknown.network/agents/paxaver-mcp)
[![mcptry](https://mcptry.com/badge/io.github.Smartoire/paxaver-mcp)](https://mcptry.com/servers/io.github.Smartoire/paxaver-mcp)
[![Paxaver MCP — listed on Serverdex](https://serverdex.io/brand/badge.svg)](https://serverdex.io/server/io-github-smartoire-paxaver-mcp?utm_source=badge)

---

## What this is

The Paxaver MCP server lets AI assistants (ChatGPT, Claude, Perplexity, and any
MCP-compatible client) act on behalf of a Paxaver user: check a lunch menu, order
lunch, review wallet balance and transaction history, register for fundraising
events, enroll students in school programs, volunteer, and — for school
administrators — manage restaurants, menu items, events, attendee check-in,
volunteer shifts, program waitlists, and daily orders.

It is a **thin adapter**. It contains no business logic and holds no database,
payment, or email credentials. Every action runs against the Paxaver backend API
as the authenticated user, and errors are sanitized before they reach the client.

---

## Connect

**ChatGPT:** add Paxaver from the ChatGPT plugin directory:
<https://chatgpt.com/plugins/plugin_asdk_app_6abf1ac214888191afe622642d0e035f>

**Cursor:**

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=paxaver&config=eyJ1cmwiOiJodHRwczovL21jcC5wYXhhdmVyLmNvbS9tY3AifQ%3D%3D)

Point another MCP-compatible client at the hosted endpoint and sign in with a
Paxaver account when prompted (OAuth 2.1 Authorization Code + PKCE):

```text
https://mcp.paxaver.com/mcp
```

The server speaks MCP protocol `2025-06-18` over Streamable HTTP (`POST /mcp`);
its `server/discover` response also advertises `2026-07-28`. One endpoint
serves all regions; the user's region is resolved from their account at
sign-in.

Tool calls and prompts require an active Paxaver subscription (Parent AI or
PAC AI); `sign_out` is the only exception. Role-gated school write tools
additionally require the PAC AI `full` tool level; the role-gated staff read
tools need only an active subscription.

---

## Install

```bash
npm install @paxaver/mcp
```

The package ships the Worker source for self-hosting and development. Most users
only need the hosted endpoint above.

### Run locally

```bash
pnpm install        # Node >= 26.8.2, pnpm >= 10
pnpm dev            # Miniflare on http://localhost:8787 — MCP endpoint: POST /mcp
```

### Docker

```bash
docker build -t paxaver-mcp .
docker run -p 8787:8787 paxaver-mcp
# MCP endpoint: http://localhost:8787/mcp
```

Self-hosted and local instances perform no token-revocation check: a revoked
token stays valid until it expires. Tokens are still verified by signature,
expiry, and a live user-context load.

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the full development setup.

---

## Tools

The server exposes 48 tools grouped into eight categories. Visibility in
`tools/list` is filtered by the caller's roles; every call is re-authorized
before dispatch, and the backend re-checks data-level access (defense-in-depth).

| Category                | Tools                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User / wallet           | `get_my_context`, `sign_out`, `get_my_wallet_balance`, `list_my_wallet_transactions`                                                                                                                                                                                                                                       |
| Lunch ordering          | `get_lunch_menu`, `list_my_lunch_orders`, `create_lunch_order_draft`, `update_lunch_order_draft`, `discard_lunch_order_draft`, `pay_lunch_order_draft`, `cancel_my_lunch_order`                                                                                                                                            |
| Events & volunteering   | `list_school_events`, `get_school_event`, `register_for_event`, `list_my_event_registrations`, `cancel_my_event_registration`, `list_my_volunteer_signups`, `sign_up_for_volunteer_shift`, `cancel_my_volunteer_signup`, `list_event_contributions`, `pledge_event_contribution`, `cancel_my_contribution`                 |
| Event administration    | `create_school_event`, `update_school_event`, `cancel_school_event`, `list_event_attendees`, `check_in_event_ticket`, `create_volunteer_shift`, `list_event_contribution_roster`, `create_event_contribution_item`, `update_event_contribution_item`, `create_event_contribution_booth`, `update_event_contribution_booth` |
| Sports days             | `list_sports_meets`, `get_sports_results`                                                                                                                                                                                                                                                                                  |
| Programs                | `list_school_programs`, `register_for_program`, `cancel_program_registration`, `list_program_registrations`, `admit_program_registration`                                                                                                                                                                                  |
| Fundraising             | `list_fundraising_campaigns`                                                                                                                                                                                                                                                                                               |
| Restaurant / menu admin | `list_school_restaurants`, `create_school_restaurant`, `list_restaurant_menu_items`, `create_restaurant_menu_item`, `update_restaurant_menu_item`, `archive_restaurant_menu_item`, `schedule_lunch_menu_item`                                                                                                              |

### Tool errors

A tool call that fails in Paxaver returns a normal tool result with
`isError: true`. The model sees the failure and can explain it to the user.
The result carries a machine-readable object in `structuredContent.error`:

```json
{
  "isError": true,
  "content": [{ "type": "text", "text": "Insufficient wallet balance." }],
  "structuredContent": {
    "error": { "code": "INSUFFICIENT_FUNDS", "message": "Insufficient wallet balance.", "retryable": false }
  }
}
```

- `code` is one of the stable codes in the table below. The codes do not
  change with backend wording.
- `retryable` is `true` when the same call may succeed if it is sent again
  later.
- `message` is short text for the user. For most codes it is fixed text. The
  adapter writes some refusals itself, for example the regional wallet top-up
  link. On the tools that pass them through, `VALIDATION_ERROR` messages come
  from the backend's user-facing text. Backend details, stack text and internal
  identifiers are never included.

| Code                          | Retryable | Meaning                                                      |
| ----------------------------- | --------- | ------------------------------------------------------------ |
| `UNAUTHORIZED`                | no        | Sign-in failed. The user must reconnect (see below).         |
| `FORBIDDEN`                   | no        | The caller may not perform this action.                      |
| `NOT_FOUND`                   | no        | The resource does not exist, or the caller cannot access it. |
| `SUBSCRIPTION_REQUIRED`       | no        | An active subscription is required.                          |
| `ASSISTANT_PAYMENTS_DISABLED` | no        | Assistant payments are off for this account.                 |
| `VALIDATION_ERROR`            | no        | The request was invalid. Check the parameters.               |
| `INSUFFICIENT_FUNDS`          | no        | The wallet balance does not cover the charge.                |
| `CONFLICT`                    | no        | The action conflicts with the current state.                 |
| `SIGN_OUT_UNAVAILABLE`        | no        | This session cannot be signed out here. Disconnect the app.  |
| `ALREADY_CANCELLED`           | no        | The item is already cancelled.                               |
| `LABELS_SENT`                 | no        | The order can no longer change because its labels were sent. |
| `ORDER_TOTAL_MISMATCH`        | no        | The order total changed. Review the order and try again.     |
| `ORDER_BATCH_CHECKOUT`        | no        | The order could not be paid.                                 |
| `PAYMENT_STATE_UNKNOWN`       | yes       | The payment state is not confirmed. Check the order first.   |
| `IDEMPOTENCY_OUTCOME_UNKNOWN` | yes       | The outcome is not confirmed. Check the current state first. |
| `RATE_LIMITED`                | yes       | Too many requests. Wait before retrying.                     |
| `WRONG_TENANT`                | no        | The account is not set up for the region of this request.    |
| `SCHOOL_UNAVAILABLE`          | yes       | The school service is temporarily unavailable.               |
| `STRIPE_ACCOUNT_DASHBOARD`    | no        | The school payment setup needs attention before payment.     |
| `STRIPE_ACCOUNT_FEE_PAYER`    | no        | The school payment setup needs attention before payment.     |
| `STRIPE_COUNTRY_MISMATCH`     | no        | The payment setup for this region needs attention.           |
| `GONE`                        | no        | The feature or resource is no longer available.              |
| `PARSE_ERROR`                 | no        | The Paxaver service could not read the request.              |
| `INTERNAL_SERVER_ERROR`       | yes       | The Paxaver service failed. Try again later.                 |
| `UPSTREAM_UNAVAILABLE`        | yes       | The Paxaver service is temporarily unavailable.              |
| `BACKEND_ERROR`               | no        | The request could not be completed.                          |

**Sign-in failures are protocol errors.** When Paxaver rejects the sign-in,
the server returns a JSON-RPC error (`-32001`, "Authentication failed") and
no tool result. The client must ask the user to sign in again.

**Repeated writes.** When a write returns a conflict, the server reads the
resource again before it reports the failure:

- If the change is already in effect, the call succeeds with
  `outcome: "already_done"` and the current `state`. The model can report that
  the action is already done.
- If the resource is in another state, the call returns `isError: true` with
  `code: "CONFLICT"`, `outcome: "conflict"` and the current `state`.
- If the state cannot be read, the call returns `isError: true` with
  `code: "CONFLICT"` and no state. It never reports success without confirmation.

The re-read covers lunch order cancel and pay, program registration and
cancellation, and event registration. A repeated cancel of an event ticket,
volunteer signup or contribution pledge returns the backend's own error
(`VALIDATION_ERROR`). Those tools do not confirm the state yet.

### Prompts

The server registers four prompts: `daily_lunch_menu`, `wallet_balance`,
`upcoming_events`, and `lunch_order_helper` (optional `student_name` argument).
Availability and content are returned by `prompts/list` and `prompts/get`.

Ordering is draft → review → payment: `create_lunch_order_draft`, adjust
with `update_lunch_order_draft`, then `pay_lunch_order_draft`.

`sign_out` ends the caller's sign-in for this MCP connection: the next request
gets the usual sign-in challenge. An app that holds its own Paxaver credentials
cannot be signed out this way — the result directs the user to disconnect
Paxaver in that app or in their Paxaver account settings instead.

Pre-2.5 tool names still resolve to the canonical tools but are no longer
advertised; the retired `order_lunch` tool is removed. Financial and destructive
tools are labeled for confirmation in `tools/list`. For a paid event,
`register_for_event` does not charge the wallet until the user accepts a
confirmation form (MCP elicitation) that shows the total. A client that cannot
show the form gets an error, and the user registers in the Paxaver app. A
server deployed without `INTERNAL_SERVICE_SECRET` cannot confirm paid
registrations at all — the call fails closed the same way. Priced programs
follow the same pattern: `register_for_program` takes `payment_method` —
`wallet` (the default) debits the wallet only after the same confirmation
form, while `card` returns a `paymentUrl` Stripe Checkout link and its
`paymentStatus` stays `pending` until the payment settles.
`list_program_registrations` rows report `paymentStatus`, `paymentMethod` and
`paidAt`.

### Privacy

The only contact information returned through MCP tools is the caller's own
sign-in email — `get_my_context` includes it so a client can answer "which login
am I on?", and `sign_out` names the account it signs out. Phone, address, and
other contact fields are never returned. Student data is limited to IDs, names,
and school slugs; allergies, notes, birthday, and other PII are not exposed in
read responses. The MCP server does not log user data.

### Skills and child access

The repository ships three agent skills under `skills/` — `paxaver-parent`,
`paxaver-child` and `paxaver-school` — that walk a client through the common
parent, child and staff workflows. A parent can issue a read-only child
credential: it sees only `get_my_context`, `get_lunch_menu` and
`list_my_lunch_orders`, every other tool call is refused, and `get_my_context`
reports `assistantMode: 'child'` with `assistantWalletSpend: false`.

---

## Documentation

| Document                             | Topic                                      |
| ------------------------------------ | ------------------------------------------ |
| [CHANGELOG.md](./CHANGELOG.md)       | Release history                            |
| [SECURITY.md](./SECURITY.md)         | Vulnerability reporting policy             |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Development setup and contribution process |

Internal documentation (architecture, authentication, authorization, full tool
reference, deployment, security model, test scenarios) lives in the private
Paxaver monorepo under `docs/paxaver-mcp/` and is intentionally not published.

---

## Tech stack

- **Runtime:** Cloudflare Workers
- **Framework:** [Hono](https://hono.dev) v4
- **JWT:** [jose](https://github.com/panva/jose) v6 (ML-DSA-44 via JWKS)
- **Protocol:** MCP `2025-06-18` (also `2026-07-28`), Streamable HTTP
- **Build/deploy:** [Wrangler](https://developers.cloudflare.com/workers/wrangler/) v4
- **Test:** [Vitest](https://vitest.dev) v5 (Workers pool + Node pool)

---

## Support

- Bug reports and feature requests:
  [GitHub issues](https://github.com/Smartoire/paxaver-mcp/issues)
- Security reports: see [SECURITY.md](./SECURITY.md)

## License

Apache-2.0. Copyright (c) 2026 Smartoire. See [`LICENSE`](./LICENSE).
