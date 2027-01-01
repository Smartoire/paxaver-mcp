# Paxaver MCP Server

> AI-facing adapter over the [Paxaver](https://paxaver.com) school community platform.
> Implements the Model Context Protocol (MCP) on Cloudflare Workers with ML-DSA-44
> JWT validation, role and entitlement authorization, and Streamable HTTP transport.
> The `capability` and `classifications` values in `tools/list` are advertised metadata,
> not access checks.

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
lunch, review wallet balance and transaction history, register for school events,
track fundraising campaign progress, enroll students in school programs, and
volunteer. For school administrators, it can add restaurants, manage restaurant
menu items, schedule daily menu items, manage events, check in attendees, create
volunteer shifts, admit waitlisted program registrations, and view school-wide
lunch orders.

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

### Client compatibility

| Client                    | Transport                      | Auth                         | Status    | Notes                                                                                                            |
| ------------------------- | ------------------------------ | ---------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------- |
| ChatGPT                   | Streamable HTTP                | OAuth 2.1 (Auth Code + PKCE) | Supported | Listed in the ChatGPT plugin directory (link above).                                                             |
| Claude (claude.ai)        | Streamable HTTP                | OAuth 2.1 (Auth Code + PKCE) | Supported | `claude.ai` is an allowed origin.                                                                                |
| Perplexity                | Streamable HTTP                | OAuth 2.1 (Auth Code + PKCE) | Supported | `www.perplexity.ai` is an allowed origin.                                                                        |
| Cursor                    | Streamable HTTP                | OAuth 2.1 (Auth Code + PKCE) | Supported | Deeplink install (above) and the `.cursor-plugin/` manifest.                                                     |
| VS Code                   | Streamable HTTP                | OAuth 2.1                    | Supported | `vscode.dev` and `insiders.vscode.dev` are allowed origins.                                                      |
| Microsoft Copilot / Teams | Streamable HTTP                | OAuth 2.1                    | Supported | `*.teams.microsoft.com` and `*.cloud.microsoft` are allowed origins; `certification/microsoft/` ships a package. |
| Glama                     | stdio bridge → Streamable HTTP | OAuth 2.1                    | Listed    | Registry listing (`glama.json`); Glama reaches the hosted endpoint through `scripts/stdio-bridge.mjs`.           |
| Alexa                     | —                              | —                            | Not MCP   | Alexa is a separate intent layer (`apps/mcp/src/alexa/`), not an MCP client.                                     |

"Supported" means the client has a working install path and its origin is
allowed; it is not an automated per-client verification. Protocol conformance
is checked by `pnpm conformance`, which runs the official
`@modelcontextprotocol/conformance` suite at spec version `2025-06-18`
against a local `wrangler dev` server. The suite exercises the anonymous
discovery surface only — methods that require a Bearer token are listed in
`conformance/expected-failures.yaml` because the conformance client cannot
send auth headers; `tools/call` and other authenticated behavior is covered
by the repository's unit and API tests.

Tool calls and prompts require an active Paxaver subscription (Parent AI or
PAC AI). Two read-only exceptions need no account at all: `sign_out`, and the
five anonymous public tools (`find_school`, `school_profile`,
`public_school_events`, `school_food_programs`, `how_to_join`), which also
answer `initialize` and `tools/list` for callers without a token — those
callers see only the public toolset. Role-gated school write tools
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

The server exposes 100 tools grouped into categories. Visibility in
`tools/list` is filtered by the caller's roles and granted scopes (see
[Scopes](#scopes)); every call is re-authorized before dispatch, and the backend
re-checks data-level access (defense-in-depth).

| Category                 | Tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User / wallet            | `get_my_context`, `sign_out`, `get_my_wallet_balance`, `list_my_wallet_transactions`, `list_pending_approvals`, `get_confirmation_status`, `list_my_notifications`, `get_my_calendar`                                                                                                                                                                                                                                                                                                                 |
| Lunch ordering           | `get_lunch_menu`, `list_my_lunch_orders`, `get_quick_picks`, `create_lunch_order_draft`, `copy_lunch_orders`, `update_lunch_order_draft`, `discard_lunch_order_draft`, `pay_lunch_order_draft`, `cancel_my_lunch_order`, `change_lunch_order`                                                                                                                                                                                                                                                         |
| Events & volunteering    | `list_school_events`, `get_school_event`, `register_for_event`, `list_my_event_registrations`, `cancel_my_event_registration`, `list_my_volunteer_signups`, `sign_up_for_volunteer_shift`, `cancel_my_volunteer_signup`, `list_event_contributions`, `pledge_event_contribution`, `cancel_my_contribution`                                                                                                                                                                                            |
| Event administration     | `create_school_event`, `update_school_event`, `cancel_school_event`, `list_event_attendees`, `check_in_event_ticket`, `create_volunteer_shift`, `list_shift_signups`, `check_in_volunteer`, `list_volunteer_requests`, `decide_volunteer_request`, `list_event_contribution_roster`, `create_event_contribution_item`, `update_event_contribution_item`, `create_event_contribution_booth`, `update_event_contribution_booth`                                                                         |
| Sports days              | `list_sports_meets`, `get_sports_results`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Programs                 | `list_school_programs`, `register_for_program`, `cancel_program_registration`, `list_program_registrations`, `admit_program_registration`                                                                                                                                                                                                                                                                                                                                                             |
| Fundraising              | `list_fundraising_campaigns`, `donate_to_campaign`, `create_campaign`, `update_campaign`                                                                                                                                                                                                                                                                                                                                                                                                              |
| Announcements (admin)    | `draft_announcement`, `get_operation_status`                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Menu publishing (admin)  | `publish_school_menu`, `get_publish_status`                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Restaurant / menu admin  | `list_school_restaurants`, `create_school_restaurant`, `list_restaurant_menu_items`, `create_restaurant_menu_item`, `update_restaurant_menu_item`, `archive_restaurant_menu_item`, `schedule_lunch_menu_item`, `copy_menu_month`, `schedule_menu_pattern`                                                                                                                                                                                                                                             |
| Reports                  | `get_reconciliation_summary`, `get_sales_stats`, `get_meal_counts`                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Family benefits (Canada) | `list_family_benefits_info`, `get_family_benefit_info`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Public directory         | `find_school`, `school_profile`, `public_school_events`, `school_food_programs`, `how_to_join`                                                                                                                                                                                                                                                                                                                                                                                                        |
| Clubs                    | `list_my_club_memberships`, `list_club_seasons`, `list_club_season_registrations`, `list_club_teams`, `get_club_team`, `list_club_fixtures`, `get_club_fixture`, `list_club_races`, `get_club_race`, `list_club_race_entries`, `get_club_race_results`, `list_club_members`, `create_club_season`, `update_club_season`, `create_club_team`, `update_club_team`, `delete_club_team`, `set_club_team_staff`, `set_club_team_roster`, `create_club_fixture`, `update_club_fixture`, `rsvp_club_fixture` |

Club tools name the organization with `org_slug` — call
`list_my_club_memberships` first to discover the clubs the account belongs
to. The backend checks membership on every call and narrows staff vs member
rows itself; `list_club_members` and the season/team/fixture write tools
are the staff surface and need the `pac_cordinator` role on that club,
while `rsvp_club_fixture` answers for a linked member. Payment and checkout
internals, member birthdates and account ids are stripped before results
reach the client.

### Scopes

Each tool needs one or more scopes. `tools/list` shows only the tools your
connection's grant covers, and a call the grant does not cover is refused
before it reaches the backend. The refusal is HTTP 403 with
`WWW-Authenticate: Bearer error="insufficient_scope", scope="<missing scopes>"`,
so a client that supports re-authorization can ask for the missing scopes.

| Scope                                        | Allows                                                                                  |
| -------------------------------------------- | --------------------------------------------------------------------------------------- |
| `profile`                                    | Your own context, profile and notifications                                             |
| `wallet:read`                                | Wallet balance and transactions                                                         |
| `wallet:pay`                                 | Debiting your wallet: paid orders, order changes, paid registrations, donations         |
| `lunch:read` / `lunch:write`                 | Lunch menu and orders / creating, changing and cancelling them                          |
| `events:read` / `events:write`               | Events, tickets, sports days and contributions / your own sign-ups and cancellations    |
| `school.events:read` / `school.events:write` | Attendee lists, contribution rosters / event administration                             |
| `school.menu:read` / `school.menu:write`     | Restaurants and menu items / menu administration                                        |
| `programs:read` / `programs:write`           | Programs and registrations / registering and admitting                                  |
| `volunteer:read` / `volunteer:write`         | Your volunteer sign-ups and shifts / signing up and shift administration                |
| `school.comms:write`                         | School announcement drafts (approval stays in Paxaver)                                  |
| `students:sensitive:read`                    | One of your students' detail records                                                    |
| `org_members:sensitive:read`                 | Your club memberships and, for club staff, the club member roster                       |
| `clubs:read` / `clubs:write`                 | Club seasons, teams, fixtures, races and results / creating, changing and staffing them |

A connection that asks for `tools` alone keeps every tool it had before, until
the sunset announced for legacy tokens. A connection that names narrow scopes
sees only the tools those scopes cover. Calls that debit a wallet also need
`wallet:pay`; that rule is part of the tool's scope list and applies even to a
free event or program, because the same tool covers both.

The report and approval tools need their own scopes: `get_reconciliation_summary`
and `list_pending_approvals` need `wallet:read`, `get_sales_stats` and
`get_meal_counts` need `lunch:read`, and `get_operation_status` needs
`school.comms:write`.

The family benefits info tools (`list_family_benefits_info`,
`get_family_benefit_info`) have no backend route either, but they serve
static canada.ca content held in the MCP server itself: they need no scope,
answer Canada-region accounts only, and return an empty result elsewhere.

The public directory tools (`find_school`, `school_profile`,
`public_school_events`) proxy the backend's opt-in public school directory —
they never return a school that has not opted in. `school_food_programs` and
`how_to_join` serve curated static content held in the MCP server. All five
need no token, no subscription and no scope, are rate-limited per IP, and are
the only tools an unauthenticated caller sees.

### Retrying writes

Each write tool sends an idempotency key to the backend. The key comes from
the user, the tool and the arguments, within a 10-minute window. A retry of
the same write in that window returns the first result and does not run the
write again, even when the client sends a new JSON-RPC id or session. An
identical call in the window is therefore not a second write: after a
deliberate second identical write, a new `request_id` is needed.

Every write tool that takes input also accepts an optional `request_id`. It
names one operation: the same value is the same write, and a new value is a
new write. Use a new value for a deliberate repeat, or keep the same value
to retry safely after the window. Do not reuse a `request_id` for a
different write: the backend rejects the request with a conflict error. The
server never sends `request_id` to the backend.

### Confirmed state of writes

Every write tool result carries an `operation` block:
`{ "id"?, "status", "confirmed" }`. `status` is the state the server
confirmed — `completed` or `failed` for a finished write, `pending` while
the operation continues in the background, `awaiting_confirmation` while a
charge waits for approval — and `confirmed` is `true` only for a final
state. `id` is the backend operation id when the write started a tracked
operation; pass it to the matching status tool (for example
`get_publish_status` for `publish_school_menu`) to follow the run.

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
`copy_lunch_orders` repeats a student's past orders on later days as unpaid
drafts, one per day, at the current prices and with the same choices. It
returns the total, the price changes, and each item that it did not copy with
the reason (for example `closed_day`, `item_gone` or `cutoff_passed`). An item
that the student already has on the target day is skipped, so a repeated call
adds no second set of drafts while the first ones are there.
`change_lunch_order` edits a finalized order before the ordering freeze:
it takes the complete replacement item list, reprices it server-side, and
settles the signed wallet difference — wallet-only, never a card payment,
and a nonzero difference is confirmed before money moves.

`sign_out` ends the caller's sign-in for this MCP connection: the next request
gets the usual sign-in challenge. An app that holds its own Paxaver credentials
cannot be signed out this way — the result directs the user to disconnect
Paxaver in that app or in their Paxaver account settings instead.

Pre-2.5 tool names still resolve to the canonical tools but are no longer
advertised; the retired `order_lunch` tool is removed. Financial and destructive
tools are labeled for confirmation in `tools/list`. For a paid event,
`register_for_event` does not charge the wallet until the user accepts a
confirmation form (MCP elicitation) that shows the total. A client that cannot
show the form gets a `confirmation_required` result that says the action was
not completed — nothing was charged — and that the user can do it directly in
Paxaver, on the website or in the app. A server deployed without `INTERNAL_SERVICE_SECRET`
gives every client that result. Priced programs
follow the same pattern: `register_for_program` debits the wallet only after
the same confirmation form. It is wallet-only; no card payment is offered.
`list_program_registrations` rows report `paymentStatus`, `paymentMethod` and
`paidAt`. `donate_to_campaign` debits the wallet for a fundraising campaign
after the same confirmation form — it is wallet-only and needs no card.
`publish_school_menu` starts the school's menu publish, which a school can run
once per day and which the user must confirm first. Follow a run with
`get_publish_status`.
`copy_menu_month` maps each source day onto the same weekday in the same week
of the target month, skips closed days and dates past the ordering horizon,
and reports each skipped or failed date.

When the backend parks an action for confirmation (a `202
confirmation_required` response), the server shows the backend's summary in a
confirmation form for clients that support MCP elicitation, and the action
runs only after the user accepts — the server relays the decision to the
backend and never confirms by itself. A client that cannot show the form gets
a result with the pending id and a message that the action was not completed —
nothing was charged or changed — and that the user can do it directly in
Paxaver, on the website or in the app. Without `INTERNAL_SERVICE_SECRET`
no in-chat confirmation state can be signed, so every client gets the
confirmation-unavailable result instead.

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

| Document                             | Topic                                                                |
| ------------------------------------ | -------------------------------------------------------------------- |
| [INTEGRATION.md](./INTEGRATION.md)   | Agent and client integration: discovery, OAuth, scopes, confirmation |
| [CHANGELOG.md](./CHANGELOG.md)       | Release history                                                      |
| [SECURITY.md](./SECURITY.md)         | Vulnerability reporting policy                                       |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Development setup and contribution process                           |

Internal documentation (architecture, authentication, authorization, full tool
reference, deployment, security model, test scenarios) lives in the private
Paxaver monorepo under `docs/paxaver-mcp/` and is intentionally not published.

---

## Tech stack

- **Runtime:** Cloudflare Workers
- **HTTP:** Native `fetch` handler (Streamable HTTP transport)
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
