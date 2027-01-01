# Changelog

All notable changes to the Paxaver MCP server are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.7.18] — 2027-01-01

### Added

- `copy_lunch_orders` repeats a student's past lunch orders on later days as
  unpaid drafts (#6378). It uses the current prices and options, and returns
  the total, the price changes, and each item that it did not copy with the
  reason. A repeated call creates no second set of drafts. Payment stays the
  separate `pay_lunch_order_draft` step.

### Fixed

- PAC coordinators can approve or decline volunteer requests with
  `decide_volunteer_request` (#6406). Before, the backend refused these calls.
  The tool now requires the `volunteer:write` scope. A token without it gets
  the step-up response, and the tool is not listed for that token.
- A token with only the `wallet:pay` scope can call `get_confirmation_status`
  (#6406), so it can check the payment that it started.

### Removed

- `register_for_program` no longer takes `payment_method` and no longer
  offers a card payment. The backend refuses card checkout for MCP tokens,
  so the `paymentUrl` output is gone too. A priced program is paid from the
  wallet only, after the same confirmation as before. Registration output
  reports `paymentMethod: 'wallet'`.

### Security

- Update the development dependency `ws` to 8.23.4, which fixes
  GHSA-25qv-j4h4-x525 (#6356).

## [2.7.17] — 2026-12-29

### Changed

- Paid `register_for_event` and `register_for_program` calls are confirmed
  once, by the backend (#5869). The duplicate confirmation in this server is
  gone. A client without form elicitation now gets a
  `confirmation_required` result that says the action was not completed —
  nothing was charged or changed, and the user can do it directly in Paxaver,
  on the website or in the app — not an error. The confirmation states the
  amount and the currency.
- A call that repeats after its backend confirmation was declined or expired
  gets a new confirmation (#5869). Before, an identical call in the same
  10-minute window got the old one, which could not be confirmed. A confirmed
  call is still not repeated: to buy the same thing again in that window, send
  a new `request_id`.
- `get_confirmation_status` covers every action that waits for the user's
  approval, not only wallet charges (#5877). A token can call it with
  `wallet:read` or with a write scope that can park an action. It accepts an
  optional `school_slug`: pass the `schoolSlug` of the
  `confirmation_required` result.
- The confirmation forms no longer mark the `confirm` checkbox as required
  (#6241), because clients treat a required boolean differently. Only
  `confirm: true` confirms. When the user accepts a backend confirmation
  without the tick, the server cancels the action and says that nothing was
  changed or charged. Before, it showed the same form again.
- A client that cannot show the confirmation form no longer gets a result
  that says to approve the action in the Paxaver app — no such approval
  screen exists, so the confirmation used to expire untouched (#6277). The
  result now says the action was not completed, that nothing was charged or
  changed, and that the user can do it directly in Paxaver, on the website
  or in the app; `approval` reports `unavailable` instead of `paxaver_app`.
  Clients with form elicitation are unchanged.

- `donate_to_campaign` is confirmed once, by the backend (#6271). The second
  confirmation form in this server is gone. The form shows the backend's
  amount and the campaign name. A client without form elicitation now gets a
  `confirmation_required` result that says the action was not completed —
  nothing was charged or changed, and the user can do it directly in Paxaver,
  on the website or in the app — not an error.
- A role-gated call for a school that is not the active one takes the
  caller's roles from the context that the server already loaded (#5872), so
  it makes one backend request less.
- `copy_menu_month` copies the days in small parallel groups, and sends an
  idempotency key for each day (#5878).
- Dependency updates (#6232): `@peculiar/asn1-schema` and
  `@peculiar/asn1-x509` to 3.1.1.

### Security

- Request bodies have a size limit that applies before authentication
  (#5870): 256 KiB on `/mcp` and `/alexa`, 8 KiB on the OAuth and Alexa token
  routes. A larger body gets 413, and the server stops reading at the limit.
- `/oauth/revoke` and `/alexa/token` now have the same per-IP rate limit as
  `/oauth/token`, and answer 429 above it (#5870).

### Fixed

- A confirmation for an action at a school that is not the active one, or at a
  club, can now be confirmed, cancelled and polled (#5877). Before, the server
  did not send that school with the user's answer, so the backend refused it
  and the confirmation was lost. This affected `delete_club_team` always.
- The top-level (development) Wrangler config is now named
  `paxaver-mcp-dev`. It had the same name as the production Worker, so a
  `wrangler deploy` without `--env` would replace production with the
  development config (#5860).
- The rate limiters use their own namespace ids (4001–4006), so they do not
  share counters with other Workers (#5857).
- The role gate checks the final arguments of a `tools/call` (#5875). Values
  that the user supplies through elicitation are merged before the gate, and
  a role-gated call whose `org_slug` or `school_slug` is not a string is
  refused.

## [2.7.16] — 2026-12-22

### Added

- School menu publish tools (#5099): `publish_school_menu` runs the
  backend's publish operation for the active school
  (`POST /api/schools/:slug/publish`) and `get_publish_status` reports a
  running operation (`GET /api/schools/:slug/publish/operations/:id`). Both
  require `pac_cordinator` or `lunch_cordinator`, matching the backend
  route guards. Every mutating tool result now also carries an additive
  `operation` block — `{id?, status, confirmed}` — reporting the state the
  server confirmed (`pending`, `completed`, `failed`,
  `awaiting_confirmation`); synchronous writes report `completed` with no
  id, and `sign_out` is exempt.
- Club read tools (#5538): twelve tools over the backend's `/api/orgs`
  routes — `list_my_club_memberships` (the account's member links across
  clubs, the way to discover `org_slug` values), club seasons with their
  registrations, season registrations, teams with staff and rosters,
  fixtures with RSVP detail, races with entries, the public published-race
  results board, and the staff member roster (`list_club_members`,
  `pac_cordinator` only). Club tools take `org_slug`, not `school_slug`;
  the backend enforces membership and narrows staff vs member rows, and
  the adapter strips payer ids, stripe/checkout internals, birth years and
  creator account ids from every result.
- Club write tools (#5538): ten tools over the same `/api/orgs` routes —
  season and team create/update/delete, whole-set staff and roster
  replacement (`set_club_team_staff`, `set_club_team_roster`), fixture
  create/update (status is the cancel/postpone affordance; fixtures are
  never deleted) and `rsvp_club_fixture` for member answers. Staff writes
  need `pac_cordinator` on the club and the PAC AI `full` tool level;
  registration, payment, race, aid-code, waiver and message writes stay
  refused server-side and get no tools.

### Fixed

- `draft_announcement` and `get_operation_status` now call the real backend
  announcement routes (`POST`/`GET /api/schools/:slug/announcements[/:id]`,
  #5108) instead of the never-published `/api/announcements/drafts` paths
  (#5611). `draft_announcement` takes `title`, `body`, `source_lang`,
  `channels` and per-language `title`/`body` translations, maps the flat
  `audience`/`grade`/`division`/`event_id` args onto the backend audience
  union, and returns the stored draft with `operation_id`, `status`,
  `requires_approval` and the Paxaver `approval_url`. Both tools are now
  gated on `pac_cordinator` only — the backend refuses every announcement
  route for other roles. `draft_announcement` requires the
  `school.comms:write` scope; `get_operation_status` stays ungated until
  the backend publishes a token route for the GET.

### Changed

- `tools/list` and `initialize` now count a role the caller holds at any
  approved school (#5730): a coordinator whose active school lacks the
  role still sees the role-gated tools. A refused call now says when the
  caller holds the required role at another school and names
  `school_slug` (`org_slug` for club tools) to pass. Calls stay
  authorized per target school.
- Public information refresh (#5733): the `how_to_join` guides and
  program notes the public tools serve are updated in every supported
  language; content version `2026-12-22`.
- `@paxaver/mcp` publishes to npm automatically on each `v*` tag through
  npm trusted publishing (OIDC — no stored token) (#5686). A manual
  workflow dispatch runs every release step except `npm publish`, so it
  doubles as the release dry run.
- Dependency updates (#5575, #5578, #5652, #5666, #5674): `jose`
  6.2.19 → 6.3.1 and `hono` 4.13.7 → 5.0.3, the package manager moves to
  pnpm 12, and security overrides pin `vite` 8.3.7, `ws` 8.23.0 and
  `semver` ^7.8.6. The Worker runtime is not changed.

## [2.7.15] — 2026-12-18

### Added

- Anonymous public toolset (#5450): five read-only tools — `find_school`,
  `school_profile`, `public_school_events`, `school_food_programs` and
  `how_to_join` — answer `initialize` and `tools/list` for callers without
  a token and need no subscription. The first three proxy the backend's
  opt-in public school directory and never return a school that has not
  opted in; the last two serve curated static content held in the server.
- Public agent integration guide (`INTEGRATION.md`, #5376) and Cursor
  Marketplace plugin metadata (#5173).
- `scripts/conformance.sh` runs the official MCP conformance suite against
  a local `wrangler dev` instance (#5374).
- Two school menu-setup admin tools for PAC/lunch coordinators:
  `copy_menu_month` copies a month of the daily menu onto the same
  weekdays of another month (skipping closed days and dates past the
  ordering horizon), and `schedule_menu_pattern` applies a recurring
  daily/weekly/biweekly menu pattern. Publishing the menu stays in the
  Paxaver app (#5112).
- Campaign write tools (#5418): `create_campaign` and `update_campaign`
  take the campaign REST fields (name, description, goal, start and end
  dates; `is_active` on update). Campaigns carry no markup. Pac coordinators
  and pac members only; both need confirmation.
- Family benefits info tools (#5448): `list_family_benefits_info` and
  `get_family_benefit_info` serve read-only, versioned notes on federal
  Canadian benefits for families with school-age children (the Canada
  Learning Bond and Canada Education Savings Grant, the Canadian Dental
  Care Plan for children under 18, the file-your-taxes reminder, and the
  official Benefits Finder). Each item carries its canada.ca source URL, a
  `lastVerified` date and a `stale` flag. English and French at launch;
  Canada-region accounts only, no personal data, no eligibility verdicts.
- Backend-confirmation relay (#5086): a `202 confirmation_required` response
  becomes an in-chat confirmation form for elicitation-capable clients, or an
  app-approval result with the pending id for every other client. An accepted
  confirmation relays to the backend confirm endpoint; the server never
  confirms by itself.
- `draft_announcement` drafts a school announcement for families (all families,
  a grade or division, event registrants or volunteers), with optional
  translations and a schedule. It returns the stored preview and an approval
  link. Nothing is sent from the MCP server: a PAC coordinator approves the draft
  in Paxaver, and only that approval sends it (#5110).
- `get_operation_status` reports a draft as `pending_approval`, `sent` or
  `declined`.
- Tool visibility follows the granted scopes (#5078). `tools/list` shows only
  the tools a connection's narrow scopes cover. A call the grant does not cover
  returns HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope"` and
  the missing scopes, so a client can ask for them. Protected-resource metadata
  advertises the narrow scopes. Legacy `tools` tokens keep every tool.
- `get_confirmation_status` (read) reports the status of one of the caller's
  own pending confirmations — `pending`, `confirmed`, `cancelled` or
  `expired` — so a client can check whether a wallet charge the user was
  asked to confirm has already run (#5341, backend route #5363).
- `get_quick_picks` (read) returns a student's usual lunch items and remembered
  choices for a date window (default: today plus 13 days).
- Volunteer coordination tools for PAC coordinators (#5113):
  `list_shift_signups` reads the school's signup roster (names, shift
  details, status, check-in time), `check_in_volunteer` marks a signup
  checked in, `list_volunteer_requests` lists volunteer requests
  (pending first), and `decide_volunteer_request` approves or rejects a
  pending request. All four require the
  `pac_cordinator` role; roster reads strip internal user ids and notes.
- `get_my_calendar` returns the caller's calendar for one month (`month`,
  `YYYY-MM`, default current month) and `list_my_notifications` returns their
  recent notifications (`limit`, 1-100). Both are own-data reads, hidden from
  child assistant credentials. `list_my_notifications` needs the backend to
  allow tool tokens on `GET /api/notifications` before it works for them.
- Lunch draft items accept `selected_toppings` (topping names from
  `get_lunch_menu`) on `create_lunch_order_draft` and `update_lunch_order_draft`.
  The backend prices them.
- `list_pending_approvals` lists the school's pending wallet approvals — the
  same dual Treasurer + PAC Coordinator sign-off queue the financial page
  shows — with an `approveUrl` deep link to approve in the Paxaver app.
  Approving stays a human action; no approve or reject tool exists (#5114).
- `change_lunch_order` changes a finalized lunch order before the ordering
  freeze. It takes the complete replacement item list, reprices it
  server-side, and settles the signed wallet difference — wallet-only, and a
  nonzero delta is confirmed through the backend confirmation flow before
  money moves (#5103).
- `donate_to_campaign` tool: debits the caller's wallet for a fundraising
  campaign (`campaign_id` from `list_fundraising_campaigns`, `amount_cents`
  of at least 100) after the same server-side confirmation form the paid
  registrations use. Wallet-only, with the idempotency key and the
  assistant wallet-spend consent enforced by the backend (#5105).
- Three read-only admin report tools for school treasurers and PAC/lunch
  coordinators: `get_reconciliation_summary` (monthly reconciliation),
  `get_sales_stats` (one day of lunch sales) and `get_meal_counts` (meal
  counts for one day, PAC coordinators only). Money is integer cents with a
  `currency` field. Each tool follows its backend route's role guard.

### Changed

- The `Idempotency-Key` for a write no longer depends on the JSON-RPC id,
  the session or the correlation id. It covers the user, the tool, the
  canonical arguments and a 10-minute window, so a model retry of the same
  write gets the same key. A new optional `request_id` argument on every
  write tool names one operation explicitly. The server does not forward it.
- Tool errors now return a normal tool result with `isError: true` and a
  stable machine-readable `structuredContent.error` (`code`, `message`,
  `retryable`) instead of ambiguous success or transport-level failures.
  Sign-in rejections stay JSON-RPC errors, and repeated writes are
  re-read before a conflict is reported so an already-applied change
  returns `outcome: "already_done"` (#5073).
- Each tool call emits one structured log line with a correlation id
  (#5093). Public claims in the README, skills, server instructions and
  tool annotations now match the reachable tools (#5074).
- Elicitation state is now signed with `INTERNAL_SERVICE_SECRET` only. The
  previous fallback to the caller's token is removed; a server without the
  secret fails closed instead of issuing unverifiable states (#5086).

### Fixed

- `get_meal_counts` reads the backend meal-counts export and wraps the row
  array under `items` with the reported `date`, matching its declared
  output schema (#5111).
- The backend-confirmation relay now sends a deterministic
  `Idempotency-Key` (`mcp-confirm-<id>` / `mcp-cancel-<id>`) on the confirm
  and cancel calls, as the backend requires on every non-GET tool-token
  write. A failed cancel is surfaced as an error instead of being
  swallowed (#5371).
- Corrected public capability copy: the connector registers for school events,
  reads fundraising campaign progress, and lets school staff view lunch orders.
  It does not register for fundraising events or manage daily orders. The server
  instructions now describe the tool annotations instead of asserting safety
  (#5074).
- Corrected tool annotations: `pay_lunch_order_draft` is destructive because
  it charges the wallet, and every read-only tool carries
  `idempotentHint: true` (#5074).

### Security

- Tool results now mark free-text fields that other users wrote —
  announcements, event and shift text, lunch item notes, approval lines,
  display names — under `_meta['io.paxaver/untrustedFields']`, strip
  invisible and bidirectional-control characters from exactly those
  fields, and tell the model in the `initialize` instructions to treat
  them as data, never as instructions (#5379). Confirmation summaries and
  the paid-registration item name get the same character stripping. The
  confirmation gates, `destructiveHint` and the backend's own
  authorization are unchanged.

## [2.7.14] — 2026-12-11

### Changed

- README: Serverdex listing badge (#4935).

## [2.7.13] — 2026-12-09

### Changed

- CI runs in the DevForge pull gate. `scripts/ci.sh` is change-aware and
  the daily full run replaces the GitHub `full.yml` workflow (#4808–#4814).
- The registry publish workflow runs on a self-hosted runner (#4814).

### Removed

- Tokenless `Alexa.DataStore.*` requests are no longer forwarded to the
  regional backends. A widget lifecycle request without an account-link
  access token gets the LinkAccount response like every other
  unauthenticated request. The path was never verified on a device. A
  DataStore request that carries a token still routes by issuer, so the
  linked Echo Show widget is unchanged (#4828).

## [2.7.12] — 2026-12-07

### Security

- Access-token verification accepts ML-DSA-44 only (#4781). The auth
  servers sign access tokens with ML-DSA-44 only; an RS256 token now
  gets the normal 401 with the `WWW-Authenticate` challenge that
  starts the connector's OAuth re-auth, never a 500. RS256 was retired
  with the signing-algorithm switch (#4779).

## [2.7.11] — 2026-12-07

### Security

- Access-token verification accepts ML-DSA-44 (#4764). The auth
  servers can sign access tokens with the post-quantum ML-DSA-44
  algorithm before the signing-algorithm switch, so the verifier now
  accepts `RS256` and `ML-DSA-44` only; `none`, `HS*` and every other
  algorithm stay refused. The worker enables the
  `webcrypto_modern_algorithms` compatibility flag the algorithm
  needs.

## [2.7.10] — 2026-12-07

### Security

- Paid-registration confirmation fails closed without
  `INTERNAL_SERVICE_SECRET`. The elicitation `requestState`
  signature fell back to the caller's own bearer token when the secret
  was unset, so an MCP client could mint a valid paid-charge
  confirmation on deployments without it (local `wrangler dev`,
  self-hosted Docker). Paid confirmations now require the server
  secret: without it `register_for_event` and `register_for_program`
  return `-32602` and make no charge call, whether the call tries to
  get a confirmation or submits a forged one. The bearer-token fallback
  remains for the missing-arguments guided flow only.

### Added

- Program registration payments: `register_for_program` accepts
  `payment_method` (`wallet` or `card`) for priced programs and returns
  `paymentStatus`, `paymentMethod` and `paymentUrl` — a card payment
  yields a Stripe Checkout link to share with the user while its
  `paymentStatus` stays `pending`. `list_program_registrations` rows now
  carry `paymentStatus`, `paymentMethod` and `paidAt` (`null` on
  registrations from before program payments). The tool no longer claims
  no wallet charge happens: priced programs debit the wallet by default,
  so the tool is classified FINANCIAL, annotated `destructiveHint: true`,
  and an insufficient-balance rejection returns the regional top-up page
  like the other wallet-charging tools. A priced program paid from the
  wallet needs the same server-side charge confirmation as
  `register_for_event`: the call returns an `input_required` form
  elicitation that shows the fee, and the wallet is debited only on a
  retry that accepts it under a signed `requestState`. Card payments and
  free programs register without the confirmation.
- Sports-day read tools: `list_sports_meets` lists a school's
  intramural sports-day meets — staff see draft meets, members and
  guardians see published meets only — and `get_sports_results` returns
  one meet's results board: teams with points totals and per-activity
  placings, scores and points. Student names stay scoped to the caller:
  the backend shows a name only to staff, to the student's own guardian,
  or with the student's results consent; everyone else sees a masked
  placeholder or team aggregates.
- New `list_fundraising_campaigns` read tool. It lists the active,
  unexpired fundraising campaigns at the caller's school (or a
  `school_slug` the caller belongs to) with goal, amount raised, percent
  of goal, and start/end dates. `percent` is `null` when the campaign has
  no goal and can exceed 100; `raisedCents` counts tagged wallet donations
  only. The tool is read-only and available to any signed-in member.
- Event contribution sign-up tools: parents can read an event's
  contribution items and their own pledges (`list_event_contributions`),
  pledge quantity for the family (`pledge_event_contribution`), and cancel
  a pledge (`cancel_my_contribution`). Staff with a pac_cordinator,
  pac_member or event_cordinator role get the named pledge roster
  (`list_event_contribution_roster`) and can manage booths and items
  (`create_event_contribution_booth`, `update_event_contribution_booth`,
  `create_event_contribution_item`, `update_event_contribution_item`).
  Pledges are free — no wallet charge — and every write asks for user
  confirmation. Contribution writes surface the backend's validation
  message on a 422 (for example "Item is full") instead of the generic
  invalid-request error.

### Changed

- Dependency updates (#53–#57): `jose` 6.2.18 → 6.2.19 and
  `@peculiar/asn1-x509` 3.0.0 → 3.1.0; development dependencies `eslint`
  10.14.0 → 10.16.0, `vitest` 5.0.3 → 5.1.2 and
  `@cloudflare/workers-types` 5.20261125.1 → 5.20261201.1. The Worker
  runtime is not changed.

## [2.7.9] — 2026-12-03

### Changed

- Dependency updates (#42–#46): `jose` 6.2.15 → 6.2.18, `asn1js`
  4.0.0 → 4.1.0 and `@peculiar/asn1-schema` 3.0.0 → 3.1.0; development
  dependencies `@cloudflare/workers-types` 5.20261118.1 →
  5.20261125.1 and `typescript-eslint` 8.73.0 → 8.74.0. The Worker
  runtime is not changed.

### Fixed

- Tool results now match their declared `outputSchema` when the backend
  returns a value of the wrong JSON type for a nullable field. A field
  declared `[..., 'null']` that arrives as a non-conforming value — for
  example `combo: []` on `get_lunch_menu` items created without combo data —
  now returns `null` instead of failing client-side schema validation (#47).

## [2.7.8] — 2026-11-25

### Security

- Paid event registration needs user confirmation (#3805). For an event with
  a ticket price above zero, `register_for_event` reads the price first and
  returns an `input_required` form elicitation that shows the total. The
  wallet is charged only on a retry that accepts the form (`confirm: true`)
  under a signed `requestState` bound to the user, event, quantity and total
  (15-minute TTL). A decline, a forged, expired or mismatched state, or a
  price change gives `-32602` and no charge. Clients without form
  elicitation get `-32602` for paid events (fail closed). Free events
  register as before. The tool is now annotated `destructiveHint: true`.

### Added

- Child assistant credentials (#3680/#3682): a parent-issued read-only
  token sees only `get_my_context`, `get_lunch_menu` and
  `list_my_lunch_orders` in `tools/list`, and every other `tools/call` —
  canonical name or legacy alias — is refused with a read-only message
  before it reaches the backend. `get_my_context` reports
  `assistantMode` (`parent`/`child`) and `assistantWalletSpend`; a child
  sees only the bound student, no email or roles, and
  `assistantWalletSpend: false`. A `paxaver-child` skill ships for the
  read-only flow.
- Guided-flow elicitation (#3682): a `tools/call` missing required
  arguments returns an MCP `input_required` result with an
  `elicitation/create` form request when the client declares form-mode
  elicitation in `_meta`; the retry's `inputResponses` are merged under a
  signed, expiring `requestState`. Clients without the capability keep
  the `-32602` missing-parameter error.
- `ASSISTANT_PAYMENTS_DISABLED` (#3679): when the account turns assistant
  wallet payments off, pay/finalize calls return a readable `-32602`
  naming the draft the user can finish in the Paxaver app.
- OpenAI plugin package: `pnpm package:openai-plugin` builds
  `paxaver-openai-plugin-<version>.zip`. The plugin manifest now meets the
  current OpenAI limits (short and long descriptions, support URL, icons).
- Lunch menu choices: `get_lunch_menu` declares each item's `choiceGroups`
  (group id, name, required, single or multi pick, and options with id,
  name and price adjustment), and `create_lunch_order_draft` /
  `update_lunch_order_draft` accept `selected_choices`
  (`{group_id, option_id}` per item), mapped to the backend's
  `selectedChoices`.

### Changed

- `get_lunch_menu`'s `outputSchema` now describes the payload the backend
  actually returns (`items` with `name`/`id`, `orderingWindow`, and the
  month view's `calendar`/`closedDays`) instead of the
  `menuItems`/`menuItemName`/`dailyMenuId`/`date` shape that was never
  sent.
- `list_my_lunch_orders`'s `student_id` description no longer says admins may
  filter any student. The ownership check only lets platform admins name a
  student outside the caller's own, so a school admin gets the
  `student_id is not permitted` error for another student.

### Fixed

- Role-gated tools check the role at the school the call acts on (`school_slug`,
  else the active school), not at the active school alone. A coordinator whose
  active school differs from the target school can create, update and cancel
  events there. The backend receives the same school. A caller with no role at
  that school, or with no school named and no active school, is refused as before (#4128).
- A parent whose children attend more than one school can use each school.
  `school_slug` accepts any school the user belongs to (from
  `/me/context`), not only the active one. A `student_id` paired with a
  `school_slug` must belong to that school, or the call fails with
  `student does not belong to school_slug`. `get_lunch_menu` takes
  `school_slug`, and a lunch draft without `school_slug` uses the chosen
  student's school. Child credentials
  stay on the active school. Until the backend returns `schoolSlugs` and
  `studentSchools`, the behaviour is unchanged.
- `POST /register` and `POST /oauth/register` reject a body over 8 KB with
  413 before any region is called, so a rejected request leaves no client
  row. Both routes and `POST /oauth/token` answer 429 once one caller IP
  passes the per-minute limit (20 registrations, 300 token calls).
- The lunch draft tools surface the backend's validation message on a 422
  — a missing required choice group names the group to pick — instead of
  a generic invalid-params error.
- Alexa request verification removes the query string from
  `SignatureCertChainUrl` before it fetches and caches the certificate
  chain, and keeps at most 16 validated chains. A changed query no longer
  causes a new certificate fetch or a new cache entry.
- Alexa widget lifecycle requests (`Alexa.DataStore.*`) that arrive before
  account linking now reach every regional backend, so a widget installed
  first is registered. Other tokenless requests still get the LinkAccount
  response.
- `sign_out` is now annotated `destructiveHint: true` (#4123): the tool
  revokes the caller's session, which the user cannot undo without
  signing in again. The tool's behaviour and description are unchanged.
- `update_lunch_order_draft` is now annotated `destructiveHint: true`:
  its `items` argument replaces the draft's items wholesale, so MCP
  clients treat the call as destructive (#4124).

### Removed

- Internal documentation (`docs/`) moved out of this public repository and the
  npm package; it now lives in the private Paxaver monorepo under
  `docs/paxaver-mcp/`. The public `README.md`, `SECURITY.md`,
  `CONTRIBUTING.md`, and `CHANGELOG.md` are self-contained.

## [2.7.7] — 2026-10-31

### Fixed

- Tool results now match their declared `outputSchema` on live data. The
  backend stores flags as SQLite integers, so 0/1 values for boolean fields
  (`isClosed` on events, `isActive` and `isAvailable` on restaurants and menu
  items) now return as `true`/`false`. `list_restaurant_menu_items` returns
  `ingredients` as an array of strings, as the backend sends it.
  `list_program_registrations` allows `null` for `studentId` and `studentName`
  when a registration has no student.

### Changed

- The output-schema contract test uses fixtures with the backend's real shapes
  (0/1 flags, nulls, empty arrays) instead of invented ones.

## [2.7.6] — 2026-10-31

### Fixed

- List tools returned `structuredContent` as a bare JSON array, which breaks
  the MCP object requirement and fails clients that validate output against
  `outputSchema` (for example, Claude Code rejected `list_school_events`).
  `list_my_lunch_orders`, `list_school_events`, `list_my_event_registrations`,
  `list_my_volunteer_signups`, `list_school_restaurants` and
  `list_restaurant_menu_items` now return an object wrapping the rows under the
  property their output schema declares (`orders`, `events`, `tickets`,
  `signups`, `restaurants`, `items`). Tool names, inputs and schemas are unchanged.

### Added

- A contract test calls every tool that declares an `outputSchema` and
  validates its `structuredContent` against that schema with a JSON Schema
  validator, so a bare array fails the build.

## [2.7.5] — 2026-10-16

### Added

- `sign_out` ends the caller's Paxaver sign-in for this MCP connection: it
  posts the caller's access token and its `client_id` to the issuing
  region's `/revoke`, which revokes the whole grant family (access and
  refresh tokens). The next request gets the normal `401` +
  `WWW-Authenticate` challenge, so clients without a disconnect control
  can ask the user to sign in again — for example to switch account or
  region. A confidential client (an app that holds its own credentials)
  gets a guidance message instead of a success claim. `sign_out` stays
  listed and callable without an active subscription.
- `get_my_context` also returns the caller's sign-in `email`, the account
  `region` (`CA`/`US`/`MX`), and the server `environment` (`production` or
  `dev`; staging reads `dev`) — one call answers "which login am I on?".

### Security

- A token rejected as revoked now carries the same
  `WWW-Authenticate: Bearer resource_metadata=…` challenge as the other
  `401` responses, so clients re-prompt sign-in after a session ends.
  Before, the revoked-token `401` had no challenge.

## [2.7.4] — 2026-10-16

### Added

- Microsoft Teams package: 32x32 white outline icon (`certification/microsoft/icons/outline.png`)
  and its SVG source, for the manifest `outline` slot.
- Microsoft Teams package: 192x192 color icon (`certification/microsoft/icons/color.png`).
- `list_my_wallet_transactions` lists the caller's wallet activity. The output
  keeps only the safe fields.
- Program tools: `list_school_programs`, `register_for_program`,
  `list_program_registrations`, `cancel_program_registration`, and
  `admit_program_registration` (PAC staff admit from the waitlist).
- Event staff tools: `list_event_attendees`, `check_in_event_ticket`, and
  `create_volunteer_shift`.

### Changed

- `register_for_event` `quantity` is capped at 20 in the tool schema, matching the backend.
- `register_for_event` is classified FINANCIAL. On insufficient balance,
  `register_for_event` and `pay_lunch_order_draft` return the regional
  Paxaver top-up page. Card data never goes through MCP.
- `initialize` instructions list the tools that the caller's roles can see.
  The README and `docs/tools.md` document the four prompts.
- The Microsoft and Codex listings no longer claim student management.

### Security

- A non-admin caller cannot send a `student_id` that is not in their own
  context, also when their context has no students.

### Fixed

- The 2.7.2 and 2.7.3 changelog entries list the changes that each release
  contains.

## [2.7.3] — 2026-10-14

### Changed

- Redesigned the regional country picker with country flags, light/dark
  presentation, and accessible contrast.

## [2.7.2] — 2026-10-13

### Added

- `get_school_event` returns one event's detail: date, times, location,
  capacity, ticket price, status, and its volunteer shifts with the caller's
  own signups on them. `shifts[].id` is the `shift_id` for
  `sign_up_for_volunteer_shift` — `list_school_events` never returned
  shifts. The optional `school_slug` selects the school for platform admins.

### Security

- The public security documentation no longer describes a service JWT or an
  HMAC-signed OAuth `state`. `SECURITY.md`, `README.md`,
  `docs/authorization.md` and this changelog now describe the real design:
  the service binding forwards the caller's OAuth access token to the
  backend, and the OAuth facade passes the client's `state` through to the
  regional auth server unchanged.
- `security.txt` now publishes `security@smartoire.com`, matching
  `SECURITY.md` and the privacy compliance page.
- JSON-RPC batches return one result per request. Before, every
  message ran but each result was returned as `{}`, so a client could retry
  writes it did not see. Notifications get no entry, and a batch holds at most
  20 messages.
- The `Idempotency-Key` is now a SHA-256 hash of the user, the tool, the
  canonical arguments, the `Mcp-Session-Id` and the JSON-RPC `id`. A
  resent call in the same session gets the same key. Non-Latin-1 arguments no
  longer break the header.
- The legacy `order_lunch` tool is removed. It skipped the draft
  review and the wallet-only payment. It now returns `Unknown tool` (-32601).
- `update_school_event` sends only its schema fields to the backend.
- Access tokens must carry `exp`.
- The `Dockerfile` runs as the `node` user, and no longer sets the
  `ALLOWED_ORIGINS:*` value, which matched no origin.
- Token revocation check fails closed. In staging and production, a
  missing `INTERNAL_SERVICE_SECRET` gives `503` on authenticated requests,
  and `GET /health` returns `503` with `status: "degraded"`. A verify
  endpoint error or outage gets one retry, then `503`. A revoked token still
  gets `401`. Only the new `REVOCATION_CHECK=skip` var skips the check without
  the secret. Local development and the `Dockerfile` (self-host) set it.
- Access tokens must carry this environment's MCP resource audience
  (`<mcp origin>/mcp`) and the `tools` scope — the legacy `paxaver-api`,
  `mcp` and request-origin audiences no longer pass. A token minted before
  the auth server added both gets `401` with a `WWW-Authenticate` challenge;
  a standard OAuth client recovers with one token refresh.

### Changed

- Authorization-server discovery metadata now advertises `client_secret_basic`,
  which the token endpoint already accepts.
- Mutation tools that create records, register attendees, schedule menu items,
  or charge/refund wallets no longer advertise idempotency when repeated
  calls may cause another effect.
- Ownership failures return JSON-RPC `-32602`; admin restaurant creation
  and menu scheduling use the selected school consistently, and volunteer
  signup no longer forwards an undocumented `notes` field.
- The server no longer advertises MCP resources. `resources/list` returns an
  empty list, `resources/read` rejects every URI with `-32602`, and
  `initialize`, `server/discover` and `/.well-known/mcp/server-card.json` no
  longer declare a `resources` capability. The four placeholder resources
  only ever returned a "use the corresponding MCP tool" message.
- CI now fails when `server.json`, `lhm.plugin.json`,
  `.codex-plugin/plugin.json` or `certification/microsoft/manifest.json`
  disagrees with the `package.json` version. The two stale manifests are
  aligned at 2.7.1.
- `GET /mcp` returns `405`. The server sends no server-to-client
  notifications, so it no longer holds an idle SSE stream.
- The `POST /mcp` body is parsed once per request. The unused policy fields
  `financial` and `destructive` are removed; the `classifications` list
  carries the same information.

### Fixed

- `prompts/get` returns a real instruction message for each advertised
  prompt instead of echoing its description. `lunch_order_helper` uses the
  optional `student_name` argument.
- Five tool `annotations.title` values now match their canonical tool
  titles: `get_my_context`, `get_my_wallet_balance`, `get_lunch_menu`,
  `list_school_events` and `list_restaurant_menu_items`.
- Private tracker issue numbers removed from the public changelog, source
  comments and test names.
- The stdio bridge (`scripts/stdio-bridge.mjs`) now answers `initialize` and
  `tools/list` without a token. The bridge sets the new
  `ANONYMOUS_DISCOVERY=1` var. The server accepts it only when
  `ENVIRONMENT` is `development`. `tools/call` and all other data methods
  still need a token. The bridge now also stops its `wrangler dev` process
  when it exits.

## [2.7.1] — 2026-10-09

Republishes the 2.7.0 changes with the declared version aligned to the
release tag. The `v2.7.0` tag declared 2.6.3, so the MCP Registry publish
failed.

### Added

- Alexa routing on `mcp.paxaver.com` for CA, US and MX users:
  `GET /alexa/authorize` (region picker), `POST /alexa/token` (routes by
  the region tag on the code or refresh token) and `POST /alexa` (skill
  endpoint, routes by the token issuer). The skill endpoint verifies the
  Amazon request signature, the timestamp and the skill id
  (`ALEXA_SKILL_ID`). Requires the backend release that adds the region
  tag to Alexa authorization codes.
- Staging binds `PAXAVER_API_US` and `PAXAVER_API_MX` to the dev backend.

### Security

- `create_lunch_order_draft` and `update_lunch_order_draft` no longer accept
  or forward `price_cents`: draft items carry only `menu_item_id`,
  `menu_item_name`, and `quantity`, and the backend prices each item from
  the daily menu. Requires the backend release that prices drafts
  server-side — deployed against an older backend, draft creation fails.
- Removed the `/oauth/callback` helper page. It embedded the `code`,
  `state`, `error`, and `error_description` query values in an inline
  `<script>` through `JSON.stringify`, which does not escape `<`: a
  crafted `</script>` value ran injected JavaScript on the MCP origin and
  could steal authorization codes. The endpoint now returns 404.
- Development dependencies updated: `wrangler` 4.149.0 brings
  `undici` 7.29.1 and `sharp` 0.35.5, which fixes the `undici` advisories
  that `pnpm audit` reported. Patch and minor updates to
  `@cloudflare/workers-types`, `vitest`, `@types/node`, `eslint`,
  `globals` and `typescript-eslint`. The Worker runtime is not changed.

### Fixed

- MCP OAuth for CA and MX users. Production accepts tokens from
  `paxaver.ca/auth`, `paxaver.com/auth` and `paxaver.mx/auth`, and routes
  each request to the region of the verified issuer (not the `tenant_id`
  claim). The MCP origin is now the authorization server in the discovery
  metadata: `GET /oauth/authorize` shows a region picker,
  `POST /oauth/register` registers the client in every region and returns a
  composite `client_id`, `POST /oauth/token` routes each grant to its region,
  and the new `POST /oauth/revoke` routes revocations. Clients that
  registered at `paxaver.com/auth` before this change keep working.

- Allow Microsoft OAuth client origins during staging validation.
- `package.json`, `server.json` and `lhm.plugin.json` declare 2.7.1, so
  `/health`, discovery and the MCP Registry entry report the release
  version. CI now fails when `package.json` and `server.json` disagree.

### Changed

- CI and registry workflows use `actions/checkout@v7`,
  `actions/setup-node@v7` and `pnpm/action-setup@v6`, which run on
  Node 24. The project Node version (26) does not change.

## [2.6.3] — 2026-10-05

### Changed

- Align the MCP runtime and distribution metadata with the Microsoft Teams manifest version 2.6.3.

## [2.6.2] — 2026-10-04

### Changed

- Allow MCP, discovery, and health probes in `robots.txt` while keeping other paths disallowed.

### Fixed

- `/health` reports the release version: package and metadata files are aligned with the `v2.6.2` tag.

## [2.5.2] — 2026-09-24

### Security

- Bearer tokens are now checked for revocation on every request: after
  JWKS validation the server calls the backend's internal
  `GET /internal/auth/verify` (service binding, `x-internal-secret`) in
  parallel with the context load. Tokens revoked server-side — e.g. a
  deactivated OAuth client — are rejected with 401 instead of remaining
  valid for the 30-day token lifetime. The check fails closed and runs
  only when `INTERNAL_SERVICE_SECRET` is provisioned.

## [2.5.1] — 2026-09-21

### Fixed

- `pay_lunch_order_draft` never relays payment links: wallet-only
  finalize returns top-up guidance for both the 422 insufficient-balance
  path and any split-shaped 200 response carrying `paymentUrl` or
  `awaiting_payment`.

## [2.5.0] — 2026-09-19

Canonical tool catalog: 26 tools renamed to unambiguous,
domain-scoped names. Legacy names remain callable as undocumented
aliases (`TOOL_ALIASES` in `src/lib/policies.ts`) but are no longer
advertised in `tools/list`.

### Changed

- Renamed tools (legacy → canonical): `get_user_info` →
  `get_my_context`, `get_wallet_balance` → `get_my_wallet_balance`,
  `get_menu` → `get_lunch_menu`, `get_orders` → `list_my_lunch_orders`,
  `create_draft_order` → `create_lunch_order_draft`, `update_draft_order`
  → `update_lunch_order_draft`, `discard_draft_order` →
  `discard_lunch_order_draft`, `finalize_order` →
  `pay_lunch_order_draft`, `cancel_order` → `cancel_my_lunch_order`,
  `get_upcoming_events` → `list_school_events`, `create_event` →
  `create_school_event`, `update_event` → `update_school_event`,
  `cancel_event` → `cancel_school_event`, `register_event` →
  `register_for_event`, `get_my_event_registrations` →
  `list_my_event_registrations`, `cancel_event_registration` →
  `cancel_my_event_registration`, `sign_up_to_volunteer` →
  `sign_up_for_volunteer_shift`, `get_my_volunteer_signups` →
  `list_my_volunteer_signups`, `cancel_volunteer_signup` →
  `cancel_my_volunteer_signup`, `create_restaurant` →
  `create_school_restaurant`, `list_menu_items` →
  `list_restaurant_menu_items`, `create_menu_item` →
  `create_restaurant_menu_item`, `update_menu_item` →
  `update_restaurant_menu_item`, `delete_menu_item` →
  `archive_restaurant_menu_item`, `set_daily_menu` →
  `schedule_lunch_menu_item`.
- `order_lunch` removed from `tools/list`; ordering is
  draft → review → `pay_lunch_order_draft`. The legacy name stays
  callable for compatibility.
- Backend payload contracts: tool args map explicitly to the camelCase
  fields the Paxaver backend expects (draft items, tips, shift IDs,
  school slugs, tax percent); `update_school_event` deliberately keeps
  snake_case, matching the backend's `allowedFields`.
- Missing/malformed tool arguments now return JSON-RPC `-32602`
  (invalid params) instead of `-32603`.
- Menu-item `ingredients` is an array; the unused `is_available` input
  was dropped (day-level orderability is `schedule_lunch_menu_item`).
- Prompt `order_lunch_helper` renamed to `lunch_order_helper` and now
  walks the draft → review → payment flow.

## [2.4.1] — 2026-09-11

### Changed

- Aligned package version with Paxaver platform release 2.4.1. Server version is now read from `package.json` at bundle time (`src/lib/version.ts`) so the health endpoint, discovery server card, and JSON-RPC `serverInfo` cannot drift.

## [2.1.3] — 2026-08-23

### Fixed

- Author metadata corrected to Vahid Ghafarpour.

## [2.1.2] — 2026-08-23

### Fixed

- Replaced pnpm `catalog:` protocol references in `package.json` with explicit version ranges. The published 2.1.1 used `catalog:` in dependencies, which npm and yarn cannot resolve. Consumer installs failed with `EUNSUPPORTEDPROTOCOL`. All dependency and devDependency versions are now inlined for tool-agnostic installation.

## [2.1.1] — 2026-08-23

### Added

- Published `@paxaver/mcp` to the npm registry as a public package under Apache-2.0.
- `publishConfig` with `access: public` for scoped package visibility.
- `files` allowlist in `package.json` to control tarball contents.
- `keywords`, `repository`, `homepage`, and `bugs` metadata for npm discovery.
- `prepublishOnly` script: typecheck, lint, test, and build run before every publish.
- npm version badge and license badge in README.

### Changed

- License changed from proprietary and unlicensed to Apache-2.0.
- `private: true` removed from `package.json` to enable npm publishing.
- README license notice updated from proprietary to Apache-2.0.
- README quick start updated with `npm install @paxaver/mcp` instructions.

## [2.0.0] — 2026-08-12

Extraction of the MCP server from the private Paxaver monorepo into a standalone repository. This is a major release with breaking changes.

### Added

- Standalone repository. The MCP server is now its own repo (`@paxaver/mcp`) with vendored contracts (`src/lib/contracts.ts`) and zero compile-time dependency on private code.
- OAuth 2.1 authorization server. Full Authorization Code + PKCE (S256) flow with hosted login page, RFC 9728 (Protected Resource Metadata) and RFC 8414 (Authorization Server Metadata) discovery endpoints, and dynamic client registration (RFC 7591).
- Client ID Metadata Document (CIMD) support. ChatGPT, Claude, and Perplexity can authenticate via published metadata documents with PKCE (no client secret).
- ChatGPT marketplace domain verification. `/.well-known/openai-apps-challenge` endpoint for `CHATGPT_VERIFY_TOKEN`.
- Streamable HTTP transport. `POST /mcp` as the primary MCP endpoint per protocol version `2025-06-18`, with `GET /mcp` (SSE stream) and `DELETE /mcp` (session termination).
- Service binding architecture. The MCP worker calls the Paxaver backend via a same-region Cloudflare service binding (`PAXAVER_API`), forwarding the user's OAuth access token. No D1 binding.
- Two deployment environments. `staging` (`mcp.paxaver.dev`) and `production` (`mcp.paxaver.com`) with dual-region service bindings (`PAXAVER_API_CA`, `PAXAVER_API_US`) routed by JWT `tenant_id`.
- 31 MCP tools across 6 categories: user and account, wallet, orders and menu, events, admin and restaurant management.
- Per-tool capability policy table. Every tool has an explicit `TOOL_POLICIES` entry with capability, entitlement requirement, classifications, required roles, mutation/financial/destructive flags, and confirmation requirement.
- Tool visibility filtering. `tools/list` omits tools the caller cannot use based on `canSeeTool`.
- Defense-in-depth authorization. `checkToolAuthorization` at the MCP layer plus backend re-checks for school membership, student ownership, and entitlement.
- Idempotency keys. Mutating tool calls include an `Idempotency-Key` header derived from tool, correlation ID, and critical args.
- CORS allowlist. Origin-based allowlist with wildcard subdomain support. No reflect-any-origin.
- OAuth state pass-through. The authorization facade forwards the client's `state` to the regional auth server unchanged.
- Security headers. `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` on all responses.
- Error sanitization. Backend errors mapped to generic MCP error codes. No internal detail leakage.
- Correlation IDs. `X-Correlation-Id` on every request and response for tracing.
- Legacy static token fallback. v1 static tokens still work via backend `/api/mcp/whoami`.
- Legacy SSE compatibility. `GET /sse` and `POST /messages` retained for older clients.
- GitHub Actions CI. Typecheck, lint, dual Vitest configs, Wrangler dry-run for all environments, and a no-secrets scan.
- Documentation suite. README, architecture, authentication, authorization, tools, deployment, security, compatibility, migration, SECURITY, CONTRIBUTING.

### Changed

- Protocol version bumped from `2024-11-05` to `2025-06-18`.
- Transport changed from SSE-only to Streamable HTTP (primary) with SSE as a compatibility shim.
- Data access changed from direct D1 binding to service-binding-only.
- User context loading moved from D1 queries to backend `GET /api/users/me/context` over the service binding, called on every request.
- Wrangler config migrated from `wrangler.toml` to `wrangler.jsonc` with named environments.
- Package scoped as `@paxaver/mcp`.

### Deprecated

- Static bearer tokens. Still functional via `/api/mcp/whoami` but deprecated. New integrations should use OAuth.
- SSE-only transport (`/sse` and `/messages`). Retained as a compatibility shim. New clients should use `POST /mcp`.

### Removed

- Direct D1 binding. The MCP worker no longer binds or queries D1.
- Direct Stripe and SES access. Removed from the MCP worker. All such operations go through the backend.
- Private package imports. `@paxaver/shared` imports replaced with vendored contracts.

### Security

- No D1, Stripe, or SES credentials in the MCP worker.
- User-token forwarding to the backend over service bindings; no separate service credential.
- PKCE S256-only enforcement.
- Allowlisted CORS with `Vary: Origin`.
- Sanitized error responses. No stack traces leaked.
- Security headers on all responses.
- Immediate revocation via per-request context reload.

## [1.0.0] — 2025-12-01

### Added

- Mature MCP server embedded in the private Paxaver monorepo.
- SSE-only transport with `GET /sse` and `POST /messages` endpoints.
- Static bearer token authentication.
- Direct D1 database access for user context and tool data.
- 15 MCP tools for lunch ordering, wallet, and menu queries.
- JSON-RPC 2.0 handler with tool dispatch.
- Basic CORS support.

### Deprecated

- This version is end of life. Replaced by the standalone 2.0.0 release.

## [0.1.0] — 2025-10-01

### Added

- Initial MCP server prototype inside the Paxaver monorepo.
- Basic JSON-RPC handler with 5 tools: get user info, get wallet balance, get daily menu, order lunch, and get orders.
- SSE transport.
- Static token authentication via environment variable.
