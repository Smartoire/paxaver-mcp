/**
 * Tool and prompt schema registry. Each tool has name, description,
 * inputSchema, outputSchema, and annotations. The authorization policy
 * lives in lib/policies.ts.
 */

export interface ToolDefinition {
  name: string;
  /** Human-readable display title. */
  title?: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: false;
  };
  outputSchema?: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
    title?: string;
  };
}

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface PromptDefinition {
  name: string;
  description: string;
  /** Builds the user message returned by prompts/get. */
  message: (args: Record<string, unknown>) => string;
  arguments?: PromptArgument[];
}

// One family-benefits info item (#5448): static canada.ca content with a
// source URL, a last-verified date and the computed stale flag.
const FAMILY_BENEFIT_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Stable item id - pass it to get_family_benefit_info' },
    title: { type: 'string', description: 'Program name in the requested locale' },
    summary: {
      type: 'string',
      description:
        'Short explanation in plain words. It never gives a personal eligibility verdict - the linked canada.ca page decides.',
    },
    keyDates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'ISO date, YYYY-MM-DD' },
          label: { type: 'string', description: 'What happens on that date' },
        },
        required: ['date', 'label'],
      },
      description: 'Dated milestones for the program, when known; empty when none are published',
    },
    sourceUrl: {
      type: 'string',
      description: 'Official canada.ca page for the program - always hand this link to the user',
    },
    lastVerified: {
      type: 'string',
      description: 'ISO date (YYYY-MM-DD) the text was last verified against the source page',
    },
    stale: {
      type: 'boolean',
      description: 'True when lastVerified is more than about 6 months old - tell the user to check the source page',
    },
  },
  required: ['id', 'title', 'summary', 'keyDates', 'sourceUrl', 'lastVerified', 'stale'],
} as const;

const BENEFIT_LOCALE_PROPERTY = {
  type: 'string',
  enum: ['en', 'fr'],
  description: "Language of the returned text - 'en' (default) or 'fr'",
} as const;

// --- Clubs (#5538, S11 of #5447) ---
// Club tools name the organization with org_slug, never school_slug: a
// club is not a school and cannot be the caller's active school, so the
// school_slug ownership check would refuse every member-facing call. The
// backend stays the membership authority on every org route.
const ORG_SLUG_PROPERTY = {
  type: 'string',
  description:
    'Club organization slug. Call list_my_club_memberships first: each row carries the orgSlug of a club the account belongs to.',
} as const;

// The public org-member shape the backend sends tool tokens: name, role
// and status only — birthdate, email and phone are stripped server-side
// (member-fields.ts), and createdByUserId never leaves the route.
const CLUB_MEMBER_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Org member ID' },
    schoolSlug: { type: 'string', description: 'Club organization slug this member belongs to' },
    firstName: { type: 'string', description: 'Member first name' },
    lastName: { type: ['string', 'null'], description: 'Member last name' },
    knownAs: { type: ['string', 'null'], description: 'Preferred name, when set' },
    role: {
      type: 'string',
      enum: ['member', 'player', 'coach', 'manager', 'official'],
      description: 'Member record role - a label, not a permission',
    },
    isMinor: { type: 'boolean', description: 'Whether the member is under 18' },
    status: { type: 'string', enum: ['active', 'inactive'], description: 'Member record status' },
    relationship: {
      type: 'string',
      enum: ['self', 'guardian'],
      description: 'list_my_club_memberships only: how the caller account is linked to this member',
    },
    orgSlug: {
      type: 'string',
      description: 'list_my_club_memberships only: the club this member belongs to',
    },
    createdAt: { type: 'string', description: 'ISO timestamp the member record was created' },
    updatedAt: { type: 'string', description: 'ISO timestamp the member record was last updated' },
  },
} as const;

// A season registration as the MCP adapter forwards it: the payment and
// checkout internals (payerUserId, stripe ids, checkout expiry, aid code
// id) are stripped by the after-mapper before this reaches the client.
const CLUB_REGISTRATION_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Registration ID' },
    seasonId: { type: 'string', description: 'Season the registration belongs to' },
    memberId: { type: 'string', description: 'Org member ID of the registrant' },
    memberName: { type: ['string', 'null'], description: 'Display name of the registrant' },
    status: {
      type: 'string',
      enum: ['registered', 'cancelled', 'waitlist'],
      description: 'Registration status - waitlisted rows took no payment',
    },
    amountCents: { type: 'integer', description: 'Amount charged, in cents, after discounts' },
    paymentStatus: {
      type: ['string', 'null'],
      enum: ['not_required', 'pending', 'paid', 'refunded', 'failed', null],
      description: 'Payment status of the registration',
    },
    paymentMethod: {
      type: ['string', 'null'],
      enum: ['wallet', 'card', null],
      description: 'How the registration was paid',
    },
    paidAt: { type: ['string', 'null'], description: 'ISO timestamp the registration was paid' },
    notes: { type: ['string', 'null'], description: 'Registration notes' },
    siblingDiscountCents: { type: 'integer', description: 'Sibling discount applied, in cents' },
    aidDiscountCents: { type: 'integer', description: 'Aid-code discount applied, in cents' },
    instalmentCount: {
      type: ['integer', 'null'],
      description: 'Number of instalments when the registration is on a payment plan',
    },
    instalmentIntervalDays: {
      type: ['integer', 'null'],
      description: 'Days between instalments on a payment plan',
    },
    instalments: {
      type: 'array',
      items: { type: 'object' },
      description: 'Instalment schedule rows (id, seq, amountCents, dueDate, status, ...) on a plan',
    },
    createdAt: { type: 'string', description: 'ISO timestamp the registration was created' },
    updatedAt: { type: 'string', description: 'ISO timestamp the registration was last updated' },
  },
} as const;

const CLUB_SEASON_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Season ID' },
    schoolSlug: { type: 'string', description: 'Club organization slug' },
    name: { type: 'string', description: 'Season name' },
    description: { type: ['string', 'null'], description: 'Season description' },
    startDate: { type: ['string', 'null'], description: 'Season start date, YYYY-MM-DD' },
    endDate: { type: ['string', 'null'], description: 'Season end date, YYYY-MM-DD' },
    priceCents: { type: 'integer', description: 'Season registration price, in cents' },
    capacity: { type: ['integer', 'null'], description: 'Seat capacity; null means unlimited' },
    enrolledCount: { type: 'integer', description: 'Number of registered (not waitlisted) members' },
    siblingDiscountPercent: {
      type: ['integer', 'null'],
      description: 'Sibling discount percent, 0-100; null or 0 means off',
    },
    isActive: { type: 'boolean', description: 'Whether the season is active (staff also see archived seasons)' },
    registrations: {
      type: 'array',
      items: CLUB_REGISTRATION_SCHEMA,
      description:
        "Registrations on this season visible to the caller - staff see every row, members only their own linked members'",
    },
    createdAt: { type: 'string', description: 'ISO timestamp the season was created' },
    updatedAt: { type: 'string', description: 'ISO timestamp the season was last updated' },
  },
} as const;

const CLUB_STAFF_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Staff assignment ID' },
    teamId: { type: 'string', description: 'Team ID' },
    memberId: { type: 'string', description: 'Org member ID of the staff member' },
    role: { type: 'string', enum: ['coach', 'manager'], description: 'Team staff role' },
    memberName: { type: ['string', 'null'], description: 'Display name of the staff member' },
    createdAt: { type: 'string', description: 'ISO timestamp the assignment was created' },
  },
} as const;

const CLUB_TEAM_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Team ID' },
    schoolSlug: { type: 'string', description: 'Club organization slug' },
    seasonId: { type: 'string', description: 'Season the team belongs to' },
    name: { type: 'string', description: 'Team name' },
    sortOrder: { type: 'integer', description: 'Display order within the season' },
    staff: {
      type: 'array',
      items: CLUB_STAFF_SCHEMA,
      description: 'Coach and manager assignments',
    },
    rosterCount: { type: 'integer', description: 'Number of rostered members' },
    createdAt: { type: 'string', description: 'ISO timestamp the team was created' },
    updatedAt: { type: 'string', description: 'ISO timestamp the team was last updated' },
  },
} as const;

const CLUB_ROSTER_ENTRY_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Roster entry ID' },
    teamId: { type: 'string', description: 'Team ID' },
    seasonId: { type: 'string', description: 'Season ID' },
    registrationId: { type: 'string', description: 'Season registration the roster seat came from' },
    memberId: { type: 'string', description: 'Org member ID' },
    playerNumber: { type: ['string', 'null'], description: 'Jersey number, when set' },
    registrationStatus: {
      type: ['string', 'null'],
      description: 'Status of the backing season registration',
    },
    memberName: { type: ['string', 'null'], description: 'Display name from the registration' },
    member: {
      ...CLUB_MEMBER_SCHEMA,
      type: ['object', 'null'],
      description: 'The org member record (name, role, status only), or null when deleted',
    },
    createdAt: { type: 'string', description: 'ISO timestamp the entry was created' },
  },
} as const;

const CLUB_FIXTURE_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Fixture ID' },
    schoolSlug: { type: 'string', description: 'Club organization slug' },
    teamId: { type: 'string', description: 'Team the fixture belongs to' },
    seasonId: { type: 'string', description: 'Season of the team' },
    kind: { type: 'string', enum: ['game', 'practice'], description: 'Fixture kind' },
    title: { type: 'string', description: 'Fixture title' },
    fixtureDate: { type: 'string', description: 'Fixture date, YYYY-MM-DD' },
    startsAt: { type: ['string', 'null'], description: 'Start time, HH:MM' },
    endsAt: { type: ['string', 'null'], description: 'End time, HH:MM' },
    location: { type: ['string', 'null'], description: 'Venue or address' },
    opponent: { type: ['string', 'null'], description: 'Opposing team name for a game' },
    homeAway: { type: ['string', 'null'], enum: ['home', 'away', null], description: 'Home or away for a game' },
    status: {
      type: 'string',
      enum: ['scheduled', 'cancelled', 'postponed'],
      description: 'Fixture status - cancelled and postponed keep their RSVP history',
    },
    notes: { type: ['string', 'null'], description: 'Staff notes on the fixture' },
    createdAt: { type: 'string', description: 'ISO timestamp the fixture was created' },
    updatedAt: { type: 'string', description: 'ISO timestamp the fixture was last updated' },
  },
} as const;

// get_club_fixture adds the team name, the RSVP rollup and the per-member
// RSVP rows on top of the list shape.
const CLUB_FIXTURE_DETAIL_PROPERTIES = {
  teamName: { type: ['string', 'null'], description: 'The team name' },
  rsvpCounts: {
    type: 'object',
    description: 'RSVP rollup counts',
    properties: {
      attending: { type: 'integer' },
      declined: { type: 'integer' },
      maybe: { type: 'integer' },
    },
  },
  rsvps: {
    type: 'array',
    description: 'Per-member RSVP rows',
    items: {
      type: 'object',
      properties: {
        memberId: { type: 'string', description: 'Org member ID' },
        status: { type: 'string', enum: ['attending', 'declined', 'maybe'] },
        note: { type: ['string', 'null'], description: 'RSVP note - staff only, null for members' },
        memberName: { type: ['string', 'null'], description: 'Display name of the respondent' },
        respondedAt: { type: 'string', description: 'ISO timestamp of the last response' },
      },
    },
  },
} as const;

// A race entry as forwarded: birthYear, payerUserId, checkoutGroupId and
// every stripe/checkout field are stripped by the after-mapper — member
// birthdates are first-party only (#5538).
const CLUB_RACE_ENTRY_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Entry ID' },
    raceId: { type: 'string', description: 'Race ID' },
    memberId: { type: 'string', description: 'Org member ID of the entrant' },
    categoryId: { type: 'string', description: 'Race category ID' },
    ageGroupId: { type: ['string', 'null'], description: 'Age group ID, when assigned' },
    waveId: { type: ['string', 'null'], description: 'Start wave ID, when assigned' },
    bibNumber: { type: ['integer', 'null'], description: 'Bib number, when assigned' },
    status: { type: 'string', enum: ['registered', 'cancelled'], description: 'Entry status' },
    paymentStatus: {
      type: ['string', 'null'],
      enum: ['not_required', 'pending', 'paid', 'refunded', 'failed', null],
      description: 'Payment status of the entry',
    },
    paymentMethod: { type: ['string', 'null'], enum: ['card', null], description: 'Race entries are card-only' },
    amountCents: { type: 'integer', description: 'Entry price charged, in cents' },
    paidAt: { type: ['string', 'null'], description: 'ISO timestamp the entry was paid' },
    showNameOnPublicResults: {
      type: 'boolean',
      description: 'Whether the registrant opted in to a name on the public results board',
    },
    memberName: { type: ['string', 'null'], description: 'Display name of the entrant' },
    createdAt: { type: 'string', description: 'ISO timestamp the entry was created' },
    updatedAt: { type: 'string', description: 'ISO timestamp the entry was last updated' },
  },
} as const;

const CLUB_RACE_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Race ID' },
    schoolSlug: { type: 'string', description: 'Club organization slug' },
    seasonId: { type: ['string', 'null'], description: 'Linked season ID, when set' },
    name: { type: 'string', description: 'Race name' },
    raceDate: { type: 'string', description: 'Race date, YYYY-MM-DD' },
    startTime: { type: ['string', 'null'], description: 'Start time, HH:MM' },
    location: { type: ['string', 'null'], description: 'Race location' },
    status: {
      type: 'string',
      enum: ['draft', 'open', 'closed', 'published'],
      description: 'Race status - members never see drafts',
    },
    registrationOpensAt: { type: ['string', 'null'], description: 'Registration window open, ISO date or datetime' },
    registrationClosesAt: { type: ['string', 'null'], description: 'Registration window close, ISO date or datetime' },
    waiverRequired: { type: 'boolean', description: 'Whether a signed waiver is required to register' },
    donationUrl: { type: ['string', 'null'], description: 'Optional donation link for the race' },
    categories: {
      type: 'array',
      items: { type: 'object' },
      description: 'Race categories (id, name, distanceM, priceCents, capacity, sortOrder, ...)',
    },
    ageGroups: {
      type: 'array',
      items: { type: 'object' },
      description: 'Age groups (id, name, birthYearMin, birthYearMax, sortOrder, ...)',
    },
    waves: {
      type: 'array',
      items: { type: 'object' },
      description: 'Start waves (id, name, startAt, capacity, sortOrder, ...)',
    },
    entries: {
      type: 'array',
      items: CLUB_RACE_ENTRY_SCHEMA,
      description: "Entries visible to the caller - staff see the roster, members only their own linked members'",
    },
    createdAt: { type: 'string', description: 'ISO timestamp the race was created' },
    updatedAt: { type: 'string', description: 'ISO timestamp the race was last updated' },
  },
} as const;

const TOOL_DEFINITIONS: ToolDefinition[] = [
  // --- User/account ---
  {
    name: 'get_my_context',
    title: 'Get My Context',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Requires authentication: returns only the caller's own context (never another user's data): first name, sign-in account email, account region, server environment, active school, the students they are a guardian for, their role codes at that school, the assistant mode (parent or child), and whether the account allows assistants to pay from its wallet. This is the context-discovery call - most other tools need a student_id or school_slug from here, admin-role checks come from roles, email/region/environment answer which account is signed in, and assistantMode/assistantWalletSpend tell the model what it may do. A child credential reports assistantMode 'child', only the bound student, no email or roles, and assistantWalletSpend false. Returns live account state, so call again if the user may have switched schools or had roles changed.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        firstName: {
          type: ['string', 'null'],
          description: 'User first name',
        },
        assistantMode: {
          type: 'string',
          enum: ['parent', 'child'],
          description: "Assistant mode - 'parent' for the account holder, 'child' for a read-only child credential",
        },
        assistantWalletSpend: {
          type: 'boolean',
          description:
            'Whether the account allows assistants to pay from its wallet; false means drafts must be paid in the Paxaver app',
        },
        email: {
          type: ['string', 'null'],
          description: "Sign-in account email (the caller's own)",
        },
        region: {
          type: ['string', 'null'],
          enum: ['CA', 'US', 'MX', null],
          description: 'Region of the signed-in account',
        },
        environment: {
          type: 'string',
          enum: ['production', 'dev'],
          description: 'Server environment - production, or dev for staging and development',
        },
        schoolSlug: {
          type: ['string', 'null'],
          description: 'Active school slug',
        },
        schoolName: {
          type: ['string', 'null'],
          description: 'Active school display name',
        },
        students: {
          type: 'array',
          items: {
            type: 'object',
          },
          description: 'Students the user is guardian for (id, firstName, schoolSlug)',
        },
        roles: {
          type: 'array',
          items: {
            type: 'string',
          },
          description: 'Role codes the user holds at the active school',
        },
      },
      // roles stays optional: the backend /users/me read has no top-level roles key.
      required: [
        'firstName',
        'assistantMode',
        'assistantWalletSpend',
        'email',
        'region',
        'environment',
        'schoolSlug',
        'schoolName',
        'students',
      ],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get My Context',
    },
  },
  {
    name: 'sign_out',
    title: 'Sign Out',
    description:
      "Ends the caller's current Paxaver sign-in for this MCP connection - revokes the session so the next request makes the client ask the user to sign in again. Call this ONLY when the user explicitly asks to sign out, log in again, or switch to a different Paxaver account or region. Deletes no data and changes no settings. An app that holds its own Paxaver credentials cannot be signed out here - the result then says to disconnect in that app or in Paxaver account settings instead.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        signedOut: {
          type: 'boolean',
          description: 'Whether the session was revoked; false when the app manages its own sign-in',
        },
        account: {
          type: ['string', 'null'],
          description: 'Sign-in account email the call applied to',
        },
        message: {
          type: 'string',
          description: 'Outcome and what the client does next, in plain words',
        },
      },
      // Both success branches in sign-out.ts always set these three keys.
      required: ['signedOut', 'account', 'message'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Sign Out',
    },
  },
  // --- Wallet ---
  {
    name: 'get_my_wallet_balance',
    title: 'Get My Wallet Balance',
    description:
      "Read-only lookup - never moves funds or has side effects. Requires authentication: returns only the caller's spendable wallet balance at their active school (wallets are scoped per school, so a balance at one school does not apply elsewhere), in cents and formatted. Live value reflecting orders and refunds up to the current moment - recheck before assuming funds are still available. Call before pay_lunch_order_draft or register_for_event to confirm the user can cover the charge; not needed for read-only lookups.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        balanceCents: {
          type: ['number', 'null'],
          description: 'Spendable balance in cents',
        },
        balanceFormatted: {
          type: ['string', 'null'],
          description: 'Balance formatted with the currency symbol',
        },
        currency: {
          type: ['string', 'null'],
          description: 'ISO currency code (CAD, USD, or MXN)',
        },
        topUpUrl: {
          type: 'string',
          description:
            'Regional Paxaver wallet top-up page - hand this URL to the user when funds are low. Topping up happens on the Paxaver site, never through this tool',
        },
      },
      // Always present, null when the user has several currencies (#5073).
      required: ['balanceCents', 'balanceFormatted'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get My Wallet Balance',
    },
  },
  {
    name: 'list_my_wallet_transactions',
    title: 'List My Wallet Transactions',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Requires authentication: returns only the caller's own wallet transaction history (type, amount, running balance, description, status, timestamps, school) - never card numbers, payment-method identifiers, or checkout links. Defaults to the active school; pass all_schools: true for every school the user belongs to, or student_id (own students only) to narrow to one student. Cursor-paginated, newest first: pass the returned nextCursor as cursor for the next page. topUpUrl is the regional top-up page on the Paxaver site for when the user asks to add funds. Filters combine with AND.",
    inputSchema: {
      type: 'object',
      properties: {
        student_id: {
          type: 'string',
          description: 'Filter to transactions for a specific student (must be your own student, from get_my_context)',
        },
        school_slug: {
          type: 'string',
          description:
            'School slug to scope history to (must be a school the user belongs to); defaults to the active school',
        },
        all_schools: {
          type: 'boolean',
          description:
            'When true, return history across every school the user belongs to; ignored when school_slug is also given',
        },
        type: {
          type: 'string',
          enum: [
            'deposit',
            'payment',
            'refund',
            'cash_in',
            'cash_out',
            'adjustment',
            'cashout',
            'fee',
            'payout',
            'transfer_in',
            'transfer_out',
          ],
          description: 'Transaction type filter',
        },
        status: {
          type: 'string',
          enum: ['pending', 'completed', 'failed', 'cancelled'],
          description: 'Transaction status filter',
        },
        start: {
          type: 'string',
          description: 'Range start, YYYY-MM-DD (UTC day) or an ISO timestamp with timezone',
        },
        end: {
          type: 'string',
          description: 'Range end, YYYY-MM-DD (UTC day) or an ISO timestamp with timezone',
        },
        per_page: {
          type: 'integer',
          description: 'Page size, 1-100 (default 50)',
          minimum: 1,
          maximum: 100,
        },
        cursor: {
          type: 'string',
          description: 'Pagination cursor - pass the nextCursor value from the previous response',
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        transactions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Transaction ID' },
              type: { type: 'string', description: 'Transaction type (deposit, payment, refund, ...)' },
              amountCents: { type: 'integer', description: 'Signed amount in cents' },
              balanceBeforeCents: { type: 'integer', description: 'Wallet balance before the transaction, in cents' },
              balanceAfterCents: { type: 'integer', description: 'Wallet balance after the transaction, in cents' },
              description: { type: ['string', 'null'], description: 'Human-readable transaction description' },
              paymentMethod: {
                type: ['string', 'null'],
                description: 'Coarse payment-method label (e.g. wallet, stripe) - never a card or account identifier',
              },
              status: { type: 'string', description: 'Transaction status' },
              createdAt: { type: 'string', description: 'ISO timestamp the transaction was created' },
              updatedAt: { type: 'string', description: 'ISO timestamp the transaction was last updated' },
              schoolSlug: { type: ['string', 'null'], description: 'School the wallet belongs to' },
              schoolName: { type: ['string', 'null'], description: 'School display name' },
              currency: { type: 'string', description: 'ISO currency code (CAD, USD, or MXN)' },
            },
            // The backend selects every field for each row (#5073).
            required: [
              'id',
              'type',
              'amountCents',
              'balanceBeforeCents',
              'balanceAfterCents',
              'description',
              'paymentMethod',
              'status',
              'createdAt',
              'updatedAt',
              'schoolSlug',
              'schoolName',
              'currency',
            ],
          },
          description: 'Transactions matching the filters, newest first',
        },
        nextCursor: {
          type: ['string', 'null'],
          description: 'Pass as cursor to fetch the next page; null when there is none',
        },
        hasMore: { type: 'boolean', description: 'Whether more pages exist' },
        perPage: { type: 'integer', description: 'Page size applied' },
        topUpUrl: {
          type: 'string',
          description:
            'Regional Paxaver wallet top-up page - hand this URL to the user when they ask to add funds. Topping up happens on the Paxaver site, never through this tool',
        },
      },
      required: ['transactions', 'nextCursor', 'hasMore', 'topUpUrl'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List My Wallet Transactions',
    },
  },
  {
    name: 'list_my_notifications',
    title: 'List My Notifications',
    description:
      "Read-only, no side effects. Returns the authenticated user's own recent notifications (category, title, body, status, created and sent timestamps), newest first. Pass limit to cap the count (1-100, default 20). There is no read/unread state yet, so every recent notification is returned.",
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          description: 'Maximum notifications to return, 1-100 (default 20)',
          minimum: 1,
          maximum: 100,
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        notifications: {
          type: 'array',
          description: "Caller's recent notifications, newest first",
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List My Notifications',
    },
  },
  {
    name: 'list_pending_approvals',
    title: 'List Pending Approvals (Admin)',
    description:
      "ADMIN: Read-only list of the school's pending wallet approvals - cash and adjustment requests waiting for the dual Treasurer + PAC Coordinator sign-off, the same queue the school's financial page in the Paxaver app shows. Each row carries the amount, requester and target display names, per-line items, which confirmations are already in, and flags marking rows the caller recorded or that move the caller's own wallet (the backend refuses those confirmations). approveUrl is the deep link to the pending-approvals section of the school's financial page - approving or rejecting is always a human action there; no MCP tool can do it, by design (maker/checker control stays human). Requires pac_cordinator or treasurer role. Defaults to the active school; pass school_slug for another school the caller belongs to.",
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        approvals: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Approval ID' },
              transactionType: {
                type: 'string',
                description: 'Wallet transaction type the approval covers (e.g. cash_in, cash_out, adjustment)',
              },
              amountCents: { type: 'integer', description: 'Approved amount in cents' },
              description: { type: ['string', 'null'], description: 'Request description' },
              status: { type: 'string', description: "Approval status - 'pending' for every row" },
              requestedAt: { type: 'string', description: 'ISO timestamp the request was submitted' },
              requesterName: { type: 'string', description: 'Display name of the user who recorded the request' },
              targetName: { type: 'string', description: 'Display name of the wallet owner the request moves' },
              requesterIsCaller: {
                type: 'boolean',
                description: 'True when the caller recorded this request - the backend refuses their confirmation',
              },
              targetIsCaller: {
                type: 'boolean',
                description:
                  "True when the request moves the caller's own wallet - the backend refuses their confirmation",
              },
              callerIsItemTarget: {
                type: 'boolean',
                description: 'True when a batch line credits the caller - the backend refuses their confirmation',
              },
              itemCount: { type: 'integer', description: 'Number of line items (1 for a single-wallet request)' },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    amountCents: { type: 'integer', description: 'Line amount in cents' },
                    note: { type: ['string', 'null'], description: 'Optional line note' },
                    targetName: { type: 'string', description: 'Display name of the wallet owner for this line' },
                  },
                },
                description: 'Line items of a batch approval',
              },
              treasurerConfirmed: { type: 'boolean', description: 'Whether a Treasurer already signed off' },
              coordinatorConfirmed: { type: 'boolean', description: 'Whether a PAC Coordinator already signed off' },
              treasurerConfirmerName: {
                type: ['string', 'null'],
                description: 'Display name of the Treasurer who confirmed; null until then',
              },
              coordinatorConfirmerName: {
                type: ['string', 'null'],
                description: 'Display name of the Coordinator who confirmed; null until then',
              },
            },
          },
          description: 'Pending approvals at the school, newest first',
        },
        approveUrl: {
          type: 'string',
          description:
            "Deep link to the school's financial page in the Paxaver app at the pending-approvals section - approving or rejecting happens there as a human action; no MCP tool can approve",
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Pending Approvals (Admin)',
    },
  },
  {
    name: 'get_confirmation_status',
    title: 'Get Confirmation Status',
    description:
      "Read-only lookup - never moves funds or has side effects. Returns the status of one of the caller's own pending confirmations: 'pending', 'confirmed', 'cancelled' or 'expired', with its expiry time. Use it to check whether an action that waits for the user's confirmation (a confirmation_required result) has already run. That can be a wallet charge or an admin action such as an event cancellation, a menu publish or a club-team delete. confirmation_id is the pendingId from that confirmation_required result; when the result also has a schoolSlug, pass it as school_slug. An unknown, used, expired-past or foreign id reads as not found - ids cannot be probed.",
    inputSchema: {
      type: 'object',
      properties: {
        confirmation_id: {
          type: 'string',
          description: 'Pending confirmation ID from a confirmation_required result',
        },
        school_slug: {
          type: 'string',
          description: 'schoolSlug from the same confirmation_required result (defaults to the active school)',
        },
      },
      required: ['confirmation_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'confirmed', 'cancelled', 'expired'],
          description: 'Current state of the confirmation',
        },
        expiresAt: { type: 'string', description: 'ISO timestamp when the pending confirmation expires' },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Confirmation Status',
    },
  },
  // --- Orders ---

  {
    name: 'list_my_lunch_orders',
    title: 'List My Lunch Orders',
    description:
      "Returns lunch orders already placed - items, menu date, status, and total - for the authenticated user's students, newest first (up to ~100 most recent). Filters combine with AND: student_id narrows to one student; menu_date and month narrow the date range, and if both are given menu_date wins. With no filters returns recent orders across all of the user's students. Admins (pac_cordinator, lunch_cordinator) see school-wide orders; parents only their own students. For what can be ordered (menu and prices), use get_lunch_menu.",
    inputSchema: {
      type: 'object',
      properties: {
        student_id: {
          type: 'string',
          description: 'Filter to a specific student (must be your own student, from get_my_context)',
        },
        menu_date: { type: 'string', description: 'Single day to query, YYYY-MM-DD; omit when using month' },
        month: { type: 'string', description: 'Calendar month to query, YYYY-MM; omit when using menu_date' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        orders: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: 'Order ID',
              },
              studentId: {
                type: 'string',
                description: 'Student the order is for',
              },
              menuDate: {
                type: 'string',
                description: 'Date the lunch is served, YYYY-MM-DD',
              },
              status: {
                type: 'string',
                description: 'Order status',
              },
              totalCents: {
                type: 'integer',
                description: 'Order total in cents',
              },
              menuItemName: {
                type: ['string', 'null'],
                description: 'Name of the ordered menu item',
              },
              createdAt: {
                type: 'string',
                description: 'ISO timestamp the order was placed',
              },
            },
            required: ['id', 'studentId', 'menuDate', 'status', 'createdAt'],
          },
          description: 'Orders matching the filters',
        },
      },
      // The backend SELECT always returns these columns (null when empty), and an empty
      // list still arrives as orders: [].
      required: ['orders'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List My Lunch Orders',
    },
  },
  {
    name: 'get_lunch_menu',
    title: 'Get Lunch Menu',
    description:
      "Returns the orderable lunch menu for the user's active school, or for school_slug when the user belongs to another school - item names, prices, dietary tags, remaining quantity, and each item's choice groups (toppings, sizes, ...). Pass date for a single day or month for a per-day listing across the whole month (today if neither is given); if both are passed, date wins. The menu_item_id values returned are required by create_lunch_order_draft; choiceGroups give the group_id and option_id values for selected_choices. For orders already placed, use list_my_lunch_orders.",
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: {
          type: 'string',
          description: 'School slug (from get_my_context), a school the user belongs to; defaults to the active school',
        },
        date: { type: 'string', description: 'Single day to show, YYYY-MM-DD; omit when using month' },
        month: {
          type: 'string',
          description: 'Calendar month to show, YYYY-MM; omit when using date. Today is used when neither is given',
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: 'Daily-menu entry ID',
              },
              menuItemId: {
                type: 'string',
                description: 'Menu item ID - pass as menu_item_id to the draft tools',
              },
              name: {
                type: 'string',
                description: 'Item display name',
              },
              description: {
                type: ['string', 'null'],
                description: 'Item description',
              },
              imageUrl: {
                type: ['string', 'null'],
                description: 'Item image URL',
              },
              calories: {
                type: ['integer', 'null'],
                description: 'Calorie count',
              },
              restaurantName: {
                type: ['string', 'null'],
                description: 'Restaurant offering the item',
              },
              priceCents: {
                type: ['integer', 'null'],
                description: 'Menu price in cents before choice adjustments',
              },
              availableQty: {
                type: ['integer', 'null'],
                description: 'Remaining portions; null means unlimited',
              },
              dietaryTags: {
                type: 'array',
                items: {
                  type: 'string',
                },
                description: 'Dietary labels (e.g. vegetarian, halal)',
              },
              choiceGroups: {
                type: 'array',
                description:
                  'Option groups the item asks for (toppings, sizes, ...). Order picks go in selected_choices on the draft tools; every required group needs a pick',
                items: {
                  type: 'object',
                  properties: {
                    id: {
                      type: 'string',
                      description: 'Choice group ID - send as group_id in selected_choices',
                    },
                    name: {
                      type: 'string',
                      description: 'Group display name (e.g. Toppings)',
                    },
                    required: {
                      type: 'boolean',
                      description: 'True when the item cannot be ordered without a pick from this group',
                    },
                    multiple: {
                      type: 'boolean',
                      description: 'True when the group accepts several picks',
                    },
                    options: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          id: {
                            type: 'string',
                            description: 'Option ID - send as option_id in selected_choices',
                          },
                          name: {
                            type: 'string',
                            description: 'Option display name',
                          },
                          priceAdjustmentCents: {
                            type: ['integer', 'null'],
                            description: 'Price change per pick, in cents; may be negative',
                          },
                        },
                      },
                    },
                  },
                },
              },
              isCombo: {
                type: 'boolean',
                description: 'True when the item is a fixed combo',
              },
              combo: {
                type: ['object', 'null'],
                description: 'Combo composition when isCombo is true',
                properties: {
                  mainItemId: { type: 'string' },
                  sideItemIds: { type: 'array', items: { type: 'string' } },
                  comboPriceCents: { type: 'integer' },
                },
              },
              itemType: {
                type: 'string',
                description: 'Item kind (meal, drink, treat)',
              },
              toppings: {
                type: 'array',
                items: {
                  anyOf: [
                    { type: 'string' },
                    {
                      type: 'object',
                      properties: {
                        name: { type: 'string' },
                        costCents: { type: 'integer' },
                      },
                    },
                  ],
                },
                description: 'Topping picks: plain names (legacy rows and CSV imports) or {name, costCents} objects',
              },
              isItemAvailable: {
                type: 'boolean',
                description: 'Whether the item is orderable',
              },
              orderDeadlineUtc: {
                type: ['string', 'null'],
                description: 'Order deadline, ISO timestamp',
              },
              notes: {
                type: ['string', 'null'],
                description: 'Kitchen notes for the item',
              },
              sortOrder: { type: 'integer' },
              dailySortOrder: { type: 'integer' },
            },
            // The backend SELECT and row mapper always set these keys (null
            // where there is no value); JSON columns inside (choiceGroups,
            // combo, toppings) stay undeclared-required because stored rows
            // can predate a field.
            required: [
              'id',
              'menuItemId',
              'name',
              'description',
              'imageUrl',
              'calories',
              'restaurantName',
              'priceCents',
              'availableQty',
              'dietaryTags',
              'choiceGroups',
              'isCombo',
              'combo',
              'itemType',
              'toppings',
              'isItemAvailable',
              'orderDeadlineUtc',
              'notes',
              'sortOrder',
              'dailySortOrder',
            ],
          },
          description: 'Items orderable on the requested date (date queries and the default today)',
        },
        orderingWindow: {
          type: 'object',
          description: 'Ordering lead-time window for the school',
          properties: {
            minLeadDays: { type: 'integer' },
            minDate: { type: 'string', description: 'Earliest orderable date, YYYY-MM-DD' },
            maxDate: { type: ['string', 'null'], description: 'Latest orderable date, YYYY-MM-DD' },
            orderingPaused: { type: 'boolean' },
          },
          // Both the daily and the calendar route build this payload literally.
          required: ['minLeadDays', 'minDate', 'maxDate', 'orderingPaused'],
        },
        calendar: {
          type: 'object',
          description:
            'Month queries only: orderable items grouped by date (YYYY-MM-DD). Choice groups are not included here - query a date for them',
          additionalProperties: {
            type: 'object',
            properties: {
              restaurantId: { type: 'string' },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', description: 'Menu item ID' },
                    name: { type: 'string', description: 'Item display name' },
                    itemType: { type: 'string' },
                    priceCents: { type: 'integer' },
                    restaurantName: { type: ['string', 'null'] },
                    orderable: { type: 'boolean' },
                    orderableReason: {
                      type: ['string', 'null'],
                      description: 'Why the item is not orderable, when orderable is false',
                    },
                    availableQty: { type: ['integer', 'null'] },
                    orderDeadlineUtc: { type: ['string', 'null'] },
                  },
                  // The calendar route builds each item object literally.
                  required: [
                    'id',
                    'name',
                    'itemType',
                    'priceCents',
                    'restaurantName',
                    'orderable',
                    'orderableReason',
                    'availableQty',
                    'orderDeadlineUtc',
                  ],
                },
              },
            },
            required: ['restaurantId', 'items'],
          },
        },
        closedDays: {
          type: 'object',
          description: 'Month queries only: map of YYYY-MM-DD to the reason the school is closed',
        },
      },
      // The daily route returns { items, orderingWindow }; the calendar route
      // returns { calendar, closedDays, orderingWindow }. Only orderingWindow
      // is present on both, so it is the only top-level key safe to require.
      required: ['orderingWindow'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Lunch Menu',
    },
  },
  {
    name: 'get_quick_picks',
    title: 'Get Quick Picks',
    description:
      'Read-only. Returns the lunch items and choices the student usually orders (last 90 days), plus the item and date keys that already have an order in the window, so the agent can suggest a repeat order. It does not copy an order, create a draft or charge anything.',
    inputSchema: {
      type: 'object',
      properties: {
        student_id: {
          type: 'string',
          description: 'Student ID (must be your own student; from get_my_context); defaults to their only student',
        },
        school_slug: {
          type: 'string',
          description: 'School slug (from get_my_context); defaults to the active school',
        },
        start_date: {
          type: 'string',
          format: 'date',
          description: 'First day of the window, YYYY-MM-DD; defaults to today',
        },
        end_date: {
          type: 'string',
          format: 'date',
          description: 'Last day of the window, YYYY-MM-DD; defaults to 13 days after start_date',
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        remembered: {
          type: 'object',
          description: 'Remembered choices per menu item ID',
        },
        usualItemIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Menu item IDs the student orders most often',
        },
        orderedItemKeys: {
          type: 'array',
          items: { type: 'string' },
          description: "Items already ordered in the window, as 'YYYY-MM-DD|menuItemId'",
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Quick Picks',
    },
  },
  {
    name: 'create_lunch_order_draft',
    title: 'Create Lunch Order Draft',
    description:
      'Creates an unpaid draft lunch order with one or more items - nothing is charged until pay_lunch_order_draft commits it. Use for multi-item orders or when the user should review the total first; each items entry pairs a menu_item_id with a quantity and optional selected_choices. When get_lunch_menu shows an item has choice groups, ask the user for each required group one at a time, offer the optional groups, then confirm the item, its choices and the total before calling - a required group without a pick is rejected. The draft total is the sum of item prices times quantities plus choice price adjustments. To change or abandon the draft, use update_lunch_order_draft or discard_lunch_order_draft. FINANCIAL - confirm student, items, choices and date before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        student_id: {
          type: 'string',
          description:
            'Student ID (must be your own student; from get_my_context); required when the user has more than one student, defaults to their only student',
        },
        school_slug: {
          type: 'string',
          description:
            'School slug (from get_my_context); defaults to the school of student_id, else the active school',
        },
        menu_date: { type: 'string', description: 'Date the lunch is served, YYYY-MM-DD' },
        items: {
          type: 'array',
          description:
            'Line items to order; get IDs from get_lunch_menu. The server prices each item from the menu - a client-sent price is ignored',
          items: {
            type: 'object',
            properties: {
              menu_item_id: { type: 'string', description: 'Menu item ID from get_lunch_menu' },
              menu_item_name: { type: 'string', description: 'Item display name from get_lunch_menu' },
              quantity: { type: 'integer', description: 'Number of servings', minimum: 1 },
              selected_choices: {
                type: 'array',
                description:
                  "Menu picks for the item (toppings, sizes, ...); group_id and option_id come from the item's choiceGroups in get_lunch_menu. Every required group needs a pick",
                items: {
                  type: 'object',
                  properties: {
                    group_id: {
                      type: 'string',
                      description: "Choice group ID from the item's choiceGroups in get_lunch_menu",
                    },
                    option_id: {
                      type: 'string',
                      description: 'Option ID within that group',
                    },
                  },
                  required: ['group_id', 'option_id'],
                  additionalProperties: false,
                },
              },
              selected_toppings: {
                type: 'array',
                description:
                  "Topping names for the item, exactly as get_lunch_menu lists them in the item's toppings (toppings[].name). The server prices them from the menu; unknown or duplicate names are rejected",
                items: { type: 'string' },
              },
            },
            required: ['menu_item_id', 'menu_item_name', 'quantity'],
          },
        },
      },
      required: ['menu_date', 'items'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        orderId: {
          type: 'string',
          description: 'Draft order ID - pass to pay_lunch_order_draft as order_id',
        },
        itemTotalCents: {
          type: 'integer',
          description: 'Item total in cents - charged on finalize',
        },
      },
      required: ['orderId', 'itemTotalCents'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create Lunch Order Draft',
    },
  },
  {
    name: 'copy_lunch_orders',
    title: 'Copy Lunch Orders',
    description:
      'Repeats a student\'s past lunch orders on later days ("order the same as last week") as unpaid drafts, one per day. Nothing is charged: show the user the drafts, the total, the price changes and every item that was not copied, then pay each draft with pay_lunch_order_draft after they confirm. Each order date moves by the days between source_start and target_start, so use the same weekday for both to keep weekdays. Items are ordered at the current menu price with the same choices and toppings; an item that cannot be ordered is skipped with the reason. An item the student already has on the target day is skipped, so a repeated call creates no second set of drafts. WRITE - confirm the student and both date ranges before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        student_id: {
          type: 'string',
          description:
            'Student ID (must be your own student; from get_my_context); required when the user has more than one student, defaults to their only student',
        },
        school_slug: {
          type: 'string',
          description:
            'School slug (from get_my_context); defaults to the school of student_id, else the active school',
        },
        source_start: {
          type: 'string',
          format: 'date',
          description: 'First day of the past range to copy, YYYY-MM-DD',
        },
        source_end: {
          type: 'string',
          format: 'date',
          description: 'Last day of the past range to copy, YYYY-MM-DD; at most 31 days in the range',
        },
        target_start: {
          type: 'string',
          format: 'date',
          description: 'Day that source_start moves to, YYYY-MM-DD; must be after source_end',
        },
      },
      required: ['source_start', 'source_end', 'target_start'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        studentId: { type: 'string' },
        schoolSlug: { type: 'string' },
        created: {
          type: 'array',
          description: 'One unpaid draft per copied day',
          items: {
            type: 'object',
            properties: {
              orderId: { type: 'string', description: 'Draft order ID - pass to pay_lunch_order_draft as order_id' },
              sourceDate: { type: 'string', description: 'Past order date, YYYY-MM-DD' },
              targetDate: { type: 'string', description: 'Date the lunch is served, YYYY-MM-DD' },
              itemTotalCents: { type: 'integer', description: 'Draft total in cents at the current prices' },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    sourceOrderId: { type: 'string', description: 'The past order the item comes from' },
                    menuItemId: { type: 'string' },
                    menuItemName: { type: ['string', 'null'] },
                    quantity: { type: 'integer' },
                  },
                },
              },
            },
            required: ['orderId', 'sourceDate', 'targetDate', 'itemTotalCents', 'items'],
          },
        },
        skipped: {
          type: 'array',
          description: 'Items that were not copied, with the reason',
          items: {
            type: 'object',
            properties: {
              sourceOrderId: { type: 'string' },
              sourceDate: { type: 'string' },
              targetDate: { type: 'string' },
              menuItemId: { type: ['string', 'null'] },
              menuItemName: { type: ['string', 'null'] },
              reason: {
                type: 'string',
                description:
                  'closed_day, item_gone (not on the menu that day), cutoff_passed, beyond_ordering_horizon, ordering_paused, sold_out, not_orderable, choices_changed (a past choice or topping is gone, or a new one is required), choices_unknown (the past order does not say which choices were made), already_ordered, source_cancelled or source_not_paid',
              },
            },
            required: ['targetDate', 'menuItemId', 'reason'],
          },
        },
        failed: {
          type: 'array',
          description: 'Days whose draft could not be created; a repeated call copies only what is missing',
          items: {
            type: 'object',
            properties: {
              targetDate: { type: 'string' },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    sourceOrderId: { type: 'string', description: 'The past order the item comes from' },
                    menuItemId: { type: 'string' },
                    menuItemName: { type: ['string', 'null'] },
                  },
                },
              },
              status: { type: 'integer', description: 'Backend HTTP status' },
              message: { type: 'string', description: 'Why the day failed' },
            },
            required: ['targetDate', 'items', 'status', 'message'],
          },
        },
        priceChanges: {
          type: ['array', 'null'],
          description:
            'Copied items whose unit price, with choices and toppings, differs from the past order; null when the prices could not be compared',
          items: {
            type: 'object',
            properties: {
              orderId: { type: 'string', description: 'The new draft' },
              targetDate: { type: 'string' },
              menuItemId: { type: 'string' },
              menuItemName: { type: ['string', 'null'] },
              previousUnitPriceCents: { type: 'integer' },
              unitPriceCents: { type: 'integer', description: 'Current price, used in the draft' },
            },
          },
        },
        totals: {
          type: 'object',
          properties: {
            drafts: { type: 'integer' },
            itemTotalCents: { type: 'integer', description: 'Total of all created drafts in cents' },
            skippedItems: { type: 'integer' },
            failedDays: { type: 'integer' },
          },
          required: ['drafts', 'itemTotalCents', 'skippedItems', 'failedDays'],
        },
      },
      required: ['created', 'skipped', 'failed', 'priceChanges', 'totals'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Copy Lunch Orders',
    },
  },
  {
    name: 'pay_lunch_order_draft',
    title: 'Pay Lunch Order Draft',
    description:
      "Commits a draft order from create_lunch_order_draft and charges the wallet for the item total plus optional tip_cents (donated to the school's PAC). Wallet-only: if the balance cannot cover the full total, the call fails with an error directing the user to open the Paxaver panel and top up the wallet balance, then retry - no card payment is offered through this tool. Not for new orders - use create_lunch_order_draft first. FINANCIAL - confirm the total before calling.",
    inputSchema: {
      type: 'object',
      properties: {
        order_id: {
          type: 'string',
          description:
            'Draft order ID from create_lunch_order_draft - must still be in draft status; already-finalized orders are rejected',
        },
        tip_cents: { type: 'integer', description: 'Tip in cents (donated to school PAC)', default: 0 },
      },
      required: ['order_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        orderId: {
          type: 'string',
          description: 'Order ID',
        },
        status: {
          type: 'string',
          description: "'finalized' when the wallet covered the full total",
        },
        itemTotalCents: {
          type: 'integer',
          description: 'Item total in cents',
        },
        tipCents: {
          type: 'integer',
          description: 'PAC donation added, in cents',
        },
      },
      required: ['orderId', 'status', 'itemTotalCents'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Pay Lunch Order Draft',
    },
  },
  {
    name: 'update_lunch_order_draft',
    title: 'Update Lunch Order Draft',
    description:
      "Replaces the items and/or menu_date of an unpaid draft order before it is finalized - the caller must own the draft and it must still be in draft status (order_id from create_lunch_order_draft). Pass the complete items list: it replaces the draft's items wholesale and the total is recomputed from menu prices times quantity plus choice adjustments. When an item has choice groups, ask the user for each required group one at a time and pass the picks as selected_choices, same as create_lunch_order_draft. Only draft orders can be updated; once finalized, use cancel_my_lunch_order. WRITE - confirm the new contents, choices and total with the user.",
    inputSchema: {
      type: 'object',
      properties: {
        order_id: {
          type: 'string',
          description: 'Draft order ID from create_lunch_order_draft - must still be in draft status',
        },
        items: {
          type: 'array',
          description:
            'Replacement line items (menu_item_id and quantity from get_lunch_menu, plus selected_choices for menu picks); replaces all existing items when provided',
          items: {
            type: 'object',
            properties: {
              menu_item_id: { type: 'string', description: 'Menu item ID from get_lunch_menu' },
              menu_item_name: { type: 'string', description: 'Item display name from get_lunch_menu' },
              quantity: { type: 'integer', description: 'Number of servings', minimum: 1 },
              selected_choices: {
                type: 'array',
                description:
                  "Menu picks for the item (toppings, sizes, ...); group_id and option_id come from the item's choiceGroups in get_lunch_menu. Every required group needs a pick",
                items: {
                  type: 'object',
                  properties: {
                    group_id: {
                      type: 'string',
                      description: "Choice group ID from the item's choiceGroups in get_lunch_menu",
                    },
                    option_id: {
                      type: 'string',
                      description: 'Option ID within that group',
                    },
                  },
                  required: ['group_id', 'option_id'],
                  additionalProperties: false,
                },
              },
              selected_toppings: {
                type: 'array',
                description:
                  "Topping names for the item, exactly as get_lunch_menu lists them in the item's toppings (toppings[].name). The server prices them from the menu; unknown or duplicate names are rejected",
                items: { type: 'string' },
              },
            },
            required: ['menu_item_id', 'menu_item_name', 'quantity'],
          },
        },
        menu_date: { type: 'string', description: 'New date the lunch is served, YYYY-MM-DD' },
      },
      required: ['order_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        orderId: { type: 'string', description: 'Updated draft order ID' },
        status: { type: 'string', description: 'Order status (draft)' },
      },
      required: ['orderId', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Update Lunch Order Draft',
    },
  },
  {
    name: 'discard_lunch_order_draft',
    title: 'Discard Lunch Order Draft',
    description:
      'Permanently discards an unpaid draft order - the caller must own it and it must still be in draft status (order_id from create_lunch_order_draft). Nothing was ever charged, so there is no refund; the draft is simply deleted. For a finalized order use cancel_my_lunch_order instead. DESTRUCTIVE - confirm with the user before discarding.',
    inputSchema: {
      type: 'object',
      properties: {
        order_id: {
          type: 'string',
          description: 'Draft order ID from create_lunch_order_draft - must still be in draft status',
        },
      },
      required: ['order_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        orderId: { type: 'string', description: 'Discarded draft order ID' },
        status: { type: 'string', description: 'Order status (discarded)' },
      },
      required: ['orderId', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Discard Lunch Order Draft',
    },
  },
  {
    name: 'cancel_my_lunch_order',
    title: 'Cancel My Lunch Order',
    description:
      'Cancels a finalized order and refunds the charge to the wallet. Only works before order labels have been sent; after that the request is rejected and the order stands. DESTRUCTIVE - confirm with the user before cancelling.',
    inputSchema: {
      type: 'object',
      properties: {
        order_id: {
          type: 'string',
          description:
            'ID of a finalized order - from list_my_lunch_orders; the order must still be finalized and not yet have labels sent',
        },
      },
      required: ['order_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Order ID',
        },
        status: {
          type: 'string',
          description: 'Order status (cancelled)',
        },
        orderId: {
          type: 'string',
          description: 'Cancelled order ID',
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Cancel My Lunch Order',
    },
  },
  {
    name: 'change_lunch_order',
    title: 'Change Lunch Order',
    description:
      "Changes a finalized lunch order before the ordering freeze. order_id comes from list_my_lunch_orders and items is the COMPLETE replacement list - every line the order should have after the change, not only the lines that differ. Copy unchanged lines from the existing order exactly (menu_item_id, menu_item_name, quantity, selected_choices, selected_toppings); use get_lunch_menu for the order's menu date to substitute or add items. The server reprices the order and settles the wallet difference: a higher total charges the wallet, a lower total refunds it, and the user confirms the difference before money moves. Wallet-only: an insufficient balance fails with top-up guidance, never a card payment. Draft orders use update_lunch_order_draft instead; orders past the freeze or with labels sent are refused. FINANCIAL - confirm the new items and the price difference with the user.",
    inputSchema: {
      type: 'object',
      properties: {
        order_id: {
          type: 'string',
          description:
            'ID of a finalized order - from list_my_lunch_orders; the order must still be finalized and not past the ordering freeze',
        },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          description:
            'COMPLETE replacement line items - the order is repriced from this list wholesale. Copy unchanged lines from the existing order exactly; get IDs from get_lunch_menu for new or substituted items. The server prices each item from the menu - a client-sent price is ignored',
          items: {
            type: 'object',
            properties: {
              menu_item_id: { type: 'string', description: 'Menu item ID from get_lunch_menu or the existing order' },
              menu_item_name: {
                type: 'string',
                description: 'Item display name from get_lunch_menu or the existing order',
              },
              quantity: { type: 'integer', description: 'Number of servings', minimum: 1, maximum: 100 },
              selected_choices: {
                type: 'array',
                description:
                  "Menu picks for the item (toppings, sizes, ...); group_id and option_id come from the item's choiceGroups in get_lunch_menu or the existing order. Every required group needs a pick",
                items: {
                  type: 'object',
                  properties: {
                    group_id: {
                      type: 'string',
                      description: "Choice group ID from the item's choiceGroups in get_lunch_menu",
                    },
                    option_id: {
                      type: 'string',
                      description: 'Option ID within that group',
                    },
                  },
                  required: ['group_id', 'option_id'],
                  additionalProperties: false,
                },
              },
              selected_toppings: {
                type: 'array',
                description:
                  'Topping names already on the item - copy them from the existing order or the menu so priced toppings survive the change',
                items: { type: 'string' },
              },
            },
            required: ['menu_item_id', 'menu_item_name', 'quantity'],
            additionalProperties: false,
          },
        },
      },
      required: ['order_id', 'items'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        orderId: {
          type: 'string',
          description: 'Changed order ID',
        },
        status: {
          type: 'string',
          description: "Order status ('finalized')",
        },
        itemTotalCents: {
          type: 'integer',
          description: 'New item total in cents',
        },
        grossItemTotalCents: {
          type: 'integer',
          description: 'New item total before discounts, in cents',
        },
        discountCents: {
          type: 'integer',
          description: 'Discount applied to the new total, in cents',
        },
        deltaCents: {
          type: 'integer',
          description:
            'Signed wallet difference in cents - positive charged the wallet, negative refunded the wallet, zero means no price difference',
        },
        unchanged: {
          type: 'boolean',
          description: 'True when the submitted list matches the current order',
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Change Lunch Order',
    },
  },

  // --- Events ---
  {
    name: 'list_school_events',
    title: 'List School Events',
    description:
      "Returns upcoming events for the user's active school: date, times, location, and whether registration is closed. The event IDs returned feed register_for_event and get_school_event - call get_school_event on an event for its volunteer shifts (whose IDs feed sign_up_for_volunteer_shift). To review or undo your own registrations and signups, use list_my_event_registrations / cancel_my_event_registration and list_my_volunteer_signups / cancel_my_volunteer_signup. Optionally filter by date range.",
    inputSchema: {
      type: 'object',
      properties: {
        start_date: {
          type: 'string',
          description: 'First day of the range, YYYY-MM-DD (inclusive); omit for all upcoming events',
        },
        end_date: {
          type: 'string',
          description: 'Last day of the range, YYYY-MM-DD (inclusive); omit for all upcoming events',
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        events: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description:
                  'Event ID - input to get_school_event, register_for_event, update_school_event, cancel_school_event',
              },
              name: {
                type: 'string',
                description: 'Event name',
              },
              eventDate: {
                type: 'string',
                description: 'Event date, YYYY-MM-DD',
              },
              startsAt: {
                type: ['string', 'null'],
                description: 'Start time',
              },
              endsAt: {
                type: ['string', 'null'],
                description: 'End time',
              },
              location: {
                type: ['string', 'null'],
                description: 'Event location',
              },
              isClosed: {
                type: 'boolean',
                description: 'Whether registration is closed',
              },
            },
            // listActiveEvents selects every one of these columns on both
            // the current and the legacy events schema.
            required: ['id', 'name', 'eventDate', 'startsAt', 'endsAt', 'location', 'isClosed'],
          },
          description: 'Upcoming events matching the date range',
        },
      },
      required: ['events'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List School Events',
    },
  },
  {
    name: 'get_school_event',
    title: 'Get School Event',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Returns one event's full detail for the selected school: date, times, location, capacity, ticket price, status, its volunteer shifts with remaining slots (cancelled shifts excluded), and the caller's own signups on those shifts. Get event_id from list_school_events. The shifts' id values are the shift_id input to sign_up_for_volunteer_shift; the mySignups entries' signupId feeds cancel_my_volunteer_signup.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Event ID',
        },
        schoolSlug: {
          type: 'string',
          description: 'School hosting the event',
        },
        name: {
          type: 'string',
          description: 'Event name',
        },
        description: {
          type: ['string', 'null'],
          description: 'Event description',
        },
        eventDate: {
          type: 'string',
          description: 'Event date, YYYY-MM-DD',
        },
        startsAt: {
          type: ['string', 'null'],
          description: 'Start time',
        },
        endsAt: {
          type: ['string', 'null'],
          description: 'End time',
        },
        location: {
          type: ['string', 'null'],
          description: 'Event location',
        },
        maxCapacity: {
          type: ['integer', 'null'],
          description: 'Maximum attendees/tickets; null means unlimited',
        },
        ticketPriceCents: {
          type: 'integer',
          description: 'Ticket price in cents (0 = free)',
        },
        status: {
          type: 'string',
          description: 'Event status (e.g. active, paused, cancelled)',
        },
        sold: {
          type: 'integer',
          description: 'Tickets sold',
        },
        isClosed: {
          type: 'boolean',
          description: 'Whether registration is closed',
        },
        visibility: {
          type: 'string',
          description: 'Event visibility (public or private)',
        },
        shifts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: 'Volunteer shift ID - input to sign_up_for_volunteer_shift',
              },
              title: {
                type: 'string',
                description: 'Shift title',
              },
              description: {
                type: ['string', 'null'],
                description: 'Shift description',
              },
              shiftDate: {
                type: 'string',
                description: 'Shift date, YYYY-MM-DD',
              },
              startTime: {
                type: 'string',
                description: 'Shift start time',
              },
              endTime: {
                type: 'string',
                description: 'Shift end time',
              },
              slots: {
                type: 'integer',
                description: 'Total volunteer slots',
              },
              filled: {
                type: 'integer',
                description: 'Slots already taken',
              },
              status: {
                type: 'string',
                description: 'Shift status (open, filled, closed)',
              },
            },
            required: ['id', 'title', 'description', 'shiftDate', 'startTime', 'endTime', 'slots', 'filled', 'status'],
          },
          description: 'Volunteer shifts attached to the event; cancelled shifts are excluded',
        },
        mySignups: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              shiftId: {
                type: 'string',
                description: 'Shift the signup is for',
              },
              signupId: {
                type: 'string',
                description: 'Signup ID - input to cancel_my_volunteer_signup',
              },
              status: {
                type: 'string',
                description: 'Signup status',
              },
            },
            required: ['shiftId', 'signupId', 'status'],
          },
          description: "Caller's active signups on this event's shifts; cancelled signups are excluded",
        },
      },
      // getEventDetail selects every declared key on both the current and
      // the legacy events schema — except visibility, which the legacy
      // fallback omits, so it stays optional.
      required: [
        'id',
        'schoolSlug',
        'name',
        'description',
        'eventDate',
        'startsAt',
        'endsAt',
        'location',
        'maxCapacity',
        'ticketPriceCents',
        'status',
        'sold',
        'isClosed',
        'shifts',
        'mySignups',
      ],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get School Event',
    },
  },
  {
    name: 'list_event_attendees',
    title: 'List Event Attendees (Admin)',
    description:
      'ADMIN: Read-only attendee list for one school event - the ticket ids needed by check_in_event_ticket, attendee first/last name, ticket quantity, status (paid, reserved, checked_in, cancelled) and check-in time. Contact details and payment data are intentionally not included - this is the minimum needed to run a check-in desk. Paginate with per_page and offset; hasMore says whether another page exists. Requires pac_cordinator or event_cordinator role. Get event_id from list_school_events.',
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        per_page: {
          type: 'integer',
          description: 'Page size, 1-100 (default 50)',
          minimum: 1,
          maximum: 100,
        },
        offset: { type: 'integer', description: 'Rows to skip for the next page (default 0)', minimum: 0 },
      },
      required: ['event_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        attendees: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Ticket ID - input to check_in_event_ticket' },
              eventId: { type: 'string', description: 'Event the ticket belongs to' },
              firstName: { type: ['string', 'null'], description: 'Attendee first name' },
              lastName: { type: ['string', 'null'], description: 'Attendee last name' },
              quantity: { type: 'integer', description: 'Seats covered by this ticket' },
              status: { type: 'string', description: 'Ticket status (paid, reserved, checked_in, cancelled)' },
              checkedInAt: {
                type: ['string', 'null'],
                description: 'ISO timestamp the ticket was checked in; null until then',
              },
            },
            // The attendee mapper emits every one of these keys on each row.
            required: ['id', 'eventId', 'firstName', 'lastName', 'quantity', 'status', 'checkedInAt'],
          },
          description: 'Attendee tickets for the event, newest first',
        },
        hasMore: { type: 'boolean', description: 'Whether more pages exist' },
        perPage: { type: 'integer', description: 'Page size applied' },
      },
      required: ['attendees', 'hasMore', 'perPage'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Event Attendees (Admin)',
    },
  },
  {
    name: 'create_school_event',
    title: 'Create School Event (Admin)',
    description:
      'ADMIN: Creates a school event, optionally ticketed, at the active school. To change an existing event use update_school_event; to register a parent for an event use register_for_event. Requires pac_cordinator or event_cordinator role. WRITE - only create on explicit user request.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to active school)' },
        name: { type: 'string', description: 'Event name shown to parents' },
        description: { type: 'string', description: 'Optional event description' },
        event_date: { type: 'string', description: 'Event date, YYYY-MM-DD' },
        starts_at: { type: 'string', description: 'Start time (e.g. 18:30)' },
        ends_at: { type: 'string', description: 'End time (e.g. 20:00)' },
        location: { type: 'string', description: 'Event location (e.g. Gymnasium)' },
        max_capacity: { type: 'integer', description: 'Maximum attendees/tickets; omit for unlimited' },
        ticket_price_cents: { type: 'integer', description: 'Ticket price in cents (0 = free)' },
      },
      required: ['name', 'event_date'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'IDs of the created events, one per date',
        },
        name: {
          type: 'string',
          description: 'Event name',
        },
        eventDate: {
          type: 'string',
          description: 'Event date, YYYY-MM-DD',
        },
      },
      required: ['ids', 'name', 'eventDate'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create School Event (Admin)',
    },
  },
  {
    name: 'update_school_event',
    title: 'Update School Event (Admin)',
    description:
      'ADMIN: Partially updates an existing school event - only the provided fields change; omitted fields keep their current values. Use for reschedules, capacity or price changes, and status transitions (cancelled/completed). Prefer cancel_school_event to cancel outright. Requires pac_cordinator or event_cordinator role. WRITE operation - confirm changes with the user. Get event_id from list_school_events.',
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        name: { type: 'string', description: 'New event name' },
        description: { type: 'string', description: 'New event description shown to parents' },
        event_date: { type: 'string', description: 'Event date, YYYY-MM-DD' },
        starts_at: { type: 'string', description: 'Start time (e.g. 18:30)' },
        ends_at: { type: 'string', description: 'End time (e.g. 20:00)' },
        location: { type: 'string', description: 'Event location (e.g. Gymnasium)' },
        max_capacity: { type: 'integer', description: 'Maximum number of attendees/tickets' },
        ticket_price_cents: { type: 'integer', description: 'Ticket price in cents; 0 for free events' },
        status: {
          type: 'string',
          enum: ['active', 'cancelled', 'completed'],
          description: 'Event status - cancelled stops sales, completed closes the event',
        },
      },
      required: ['event_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        updated: {
          type: 'boolean',
          description: 'Whether the event was updated',
        },
        eventId: {
          type: 'string',
          description: 'Event ID',
        },
      },
      required: ['updated', 'eventId'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Update School Event (Admin)',
    },
  },
  {
    name: 'cancel_school_event',
    title: 'Cancel School Event (Admin)',
    description:
      'ADMIN: Cancels a school event outright; cancelled events cannot be reactivated. For schedule, capacity, or price changes use update_school_event instead. Requires pac_cordinator or event_cordinator role. DESTRUCTIVE - confirm with the user. Get event_id from list_school_events.',
    inputSchema: {
      type: 'object',
      properties: {
        event_id: {
          type: 'string',
          description: 'Event ID - from list_school_events; cancelling is permanent and cannot be undone',
        },
      },
      required: ['event_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        cancelled: {
          type: 'boolean',
          description: 'Whether the event was cancelled',
        },
        eventId: {
          type: 'string',
          description: 'Event ID',
        },
      },
      required: ['cancelled', 'eventId'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Cancel School Event (Admin)',
    },
  },
  {
    name: 'check_in_event_ticket',
    title: 'Check In Event Ticket (Admin)',
    description:
      'ADMIN: Marks one attendee ticket as checked in at the door - use ticket ids from list_event_attendees. Only tickets in paid status can be checked in; a repeat call on an already-checked-in ticket is rejected by the backend, so accidental double-calls do not corrupt state. Requires pac_cordinator or event_cordinator role. WRITE - confirm the attendee before checking in.',
    inputSchema: {
      type: 'object',
      properties: {
        ticket_id: { type: 'string', description: 'Ticket ID - from list_event_attendees' },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['ticket_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Checked-in ticket ID' },
        status: { type: 'string', description: "Ticket status ('checked_in')" },
      },
      required: ['id', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Check In Event Ticket (Admin)',
    },
  },
  {
    name: 'register_for_event',
    title: 'Register for Event',
    description:
      "Registers the authenticated user for a school event and issues tickets to the caller (quantity is the number of tickets bought for the caller, 1 to 20 - there is no per-student split). For paid events quantity times the ticket price is charged to the user's wallet - the call fails on insufficient balance (the error includes the regional Paxaver top-up page for the user to add funds), when the event is sold out, or when registration is closed. To volunteer at an event rather than attend, use sign_up_for_volunteer_shift. FINANCIAL for paid events: the backend asks the user to confirm the total before the wallet is charged - a client with form elicitation gets the confirmation in chat, and any other client gets a confirmation_required result that says the action was not completed - nothing was charged or changed, and the user can do it directly in Paxaver on the website or in the app.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: {
          type: 'string',
          description: 'Event ID from list_school_events - registration must still be open (check the closed flag)',
        },
        quantity: { type: 'integer', description: 'Number of tickets', minimum: 1, maximum: 20, default: 1 },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Registration ID',
        },
        eventId: {
          type: 'string',
          description: 'Event the user registered for',
        },
        quantity: {
          type: 'integer',
          description: 'Tickets issued',
        },
        status: {
          type: 'string',
          description: 'Registration status',
        },
        totalCents: {
          type: 'integer',
          description: 'Total charged for the registration, in cents (0 for a free event)',
        },
      },
      required: ['id', 'eventId', 'quantity', 'status', 'totalCents'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Register for Event',
    },
  },
  {
    name: 'get_my_calendar',
    title: 'Get My Calendar',
    description:
      "Read-only, no side effects. Returns the authenticated user's own calendar for one month: their students, the lunch orders and event registrations dated in that month, and the school calendars for it. Pass month as YYYY-MM; omit it for the current month. Only the caller's own data is returned.",
    inputSchema: {
      type: 'object',
      properties: {
        month: {
          type: 'string',
          description: 'Calendar month to show, YYYY-MM; omit for the current month',
          pattern: '^\\d{4}-(0[1-9]|1[0-2])$',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get My Calendar',
    },
  },
  {
    name: 'list_my_event_registrations',
    title: 'List My Event Registrations',
    description:
      "Read-only, no side effects. Returns the authenticated user's own event tickets at their active school - ticket id, event name/date/location, quantity, total paid, and status (paid or checked_in). Cancelled tickets are excluded. The id values returned are required by cancel_my_event_registration. Pair with list_school_events for events the user has not registered for.",
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        tickets: {
          type: 'array',
          items: {
            type: 'object',
            // The backend SELECT always returns these columns (null when empty) and
            // the route always returns an array, so an empty list is tickets: [].
            required: [
              'id',
              'eventId',
              'quantity',
              'totalCents',
              'status',
              'createdAt',
              'eventName',
              'eventDate',
              'startsAt',
              'endsAt',
              'location',
            ],
          },
          description: "Caller's event tickets at the active school",
        },
      },
      required: ['tickets'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List My Event Registrations',
    },
  },
  {
    name: 'cancel_my_event_registration',
    title: 'Cancel My Event Registration',
    description:
      "Cancels one of the authenticated user's own event tickets (ticket_id from list_my_event_registrations). Releases the reserved seats; for paid tickets the full amount is refunded to the user's wallet at that school. Only the ticket owner or a coordinator can cancel. DESTRUCTIVE - confirm with the user before cancelling.",
    inputSchema: {
      type: 'object',
      properties: {
        ticket_id: {
          type: 'string',
          description:
            'Ticket ID from list_my_event_registrations - must belong to the caller and still be cancellable',
        },
      },
      required: ['ticket_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Cancelled ticket ID',
        },
        status: {
          type: 'string',
          description: 'Ticket status (cancelled)',
        },
      },
      required: ['id', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Cancel My Event Registration',
    },
  },
  {
    name: 'list_my_volunteer_signups',
    title: 'List My Volunteer Signups',
    description:
      "Read-only, no side effects. Returns the authenticated user's active volunteer signups at their school - signup id, shift title/date/times, and the parent event. Cancelled signups are excluded. The id values returned are required by cancel_my_volunteer_signup.",
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        signups: {
          type: 'array',
          items: {
            type: 'object',
            // The backend SELECT always returns these columns (null when empty) and
            // the route always returns an array, so an empty list is signups: [].
            required: [
              'id',
              'shiftId',
              'status',
              'notes',
              'checkedInAt',
              'createdAt',
              'shiftTitle',
              'shiftDate',
              'startTime',
              'endTime',
              'eventId',
              'eventName',
              'eventLocation',
            ],
          },
          description: "Caller's active volunteer signups",
        },
      },
      required: ['signups'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List My Volunteer Signups',
    },
  },
  {
    name: 'cancel_my_volunteer_signup',
    title: 'Cancel My Volunteer Signup',
    description:
      "Cancels one of the authenticated user's own volunteer signups (signup_id from list_my_volunteer_signups) and frees the shift slot for others. No payment is involved. Only the volunteer themselves or an admin can cancel. DESTRUCTIVE - confirm with the user before cancelling.",
    inputSchema: {
      type: 'object',
      properties: {
        signup_id: {
          type: 'string',
          description: 'Signup ID from list_my_volunteer_signups - must belong to the caller and still be active',
        },
      },
      required: ['signup_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Cancelled signup ID',
        },
        status: {
          type: 'string',
          description: 'Signup status (cancelled)',
        },
      },
      required: ['id', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Cancel My Volunteer Signup',
    },
  },
  {
    name: 'sign_up_for_volunteer_shift',
    title: 'Sign Up for Volunteer Shift',
    description:
      "Signs the authenticated user up for a specific volunteer shift - no payment involved. shift_id identifies one shift within an event, not the event itself: get it from the event's volunteer shifts in get_school_event. The call fails when the shift is full or cancelled. To attend an event as a guest instead, use register_for_event. WRITE - confirm with the user before signing up.",
    inputSchema: {
      type: 'object',
      properties: {
        shift_id: {
          type: 'string',
          description: "Volunteer shift ID - from the event's shifts in get_school_event",
        },
      },
      required: ['shift_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Signup ID',
        },
        shiftId: {
          type: 'string',
          description: 'Volunteer shift signed up for',
        },
        status: {
          type: 'string',
          description: 'Signup status',
        },
      },
      required: ['id', 'shiftId', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Sign Up for Volunteer Shift',
    },
  },
  {
    name: 'create_volunteer_shift',
    title: 'Create Volunteer Shift (Admin)',
    description:
      "ADMIN: Creates a volunteer shift at the active school, optionally attached to an event (event_id must reference an event of the same school). Parents discover the new shift via the event's shifts in get_school_event or the volunteer views in the Paxaver panel, and sign up through sign_up_for_volunteer_shift. Requires pac_cordinator or pac_member role. WRITE - confirm title, date and times with the user before calling.",
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        event_id: {
          type: 'string',
          description: 'Event the shift belongs to (from list_school_events); omit for a standalone school shift',
        },
        title: { type: 'string', description: 'Shift title shown to parents (e.g. Setup crew)' },
        description: { type: 'string', description: 'Optional description of the work involved' },
        shift_date: { type: 'string', description: 'Shift date, YYYY-MM-DD' },
        start_time: { type: 'string', description: 'Shift start time, HH:MM' },
        end_time: { type: 'string', description: 'Shift end time, HH:MM' },
        slots: { type: 'integer', description: 'Number of volunteer slots (default 1)', minimum: 1 },
      },
      required: ['title', 'shift_date', 'start_time', 'end_time'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Volunteer shift ID' },
        schoolSlug: { type: 'string', description: 'School the shift belongs to' },
        title: { type: 'string', description: 'Shift title' },
        shiftDate: { type: 'string', description: 'Shift date, YYYY-MM-DD' },
        startTime: { type: 'string', description: 'Shift start time, HH:MM' },
        endTime: { type: 'string', description: 'Shift end time, HH:MM' },
        slots: { type: 'integer', description: 'Number of volunteer slots' },
        status: { type: 'string', description: "Shift status ('open')" },
      },
      required: ['id', 'schoolSlug', 'title', 'shiftDate', 'startTime', 'endTime', 'slots', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create Volunteer Shift (Admin)',
    },
  },
  {
    name: 'list_shift_signups',
    title: 'List Shift Signups (Admin)',
    description:
      'ADMIN: Read-only signup roster for one school - every volunteer signup with the shift title, date and times, the volunteer name, status and check-in time. The signup id feeds check_in_volunteer. Contact details, internal user ids and signup notes are intentionally not included - this is the minimum a coordinator needs to staff a shift. Paginate with per_page and offset; hasMore says whether another page exists. Requires pac_cordinator role. Get shift context from get_school_event or list_school_events.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        per_page: {
          type: 'integer',
          description: 'Page size, 1-100 (default 50)',
          minimum: 1,
          maximum: 100,
        },
        offset: { type: 'integer', description: 'Rows to skip for the next page (default 0)', minimum: 0 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        signups: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Signup ID - input to check_in_volunteer' },
              shiftId: { type: 'string', description: 'Volunteer shift the signup is for' },
              shiftTitle: { type: ['string', 'null'], description: 'Volunteer shift title' },
              shiftDate: { type: ['string', 'null'], description: 'Shift date, YYYY-MM-DD' },
              startTime: { type: ['string', 'null'], description: 'Shift start time, HH:MM' },
              endTime: { type: ['string', 'null'], description: 'Shift end time, HH:MM' },
              volunteerName: { type: ['string', 'null'], description: 'Volunteer display name' },
              status: { type: 'string', description: 'Signup status (signed_up, checked_in, cancelled)' },
              checkedInAt: {
                type: ['string', 'null'],
                description: 'ISO timestamp the volunteer was checked in; null until then',
              },
            },
          },
          description: 'Volunteer signups at the school, ordered by shift date and time',
        },
        hasMore: { type: 'boolean', description: 'Whether more pages exist' },
        perPage: { type: 'integer', description: 'Page size applied' },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Shift Signups (Admin)',
    },
  },
  {
    name: 'check_in_volunteer',
    title: 'Check In Volunteer (Admin)',
    description:
      'ADMIN: Marks one volunteer signup as checked in - use signup ids from list_shift_signups. Only signups in signed_up status can be checked in; a repeat call on an already-checked-in signup is rejected by the backend, so accidental double-calls do not corrupt state. Requires pac_cordinator role. WRITE - confirm the volunteer before checking in.',
    inputSchema: {
      type: 'object',
      properties: {
        signup_id: { type: 'string', description: 'Signup ID - from list_shift_signups' },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['signup_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Checked-in signup ID' },
        status: { type: 'string', description: "Signup status ('checked_in')" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Check In Volunteer (Admin)',
    },
  },
  {
    name: 'list_volunteer_requests',
    title: 'List Volunteer Requests (Admin)',
    description:
      'ADMIN: Read-only list of volunteer requests for one school - who asked to volunteer, the event they asked about, the request status (pending, approved, rejected) and when it was made. Pending requests sort first. The request id feeds decide_volunteer_request. Contact details and internal user ids are intentionally not included. Paginate with per_page and offset; hasMore says whether another page exists. Requires pac_cordinator role.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        per_page: {
          type: 'integer',
          description: 'Page size, 1-100 (default 50)',
          minimum: 1,
          maximum: 100,
        },
        offset: { type: 'integer', description: 'Rows to skip for the next page (default 0)', minimum: 0 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        requests: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Request ID - input to decide_volunteer_request' },
              eventId: { type: ['string', 'null'], description: 'Event the request is for' },
              eventName: { type: ['string', 'null'], description: 'Event name' },
              status: { type: 'string', description: 'Request status (pending, approved, rejected)' },
              createdAt: { type: ['string', 'null'], description: 'ISO timestamp the request was made' },
              volunteerName: { type: ['string', 'null'], description: 'Volunteer display name' },
            },
          },
          description: 'Volunteer requests at the school, pending first',
        },
        hasMore: { type: 'boolean', description: 'Whether more pages exist' },
        perPage: { type: 'integer', description: 'Page size applied' },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Volunteer Requests (Admin)',
    },
  },
  {
    name: 'decide_volunteer_request',
    title: 'Decide Volunteer Request (Admin)',
    description:
      'ADMIN: Approves or rejects one pending volunteer request - use request ids from list_volunteer_requests. A request that is no longer pending is rejected by the backend, so accidental double-calls do not corrupt state; the decision is recorded in the school audit log. Requires pac_cordinator role. WRITE - confirm the volunteer and the decision with the user before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        volunteer_request_id: { type: 'string', description: 'Request ID - from list_volunteer_requests' },
        status: {
          type: 'string',
          enum: ['approved', 'rejected'],
          description: 'Decision: approve or reject the pending request',
        },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['volunteer_request_id', 'status'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Decided request ID' },
        status: { type: 'string', description: "Request status after the decision ('approved' or 'rejected')" },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Decide Volunteer Request (Admin)',
    },
  },

  // --- Event contributions ---
  {
    name: 'list_event_contributions',
    title: 'List Event Contributions',
    description:
      "Read-only, no side effects. Returns one event's contribution sign-ups in the parent view: booths, items with needed/pledged counts and status (open, filled, closed), and the caller's own pledges (myPledges - each pledge id feeds cancel_my_contribution). Parents see item names and counts only; who pledged what is staff-only via list_event_contribution_roster. Get event_id from list_school_events; an item id feeds pledge_event_contribution.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        booths: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Booth ID' },
              name: { type: 'string', description: 'Booth name' },
              sortOrder: { type: 'integer', description: 'Display order' },
              status: { type: 'string', description: 'Booth status (active, closed)' },
            },
            // listContributionBooths selects these columns on every row.
            required: ['id', 'name', 'sortOrder', 'status'],
          },
          description: 'Contribution booths on the event',
        },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Item ID - input to pledge_event_contribution' },
              boothId: {
                type: ['string', 'null'],
                description: 'Booth the item is grouped under; null when ungrouped',
              },
              name: { type: 'string', description: 'Item name shown to parents' },
              description: { type: ['string', 'null'], description: 'Item description' },
              unit: { type: 'string', description: 'Unit label (e.g. item, tray, dozen)' },
              quantityNeeded: {
                type: ['integer', 'null'],
                description: 'Total quantity needed across all families; null means open-ended',
              },
              pledgedQty: { type: 'integer', description: 'Quantity already pledged' },
              sortOrder: { type: 'integer', description: 'Display order' },
              status: { type: 'string', description: 'Item status (open, filled, closed)' },
            },
            // listContributionItems selects these columns on every row.
            required: [
              'id',
              'boothId',
              'name',
              'description',
              'unit',
              'quantityNeeded',
              'pledgedQty',
              'sortOrder',
              'status',
            ],
          },
          description: 'Contribution items on the event, in display order',
        },
        myPledges: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Pledge ID - input to cancel_my_contribution' },
              itemId: { type: 'string', description: 'Item the pledge is for' },
              quantity: { type: 'integer', description: 'Quantity pledged' },
              note: { type: ['string', 'null'], description: 'Note to staff' },
              status: { type: 'string', description: 'Pledge status (pledged)' },
              createdAt: { type: 'string', description: 'When the pledge was made' },
              updatedAt: { type: 'string', description: 'When the pledge was last changed' },
            },
            // listUserContributionPledges selects these columns on every row.
            required: ['id', 'itemId', 'quantity', 'note', 'status', 'createdAt', 'updatedAt'],
          },
          description: "Caller's own active pledges on this event",
        },
      },
      // The route always returns all three keys (results || [] on empty).
      required: ['booths', 'items', 'myPledges'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Event Contributions',
    },
  },
  {
    name: 'list_event_contribution_roster',
    title: 'List Event Contribution Roster (Admin)',
    description:
      "ADMIN: Read-only staff roster for one event's contribution sign-ups - booths, every item including cancelled ones with its pledged count, and every active pledge with the pledger's name, quantity, note and timestamps. Requires pac_cordinator, pac_member or event_cordinator role. Get event_id from list_school_events; pledge ids feed cancel_my_contribution, which a coordinator can use on any pledge at their school.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        booths: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Booth ID - input to update_event_contribution_booth' },
              name: { type: 'string', description: 'Booth name' },
              sortOrder: { type: 'integer', description: 'Display order' },
              status: { type: 'string', description: 'Booth status (active, closed, cancelled)' },
            },
            // listContributionBooths selects these columns on every row.
            required: ['id', 'name', 'sortOrder', 'status'],
          },
          description: 'Contribution booths on the event, including cancelled ones',
        },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Item ID - input to update_event_contribution_item' },
              boothId: {
                type: ['string', 'null'],
                description: 'Booth the item is grouped under; null when ungrouped',
              },
              name: { type: 'string', description: 'Item name shown to parents' },
              description: { type: ['string', 'null'], description: 'Item description' },
              unit: { type: 'string', description: 'Unit label (e.g. item, tray, dozen)' },
              quantityNeeded: {
                type: ['integer', 'null'],
                description: 'Total quantity needed across all families; null means open-ended',
              },
              pledgedQty: { type: 'integer', description: 'Quantity already pledged' },
              sortOrder: { type: 'integer', description: 'Display order' },
              status: { type: 'string', description: 'Item status (open, filled, closed, cancelled)' },
              pledges: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', description: 'Pledge ID - input to cancel_my_contribution' },
                    itemId: { type: 'string', description: 'Item the pledge is for' },
                    quantity: { type: 'integer', description: 'Quantity pledged' },
                    note: { type: ['string', 'null'], description: 'Note to staff' },
                    status: { type: 'string', description: 'Pledge status (pledged)' },
                    pledgerName: { type: 'string', description: "Pledger's name" },
                    createdAt: { type: 'string', description: 'When the pledge was made' },
                    updatedAt: { type: 'string', description: 'When the pledge was last changed' },
                  },
                  // The route attaches a pledges array to every item and the
                  // MCP mapper writes all eight keys on each pledge.
                  required: ['id', 'itemId', 'quantity', 'note', 'status', 'pledgerName', 'createdAt', 'updatedAt'],
                },
                description: 'Active pledges on this item',
              },
            },
            // listContributionItems selects these columns on every row, and
            // the route attaches pledges to every item.
            required: [
              'id',
              'boothId',
              'name',
              'description',
              'unit',
              'quantityNeeded',
              'pledgedQty',
              'sortOrder',
              'status',
              'pledges',
            ],
          },
          description: 'Contribution items on the event, including cancelled ones',
        },
      },
      // The route always returns both keys (results || [] on empty).
      required: ['booths', 'items'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Event Contribution Roster (Admin)',
    },
  },
  {
    name: 'pledge_event_contribution',
    title: 'Pledge Event Contribution',
    description:
      "Pledges a quantity of an event contribution item for the caller's family - for example 2 trays of pasta for the school fun fair. No payment is involved. item_id comes from list_event_contributions; the call fails when the item is full, not open, or the event is cancelled, and a family can hold only one pledge per item (a pledge made after a cancel revives it). quantity is 1-99; note is an optional message to staff. WRITE - confirm the item, quantity and note with the user before calling.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        item_id: { type: 'string', description: 'Contribution item ID - from list_event_contributions' },
        quantity: {
          type: 'integer',
          description: 'How many units the family pledges (1-99)',
          minimum: 1,
          maximum: 99,
        },
        note: { type: 'string', description: 'Optional note to staff (max 500 characters)' },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id', 'item_id', 'quantity'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Pledge ID - input to cancel_my_contribution' },
        itemId: { type: 'string', description: 'Item pledged' },
        eventId: { type: 'string', description: 'Event the pledge is for' },
        quantity: { type: 'integer', description: 'Quantity pledged' },
        status: { type: 'string', description: 'Pledge status (pledged)' },
      },
      // The route returns these keys literally (userId stays undeclared).
      required: ['id', 'itemId', 'eventId', 'quantity', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Pledge Event Contribution',
    },
  },
  {
    name: 'cancel_my_contribution',
    title: 'Cancel My Contribution Pledge',
    description:
      "Cancels one event contribution pledge (event_id plus pledge_id - the pledge id comes from myPledges in list_event_contributions, or from the roster for staff). The pledged quantity goes back to the item so others can claim it; an item that was full reopens. No payment is involved - pledges are free. Only the pledge owner or a coordinator (pac_cordinator, pac_member, event_cordinator) at the pledge's school can cancel. DESTRUCTIVE - confirm with the user before cancelling.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        pledge_id: {
          type: 'string',
          description: 'Pledge ID - from myPledges in list_event_contributions or the staff roster',
        },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id', 'pledge_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Cancelled pledge ID' },
        status: { type: 'string', description: 'Pledge status (cancelled)' },
      },
      // The route returns { id, status: 'cancelled' } literally.
      required: ['id', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Cancel My Contribution Pledge',
    },
  },
  {
    name: 'create_event_contribution_item',
    title: 'Create Event Contribution Item (Admin)',
    description:
      "ADMIN: Creates a contribution item on an event - something families can pledge to bring, like 'Pasta trays' or 'Chairs'. booth_id optionally groups it under a booth (booth ids come from list_event_contribution_roster); omit it for an ungrouped item. Leave quantity_needed unset for an open-ended 'bring what you can' item; unit defaults to 'item' (e.g. 'tray', 'dozen'). Requires pac_cordinator, pac_member or event_cordinator role. WRITE - confirm the name, booth and quantity with the user before calling.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        name: { type: 'string', description: "Item name shown to parents (e.g. 'Pasta trays')" },
        booth_id: {
          type: 'string',
          description: 'Booth ID to group the item under - from list_event_contribution_roster; omit when ungrouped',
        },
        description: { type: 'string', description: 'Optional description shown to parents' },
        unit: { type: 'string', description: "Unit label (e.g. 'tray', 'dozen'); defaults to 'item'" },
        quantity_needed: {
          type: 'integer',
          description: 'Total quantity needed across all families; omit for an open-ended item',
          minimum: 1,
        },
        sort_order: { type: 'integer', description: 'Display order (default 0)', minimum: 0 },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id', 'name'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Item ID - input to pledge_event_contribution and update_event_contribution_item',
        },
        eventId: { type: 'string', description: 'Event the item belongs to' },
        boothId: { type: ['string', 'null'], description: 'Booth the item is grouped under; null when ungrouped' },
        name: { type: 'string', description: 'Item name' },
        description: { type: ['string', 'null'], description: 'Item description' },
        unit: { type: 'string', description: 'Unit label' },
        quantityNeeded: { type: ['integer', 'null'], description: 'Total quantity needed; null means open-ended' },
        pledgedQty: { type: 'integer', description: 'Quantity already pledged (0 on create)' },
        sortOrder: { type: 'integer', description: 'Display order' },
        status: { type: 'string', description: "Item status ('open')" },
      },
      // The route returns all ten keys literally.
      required: [
        'id',
        'eventId',
        'boothId',
        'name',
        'description',
        'unit',
        'quantityNeeded',
        'pledgedQty',
        'sortOrder',
        'status',
      ],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create Event Contribution Item (Admin)',
    },
  },
  {
    name: 'update_event_contribution_item',
    title: 'Update Event Contribution Item (Admin)',
    description:
      "ADMIN: Updates a contribution item - name, description, unit, booth assignment, quantity cap, sort order, or status (open, filled, closed, cancelled). Pass only the fields to change; quantity_needed null makes the item open-ended, booth_id null ungroups it, and status 'cancelled' retires it (existing pledges stay but are hidden from parents). Requires pac_cordinator, pac_member or event_cordinator role. WRITE - confirm the changes with the user before calling.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        item_id: { type: 'string', description: 'Item ID - from list_event_contribution_roster' },
        name: { type: 'string', description: 'Item name shown to parents' },
        booth_id: {
          type: ['string', 'null'],
          description: 'Booth ID to group the item under; null ungroups it',
        },
        description: { type: ['string', 'null'], description: 'Item description; null clears it' },
        unit: { type: 'string', description: "Unit label (e.g. 'tray', 'dozen')" },
        quantity_needed: {
          type: ['integer', 'null'],
          description: 'Total quantity needed across all families; null makes the item open-ended',
          minimum: 1,
        },
        sort_order: { type: 'integer', description: 'Display order', minimum: 0 },
        status: {
          type: 'string',
          enum: ['open', 'filled', 'closed', 'cancelled'],
          description: 'Item status; open/filled are recomputed against the cap when quantity_needed or status changes',
        },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id', 'item_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        updated: { type: 'boolean', description: 'Whether any field was changed' },
        itemId: { type: 'string', description: 'Updated item ID' },
      },
      // The route returns { updated, itemId } literally.
      required: ['updated', 'itemId'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Update Event Contribution Item (Admin)',
    },
  },
  {
    name: 'create_event_contribution_booth',
    title: 'Create Event Contribution Booth (Admin)',
    description:
      "ADMIN: Creates a booth on an event - a named table or stand that contribution items can be grouped under (for example 'Main hall' or 'Kids' corner'). Items point at the booth id this returns via booth_id on create_event_contribution_item. Requires pac_cordinator, pac_member or event_cordinator role. WRITE - confirm the name with the user before calling.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        name: { type: 'string', description: "Booth name shown to parents (e.g. 'Main hall')" },
        sort_order: { type: 'integer', description: 'Display order (default 0)', minimum: 0 },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id', 'name'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Booth ID - input to update_event_contribution_booth and booth_id on items',
        },
        eventId: { type: 'string', description: 'Event the booth belongs to' },
        name: { type: 'string', description: 'Booth name' },
        sortOrder: { type: 'integer', description: 'Display order' },
        status: { type: 'string', description: "Booth status ('active')" },
      },
      // The route returns all five keys literally.
      required: ['id', 'eventId', 'name', 'sortOrder', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create Event Contribution Booth (Admin)',
    },
  },
  {
    name: 'update_event_contribution_booth',
    title: 'Update Event Contribution Booth (Admin)',
    description:
      "ADMIN: Updates a contribution booth - rename it, change its sort order, or set status to 'closed' or 'cancelled' to retire it. Pass only the fields to change. Requires pac_cordinator, pac_member or event_cordinator role. WRITE - confirm the changes with the user before calling.",
    inputSchema: {
      type: 'object',
      properties: {
        event_id: { type: 'string', description: 'Event ID - from list_school_events' },
        booth_id: { type: 'string', description: 'Booth ID - from list_event_contribution_roster' },
        name: { type: 'string', description: 'Booth name shown to parents' },
        sort_order: { type: 'integer', description: 'Display order', minimum: 0 },
        status: {
          type: 'string',
          enum: ['active', 'closed', 'cancelled'],
          description: 'Booth status; cancelled booths are hidden from parents',
        },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['event_id', 'booth_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        updated: { type: 'boolean', description: 'Whether any field was changed' },
        boothId: { type: 'string', description: 'Updated booth ID' },
      },
      // The route returns { updated, boothId } literally.
      required: ['updated', 'boothId'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Update Event Contribution Booth (Admin)',
    },
  },

  // --- Sports days ---
  {
    name: 'list_sports_meets',
    title: 'List Sports Meets',
    description:
      'Returns the sports-day meets (intramural sports days) for a school: name, status (draft, open or closed), publish date, the linked school event, and counts of teams, participants and activities. Staff (pac_cordinator or event_cordinator) see draft meets too; other members and guardians see published meets only. The meet id feeds get_sports_results. Read-only - safe to call repeatedly.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        meets: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: 'Meet ID - input to get_sports_results',
              },
              name: {
                type: 'string',
                description: 'Meet name',
              },
              status: {
                type: 'string',
                description: 'Meet status (draft, open, closed)',
              },
              eventId: {
                type: ['string', 'null'],
                description: 'Linked school event ID; null when the meet has no event',
              },
              publishedAt: {
                type: ['string', 'null'],
                description: 'ISO timestamp the meet opened; null while draft',
              },
              createdAt: {
                type: 'string',
                description: 'ISO creation timestamp',
              },
              teamCount: {
                type: 'integer',
                description: 'Teams in the meet',
              },
              participantCount: {
                type: 'integer',
                description: 'Participants in the meet',
              },
              activityCount: {
                type: 'integer',
                description: 'Activities in the meet',
              },
            },
            // Every key is a column of the backend list SELECT, so it is always present.
            required: [
              'id',
              'name',
              'status',
              'eventId',
              'publishedAt',
              'createdAt',
              'teamCount',
              'participantCount',
              'activityCount',
            ],
          },
          description: 'Sports meets for the school, newest first',
        },
      },
      required: ['meets'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Sports Meets',
    },
  },
  {
    name: 'get_sports_results',
    title: 'Get Sports Results',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Returns the results board for one sports-day meet: the meet, its teams with total points, and each activity's results (place, score, points) per entrant or team. Student names follow the caller's access: staff see every name, members see a name only when the student consents to public results or the student is the caller's own child (otherwise displayName is null), and guardians see only their own children's results plus team aggregates. Get meet_id from list_sports_meets.",
    inputSchema: {
      type: 'object',
      properties: {
        meet_id: { type: 'string', description: 'Meet ID - from list_sports_meets' },
        school_slug: { type: 'string', description: 'School slug the meet belongs to (defaults to the active school)' },
      },
      required: ['meet_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        meet: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Meet ID' },
            name: { type: 'string', description: 'Meet name' },
            status: { type: 'string', description: 'Meet status (draft, open, closed)' },
            eventId: { type: ['string', 'null'], description: 'Linked school event ID' },
          },
          required: ['id', 'name', 'status', 'eventId'],
          description: 'The sports meet',
        },
        teams: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Team ID' },
              name: { type: 'string', description: 'Team name' },
              kind: { type: 'string', description: 'Team kind (class, house, custom)' },
              pointsTotal: { type: 'integer', description: 'Total points across all activities' },
            },
            required: ['id', 'name', 'kind', 'pointsTotal'],
          },
          description: 'Teams in the meet with their points totals',
        },
        activities: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Activity ID' },
              name: { type: 'string', description: 'Activity name' },
              type: { type: 'string', description: 'Activity type (race, field, team, novelty)' },
              scoring: { type: 'string', description: 'Scoring mode (placing or points)' },
              startsAt: { type: ['string', 'null'], description: 'Scheduled start time' },
              venue: { type: ['string', 'null'], description: 'Activity venue' },
              results: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', description: 'Result ID' },
                    place: { type: ['integer', 'null'], description: 'Placing (1 = first)' },
                    scoreValue: {
                      type: ['string', 'number', 'null'],
                      description: 'Recorded score value',
                    },
                    points: { type: ['integer', 'null'], description: 'Points awarded' },
                    participant: {
                      type: ['object', 'null'],
                      properties: {
                        id: { type: 'string', description: 'Participant ID' },
                        studentId: {
                          type: ['string', 'null'],
                          description: 'Student ID - null unless the caller may see it',
                        },
                        teamId: { type: ['string', 'null'], description: 'Team the entrant plays for' },
                        bibNumber: { type: ['string', 'null'], description: 'Bib number' },
                        isGuest: {
                          type: 'boolean',
                          description: 'True for a guest athlete with no Paxaver student',
                        },
                        displayName: {
                          type: ['string', 'null'],
                          description: "Entrant name per the caller's access - null when masked",
                        },
                      },
                      required: ['id', 'studentId', 'teamId', 'bibNumber', 'isGuest', 'displayName'],
                      description: 'The entrant; null for team-level results',
                    },
                    team: {
                      type: ['object', 'null'],
                      properties: {
                        id: { type: 'string', description: 'Team ID' },
                        name: { type: 'string', description: 'Team name' },
                      },
                      description: 'Team the result belongs to; null for participant-only results',
                    },
                  },
                  // The board builds every key on each result (null when unset).
                  required: ['id', 'place', 'scoreValue', 'points', 'participant', 'team'],
                },
                description: 'Results recorded for this activity',
              },
            },
            required: ['id', 'name', 'type', 'scoring', 'startsAt', 'venue', 'results'],
          },
          description: 'Activities in the meet, each with its recorded results',
        },
      },
      required: ['meet', 'teams', 'activities'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Sports Results',
    },
  },

  // --- Programs ---
  {
    name: 'list_school_programs',
    title: 'List School Programs',
    description:
      "Returns the active before/after-school, enrichment, and camp programs for the user's active school: name, description, type, dates, price, capacity, and how many seats are already enrolled. The program ids returned feed register_for_program and the program administration tools. Optionally filter by program_type.",
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        program_type: {
          type: 'string',
          enum: ['before_school', 'after_school', 'enrichment', 'camp'],
          description: 'Filter to one program type',
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        programs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Program ID - input to register_for_program' },
              schoolSlug: { type: 'string', description: 'School running the program' },
              name: { type: 'string', description: 'Program name' },
              description: { type: ['string', 'null'], description: 'Program description' },
              programType: {
                type: 'string',
                description: 'Program type (before_school, after_school, enrichment, camp)',
              },
              startDate: { type: ['string', 'null'], description: 'Program start date' },
              endDate: { type: ['string', 'null'], description: 'Program end date' },
              priceCents: { type: 'integer', description: 'Program fee in cents (0 = free)' },
              capacity: { type: ['integer', 'null'], description: 'Maximum registrations; null means unlimited' },
              enrolled: { type: 'integer', description: 'Registrations already counted against capacity' },
            },
            // The backend SELECT always returns these columns (null when unset).
            required: [
              'id',
              'schoolSlug',
              'name',
              'description',
              'programType',
              'startDate',
              'endDate',
              'priceCents',
              'capacity',
              'enrolled',
            ],
          },
          description: 'Active programs at the school',
        },
      },
      required: ['programs'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List School Programs',
    },
  },
  {
    name: 'register_for_program',
    title: 'Register for Program',
    description:
      "Registers one of the caller's own students for a school program (before/after-school care, enrichment, camp). Returns status 'registered' when a seat is available or 'waitlist' when the program is at capacity - the backend enforces the capacity check atomically. Priced programs charge at enrolment: payment_method 'wallet' (the default) debits the caller's Paxaver wallet and fails on insufficient balance; 'card' returns a paymentUrl Stripe Checkout link to share with the user - paymentStatus stays 'pending' until the payment settles. Free programs return paymentStatus 'not_required'. program_id comes from list_school_programs (which also reports priceCents), student_id from get_my_context. FINANCIAL for priced programs: a wallet charge is confirmed by the backend - a client with form elicitation gets the confirmation in chat, and any other client gets a confirmation_required result that says the action was not completed - nothing was charged or changed, and the user can do it directly in Paxaver on the website or in the app; the wallet is debited only after the user confirms. 'card' opens the checkout link without a wallet charge.",
    inputSchema: {
      type: 'object',
      properties: {
        program_id: { type: 'string', description: 'Program ID - from list_school_programs' },
        student_id: {
          type: 'string',
          description: 'Student to register (must be your own student, from get_my_context)',
        },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        notes: { type: 'string', description: 'Optional note to staff attached to the registration' },
        payment_method: {
          type: 'string',
          enum: ['wallet', 'card'],
          description:
            "Payment for a priced program: 'wallet' debits the caller's Paxaver wallet (default), 'card' returns a paymentUrl checkout link. Ignored for free programs.",
        },
      },
      required: ['program_id', 'student_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Registration ID - input to cancel_program_registration',
        },
        programId: { type: 'string', description: 'Program registered for' },
        status: { type: 'string', description: "Registration status ('registered' or 'waitlist')" },
        amountCents: { type: 'integer', description: 'Program fee recorded on the registration, in cents' },
        paymentStatus: {
          type: 'string',
          description:
            "Payment status: 'paid' (wallet debit settled), 'pending' (card checkout open - share paymentUrl), 'not_required' (free program)",
        },
        paymentMethod: {
          type: ['string', 'null'],
          description: "Payment method charged ('wallet' or 'card'); null for a free program",
        },
        paymentUrl: {
          type: ['string', 'null'],
          description:
            'Stripe Checkout URL for a card payment - present it to the user to complete payment; absent for wallet and free registrations',
        },
      },
      // The backend always sends these; paymentMethod is 'wallet' unless the
      // caller chose 'card', and null for a free program.
      required: ['id', 'programId', 'status', 'amountCents', 'paymentStatus', 'paymentMethod'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Register for Program',
    },
  },
  {
    name: 'list_program_registrations',
    title: 'List Program Registrations (Admin)',
    description:
      'ADMIN: Lists program registrations for the active school - including waitlisted ones - with program name, student name, status, fee, payment status and notes. Use it to find the registration id for admit_program_registration or to review enrollment and payments. Optionally filter to one program with program_id (from list_school_programs). Requires pac_cordinator role.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        program_id: { type: 'string', description: 'Filter to one program - from list_school_programs' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        registrations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Registration ID - input to admit_program_registration' },
              programId: { type: 'string', description: 'Program the registration belongs to' },
              programName: { type: 'string', description: 'Program name' },
              studentId: { type: ['string', 'null'], description: 'Registered student; null if none is recorded' },
              studentName: { type: ['string', 'null'], description: 'Student display name; null if none is recorded' },
              status: { type: 'string', description: 'registered, waitlist, or cancelled' },
              amountCents: { type: 'integer', description: 'Program fee recorded on the registration, in cents' },
              paymentStatus: {
                type: ['string', 'null'],
                description:
                  "Payment status: 'paid', 'pending', 'not_required', 'refunded' or 'failed'; null on registrations from before program payments",
              },
              paymentMethod: {
                type: ['string', 'null'],
                description: "Payment method ('wallet' or 'card'); null when no payment applied",
              },
              paidAt: {
                type: ['string', 'null'],
                description: 'ISO timestamp the payment settled; null until paid',
              },
              notes: { type: ['string', 'null'], description: 'Note attached by the parent' },
              createdAt: { type: 'string', description: 'ISO timestamp the registration was created' },
            },
            // The backend SELECT always returns these columns (null when unset).
            required: [
              'id',
              'programId',
              'programName',
              'studentId',
              'studentName',
              'status',
              'amountCents',
              'paymentStatus',
              'paymentMethod',
              'paidAt',
              'notes',
              'createdAt',
            ],
          },
          description: 'Registrations at the school, newest first',
        },
      },
      required: ['registrations'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Program Registrations (Admin)',
    },
  },
  {
    name: 'cancel_program_registration',
    title: 'Cancel Program Registration',
    description:
      "Cancels one of the caller's own students' program registrations (registration_id from register_for_program). When the program has a waitlist, the backend automatically promotes the next waitlisted registration. Coordinators manage cancellations through the Paxaver panel. DESTRUCTIVE - confirm with the user before cancelling.",
    inputSchema: {
      type: 'object',
      properties: {
        registration_id: {
          type: 'string',
          description: "Registration ID - from register_for_program; must belong to one of the caller's students",
        },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['registration_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Cancelled registration ID' },
        status: { type: 'string', description: "Registration status ('cancelled')" },
        promoted: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Waitlisted registration promoted to a seat' },
            status: { type: 'string', description: 'New status of the promoted registration' },
          },
          description: 'Waitlisted registration automatically promoted to the freed seat, if any',
        },
      },
      required: ['id', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Cancel Program Registration',
    },
  },
  {
    name: 'admit_program_registration',
    title: 'Admit Program Registration (Admin)',
    description:
      'ADMIN: Manually promotes a waitlisted program registration to a seat, regardless of the current capacity count - the backend rejects registrations that are not in waitlist status. Find the waitlisted registration id with list_program_registrations. Requires pac_cordinator role. WRITE - confirm with the user before admitting.',
    inputSchema: {
      type: 'object',
      properties: {
        registration_id: {
          type: 'string',
          description: 'Waitlisted registration ID - from list_program_registrations',
        },
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      required: ['registration_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Admitted registration ID' },
        status: { type: 'string', description: "Registration status ('registered')" },
      },
      required: ['id', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Admit Program Registration (Admin)',
    },
  },

  // --- Fundraising ---
  {
    name: 'list_fundraising_campaigns',
    title: 'List Fundraising Campaigns',
    description:
      "Returns the active fundraising campaigns for the user's active school: name, description, goal, amount raised so far, percent of goal, and start/end dates. Only campaigns that are still running are listed - a campaign past its end date or switched off does not appear. percent is null when the campaign has no goal and can pass 100 when donations exceed the goal; raised counts tagged wallet donations only. To give to a campaign use donate_to_campaign with the campaign id. Optionally scope to another of the user's schools with school_slug.",
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        campaigns: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Campaign ID' },
              name: { type: 'string', description: 'Campaign name' },
              description: { type: ['string', 'null'], description: 'Campaign description' },
              goalCents: {
                type: ['integer', 'null'],
                description: 'Fundraising goal in cents; null when the campaign has no goal',
              },
              raisedCents: { type: 'integer', description: 'Tagged wallet donations received, in cents' },
              percent: {
                type: ['integer', 'null'],
                description:
                  'Percent of goal raised - null when the campaign has no goal, can exceed 100 when donations pass the goal',
              },
              startDate: { type: ['string', 'null'], description: 'Campaign start date, YYYY-MM-DD' },
              endDate: { type: ['string', 'null'], description: 'Campaign end date, YYYY-MM-DD' },
            },
            // The mapper sets every key; raisedCents defaults to 0 and the nullable ones to null.
            required: ['id', 'name', 'description', 'goalCents', 'raisedCents', 'percent', 'startDate', 'endDate'],
          },
          description: 'Active fundraising campaigns at the school, newest first',
        },
      },
      required: ['campaigns'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Fundraising Campaigns',
    },
  },
  {
    name: 'donate_to_campaign',
    title: 'Donate to Campaign',
    description:
      "Donates to a school fundraising campaign from the user's Paxaver wallet at their active school - the amount debits the wallet once and counts toward the campaign's raised total (the progress figure can lag briefly while the donation is applied). campaign_id comes from list_fundraising_campaigns; amount_cents is a whole number of cents, minimum 100. Wallet-only: there is no card option, and an insufficient balance fails with an error directing the user to top up at the regional Paxaver top-up page, then retry. FINANCIAL: the backend asks the user to confirm the amount before the wallet is debited - a client with form elicitation gets the confirmation in chat, and any other client gets a confirmation_required result that says the action was not completed - nothing was charged or changed, and the user can do it directly in Paxaver on the website or in the app.",
    inputSchema: {
      type: 'object',
      properties: {
        campaign_id: {
          type: 'string',
          description: 'Campaign ID - from list_fundraising_campaigns',
        },
        amount_cents: {
          type: 'integer',
          description: 'Donation amount in cents (whole units, minimum 100)',
          minimum: 100,
        },
      },
      required: ['campaign_id', 'amount_cents'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        donationId: {
          type: 'string',
          description: 'Donation ID recorded by the backend',
        },
        amountCents: {
          type: 'integer',
          description: 'Amount debited from the wallet, in cents',
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Donate to Campaign',
    },
  },

  {
    name: 'create_campaign',
    title: 'Create Fundraising Campaign (Admin)',
    description:
      "ADMIN: Creates a fundraising campaign at the user's active school that parents can donate to with donate_to_campaign. Campaigns carry no markup. Requires pac_cordinator or pac_member role. WRITE - only create on explicit user request. Optionally name another of the user's schools with school_slug.",
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        name: { type: 'string', minLength: 1, maxLength: 200, description: 'Campaign name shown to parents' },
        description: { type: 'string', maxLength: 1000, description: 'Optional campaign description' },
        goal_cents: {
          type: 'integer',
          minimum: 0,
          description: 'Fundraising goal in cents; omit for a campaign with no goal',
        },
        start_date: { type: 'string', description: 'Start date, YYYY-MM-DD' },
        end_date: { type: 'string', description: 'End date, YYYY-MM-DD' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Campaign ID' },
        schoolSlug: { type: 'string', description: 'School the campaign belongs to' },
        name: { type: 'string', description: 'Campaign name' },
        goalCents: { type: 'integer', description: 'Fundraising goal in cents, when one was set' },
      },
      required: ['id', 'schoolSlug', 'name'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create Fundraising Campaign (Admin)',
    },
  },
  {
    name: 'update_campaign',
    title: 'Update Fundraising Campaign (Admin)',
    description:
      "ADMIN: Partially updates a fundraising campaign at the user's active school - only the provided fields change; omitted fields keep their current values. A null description, goal_cents, start_date or end_date clears that field. Use is_active false to switch a campaign off. Requires pac_cordinator or pac_member role. WRITE operation - confirm changes with the user. Get campaign_id from create_campaign or list_fundraising_campaigns. Optionally name another of the user's schools with school_slug.",
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        campaign_id: {
          type: 'string',
          description: 'Campaign ID - from create_campaign or list_fundraising_campaigns',
        },
        name: { type: 'string', minLength: 1, maxLength: 200, description: 'New campaign name' },
        description: { type: ['string', 'null'], maxLength: 1000, description: 'New campaign description' },
        goal_cents: {
          type: ['integer', 'null'],
          minimum: 0,
          description: 'Fundraising goal in cents; null clears the goal',
        },
        start_date: { type: ['string', 'null'], description: 'Start date, YYYY-MM-DD; null clears it' },
        end_date: { type: ['string', 'null'], description: 'End date, YYYY-MM-DD; null clears it' },
        is_active: { type: 'boolean', description: 'false switches the campaign off; true switches it on' },
      },
      required: ['campaign_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Campaign ID' },
        updated: { type: 'boolean', description: 'Whether the campaign was updated' },
      },
      required: ['id', 'updated'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Update Fundraising Campaign (Admin)',
    },
  },

  // --- Admin: reports ---
  {
    name: 'get_reconciliation_summary',
    title: 'Get Reconciliation Summary (Admin)',
    description:
      'ADMIN: Returns the school financial reconciliation for one calendar month: daily rows and month totals for revenue, program revenue, refunds, vendor cost, card fees, platform fees, donations, donation refunds and net profit. All money is integer cents in the currency field. Defaults to the current month. Requires pac_cordinator, pac_member, lunch_cordinator, or treasurer role. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        month: { type: 'string', description: 'Month as YYYY-MM (defaults to the current month)' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Reported month (YYYY-MM)' },
        currency: { type: 'string', description: 'ISO currency code for every *Cents field (CAD, USD or MXN)' },
        totals: {
          type: 'object',
          description: 'Month totals in integer cents',
          properties: {
            revenueCents: { type: 'integer' },
            programRevenueCents: { type: 'integer' },
            refundCents: { type: 'integer' },
            vendorCostCents: { type: 'integer' },
            cardFeeCents: { type: 'integer' },
            platformFeeCents: { type: 'integer' },
            donationCents: { type: 'integer' },
            donationRefundCents: { type: 'integer' },
            netProfitCents: { type: 'integer' },
          },
        },
        daily: {
          type: 'array',
          description: 'One row per day with activity, in integer cents',
          items: {
            type: 'object',
            properties: {
              date: { type: 'string', description: 'Day (YYYY-MM-DD)' },
              revenueCents: { type: 'integer' },
              programRevenueCents: { type: 'integer' },
              vendorCostCents: { type: 'integer' },
              cardFeeCents: { type: 'integer' },
              orderCount: { type: 'integer' },
              donationCents: { type: 'integer' },
              netProfitCents: { type: 'integer' },
            },
          },
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Reconciliation Summary (Admin)',
    },
  },
  {
    name: 'get_sales_stats',
    title: 'Get Sales Stats (Admin)',
    description:
      'ADMIN: Returns the lunch sales for one day: order count, revenue in integer cents with the currency field, items sold, distinct students, the top items (up to 20) and sales by class. Covers a single day only - there is no date range. Defaults to today. Requires pac_cordinator, pac_member, or lunch_cordinator role. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        date: { type: 'string', description: 'Day as YYYY-MM-DD (defaults to today)' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Reported day (YYYY-MM-DD)' },
        currency: { type: 'string', description: 'ISO currency code for every *Cents field (CAD, USD or MXN)' },
        totalOrders: { type: 'integer' },
        totalRevenueCents: { type: 'integer' },
        itemsSold: { type: 'integer', description: 'Total quantity of items sold' },
        studentCount: { type: 'integer' },
        itemBreakdown: {
          type: 'array',
          description: 'Top items by quantity (up to 20)',
          items: {
            type: 'object',
            properties: {
              name: { type: ['string', 'null'] },
              restaurant: { type: ['string', 'null'] },
              quantity: { type: 'integer' },
              revenueCents: { type: 'integer' },
            },
          },
        },
        classBreakdown: {
          type: 'array',
          description: 'Orders and revenue per class, most orders first',
          items: {
            type: 'object',
            properties: {
              className: { type: ['string', 'null'] },
              orderCount: { type: 'integer' },
              revenueCents: { type: 'integer' },
            },
          },
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Sales Stats (Admin)',
    },
  },
  {
    name: 'get_meal_counts',
    title: 'Get Meal Counts (Admin)',
    description:
      'ADMIN: Returns the lunch meal counts for one day: how many of each menu item each restaurant served. Each row has restaurantName, menuItemName and totalQuantity - the same fields as the web meal-counts report, sorted by restaurant then item name. Requires a date (YYYY-MM-DD). Requires pac_cordinator role. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to the active school)' },
        date: { type: 'string', description: 'Day as YYYY-MM-DD (required)' },
      },
      required: ['date'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Reported day (YYYY-MM-DD)' },
        items: {
          type: 'array',
          description: 'Menu-item totals for the day, sorted by restaurant then item name',
          items: {
            type: 'object',
            properties: {
              restaurantName: { type: 'string', description: 'Restaurant that served the item' },
              menuItemName: { type: 'string', description: 'Menu item name' },
              totalQuantity: { type: 'integer', description: 'Total quantity served' },
            },
          },
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Meal Counts (Admin)',
    },
  },

  // --- Admin: restaurants ---
  {
    name: 'list_school_restaurants',
    title: 'List School Restaurants (Admin)',
    description:
      'ADMIN: Lists the active restaurants attached to a school (defaults to the active school). Inactive restaurants are not returned. The restaurant_id values returned are required by list_restaurant_menu_items, create_restaurant_menu_item, update_restaurant_menu_item, archive_restaurant_menu_item, and schedule_lunch_menu_item. Requires pac_cordinator, pac_member, or lunch_cordinator role.',
    inputSchema: {
      type: 'object',
      properties: { school_slug: { type: 'string', description: 'School slug (defaults to active school)' } },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        restaurants: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: 'Restaurant ID - input to menu-item and daily-menu tools',
              },
              name: {
                type: 'string',
                description: 'Restaurant name',
              },
              description: {
                type: ['string', 'null'],
                description: 'Restaurant description',
              },
              isActive: {
                type: 'boolean',
                description: 'Whether the restaurant is active',
              },
              logoUrl: {
                type: ['string', 'null'],
                description: 'Restaurant logo URL',
              },
            },
            required: ['id', 'name', 'description', 'isActive', 'logoUrl'],
          },
          description: 'Active restaurants attached to the school (inactive ones are excluded)',
        },
      },
      required: ['restaurants'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List School Restaurants (Admin)',
    },
  },
  {
    name: 'create_school_restaurant',
    title: 'Create School Restaurant (Admin)',
    description:
      'ADMIN: Adds a restaurant to the active school so it can offer menu items via create_restaurant_menu_item. To change an existing restaurant there is no update tool - recreate or manage it in the Paxaver admin. Requires pac_cordinator role. WRITE - confirm with the user.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug - defaults to the active school' },
        name: { type: 'string', description: 'Restaurant display name' },
        description: { type: 'string', description: 'Optional restaurant description' },
        tax_percent: { type: 'number', description: 'Sales tax percentage applied to orders (e.g. 5 for 5%)' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Restaurant ID',
        },
      },
      required: ['id'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create School Restaurant (Admin)',
    },
  },

  // --- Admin: announcements ---
  {
    name: 'draft_announcement',
    title: 'Draft Announcement (Admin)',
    description:
      "ADMIN: Creates a draft announcement for school families and returns the stored draft. Only school news - no ads or sales pitches. Nothing is sent by this call: the draft always needs approval, and a PAC coordinator approves it on the school's announcements page in Paxaver (see approval_url) before anything is sent. Show the user the exact title, message, translations and audience and get their confirmation before calling. Check progress with get_operation_status using the operation_id from this result. Scheduling and sending happen in Paxaver, not through MCP. Requires the pac_cordinator role. WRITE - confirm with the user.",
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug - defaults to the active school' },
        title: { type: 'string', description: 'Announcement title shown to families' },
        body: { type: 'string', description: 'Announcement text, in the language the PAC wrote it' },
        source_lang: {
          type: 'string',
          description: 'Language the announcement is written in (default en)',
        },
        audience: {
          type: 'string',
          enum: ['all_families', 'grade_division', 'event_registrants', 'volunteers'],
          description: 'Who receives it',
        },
        grade: {
          type: 'string',
          description: 'Required when audience is grade_division: the grade',
        },
        division: {
          type: 'string',
          description: 'Optional division within the grade, when audience is grade_division',
        },
        event_id: {
          type: 'string',
          description: 'Required when audience is event_registrants: event ID from list_school_events',
        },
        channels: {
          type: 'array',
          items: { type: 'string', enum: ['in_app', 'push', 'email'] },
          description: 'Delivery channels; defaults to all three when omitted',
        },
        translations: {
          type: 'array',
          maxItems: 8,
          description:
            'Optional translations, up to 8. A family gets its own language when one is written, otherwise the source message with a language label. Machine translation is not used.',
          items: {
            type: 'object',
            properties: {
              language: { type: 'string', description: 'Language code, e.g. fr' },
              title: { type: 'string', description: 'Translated announcement title' },
              body: { type: 'string', description: 'Translated announcement text' },
            },
            required: ['language', 'title', 'body'],
            additionalProperties: false,
          },
        },
      },
      required: ['audience', 'title', 'body'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        operation_id: { type: 'string', description: 'Draft ID - pass to get_operation_status' },
        status: {
          type: 'string',
          description: 'draft until a PAC coordinator approves it in Paxaver, then scheduled, sending or sent',
        },
        requires_approval: {
          type: 'boolean',
          description: 'True while the draft waits for coordinator approval in Paxaver',
        },
        title: { type: 'string' },
        body: { type: 'string' },
        audience: { type: 'object', description: 'The stored audience' },
        channels: { type: 'array', items: { type: 'string' } },
        scheduled_at: { type: ['string', 'null'], description: 'ISO 8601 send time when scheduled' },
        sent_at: { type: ['string', 'null'], description: 'ISO 8601 send time once sent' },
        approval_url: { type: 'string', description: 'Paxaver page where a coordinator approves the draft' },
        translations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              lang: { type: 'string' },
              title: { type: 'string' },
              body: { type: 'string' },
            },
          },
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Draft Announcement (Admin)',
    },
  },
  {
    name: 'get_operation_status',
    title: 'Get Operation Status (Admin)',
    description:
      'ADMIN: Reports the state of an announcement draft from draft_announcement: draft (with requires_approval while it waits for a coordinator), scheduled, sending, sent, cancelled or failed. Read-only. Requires the pac_cordinator role. Use the operation_id from draft_announcement; school_slug defaults to the active school.',
    inputSchema: {
      type: 'object',
      properties: {
        operation_id: { type: 'string', description: 'Draft ID from draft_announcement' },
        school_slug: { type: 'string', description: 'School slug - defaults to the active school' },
      },
      required: ['operation_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        operation_id: { type: 'string', description: 'Draft ID' },
        status: {
          type: 'string',
          description: 'draft, scheduled, sending, sent, cancelled or failed',
        },
        requires_approval: {
          type: 'boolean',
          description: 'True while the draft waits for coordinator approval in Paxaver',
        },
        title: { type: 'string' },
        body: { type: 'string' },
        scheduled_at: { type: ['string', 'null'] },
        sent_at: { type: ['string', 'null'] },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Operation Status (Admin)',
    },
  },

  // --- Admin: publish (#5099) ---
  {
    name: 'publish_school_menu',
    title: 'Publish School Menu (Admin)',
    description:
      'ADMIN: Finalizes the school menu for today: generates the cutoff reports and order labels, cancels expired unpaid orders, and rebuilds the school calendar caches. Each school can publish once per day - a second call the same day is refused. This is a hard-to-reverse action: show the user exactly what publishing does and get their confirmation before calling. The run can finish inline or continue in the background; the result carries operation.id and operation.status - pending means the run is still going, so follow it with get_publish_status. Requires pac_cordinator or lunch_cordinator role. WRITE - confirm with the user.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug - defaults to the active school' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        schoolSlug: { type: 'string', description: 'School that published' },
        publishedAt: { type: 'string', description: 'ISO 8601 time the publish call completed' },
        operationId: {
          type: 'string',
          description: 'Publish operation ID - pass to get_publish_status',
        },
        operationStatus: {
          type: 'string',
          enum: ['succeeded', 'running', 'failed'],
          description:
            'Backend run state: succeeded when every step finished, running when a step is unfinished and the scheduler resumes it, failed when the run gave up',
        },
        reports: {
          type: 'object',
          description: 'Cutoff report generation result (generated count and errors)',
        },
        labels: { type: 'object', description: 'Order-label marking result' },
        cleanup: { type: 'object', description: 'Expired unpaid order cleanup result' },
        calendar: { type: 'object', description: 'School calendar rebuild result' },
        caches: { type: 'object', description: 'User calendar cache invalidation result' },
      },
      required: ['schoolSlug', 'publishedAt', 'operationId', 'operationStatus'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Publish School Menu (Admin)',
    },
  },
  {
    name: 'get_publish_status',
    title: 'Get Publish Status (Admin)',
    description:
      'ADMIN: Reports the state of a school menu publish started by publish_school_menu: pending while the run continues in the background, completed with per-step progress once done, failed when the run gave up. Read-only. Requires pac_cordinator or lunch_cordinator role. Use the operation_id (the publish operationId) from the publish_school_menu result; school_slug defaults to the active school.',
    inputSchema: {
      type: 'object',
      properties: {
        operation_id: { type: 'string', description: 'Publish operation ID from publish_school_menu' },
        school_slug: { type: 'string', description: 'School slug - defaults to the active school' },
      },
      required: ['operation_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        operation_id: { type: 'string', description: 'Publish operation ID' },
        school_slug: { type: 'string', description: 'School that owns the operation' },
        kind: { type: 'string', enum: ['publish'], description: 'Operation kind - always publish' },
        day: {
          type: ['string', 'null'],
          description: 'The calendar day (YYYY-MM-DD) this publish finalized',
        },
        status: {
          type: 'string',
          enum: ['pending', 'completed', 'failed', 'awaiting_confirmation'],
          description: 'pending while the run continues, completed or failed once the server confirmed the outcome',
        },
        progress: {
          type: 'object',
          description: 'Per publish step state: ok, error, pending (not started yet) or unknown',
          additionalProperties: { type: 'string', enum: ['ok', 'error', 'pending', 'unknown'] },
        },
        attempts: {
          type: 'integer',
          description: 'How many times the scheduler has claimed this run',
        },
        created_at: { type: 'string', description: 'ISO 8601 time the operation was created' },
        updated_at: { type: 'string', description: 'ISO 8601 time of the last state change' },
      },
      required: ['operation_id', 'school_slug', 'kind', 'status', 'progress', 'attempts', 'created_at', 'updated_at'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Publish Status (Admin)',
    },
  },

  // --- Admin: menu ---
  {
    name: 'list_restaurant_menu_items',
    title: 'List Restaurant Menu Items (Admin)',
    description:
      'ADMIN: Lists the full menu-item catalog for a restaurant, including inactive and unavailable items - this is the catalog, not what parents can order on a date (use get_lunch_menu for that). Provides menu_item_id values for update_restaurant_menu_item, archive_restaurant_menu_item, and schedule_lunch_menu_item. Requires pac_cordinator or lunch_cordinator role. Get restaurant_id from list_school_restaurants.',
    inputSchema: {
      type: 'object',
      properties: {
        restaurant_id: { type: 'string', description: 'Restaurant ID - from list_school_restaurants' },
      },
      required: ['restaurant_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: 'Menu item ID',
              },
              name: {
                type: 'string',
                description: 'Item name',
              },
              description: {
                type: ['string', 'null'],
                description: 'Item description',
              },
              costCents: {
                type: ['integer', 'null'],
                description: 'Kitchen cost in cents',
              },
              isActive: {
                type: 'boolean',
                description: 'Whether the item is on the restaurant menu',
              },
              calories: {
                type: ['integer', 'null'],
                description: 'Calorie count',
              },
              ingredients: {
                type: 'array',
                items: { type: 'string' },
                description: 'Ingredient list, as accepted by create_restaurant_menu_item',
              },
            },
            required: ['id', 'name', 'description', 'costCents', 'isActive', 'calories', 'ingredients'],
          },
          description: 'Full catalog items, including inactive and unavailable',
        },
      },
      required: ['items'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Restaurant Menu Items (Admin)',
    },
  },
  {
    name: 'create_restaurant_menu_item',
    title: 'Create Restaurant Menu Item (Admin)',
    description:
      'ADMIN: Creates a new menu item on a restaurant. Only restaurant_id and name are required - set price_cents before the item can be meaningfully ordered. New items start active and available; use update_restaurant_menu_item to change them later. Requires pac_cordinator or lunch_cordinator role. WRITE operation - confirm with the user. Get restaurant_id from list_school_restaurants.',
    inputSchema: {
      type: 'object',
      properties: {
        restaurant_id: { type: 'string', description: 'Restaurant ID - from list_school_restaurants' },
        name: { type: 'string', description: 'Item display name shown to parents' },
        description: { type: 'string', description: 'Optional item description' },
        cost_cents: { type: 'integer', description: 'Kitchen cost in cents (internal margin tracking)' },
        price_cents: { type: 'integer', description: 'Sale price in cents (e.g. 550 = $5.50)' },
        ingredients: { type: 'array', items: { type: 'string' }, description: 'Ingredient list' },
        calories: { type: 'integer', description: 'Calorie count' },
      },
      required: ['restaurant_id', 'name'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Menu item ID',
        },
      },
      required: ['id'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create Restaurant Menu Item (Admin)',
    },
  },
  {
    name: 'update_restaurant_menu_item',
    title: 'Update Restaurant Menu Item (Admin)',
    description:
      'ADMIN: Partially updates an existing menu item - only the provided fields change; omitted fields keep their current values. Use for renames, description edits, price changes (price_cents - FINANCIAL, confirm the new price), nutrition updates, or retiring an item (is_active=false). Day-level orderability is controlled by schedule_lunch_menu_item, not this tool. Use archive_restaurant_menu_item to remove the item permanently. Requires pac_cordinator or lunch_cordinator role. WRITE operation - confirm changes with the user. Get restaurant_id from list_school_restaurants and menu_item_id from list_restaurant_menu_items.',
    inputSchema: {
      type: 'object',
      properties: {
        restaurant_id: { type: 'string', description: 'Restaurant ID - from list_school_restaurants' },
        menu_item_id: { type: 'string', description: 'Menu item ID - from list_restaurant_menu_items' },
        name: { type: 'string', description: 'New display name for the item' },
        description: { type: 'string', description: 'New item description shown to parents' },
        cost_cents: { type: 'integer', description: 'Kitchen cost in cents (internal margin tracking)' },
        ingredients: { type: 'array', items: { type: 'string' }, description: 'Ingredient list' },
        calories: { type: 'integer', description: 'Calorie count' },
        is_active: {
          type: 'boolean',
          description: 'Whether the item stays on the restaurant menu - set false to retire it',
        },
        price_cents: { type: 'integer', description: 'Sale price in cents (e.g. 550 = $5.50)' },
      },
      required: ['restaurant_id', 'menu_item_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        updated: {
          type: 'boolean',
          description: 'Whether the item was updated',
        },
      },
      required: ['updated'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Update Restaurant Menu Item (Admin)',
    },
  },
  {
    name: 'archive_restaurant_menu_item',
    title: 'Archive Restaurant Menu Item (Admin)',
    description:
      'ADMIN: Archives (soft-deletes) a menu item so it can no longer be ordered - the item is removed from ordering but stays on historical orders. To retire it from the restaurant menu without archiving, use update_restaurant_menu_item with is_active=false. Requires pac_cordinator or lunch_cordinator role. DESTRUCTIVE operation - confirm with the user. Get restaurant_id from list_school_restaurants and menu_item_id from list_restaurant_menu_items.',
    inputSchema: {
      type: 'object',
      properties: {
        restaurant_id: { type: 'string', description: 'Restaurant ID - from list_school_restaurants' },
        menu_item_id: { type: 'string', description: 'Menu item ID - from list_restaurant_menu_items' },
      },
      required: ['restaurant_id', 'menu_item_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        deleted: {
          type: 'boolean',
          description: 'Whether the item was soft-deleted',
        },
      },
      required: ['deleted'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Archive Restaurant Menu Item (Admin)',
    },
  },
  {
    name: 'schedule_lunch_menu_item',
    title: 'Schedule Lunch Menu Item (Admin)',
    description:
      'ADMIN: Puts a restaurant menu item on the orderable menu for a given date, optionally capping portions. This only schedules the item - to retire it entirely use update_restaurant_menu_item (is_active) or archive_restaurant_menu_item. Requires pac_cordinator or lunch_cordinator role. WRITE - confirm with the user. Get IDs from list_school_restaurants and list_restaurant_menu_items.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to active school)' },
        restaurant_id: { type: 'string', description: 'Restaurant ID - from list_school_restaurants' },
        menu_item_id: { type: 'string', description: 'Menu item ID - from list_restaurant_menu_items' },
        menu_date: { type: 'string', description: 'Date the item is orderable, YYYY-MM-DD' },
        available_qty: { type: 'integer', description: 'Maximum portions for the day; omit for unlimited' },
      },
      required: ['restaurant_id', 'menu_item_id', 'menu_date'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Daily-menu entry ID',
        },
        updated: {
          type: 'boolean',
          description: 'True when an existing entry for the date was updated',
        },
      },
      required: ['id'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Schedule Lunch Menu Item (Admin)',
    },
  },
  {
    name: 'copy_menu_month',
    title: 'Copy Menu Month (Admin)',
    description:
      'ADMIN: Copies a month of the daily lunch menu to another month ("set up December like November"). Each source day that has menu items maps to the same weekday in the same week of the target month; target days that are closed or past the ordering horizon are skipped and reported, and items already on a target day are left alone, so a retry is safe. Requires pac_cordinator or lunch_cordinator role. WRITE - confirm with the user. Review either month first with get_lunch_menu (month argument) and get IDs from list_school_restaurants and list_restaurant_menu_items.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to active school)' },
        source_month: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}$',
          description: 'Month to copy the menu from, YYYY-MM',
        },
        target_month: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}$',
          description: 'Month to copy the menu into, YYYY-MM',
        },
        restaurant_id: {
          type: 'string',
          description: "Copy only this restaurant's items - from list_school_restaurants; omit for all restaurants",
        },
      },
      required: ['source_month', 'target_month'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        schoolSlug: { type: 'string', description: 'School the copy ran for' },
        sourceMonth: { type: 'string', description: 'Source month, YYYY-MM' },
        targetMonth: { type: 'string', description: 'Target month, YYYY-MM' },
        results: {
          type: 'array',
          description: 'One entry per copied source day',
          items: {
            type: 'object',
            properties: {
              sourceDate: { type: 'string', description: 'Source menu date, YYYY-MM-DD' },
              targetDate: { type: 'string', description: 'Target menu date, YYYY-MM-DD' },
              created: { type: 'integer', description: 'Menu rows created on the target date' },
              skipped: { type: 'integer', description: 'Source rows already on the target date' },
            },
          },
        },
        skipped: {
          type: 'array',
          description: 'Source days not copied, with the reason',
          items: {
            type: 'object',
            properties: {
              sourceDate: { type: 'string', description: 'Source menu date, YYYY-MM-DD' },
              targetDate: { type: ['string', 'null'], description: 'Mapped target date, or null when none exists' },
              reason: {
                type: 'string',
                description: 'no_matching_date, closed_day or beyond_ordering_horizon',
              },
            },
          },
        },
        failed: {
          type: 'array',
          description: 'Source days whose clone call failed; safe to retry',
          items: {
            type: 'object',
            properties: {
              sourceDate: { type: 'string' },
              targetDate: { type: 'string' },
              status: { type: 'integer', description: 'Backend HTTP status' },
            },
          },
        },
        totals: {
          type: 'object',
          properties: {
            created: { type: 'integer', description: 'Total menu rows created' },
            skipped: { type: 'integer', description: 'Total rows already present on target dates' },
            failed: { type: 'integer', description: 'Clone calls that failed' },
          },
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Copy Menu Month (Admin)',
    },
  },
  {
    name: 'schedule_menu_pattern',
    title: 'Schedule Menu Pattern (Admin)',
    description:
      'ADMIN: Applies a recurring lunch menu pattern - each anchor date repeats at the window interval (daily, weekly or biweekly) through end_date. The backend skips closed days and dates beyond the ordering horizon and reports them, leaves identical rows unchanged, and updates only the fields each item provides. There is no replace mode: rows outside the pattern are never deleted. Requires pac_cordinator or lunch_cordinator role. WRITE - confirm with the user. Get restaurant_id from list_school_restaurants and menu_item_id from list_restaurant_menu_items.',
    inputSchema: {
      type: 'object',
      properties: {
        school_slug: { type: 'string', description: 'School slug (defaults to active school)' },
        window: {
          type: 'string',
          enum: ['daily', 'weekly', 'biweekly'],
          description: 'Repeat interval: every day, every week, or every two weeks from each anchor date',
        },
        end_date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Last date the pattern applies to, YYYY-MM-DD',
        },
        anchors: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          description: 'Anchor dates with their menu items; each repeats at the window interval. Dates must be unique.',
          items: {
            type: 'object',
            properties: {
              date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Anchor date, YYYY-MM-DD' },
              items: {
                type: 'array',
                minItems: 1,
                maxItems: 50,
                items: {
                  type: 'object',
                  properties: {
                    restaurant_id: { type: 'string', description: 'Restaurant ID - from list_school_restaurants' },
                    menu_item_id: { type: 'string', description: 'Menu item ID - from list_restaurant_menu_items' },
                    available_qty: {
                      type: 'integer',
                      description: 'Maximum portions per day; omit for unlimited',
                    },
                    notes: { type: 'string', description: 'Note stored on the daily-menu row' },
                    order_deadline_utc: {
                      type: 'string',
                      description: 'Order deadline for the day, ISO 8601 with offset',
                    },
                  },
                  required: ['restaurant_id', 'menu_item_id'],
                  additionalProperties: false,
                },
              },
            },
            required: ['date', 'items'],
            additionalProperties: false,
          },
        },
      },
      required: ['window', 'end_date', 'anchors'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        window: { type: 'string', description: 'Applied repeat interval' },
        endDate: { type: 'string', description: 'Pattern end date, YYYY-MM-DD' },
        datesWritten: { type: 'integer', description: 'Dates that received at least one write' },
        created: { type: 'integer', description: 'Menu rows created' },
        updated: { type: 'integer', description: 'Existing rows updated' },
        unchanged: { type: 'integer', description: 'Rows already matching the pattern' },
        skippedClosed: {
          type: 'array',
          description: 'Dates skipped because the school is closed',
          items: { type: 'object' },
        },
        skippedBeyondHorizon: {
          type: 'array',
          description: 'Dates skipped because they are past the ordering horizon',
          items: { type: 'string' },
        },
        perDate: {
          type: 'array',
          description: 'Per-date created/updated/unchanged counts',
          items: { type: 'object' },
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Schedule Menu Pattern (Admin)',
    },
  },
  // --- Clubs (#5538, S11 of #5447) ---
  // Reads: requiredRoles stays empty — the backend narrows staff vs member
  // rows per caller, and the membership check is authoritative there.
  {
    name: 'list_my_club_memberships',
    title: 'List My Club Memberships',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Requires authentication: returns the org member records the caller's account is linked to across club organizations (self or guardian links), each carrying the member's name, role, status, the link relationship, and the orgSlug of the club. Use it to discover org_slug values for the other club tools. Birthdate, email and phone are never returned. Live account state - call again if links changed.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        members: {
          type: 'array',
          items: CLUB_MEMBER_SCHEMA,
          description: 'Org member records linked to the caller account',
        },
      },
      required: ['members'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List My Club Memberships',
    },
  },
  {
    name: 'list_club_seasons',
    title: 'List Club Seasons',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Lists a club's seasons, each with the registrations the caller may see: staff see every season (including archived) and every registration; members see active seasons and only their own linked members' registrations. Registration rows carry status, amount and payment fields but never payer ids or checkout internals. Requires org membership on the club - the backend enforces it. Pass org_slug from list_my_club_memberships.",
    inputSchema: {
      type: 'object',
      properties: { org_slug: ORG_SLUG_PROPERTY },
      required: ['org_slug'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        seasons: {
          type: 'array',
          items: CLUB_SEASON_SCHEMA,
          description: 'Seasons of the club, each with caller-visible registrations',
        },
      },
      required: ['seasons'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Club Seasons',
    },
  },
  {
    name: 'list_club_season_registrations',
    title: 'List Club Season Registrations',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Lists one club season's registrations: staff see the full roster with member names and payment status; members see only their own linked members' rows. Payment and checkout internals (payer id, stripe references, checkout expiry, aid code id) are stripped before the result reaches the client. Requires org membership - the backend enforces it.",
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        season_id: { type: 'string', description: 'Season ID - from list_club_seasons' },
      },
      required: ['org_slug', 'season_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        registrations: {
          type: 'array',
          items: CLUB_REGISTRATION_SCHEMA,
          description: 'Registrations on the season visible to the caller',
        },
      },
      required: ['registrations'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Club Season Registrations',
    },
  },
  {
    name: 'list_club_teams',
    title: 'List Club Teams',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Lists a club season's teams with their coach/manager staff assignments (member names) and roster counts. Org staff and linked club members can read; the backend refuses anyone else. Use get_club_team for one team's full roster.",
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        season_id: { type: 'string', description: 'Season ID - from list_club_seasons' },
      },
      required: ['org_slug', 'season_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        teams: {
          type: 'array',
          items: CLUB_TEAM_SCHEMA,
          description: 'Teams of the season with staff and roster counts',
        },
      },
      required: ['teams'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Club Teams',
    },
  },
  {
    name: 'get_club_team',
    title: 'Get Club Team',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Returns one club team's detail: staff assignments and the full roster - each entry carries the registration id, member id, player number, registration status and the member's name, role and status only (never birthdate, email or phone). Org staff, the team's own coach/manager, and guardians of rostered members can read; the backend enforces it.",
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        team_id: { type: 'string', description: 'Team ID - from list_club_teams' },
      },
      required: ['org_slug', 'team_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ...CLUB_TEAM_SCHEMA.properties,
        roster: {
          type: 'array',
          items: CLUB_ROSTER_ENTRY_SCHEMA,
          description: 'Roster entries with member summaries',
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Club Team',
    },
  },
  {
    name: 'list_club_fixtures',
    title: 'List Club Fixtures',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Lists a club's fixtures (games and practices) ordered by date. Staff see every fixture; members see only fixtures of teams they staff or are rostered on - the backend enforces that scope. Optional filters: season_id, team_id, and a from/to date range on fixture_date (YYYY-MM-DD, inclusive).",
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        season_id: { type: 'string', description: 'Only fixtures of this season' },
        team_id: { type: 'string', description: 'Only fixtures of this team' },
        from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Earliest fixture date, YYYY-MM-DD' },
        to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Latest fixture date, YYYY-MM-DD' },
      },
      required: ['org_slug'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        fixtures: {
          type: 'array',
          items: CLUB_FIXTURE_SCHEMA,
          description: 'Fixtures visible to the caller, ordered by date',
        },
      },
      required: ['fixtures'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Club Fixtures',
    },
  },
  {
    name: 'get_club_fixture',
    title: 'Get Club Fixture',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Returns one fixture with its team name, RSVP rollup counts and per-member RSVP rows. A member's RSVP note is shown to staff only; everyone else sees note: null. Read access matches list_club_fixtures - staff, or members of the fixture's team.",
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        fixture_id: { type: 'string', description: 'Fixture ID - from list_club_fixtures' },
      },
      required: ['org_slug', 'fixture_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { ...CLUB_FIXTURE_SCHEMA.properties, ...CLUB_FIXTURE_DETAIL_PROPERTIES },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Club Fixture',
    },
  },
  {
    name: 'list_club_races',
    title: 'List Club Races',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Lists a club's races, each with its categories, age groups, waves and the entries the caller may see. Staff see every race including drafts and the full entry roster; members see non-draft races and only their own linked members' entries. Entry rows never carry birth year, payer ids or checkout internals.",
    inputSchema: {
      type: 'object',
      properties: { org_slug: ORG_SLUG_PROPERTY },
      required: ['org_slug'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        races: {
          type: 'array',
          items: CLUB_RACE_SCHEMA,
          description: 'Races of the club visible to the caller',
        },
      },
      required: ['races'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Club Races',
    },
  },
  {
    name: 'get_club_race',
    title: 'Get Club Race',
    description:
      'Read-only lookup with no side effects - safe to call repeatedly. Returns one race with its categories, age groups, waves and caller-visible entries. Members never see draft races (the backend answers not-found); staff see drafts and the full roster. Entries never carry birth year, payer ids or checkout internals.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        race_id: { type: 'string', description: 'Race ID - from list_club_races' },
      },
      required: ['org_slug', 'race_id'],
      additionalProperties: false,
    },
    outputSchema: CLUB_RACE_SCHEMA,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Club Race',
    },
  },
  {
    name: 'list_club_race_entries',
    title: 'List Club Race Entries',
    description:
      "Read-only lookup with no side effects - safe to call repeatedly. Lists one race's entries: staff see the full roster; members see only their own linked members' entries. Each row carries member name, category, wave, bib number, status and payment fields - never birth year, payer ids or checkout internals.",
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        race_id: { type: 'string', description: 'Race ID - from list_club_races' },
      },
      required: ['org_slug', 'race_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        entries: {
          type: 'array',
          items: CLUB_RACE_ENTRY_SCHEMA,
          description: 'Entries on the race visible to the caller',
        },
      },
      required: ['entries'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Club Race Entries',
    },
  },
  {
    name: 'get_club_race_results',
    title: 'Get Club Race Results',
    description:
      'Read-only lookup with no side effects - safe to call repeatedly. Returns the public results board of a published club race: bib number, an opted-in name (first name plus last initial only), category, age group, chip and gun times, and places. Draft, open and closed races answer not-found, and entries with pending payment or a cancelled status are excluded - the backend enforces all of it on this anonymous-safe route.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        race_id: { type: 'string', description: 'Race ID - from list_club_races' },
      },
      required: ['org_slug', 'race_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        race: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Race ID' },
            name: { type: 'string', description: 'Race name' },
            raceDate: { type: 'string', description: 'Race date, YYYY-MM-DD' },
            status: { type: 'string', description: 'Always published on this route' },
          },
        },
        results: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              bibNumber: { type: ['integer', 'null'], description: 'Bib number' },
              name: {
                type: ['string', 'null'],
                description: 'First name plus last initial - only when the registrant opted in',
              },
              category: { type: ['string', 'null'], description: 'Category name' },
              ageGroup: { type: ['string', 'null'], description: 'Age group name' },
              chipTimeMs: { type: ['integer', 'null'], description: 'Chip time in milliseconds' },
              gunTimeMs: { type: ['integer', 'null'], description: 'Gun time in milliseconds' },
              placeOverall: { type: ['integer', 'null'], description: 'Overall place' },
              placeCategory: { type: ['integer', 'null'], description: 'Place within the category' },
            },
          },
          description: 'Results rows ordered by place',
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Club Race Results',
    },
  },
  {
    name: 'list_club_members',
    title: 'List Club Members (Admin)',
    description:
      "ADMIN: Read-only roster of a club's org members - name, role, minor flag and status, with optional status/role filters and limit/offset paging. Requires pac_cordinator role on that club (platform admins pass). Birthdate, email and phone are never returned. Member-facing club reads use the other club tools; this is the staff roster view.",
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        status: { type: 'string', enum: ['active', 'inactive'], description: 'Filter by member status' },
        role: {
          type: 'string',
          enum: ['member', 'player', 'coach', 'manager', 'official'],
          description: 'Filter by member record role',
        },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Page size (default 50)' },
        offset: { type: 'integer', minimum: 0, description: 'Rows to skip' },
      },
      required: ['org_slug'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        members: {
          type: 'array',
          items: CLUB_MEMBER_SCHEMA,
          description: 'Org members matching the filters',
        },
        total: { type: 'integer', description: 'Total matching members before paging' },
        limit: { type: 'integer', description: 'Page size applied' },
        offset: { type: 'integer', description: 'Offset applied' },
      },
      required: ['members', 'total', 'limit', 'offset'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Club Members (Admin)',
    },
  },
  // --- Club writes (#5538, S11 of #5447) ---
  // Staff writes need pac_cordinator on the club (platform admins pass);
  // the backend re-checks isOrgStaff on every route. Registration,
  // payment, race, aid-code, waiver and message writes stay refused
  // server-side and get no tools.
  {
    name: 'create_club_season',
    title: 'Create Club Season (Admin)',
    description:
      'ADMIN: Creates a season on a club - name plus optional description, start/end dates (YYYY-MM-DD, end on or after start), price in cents, seat capacity and a sibling discount percent (0-100). New seasons are active. Requires pac_cordinator on the club. WRITE operation - confirm the details with the user. Get org_slug from list_my_club_memberships.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        name: { type: 'string', minLength: 1, maxLength: 100, description: 'Season name' },
        description: { type: 'string', maxLength: 1000, description: 'Season description' },
        start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Season start date, YYYY-MM-DD' },
        end_date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Season end date, YYYY-MM-DD - on or after start_date',
        },
        price_cents: { type: 'integer', minimum: 0, description: 'Season registration price in cents (default 0)' },
        capacity: { type: 'integer', minimum: 1, description: 'Seat capacity; omit for unlimited' },
        sibling_discount_percent: {
          type: 'integer',
          minimum: 0,
          maximum: 100,
          description: 'Sibling discount percent; omit or 0 for off',
        },
      },
      required: ['org_slug', 'name'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'New season ID' },
        schoolSlug: { type: 'string', description: 'Club organization slug' },
        name: { type: 'string', description: 'Season name' },
      },
      required: ['id', 'schoolSlug', 'name'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create Club Season (Admin)',
    },
  },
  {
    name: 'update_club_season',
    title: 'Update Club Season (Admin)',
    description:
      'ADMIN: Partially updates a club season - only provided fields change. Pass null on description, start_date, end_date, capacity or sibling_discount_percent to clear them (capacity null means unlimited). is_active:false archives the season; archived seasons stay visible to staff and can be reactivated. Requires pac_cordinator on the club. WRITE operation - confirm the changes with the user.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        season_id: { type: 'string', description: 'Season ID - from list_club_seasons' },
        name: { type: 'string', minLength: 1, maxLength: 100, description: 'Season name' },
        description: { type: ['string', 'null'], maxLength: 1000, description: 'Season description; null clears' },
        start_date: {
          type: ['string', 'null'],
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Start date YYYY-MM-DD; null clears',
        },
        end_date: {
          type: ['string', 'null'],
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'End date YYYY-MM-DD; null clears',
        },
        price_cents: { type: 'integer', minimum: 0, description: 'Season registration price in cents' },
        capacity: { type: ['integer', 'null'], minimum: 1, description: 'Seat capacity; null means unlimited' },
        sibling_discount_percent: {
          type: ['integer', 'null'],
          minimum: 0,
          maximum: 100,
          description: 'Sibling discount percent; null or 0 turns it off',
        },
        is_active: { type: 'boolean', description: 'false archives the season' },
      },
      required: ['org_slug', 'season_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Season ID' } },
      required: ['id'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Update Club Season (Admin)',
    },
  },
  {
    name: 'create_club_team',
    title: 'Create Club Team (Admin)',
    description:
      'ADMIN: Creates a team on a club season - name plus an optional display order. Requires pac_cordinator on the club. WRITE operation - confirm the details with the user. Get org_slug and season_id from list_club_memberships and list_club_seasons.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        season_id: { type: 'string', description: 'Season ID - from list_club_seasons' },
        name: { type: 'string', minLength: 1, maxLength: 100, description: 'Team name' },
        sort_order: { type: 'integer', minimum: 0, description: 'Display order within the season' },
      },
      required: ['org_slug', 'season_id', 'name'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'New team ID' },
        schoolSlug: { type: 'string', description: 'Club organization slug' },
        seasonId: { type: 'string', description: 'Season ID' },
        name: { type: 'string', description: 'Team name' },
      },
      required: ['id', 'schoolSlug', 'seasonId', 'name'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create Club Team (Admin)',
    },
  },
  {
    name: 'update_club_team',
    title: 'Update Club Team (Admin)',
    description:
      'ADMIN: Renames a club team or changes its display order - the season never moves. Requires pac_cordinator on the club. WRITE operation - confirm the changes with the user.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        team_id: { type: 'string', description: 'Team ID - from list_club_teams' },
        name: { type: 'string', minLength: 1, maxLength: 100, description: 'Team name' },
        sort_order: { type: 'integer', minimum: 0, description: 'Display order within the season' },
      },
      required: ['org_slug', 'team_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Team ID' } },
      required: ['id'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Update Club Team (Admin)',
    },
  },
  {
    name: 'delete_club_team',
    title: 'Delete Club Team (Admin)',
    description:
      'ADMIN: Deletes a club team. The backend refuses while staff or roster entries still reference it - clear them first with set_club_team_staff and set_club_team_roster. Requires pac_cordinator on the club. DESTRUCTIVE - confirm with the user before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        team_id: { type: 'string', description: 'Team ID - from list_club_teams' },
      },
      required: ['org_slug', 'team_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Team ID' },
        deleted: { type: 'boolean', description: 'Always true on success' },
      },
      required: ['id', 'deleted'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Delete Club Team (Admin)',
    },
  },
  {
    name: 'set_club_team_staff',
    title: 'Set Club Team Staff (Admin)',
    description:
      'ADMIN: Replaces the whole coach/manager staff set of a club team - the list is the complete desired state, not a diff. Each entry names an org member (member_id from list_club_members or list_my_club_memberships) and a role: coach or manager; one member may hold both roles or staff several teams. Requires pac_cordinator on the club. WRITE operation - confirm the staff list with the user.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        team_id: { type: 'string', description: 'Team ID - from list_club_teams' },
        staff: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              member_id: { type: 'string', description: 'Org member ID' },
              role: { type: 'string', enum: ['coach', 'manager'], description: 'Team staff role' },
            },
            required: ['member_id', 'role'],
            additionalProperties: false,
          },
          description: 'Complete desired staff set; an empty array clears all staff',
        },
      },
      required: ['org_slug', 'team_id', 'staff'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Team ID' },
        staff: {
          type: 'array',
          items: CLUB_STAFF_SCHEMA,
          description: 'The staff set after the write',
        },
      },
      required: ['id', 'staff'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Set Club Team Staff (Admin)',
    },
  },
  {
    name: 'set_club_team_roster',
    title: 'Set Club Team Roster (Admin)',
    description:
      "ADMIN: Replaces the whole roster of a club team - the list is the complete desired state. Each entry names an org member who must hold a live season registration on the team's season; the backend resolves that registration and rejects members without one. player_number is an optional jersey number, unique per team when set. Requires pac_cordinator on the club. WRITE operation - confirm the roster with the user.",
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        team_id: { type: 'string', description: 'Team ID - from list_club_teams' },
        roster: {
          type: 'array',
          maxItems: 500,
          items: {
            type: 'object',
            properties: {
              member_id: { type: 'string', description: 'Org member ID with a live registration on the team season' },
              player_number: {
                type: ['string', 'null'],
                maxLength: 10,
                description: 'Jersey number; null or omit for none',
              },
            },
            required: ['member_id'],
            additionalProperties: false,
          },
          description: 'Complete desired roster; an empty array clears the roster',
        },
      },
      required: ['org_slug', 'team_id', 'roster'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Team ID' },
        rosterCount: { type: 'integer', description: 'Number of roster entries after the write' },
      },
      required: ['id', 'rosterCount'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Set Club Team Roster (Admin)',
    },
  },
  {
    name: 'create_club_fixture',
    title: 'Create Club Fixture (Admin)',
    description:
      'ADMIN: Schedules a game or practice for a club team - kind, title, date (YYYY-MM-DD) and optional start/end times (HH:MM, end after start), location, opponent, home/away and staff notes. Requires pac_cordinator on the club. WRITE operation - confirm the details with the user. Get org_slug and team_id from list_club_teams.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        team_id: { type: 'string', description: 'Team ID - from list_club_teams' },
        kind: { type: 'string', enum: ['game', 'practice'], description: 'Fixture kind' },
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'Fixture title' },
        fixture_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Fixture date, YYYY-MM-DD' },
        starts_at: { type: ['string', 'null'], pattern: '^\\d{2}:\\d{2}$', description: 'Start time HH:MM' },
        ends_at: {
          type: ['string', 'null'],
          pattern: '^\\d{2}:\\d{2}$',
          description: 'End time HH:MM - after starts_at',
        },
        location: { type: ['string', 'null'], maxLength: 300, description: 'Venue or address' },
        opponent: { type: ['string', 'null'], maxLength: 200, description: 'Opposing team name (games)' },
        home_away: { type: ['string', 'null'], enum: ['home', 'away', null], description: 'Home or away (games)' },
        notes: { type: ['string', 'null'], maxLength: 2000, description: 'Staff notes' },
      },
      required: ['org_slug', 'team_id', 'kind', 'title', 'fixture_date'],
      additionalProperties: false,
    },
    outputSchema: CLUB_FIXTURE_SCHEMA,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
      title: 'Create Club Fixture (Admin)',
    },
  },
  {
    name: 'update_club_fixture',
    title: 'Update Club Fixture (Admin)',
    description:
      'ADMIN: Partially updates a club fixture - only provided fields change. status is the cancel/postpone affordance (fixtures are never deleted): scheduled, cancelled or postponed; cancelled and postponed keep their RSVP history. Requires pac_cordinator on the club. WRITE operation - confirm the changes with the user.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        fixture_id: { type: 'string', description: 'Fixture ID - from list_club_fixtures' },
        kind: { type: 'string', enum: ['game', 'practice'], description: 'Fixture kind' },
        title: { type: 'string', minLength: 1, maxLength: 200, description: 'Fixture title' },
        fixture_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Fixture date, YYYY-MM-DD' },
        starts_at: {
          type: ['string', 'null'],
          pattern: '^\\d{2}:\\d{2}$',
          description: 'Start time HH:MM; null clears',
        },
        ends_at: { type: ['string', 'null'], pattern: '^\\d{2}:\\d{2}$', description: 'End time HH:MM; null clears' },
        location: { type: ['string', 'null'], maxLength: 300, description: 'Venue or address; null clears' },
        opponent: { type: ['string', 'null'], maxLength: 200, description: 'Opposing team name; null clears' },
        home_away: { type: ['string', 'null'], enum: ['home', 'away', null], description: 'Home or away; null clears' },
        status: {
          type: 'string',
          enum: ['scheduled', 'cancelled', 'postponed'],
          description: 'Fixture status - the cancel/postpone affordance',
        },
        notes: { type: ['string', 'null'], maxLength: 2000, description: 'Staff notes; null clears' },
      },
      required: ['org_slug', 'fixture_id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Fixture ID' } },
      required: ['id'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Update Club Fixture (Admin)',
    },
  },
  {
    name: 'rsvp_club_fixture',
    title: 'RSVP to Club Fixture',
    description:
      'Answers a club fixture RSVP for one org member - attending, declined or maybe, with an optional note. A guardian answers for a linked member (member_id from list_my_club_memberships); staff may record for any rostered member. Re-answering replaces the previous response. The backend can refuse with a clash when the member already has a conflicting commitment at that time - relay that to the user. WRITE operation - confirm the member and status before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        org_slug: ORG_SLUG_PROPERTY,
        fixture_id: { type: 'string', description: 'Fixture ID - from list_club_fixtures' },
        member_id: { type: 'string', description: 'Org member ID the RSVP is for' },
        status: { type: 'string', enum: ['attending', 'declined', 'maybe'], description: 'RSVP answer' },
        note: { type: ['string', 'null'], maxLength: 500, description: 'Optional note for the club' },
      },
      required: ['org_slug', 'fixture_id', 'member_id', 'status'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        fixtureId: { type: 'string', description: 'Fixture ID' },
        memberId: { type: 'string', description: 'Org member ID' },
        status: { type: 'string', enum: ['attending', 'declined', 'maybe'], description: 'Recorded RSVP status' },
      },
      required: ['fixtureId', 'memberId', 'status'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'RSVP to Club Fixture',
    },
  },
  // --- Family benefits info (#5448) ---
  // Static canada.ca content, Canada region only. Read-only, no personal
  // data: the schemas carry only an item id and a locale.
  {
    name: 'list_family_benefits_info',
    title: 'List Family Benefits Info',
    description:
      'Read-only lookup with no side effects - safe to call repeatedly. Canada region only: returns an empty list for US and MX accounts. Lists short, plain-language notes on federal Canadian benefits for families with school-age children (the Canada Learning Bond and Canada Education Savings Grant, the Canadian Dental Care Plan for children under 18, the file-your-taxes reminder, and the official Benefits Finder). Each item carries its official canada.ca sourceUrl, a lastVerified date, and a stale flag when the text is more than about 6 months old. This tool gives general information only - it never asks for personal details and never decides eligibility; hand the user the canada.ca link for the official rules.',
    inputSchema: {
      type: 'object',
      properties: {
        locale: BENEFIT_LOCALE_PROPERTY,
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: FAMILY_BENEFIT_ITEM_SCHEMA,
          description: 'The benefit info items available in the requested locale',
        },
      },
      required: ['items'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'List Family Benefits Info',
    },
  },
  {
    name: 'get_family_benefit_info',
    title: 'Get Family Benefit Info',
    description:
      'Read-only lookup with no side effects - safe to call repeatedly. Canada region only: returns a null item for US and MX accounts. Returns one family benefits info item by id (ids come from list_family_benefits_info), in English or French. The item carries its official canada.ca sourceUrl, a lastVerified date, and a stale flag when the text is more than about 6 months old. Unknown ids return item: null. This tool gives general information only - it never asks for personal details and never decides eligibility; hand the user the canada.ca link for the official rules.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: 'Item id - from list_family_benefits_info' },
        locale: BENEFIT_LOCALE_PROPERTY,
      },
      required: ['id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        item: {
          ...FAMILY_BENEFIT_ITEM_SCHEMA,
          type: ['object', 'null'],
          description: 'The requested item, or null when the id is unknown or the account is outside Canada',
        },
      },
      required: ['item'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'Get Family Benefit Info',
    },
  },

  // --- Public directory and info tools (#5450) ---
  // Anonymous, read-only lookups over the opt-in public school directory
  // and curated static content. They carry no personal data, need no
  // account and no subscription, and are the only tools an unauthenticated
  // caller sees in tools/list. A school appears only because its
  // coordinators opted in to the public listing.
  {
    name: 'find_school',
    title: 'Find School',
    description:
      'Read-only lookup with no side effects - safe to call repeatedly. Works without an account. Searches the public directory of schools whose coordinators opted in to be listed publicly - it never returns a school that has not opted in. Returns up to 30 matching schools with slug, name, city, province, country, district, category and grade range. Use the slug with school_profile or public_school_events.',
    inputSchema: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          minLength: 2,
          maxLength: 100,
          description: 'School name or city to search for (at least 2 characters)',
        },
        province: {
          type: 'string',
          minLength: 2,
          maxLength: 5,
          description: 'Optional province or state filter (for example AB, BC, ON)',
        },
        country: {
          type: 'string',
          enum: ['ca', 'us', 'mx'],
          description: "Deployment country to search - 'ca' (default), 'us' or 'mx'",
        },
      },
      required: ['q'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        schools: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              slug: { type: 'string', description: 'School slug - pass it to school_profile or public_school_events' },
              name: { type: ['string', 'null'], description: 'School name' },
              city: { type: ['string', 'null'], description: 'City' },
              province: { type: ['string', 'null'], description: 'Province or state code' },
              country: { type: ['string', 'null'], description: 'Country code' },
              district: { type: ['string', 'null'], description: 'School district' },
              school_category: { type: ['string', 'null'], description: 'School category' },
              min_grade: { type: ['string', 'number', 'null'], description: 'Lowest grade served' },
              max_grade: { type: ['string', 'number', 'null'], description: 'Highest grade served' },
            },
            required: ['slug'],
          },
          description: 'Matching opted-in schools, sorted by name; empty when none match',
        },
      },
      required: ['schools'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      title: 'Find School',
    },
  },
  {
    name: 'school_profile',
    title: 'School Profile',
    description:
      'Read-only lookup with no side effects - safe to call repeatedly. Works without an account. Returns the public profile of one school that opted in to the public directory: name, address, city, province, postal code, district, school category, timezone, website, logo and grade range. Slugs come from find_school. A school that has not opted in - or does not exist - returns NOT_FOUND.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', minLength: 1, maxLength: 200, description: 'School slug from find_school' },
        country: {
          type: 'string',
          enum: ['ca', 'us', 'mx'],
          description: "Deployment country of the school - 'ca' (default), 'us' or 'mx'",
        },
      },
      required: ['slug'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'School slug' },
        name: { type: ['string', 'null'], description: 'School name' },
        address: { type: ['string', 'null'], description: 'Street address' },
        city: { type: ['string', 'null'], description: 'City' },
        province: { type: ['string', 'null'], description: 'Province or state code' },
        country: { type: ['string', 'null'], description: 'Country code' },
        postal_code: { type: ['string', 'null'], description: 'Postal or ZIP code' },
        district: { type: ['string', 'null'], description: 'School district' },
        authority_id: { type: ['string', 'null'], description: 'School authority identifier' },
        school_category: { type: ['string', 'null'], description: 'School category' },
        timezone: { type: ['string', 'null'], description: 'School timezone' },
        website_url: { type: ['string', 'null'], description: 'School website URL' },
        logo_url: { type: ['string', 'null'], description: 'School logo URL' },
        min_grade: { type: ['string', 'number', 'null'], description: 'Lowest grade served' },
        max_grade: { type: ['string', 'number', 'null'], description: 'Highest grade served' },
        is_active: { type: ['boolean', 'null'], description: 'Whether the school listing is active' },
      },
      required: ['slug'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      title: 'School Profile',
    },
  },
  {
    name: 'public_school_events',
    title: 'Public School Events',
    description:
      'Read-only lookup with no side effects - safe to call repeatedly. Works without an account. Returns upcoming public events of one school that opted in to the public directory - only events the school marked public are listed. Filter by date range with start/end (YYYY-MM-DD) and cap the result with limit (1-100, default 100). Slugs come from find_school. A school that has not opted in returns NOT_FOUND.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', minLength: 1, maxLength: 200, description: 'School slug from find_school' },
        start: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Optional first event date to include, YYYY-MM-DD',
        },
        end: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Optional last event date to include, YYYY-MM-DD',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum number of events to return (default 100)',
        },
        country: {
          type: 'string',
          enum: ['ca', 'us', 'mx'],
          description: "Deployment country of the school - 'ca' (default), 'us' or 'mx'",
        },
      },
      required: ['slug'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        events: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: ['string', 'number', 'null'], description: 'Event id' },
              name: { type: ['string', 'null'], description: 'Event name' },
              eventDate: { type: ['string', 'null'], description: 'Event date, YYYY-MM-DD' },
              startsAt: { type: ['string', 'null'], description: 'Start time' },
              endsAt: { type: ['string', 'null'], description: 'End time' },
              location: { type: ['string', 'null'], description: 'Event location' },
              isClosed: { type: ['boolean', 'null'], description: 'Whether the event is closed to the public' },
            },
            required: ['id'],
          },
          description: 'Public events ordered by date then start time; empty when none match',
        },
      },
      required: ['events'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      title: 'Public School Events',
    },
  },
  {
    name: 'school_food_programs',
    title: 'School Food Programs',
    description:
      'Read-only lookup with no side effects - safe to call repeatedly. Works without an account. Returns curated, sourced notes on government school food and nutrition programs for families - currently the Alberta School Nutrition Program and the Alberta Nutrition Guidelines for Children and Youth. Filter by country and province; each item carries its official sourceUrl, the date it was verified (asOf) and a stale flag when the text is more than about 6 months old. Program facts are published in English and French; other locales get the English text. This tool gives general information only - it never asks for personal details and never decides eligibility; hand the user the source link for the official rules.',
    inputSchema: {
      type: 'object',
      properties: {
        country: {
          type: 'string',
          enum: ['ca', 'us', 'mx'],
          description: "Country to look up - 'ca' (default), 'us' or 'mx'",
        },
        province: {
          type: 'string',
          minLength: 2,
          maxLength: 5,
          description: 'Optional province or state filter (for example AB, BC, ON)',
        },
        locale: {
          type: 'string',
          enum: ['en', 'fr', 'es', 'zh', 'ar', 'hi', 'pa', 'tl', 'ur'],
          description:
            "Language of the returned text - 'en' (default), 'fr', 'es', 'zh', 'ar', 'hi', 'pa', 'tl' or 'ur'",
        },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        locale: { type: 'string', description: 'Locale the item text was served in' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Stable item id' },
              heading: { type: 'string', description: 'Program name' },
              summary: { type: 'string', description: 'Short plain-language summary of the program' },
              provinces: {
                type: 'array',
                items: { type: 'string' },
                description: 'Province codes the program applies to',
              },
              sourceUrl: {
                type: 'string',
                description: 'Official page the facts were verified against - always hand this link to the user',
              },
              asOf: {
                type: 'string',
                description: 'ISO date (YYYY-MM-DD) the text was last verified against the source page',
              },
              stale: {
                type: 'boolean',
                description: 'True when asOf is more than about 6 months old - tell the user to check the source page',
              },
            },
            required: ['id', 'heading', 'summary', 'provinces', 'sourceUrl', 'asOf', 'stale'],
          },
          description: 'Program info items matching the filters; empty when none apply',
        },
      },
      required: ['locale', 'items'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'School Food Programs',
    },
  },
  {
    name: 'how_to_join',
    title: 'How to Join Paxaver',
    description:
      'Read-only lookup with no side effects - safe to call repeatedly. Works without an account. Returns a short step-by-step guide to joining Paxaver - as a parent (order lunch, manage students, events, programs, wallet) or as a PAC volunteer (help run the parent advisory council). Available in English, French, Spanish, Chinese, Arabic, Hindi, Punjabi, Tagalog and Urdu. Every guide links to the official Paxaver site for the region of the caller.',
    inputSchema: {
      type: 'object',
      properties: {
        locale: {
          type: 'string',
          enum: ['en', 'fr', 'es', 'zh', 'ar', 'hi', 'pa', 'tl', 'ur'],
          description: "Language of the guide - 'en', 'fr', 'es', 'zh', 'ar', 'hi', 'pa', 'tl' or 'ur'",
        },
        topic: {
          type: 'string',
          enum: ['parent', 'pac'],
          description: "Guide topic - 'parent' (default) for families or 'pac' for parent committee volunteers",
        },
        country: {
          type: 'string',
          enum: ['ca', 'us', 'mx'],
          description: "Region of the Paxaver site the guide points to - 'ca' (default), 'us' or 'mx'",
        },
      },
      required: ['locale'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        locale: { type: 'string', description: 'Locale the guide was served in' },
        topic: { type: 'string', description: 'Guide topic that was served' },
        country: { type: 'string', description: 'Region the guide points to' },
        siteUrl: { type: 'string', description: 'Official Paxaver site for that region' },
        heading: { type: 'string', description: 'Guide title' },
        summary: { type: 'string', description: 'One-line summary of what joining Paxaver gives you' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              heading: { type: 'string', description: 'Step title' },
              text: { type: 'string', description: 'What to do in this step' },
            },
            required: ['heading', 'text'],
          },
          description: 'Ordered steps to join Paxaver',
        },
        sourceUrl: { type: 'string', description: 'Official Paxaver site the guide was verified against' },
        asOf: {
          type: 'string',
          description: 'ISO date (YYYY-MM-DD) the guide text was last verified',
        },
        stale: {
          type: 'boolean',
          description: 'True when asOf is more than about 6 months old',
        },
      },
      required: ['locale', 'topic', 'country', 'siteUrl', 'heading', 'summary', 'steps', 'sourceUrl', 'asOf', 'stale'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
      title: 'How to Join Paxaver',
    },
  },
];

/**
 * Guided-flow contract (#3682): every write tool tells the model to
 * collect required inputs one at a time and confirm with the user before
 * calling. sign_out is excluded — it is a session escape hatch with no
 * user-supplied inputs.
 */
const WRITE_FLOW_GUIDANCE =
  ' Collect each required input one at a time and confirm the details with the user before calling.';

/**
 * Optional `request_id` on every write tool that takes user input. It names
 * one operation: a retry with the same value is not a second write, and a
 * new value is a new one (see makeIdempotencyKey). Backend bodies are built
 * from named fields, so it is never forwarded.
 */
const REQUEST_ID_PROPERTY = {
  type: 'string',
  minLength: 1,
  maxLength: 128,
  description:
    'Optional. Names this write. Reuse the same value when retrying the same operation so it is not performed twice; use a new value for a deliberate new operation.',
};

/**
 * Confirmed-state block on every write tool's result (#5099): `id` is the
 * backend operation id when the write started a tracked operation (the
 * school publish run), `status` is the state the server confirmed, and
 * `confirmed` is false only while the outcome is still open. The
 * dispatcher adds it to every mutating tool result; sign_out is exempt.
 */
const OPERATION_RESULT_PROPERTY = {
  type: 'object',
  properties: {
    id: {
      type: 'string',
      description:
        'Backend operation ID when the write started a tracked operation - pass it to the matching status tool (for example get_publish_status)',
    },
    status: {
      type: 'string',
      enum: ['pending', 'completed', 'failed', 'awaiting_confirmation'],
      description:
        'pending while the operation continues in the background, completed or failed once the server confirmed the outcome, awaiting_confirmation while a charge waits for approval',
    },
    confirmed: {
      type: 'boolean',
      description:
        'True when the server confirmed a final state (completed or failed); false while the outcome is still open',
    },
  },
  required: ['status', 'confirmed'],
  description: 'Confirmed state of this write, reported by the server',
} as const;

// A write tool is one annotated readOnlyHint: false (sign_out takes no input).
const isWriteTool = (tool: ToolDefinition) => tool.annotations?.readOnlyHint === false && tool.name !== 'sign_out';

export const ALL_TOOLS: ToolDefinition[] = TOOL_DEFINITIONS.map((tool) => {
  if (!isWriteTool(tool)) return tool;
  return {
    ...tool,
    description: `${tool.description}${WRITE_FLOW_GUIDANCE}`,
    inputSchema: {
      ...tool.inputSchema,
      properties: { ...tool.inputSchema.properties, request_id: REQUEST_ID_PROPERTY },
    },
    // The dispatcher attaches `operation` to every mutating result
    // (dispatch.ts shapeToolResult), so the advertised contract declares it.
    outputSchema: tool.outputSchema
      ? {
          ...tool.outputSchema,
          properties: { ...tool.outputSchema.properties, operation: OPERATION_RESULT_PROPERTY },
          required: [...new Set([...(tool.outputSchema.required ?? []), 'operation'])],
        }
      : tool.outputSchema,
  };
});

// --- Prompts (predefined templates) ---
export const ALL_PROMPTS: PromptDefinition[] = [
  {
    name: 'daily_lunch_menu',
    description: 'Show today lunch menu for the school.',
    message: () =>
      "Show me today's lunch menu for my school on Paxaver. Call get_lunch_menu and summarize the orderable items with their menu_item_id values and choice groups - mention which groups are required. If I ask for another day, pass 'date' (YYYY-MM-DD) or 'month' (YYYY-MM).",
  },
  {
    name: 'wallet_balance',
    description: 'Check the current wallet balance.',
    message: () =>
      'Check my Paxaver wallet balance. Call get_my_wallet_balance and report the spendable balance and currency. If the balance is low, remind me that top-up happens in the Paxaver panel.',
  },
  {
    name: 'upcoming_events',
    description: 'List upcoming events at the school.',
    message: () =>
      'List the upcoming events at my school on Paxaver. Call list_school_events and summarize the name, date and signup or volunteer options of each. Offer to register me with register_for_event or sign me up for a shift with sign_up_for_volunteer_shift.',
  },
  {
    name: 'lunch_order_helper',
    description:
      'Guide the user through ordering lunch for a student: get_lunch_menu, then create_lunch_order_draft, review, then pay_lunch_order_draft.',
    message: (args) => {
      const name = typeof args.student_name === 'string' ? args.student_name.trim() : '';
      const forWhom = name ? ` for ${name}` : ' for my student';
      return (
        `Help me order lunch${forWhom} on Paxaver. Call get_my_context to find the right student_id, ` +
        'then get_lunch_menu and show me the orderable items with their menu_item_id values and choice groups. ' +
        'Ask me for each required input one at a time — never collect several pieces of information in one question. ' +
        'When an item has choice groups, ask me for each required group one at a time and offer the optional ones. ' +
        'After I pick items and choices, call create_lunch_order_draft with the chosen items (selected_choices ' +
        'for the picks) and menu_date, show me the draft, its choices and its total for review, and call ' +
        'pay_lunch_order_draft only after I confirm. Confirm with me before every write — drafts, payments, ' +
        'changes and cancellations, not only the step that charges money.'
      );
    },
    arguments: [
      {
        name: 'student_name',
        description: 'The student name to order lunch for.',
        required: false,
      },
    ],
  },
];
