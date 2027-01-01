/**
 * Aggregated per-tool authorization policy table.
 *
 * Every MCP tool has an explicit entry. The MCP server enforces the
 * *interface-level* policy (authentication, role gating for tools/list
 * visibility, confirmation labeling). The *data-level* authorization is
 * enforced by the backend.
 */

export type CapabilityId =
  'view_account' | 'view_balance' | 'view_orders' | 'view_menu' | 'view_events' | 'view_info' | 'ai_write';

export type ToolClassification = 'READ' | 'WRITE' | 'FINANCIAL' | 'DESTRUCTIVE' | 'ADMIN' | 'PRIVACY_SENSITIVE';

export interface ToolPolicy {
  /** Canonical capability this tool exercises (null = admin-only, gated by role). */
  capability: CapabilityId | null;
  /** Whether an active paid entitlement is required (server-side check in backend). */
  requiresEntitlement: boolean;
  /** Operation classifications for safety labeling. */
  classifications: ToolClassification[];
  /** Roles that may invoke this tool at the active school. Empty = any member. */
  requiredRoles: string[];
  /** Whether the tool mutates persistent state. */
  mutates: boolean;
  /** Whether the AI client should prompt the user for explicit confirmation. */
  requiresConfirmation: boolean;
}

export const TOOL_POLICIES: Record<string, ToolPolicy> = {
  // --- User/account ---
  get_my_context: {
    capability: 'view_account',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  sign_out: {
    capability: 'view_account',
    requiresEntitlement: false,
    classifications: ['WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  // --- Wallet ---
  get_my_wallet_balance: {
    capability: 'view_balance',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_my_wallet_transactions: {
    capability: 'view_balance',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  // Staff read of the school's pending wallet approvals — the same queue
  // the /<slug>/financial page renders. Gated to the two sign-off roles;
  // approving stays a human action in the Paxaver app.
  list_pending_approvals: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN', 'PRIVACY_SENSITIVE'],
    requiredRoles: ['pac_cordinator', 'treasurer'],
    mutates: false,
    requiresConfirmation: false,
  },

  // Read of the caller's own pending confirmation: a wallet charge or a
  // high-risk admin write that the backend parked (#5877).
  get_confirmation_status: {
    capability: 'view_balance',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },

  // --- Orders ---
  list_my_lunch_orders: {
    capability: 'view_orders',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  get_quick_picks: {
    capability: 'view_orders',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  get_lunch_menu: {
    capability: 'view_menu',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  create_lunch_order_draft: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['FINANCIAL', 'WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  copy_lunch_orders: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  pay_lunch_order_draft: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['FINANCIAL', 'WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  update_lunch_order_draft: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  discard_lunch_order_draft: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['DESTRUCTIVE', 'WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  cancel_my_lunch_order: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['DESTRUCTIVE', 'WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  change_lunch_order: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['FINANCIAL', 'WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },

  // --- Events ---
  list_school_events: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  get_school_event: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  create_school_event: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'event_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  update_school_event: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'event_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  list_event_attendees: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN', 'PRIVACY_SENSITIVE'],
    requiredRoles: ['pac_cordinator', 'event_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },
  cancel_school_event: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['DESTRUCTIVE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'event_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  check_in_event_ticket: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'event_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  register_for_event: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['FINANCIAL', 'WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  sign_up_for_volunteer_shift: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  get_my_calendar: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_my_notifications: {
    capability: 'view_account',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_my_event_registrations: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  cancel_my_event_registration: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['DESTRUCTIVE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  list_my_volunteer_signups: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  cancel_my_volunteer_signup: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['DESTRUCTIVE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  create_volunteer_shift: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member'],
    mutates: true,
    requiresConfirmation: true,
  },

  // --- Volunteer coordination ---
  // The backend volunteer roster/request routes accept pac_cordinator
  // only — event_cordinator is refused there, so it is not listed here.
  list_shift_signups: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN', 'PRIVACY_SENSITIVE'],
    requiredRoles: ['pac_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },
  check_in_volunteer: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  list_volunteer_requests: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN', 'PRIVACY_SENSITIVE'],
    requiredRoles: ['pac_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },
  decide_volunteer_request: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },

  // --- Event contributions ---
  list_event_contributions: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_event_contribution_roster: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN', 'PRIVACY_SENSITIVE'],
    requiredRoles: ['pac_cordinator', 'pac_member', 'event_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },
  pledge_event_contribution: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  cancel_my_contribution: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['DESTRUCTIVE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  create_event_contribution_item: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member', 'event_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  update_event_contribution_item: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member', 'event_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  create_event_contribution_booth: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member', 'event_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  update_event_contribution_booth: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member', 'event_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },

  // --- Sports days ---
  // Read tools for any school member; the backend scopes drafts to staff
  // and masks student names on the results board per caller access.
  list_sports_meets: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  get_sports_results: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },

  // --- Programs ---
  list_school_programs: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  register_for_program: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['FINANCIAL', 'WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  list_program_registrations: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },
  cancel_program_registration: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['DESTRUCTIVE', 'WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  admit_program_registration: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },

  // --- Fundraising ---
  list_fundraising_campaigns: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  donate_to_campaign: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['FINANCIAL', 'WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },
  create_campaign: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member'],
    mutates: true,
    requiresConfirmation: true,
  },
  update_campaign: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member'],
    mutates: true,
    requiresConfirmation: true,
  },

  // --- Admin: reports ---
  get_reconciliation_summary: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member', 'lunch_cordinator', 'treasurer'],
    mutates: false,
    requiresConfirmation: false,
  },
  get_sales_stats: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member', 'lunch_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },
  get_meal_counts: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },

  // --- Admin: restaurants ---
  list_school_restaurants: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'pac_member', 'lunch_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },
  create_school_restaurant: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },

  // --- Admin: announcements ---
  // A draft never sends from this server: a PAC coordinator approves it in
  // Paxaver, and only that approval queues the send (#5110). The backend
  // gates every announcement route on an approved pac_cordinator
  // (isApprovedPacCoordinator), so pac_member is not enough (#5611).
  draft_announcement: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  get_operation_status: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['READ', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },

  // --- Admin: publish (#5099) ---
  // The backend gates both publish routes on pac_cordinator or
  // lunch_cordinator (publishRoles in routes/schools/publish.ts). Publish
  // finalizes the menu, cancels expired orders and runs once per school
  // per day — destructive-adjacent, so it carries the confirmation label
  // and the DESTRUCTIVE class like the other hard-to-reverse writes.
  publish_school_menu: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN', 'DESTRUCTIVE'],
    requiredRoles: ['pac_cordinator', 'lunch_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  get_publish_status: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['READ', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'lunch_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },

  // --- Admin: menu ---
  list_restaurant_menu_items: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'lunch_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },
  create_restaurant_menu_item: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'lunch_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  update_restaurant_menu_item: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN', 'FINANCIAL'],
    requiredRoles: ['pac_cordinator', 'lunch_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  archive_restaurant_menu_item: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['DESTRUCTIVE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'lunch_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  schedule_lunch_menu_item: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'lunch_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  copy_menu_month: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'lunch_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  schedule_menu_pattern: {
    capability: null,
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator', 'lunch_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },

  // --- Clubs (#5538, S11 of #5447) ---
  // Reads carry no requiredRoles: org membership and staff-vs-member
  // narrowing are enforced per-route by the backend. list_club_members is
  // the staff roster view and stays role-gated.
  list_my_club_memberships: {
    capability: 'view_account',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_club_seasons: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_club_season_registrations: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_club_teams: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  get_club_team: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_club_fixtures: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  get_club_fixture: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_club_races: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  get_club_race: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_club_race_entries: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ', 'PRIVACY_SENSITIVE'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  get_club_race_results: {
    capability: 'view_events',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  list_club_members: {
    capability: null,
    requiresEntitlement: false,
    classifications: ['READ', 'ADMIN', 'PRIVACY_SENSITIVE'],
    requiredRoles: ['pac_cordinator'],
    mutates: false,
    requiresConfirmation: false,
  },
  // Club writes (#5538): staff writes need pac_cordinator on the club and
  // the PAC AI 'full' tool level like every ai_write tool. Registration,
  // payment, race, aid-code, waiver and message writes stay refused
  // server-side and get no tools. rsvp_club_fixture is the member-facing
  // exception: a guardian or the member themself answers, staff may
  // record for a rostered member.
  create_club_season: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  update_club_season: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  create_club_team: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  update_club_team: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  delete_club_team: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['DESTRUCTIVE', 'WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  set_club_team_staff: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  set_club_team_roster: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  create_club_fixture: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  update_club_fixture: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE', 'ADMIN'],
    requiredRoles: ['pac_cordinator'],
    mutates: true,
    requiresConfirmation: true,
  },
  rsvp_club_fixture: {
    capability: 'ai_write',
    requiresEntitlement: true,
    classifications: ['WRITE'],
    requiredRoles: [],
    mutates: true,
    requiresConfirmation: true,
  },

  // --- Family benefits info (#5448) ---
  // Read-only static canada.ca content for CA callers; no backend route,
  // no personal data, no eligibility verdicts.
  list_family_benefits_info: {
    capability: 'view_info',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  get_family_benefit_info: {
    capability: 'view_info',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },

  // --- Public directory and info tools (#5450) ---
  // Anonymous, read-only lookups over the opt-in public school directory
  // and curated static content. No account, subscription, role or scope is
  // required; the allowlist in PUBLIC_TOOLS is what lets them through
  // without a token.
  find_school: {
    capability: 'view_info',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  school_profile: {
    capability: 'view_info',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  public_school_events: {
    capability: 'view_info',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  school_food_programs: {
    capability: 'view_info',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
  how_to_join: {
    capability: 'view_info',
    requiresEntitlement: false,
    classifications: ['READ'],
    requiredRoles: [],
    mutates: false,
    requiresConfirmation: false,
  },
};

/**
 * Bounded legacy-compatibility map: pre-rename tool names that remain
 * callable via tools/call but are never advertised in tools/list. Aliases
 * resolve to the canonical handler with identical arguments and semantics —
 * they reuse the canonical policy, so authorization and entitlement checks
 * are unchanged. The retired `order_lunch` tool is not an alias: it skipped
 * the draft → review → pay flow, so it was removed and now returns
 * `Unknown tool`.
 *
 * Removal criteria: delete entries once directory catalogs and saved
 * integrations have migrated; disable the whole path by emptying this map.
 */
export const TOOL_ALIASES: Record<string, string> = {
  get_user_info: 'get_my_context',
  get_wallet_balance: 'get_my_wallet_balance',
  get_orders: 'list_my_lunch_orders',
  get_menu: 'get_lunch_menu',
  create_draft_order: 'create_lunch_order_draft',
  finalize_order: 'pay_lunch_order_draft',
  update_draft_order: 'update_lunch_order_draft',
  discard_draft_order: 'discard_lunch_order_draft',
  cancel_order: 'cancel_my_lunch_order',
  get_upcoming_events: 'list_school_events',
  create_event: 'create_school_event',
  update_event: 'update_school_event',
  cancel_event: 'cancel_school_event',
  register_event: 'register_for_event',
  get_my_event_registrations: 'list_my_event_registrations',
  cancel_event_registration: 'cancel_my_event_registration',
  sign_up_to_volunteer: 'sign_up_for_volunteer_shift',
  get_my_volunteer_signups: 'list_my_volunteer_signups',
  cancel_volunteer_signup: 'cancel_my_volunteer_signup',
  create_restaurant: 'create_school_restaurant',
  list_menu_items: 'list_restaurant_menu_items',
  create_menu_item: 'create_restaurant_menu_item',
  update_menu_item: 'update_restaurant_menu_item',
  delete_menu_item: 'archive_restaurant_menu_item',
  set_daily_menu: 'schedule_lunch_menu_item',
};

/** Resolve a caller-supplied tool name to its canonical name. */
export function resolveToolName(name: string): string {
  return TOOL_ALIASES[name] ?? name;
}

/**
 * Tools that stay listed and callable without an active MCP subscription.
 * sign_out is the escape hatch: a client that cannot drop the session on
 * its own must always reach it.
 */
export const SUBSCRIPTION_EXEMPT_TOOLS: ReadonlySet<string> = new Set(['sign_out']);

/**
 * The anonymous public toolset (#5450): read-only directory and info
 * lookups that need no token, no subscription and no role. index.ts lets
 * a single tools/call for one of these through without authentication in
 * every environment; json-rpc.ts filters tools/list and initialize to
 * this set for unauthenticated callers; the dispatcher in tools/public.ts
 * serves them without user context. Every name here must have a
 * TOOL_POLICIES entry and must never read or write user data.
 */
export const PUBLIC_TOOLS: ReadonlySet<string> = new Set([
  'find_school',
  'school_profile',
  'public_school_events',
  'school_food_programs',
  'how_to_join',
]);

/**
 * The complete surface a child assistant credential may see and call
 * (#3682): exactly the reads the backend child-token allowlist serves —
 * the narrowed /me/context, the school menu, and the child's own lunch
 * orders. Writes, wallet, events, programs, volunteers, and admin reads
 * are refused before they can reach the backend.
 */
export const CHILD_ASSISTANT_TOOLS: ReadonlySet<string> = new Set([
  'get_my_context',
  'get_lunch_menu',
  'list_my_lunch_orders',
]);

/** Context fields the visibility/authorization checks read. */
export interface PolicyContext {
  isPlatformAdmin: boolean;
  permissions: string[];
  /** 'child' marks a parent-issued read-only credential (#3680). */
  assistantMode?: 'parent' | 'child';
}

/**
 * Check whether the authenticated context is allowed to *see* a tool in
 * tools/list. Data-level access is re-checked by the backend on call.
 */
export function canSeeTool(toolName: string, ctx: PolicyContext): boolean {
  const policy = TOOL_POLICIES[toolName];
  if (!policy) return false;
  if (ctx.assistantMode === 'child') return CHILD_ASSISTANT_TOOLS.has(toolName);
  if (ctx.isPlatformAdmin) return true;
  if (policy.requiredRoles.length === 0) return true;
  return policy.requiredRoles.some((r) => ctx.permissions.includes(r));
}

/**
 * Check whether the authenticated context is allowed to *call* a tool.
 * The caller rejects unknown tools first; a tool without a policy is
 * 'forbidden' (fail closed).
 */
export function checkToolAuthorization(toolName: string, ctx: PolicyContext): 'ok' | 'forbidden' {
  const policy = TOOL_POLICIES[toolName];
  if (!policy) return 'forbidden';
  if (ctx.assistantMode === 'child') return CHILD_ASSISTANT_TOOLS.has(toolName) ? 'ok' : 'forbidden';
  if (ctx.isPlatformAdmin) return 'ok';
  if (policy.requiredRoles.length > 0 && !policy.requiredRoles.some((r) => ctx.permissions.includes(r))) {
    return 'forbidden';
  }
  return 'ok';
}

export function getToolPolicy(toolName: string): ToolPolicy | undefined {
  return TOOL_POLICIES[toolName];
}
