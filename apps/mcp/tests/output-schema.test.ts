/**
 * Output-schema contract: every tool advertised by tools/list that declares an
 * outputSchema must return a structuredContent object that validates against
 * that schema. MCP requires structuredContent to be an object, so a bare array
 * (for example a list route that forwards `data` unwrapped) fails here.
 *
 * Each tool is called over JSON-RPC with generated arguments. The mocked
 * backend answers list routes with the bare-array or envelope shapes the real
 * backend returns; every other route uses the default mock body.
 */

import { describe, it, expect, vi } from 'vitest';
import Ajv from 'ajv';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, TEST_ENV, makeToken, mockBackend } from './jwt-auth.js';

type Json = Record<string, unknown>;

interface ToolEntry {
  name: string;
  inputSchema: { properties: Record<string, Json>; required?: string[] };
  outputSchema?: Json;
}

// Backend GET routes that return a list. Shapes follow the backend: a bare
// `data` array, or an object envelope where the MCP adapter reads a field.
// Flags are SQLite integers (0/1), nullable columns are null, and JSON
// columns are parsed (ingredients is an array), as the live backend returns.
const LIST_FIXTURES: Array<[RegExp, unknown]> = [
  [
    /^\/api\/lunch\/orders$/,
    [
      {
        id: 'order-1',
        studentId: 'student-1',
        restaurantId: null,
        menuItemId: null,
        menuDate: '2026-11-02',
        quantity: 1,
        unitPriceCents: 550,
        totalCents: 550,
        status: 'paid',
        paymentStatus: 'paid',
        paymentMethod: null,
        notes: null,
        createdAt: '2026-11-01T10:00:00Z',
        createdByUserId: 'user-1',
        studentName: 'Fixture Student',
        menuItemName: 'Fixture item',
        menuItemDescription: null,
        ingredients: [],
        dietaryTags: [],
        restaurantName: null,
        schoolDestinationId: null,
        deliveryLabel: null,
      },
    ],
  ],
  [
    /^\/api\/events$/,
    [
      {
        id: 'event-1',
        name: 'Fixture event',
        eventDate: '2026-11-05',
        startsAt: null,
        endsAt: null,
        location: null,
        isClosed: 0,
        status: 'open',
      },
    ],
  ],
  [
    /^\/api\/notifications$/,
    [{ id: 'notification-1', category: 'shift_reminder', title: 'Fixture', body: '', status: 'sent' }],
  ],
  [
    /^\/api\/events\/tickets\/mine$/,
    [
      {
        id: 'ticket-1',
        eventId: 'event-1',
        quantity: 1,
        totalCents: 0,
        status: 'paid',
        createdAt: '2026-11-01T10:00:00Z',
        eventName: 'Fixture event',
        eventDate: '2026-11-20',
        startsAt: null,
        endsAt: null,
        location: null,
        checkedInAt: null,
      },
    ],
  ],
  [
    /^\/api\/volunteers\/my-signups$/,
    [
      {
        id: 'signup-1',
        shiftId: 'shift-1',
        status: 'signed_up',
        notes: null,
        checkedInAt: null,
        createdAt: '2026-11-01T10:00:00Z',
        shiftTitle: 'Fixture shift',
        shiftDate: '2026-11-20',
        startTime: '09:00',
        endTime: '11:00',
        eventId: 'event-1',
        eventName: 'Fixture event',
        eventLocation: null,
      },
    ],
  ],
  // Staff volunteer list and coordinator requests (admin routes added on
  // main); rows carry the SELECT columns the routes return.
  [
    /^\/api\/volunteers\/signups$/,
    [
      {
        id: 'signup-1',
        shiftId: 'shift-1',
        userId: 'user-x',
        status: 'signed_up',
        notes: 'internal note',
        checkedInAt: null,
        createdAt: '2026-11-01T10:00:00Z',
        shiftTitle: 'Fixture shift',
        shiftDate: '2026-11-05',
        startTime: '08:00',
        endTime: '10:00',
        volunteerName: 'Ada Fixture',
      },
    ],
  ],
  [
    /^\/api\/volunteers\/requests$/,
    [
      {
        id: 'req-1',
        userId: 'user-x',
        userTenantId: 'user-ca',
        eventId: 'event-1',
        eventName: 'Fixture event',
        status: 'pending',
        createdAt: '2026-11-01T10:00:00Z',
        shiftTitle: 'Fixture shift',
        shiftDate: '2026-11-05',
        startTime: '08:00',
        endTime: '10:00',
        volunteerName: 'Ada Fixture',
      },
    ],
  ],
  // Daily menu: the row carries every key the backend SELECT and mapper set
  // (apps/backend lib/daily-menu.ts); isItemAvailable arrives as 0/1.
  [
    /^\/api\/schools\/[^/]+\/menu\/daily$/,
    {
      items: [
        {
          id: 'dm-1',
          availableQty: 10,
          notes: null,
          orderDeadlineUtc: null,
          menuItemId: 'item-1',
          name: 'Fixture item',
          description: null,
          imageUrl: null,
          calories: null,
          sortOrder: 1,
          dailySortOrder: 1,
          restaurantName: 'Fixture kitchen',
          priceCents: 550,
          isItemAvailable: 1,
          itemType: 'meal',
          toppings: [],
          dietaryTags: [],
          choiceGroups: [],
          isCombo: 0,
          combo: null,
        },
      ],
      orderingWindow: { minLeadDays: 1, minDate: '2026-11-01', maxDate: null, orderingPaused: false },
    },
  ],
  // register_for_program reads the fee before it registers (#4634); the
  // fixture id matches the 'fixture-1' string sampleArgs generates, and a
  // free program needs no charge confirmation.
  [
    /^\/api\/programs$/,
    [
      {
        id: 'fixture-1',
        schoolSlug: 'test-school',
        name: 'Fixture program',
        description: null,
        programType: 'enrichment',
        startDate: null,
        endDate: null,
        priceCents: 0,
        capacity: null,
        enrolled: 0,
      },
    ],
  ],
  [
    /^\/api\/programs\/registrations$/,
    [
      {
        id: 'reg-1',
        programId: 'program-1',
        programName: 'Fixture program',
        studentId: 'student-1',
        studentName: 'Ada Fixture',
        status: 'registered',
        amountCents: 500,
        paymentStatus: 'paid',
        paymentMethod: 'wallet',
        paidAt: '2026-11-01T10:05:00Z',
        notes: null,
        createdAt: '2026-11-01T10:00:00Z',
      },
      {
        id: 'reg-2',
        programId: 'program-1',
        programName: 'Fixture program',
        studentId: null,
        studentName: null,
        status: 'registered',
        amountCents: 0,
        paymentStatus: 'not_required',
        paymentMethod: null,
        paidAt: null,
        notes: null,
        createdAt: '2026-11-01T11:00:00Z',
      },
      {
        // A row written before program payments (#4634): payment fields are null.
        id: 'reg-3',
        programId: 'program-1',
        programName: 'Fixture program',
        studentId: 'student-1',
        studentName: 'Ada Fixture',
        status: 'waitlist',
        amountCents: 500,
        paymentStatus: null,
        paymentMethod: null,
        paidAt: null,
        notes: null,
        createdAt: '2026-10-15T09:00:00Z',
      },
    ],
  ],
  // list_pending_approvals: the backend returns success(approvals) — a
  // {success:true, data:[...]} envelope the adapter wraps under `approvals`.
  [
    /^\/api\/wallet\/schools\/[^/]+\/wallet\/approvals$/,
    [
      {
        id: 'ap-1',
        transactionType: 'cash_in',
        amountCents: 5000,
        description: 'Fixture cash-in',
        status: 'pending',
        requestedAt: '2026-11-01T10:00:00Z',
        requesterName: 'Ada Fixture',
        targetName: 'Sam Fixture',
        requesterIsCaller: false,
        targetIsCaller: false,
        callerIsItemTarget: false,
        itemCount: 1,
        items: [{ amountCents: 5000, note: null, targetName: 'Sam Fixture' }],
        treasurerConfirmed: false,
        coordinatorConfirmed: false,
        treasurerConfirmerName: null,
        coordinatorConfirmerName: null,
        requestedByUserId: 'user-hidden-1',
        targetUserId: 'user-hidden-2',
      },
    ],
  ],
  [
    /^\/api\/schools\/[^/]+\/restaurants$/,
    [{ restaurantId: 'restaurant-1', name: 'Fixture kitchen', description: null, isActive: 1, logoUrl: null }],
  ],
  // GET /api/schools/:slug/publish/operations/:id — the publish operation
  // row in the camelCase shape the backend returns (#5099).
  [
    /^\/api\/schools\/[^/]+\/publish\/operations\/[^/]+$/,
    {
      operationId: 'op-1',
      schoolSlug: 'test-school',
      day: '2026-11-02',
      status: 'succeeded',
      attempts: 1,
      steps: {
        reports: { status: 'ok', result: { generated: 1, errors: [] } },
        labels: { status: 'ok', result: { marked: 0 } },
        cleanup: { status: 'ok', result: { cancelled: 0 } },
        calendar: { status: 'ok', result: { events: 0, menuDays: 0, cdnMonths: 0 } },
        caches: { status: 'ok', result: { userCalendarsInvalidated: 0 } },
      },
      createdAt: '2026-11-02T10:00:00Z',
      updatedAt: '2026-11-02T10:01:00Z',
    },
  ],
  [
    /^\/api\/schools\/[^/]+\/reconciliation$/,
    {
      month: '2026-11',
      daily: [
        {
          date: '2026-11-02',
          revenueCents: 1250,
          programRevenueCents: 0,
          vendorCostCents: 400,
          cardFeeCents: 40,
          orderCount: 2,
          donationCents: 0,
          netProfitCents: 810,
        },
      ],
      totals: {
        revenueCents: 1250,
        programRevenueCents: 0,
        refundCents: 0,
        vendorCostCents: 400,
        cardFeeCents: 40,
        platformFeeCents: 0,
        donationCents: 0,
        donationRefundCents: 0,
        netProfitCents: 810,
      },
    },
  ],
  [
    /^\/api\/schools\/[^/]+\/sales-stats$/,
    {
      date: '2026-11-02',
      totalOrders: 2,
      totalRevenueCents: 1250,
      itemsSold: 3,
      studentCount: 2,
      itemBreakdown: [{ name: 'Fixture pizza', restaurant: 'Fixture kitchen', quantity: 3, revenueCents: 1250 }],
      classBreakdown: [{ className: null, orderCount: 2, revenueCents: 1250 }],
    },
  ],
  [
    /^\/api\/exports\/meal-counts$/,
    {
      date: '2026-11-02',
      items: [{ restaurantName: 'Fixture kitchen', menuItemName: 'Fixture pizza', totalQuantity: 3 }],
    },
  ],
  [
    /^\/api\/fundraising$/,
    [
      {
        id: 'camp-1',
        schoolSlug: 'test-school',
        name: 'Fixture campaign',
        description: null,
        goalCents: 50000,
        markupPercent: 10,
        raisedCents: 12500,
        startDate: null,
        endDate: null,
        isActive: 1,
        createdAt: '2026-11-01T10:00:00Z',
      },
    ],
  ],
  [
    /^\/api\/schools\/[^/]+\/menu\/daily\/calendar$/,
    // copy_menu_month reads the menu calendar; an empty calendar yields
    // an empty (but schema-valid) copy.
    {
      calendar: {},
      closedDays: {},
      orderingWindow: {
        minLeadDays: 0,
        minDate: null,
        maxDate: null,
        orderingPaused: false,
        timezone: 'America/Toronto',
      },
    },
  ],
  [
    /^\/api\/restaurants\/[^/]+\/items$/,
    [
      {
        id: 'item-1',
        name: 'Fixture pizza',
        description: null,
        priceCents: 550,
        costCents: null,
        isActive: 1,
        isAvailable: 1,
        calories: null,
        ingredients: [],
      },
    ],
  ],
  [
    /^\/api\/sports\/meets$/,
    [
      {
        id: 'meet-1',
        name: 'Fixture sports day',
        status: 'open',
        eventId: null,
        publishedAt: '2026-11-01T10:00:00Z',
        createdAt: '2026-11-01T09:00:00Z',
        teamCount: 4,
        participantCount: 40,
        activityCount: 6,
      },
    ],
  ],
  // Event contributions (#4623): booths and items carry the SELECT columns
  // from events-repository.ts; the parent view adds the caller's pledges,
  // the staff roster adds every pledge with the pledger's name.
  [
    /^\/api\/events\/[^/]+\/contributions\/manage$/,
    {
      booths: [{ id: 'booth-1', name: 'Fixture booth', sortOrder: 0, status: 'active' }],
      items: [
        {
          id: 'item-1',
          boothId: 'booth-1',
          name: 'Fixture item',
          description: null,
          unit: 'item',
          quantityNeeded: 10,
          pledgedQty: 2,
          sortOrder: 0,
          status: 'open',
          pledges: [
            {
              id: 'pledge-1',
              itemId: 'item-1',
              userId: 'user-2',
              quantity: 2,
              note: null,
              status: 'pledged',
              pledgerName: 'Fixture Parent',
              createdAt: '2026-11-01T10:00:00Z',
              updatedAt: '2026-11-01T10:00:00Z',
            },
          ],
        },
      ],
    },
  ],
  [
    /^\/api\/events\/[^/]+\/contributions$/,
    {
      booths: [{ id: 'booth-1', name: 'Fixture booth', sortOrder: 0, status: 'active' }],
      items: [
        {
          id: 'item-1',
          boothId: 'booth-1',
          name: 'Fixture item',
          description: null,
          unit: 'item',
          quantityNeeded: 10,
          pledgedQty: 2,
          sortOrder: 0,
          status: 'open',
        },
      ],
      myPledges: [
        {
          id: 'pledge-1',
          itemId: 'item-1',
          quantity: 2,
          note: null,
          status: 'pledged',
          createdAt: '2026-11-01T10:00:00Z',
          updatedAt: '2026-11-01T10:00:00Z',
        },
      ],
    },
  ],
  [
    /^\/api\/sports\/meets\/[^/]+\/board$/,
    {
      meet: { id: 'meet-1', name: 'Fixture sports day', status: 'open', eventId: null },
      teams: [{ id: 'team-1', name: 'Fixture team', kind: 'class', pointsTotal: 12 }],
      activities: [
        {
          id: 'act-1',
          name: 'Sprint',
          type: 'race',
          scoring: 'placing',
          startsAt: null,
          venue: null,
          results: [
            {
              id: 'res-1',
              place: 1,
              scoreValue: null,
              points: 5,
              participant: {
                id: 'part-1',
                studentId: 'student-1',
                teamId: 'team-1',
                bibNumber: '7',
                isGuest: false,
                displayName: 'Ada F.',
              },
              team: null,
            },
            {
              id: 'res-2',
              place: null,
              scoreValue: '12.4',
              points: null,
              participant: null,
              team: { id: 'team-1', name: 'Fixture team' },
            },
          ],
        },
      ],
    },
  ],
  // Anonymous public school directory (#5450): the adapter unwraps the
  // { success, data } envelope, so fixtures carry the inner `data` shapes.
  [
    /^\/api\/public\/schools\/search$/,
    {
      schools: [
        {
          slug: 'fixture-school',
          name: 'Fixture School',
          city: 'Testville',
          province: 'ab',
          country: 'ca',
          district: 'Fixture District',
          school_category: 'public',
          min_grade: 'K',
          max_grade: '12',
        },
      ],
    },
  ],
  [
    /^\/api\/public\/schools\/[^/]+\/events$/,
    {
      events: [
        {
          id: 'evt-1',
          name: 'Fixture event',
          eventDate: '2026-11-20',
          startsAt: '18:30',
          endsAt: '20:00',
          location: 'Gymnasium',
          isClosed: 0,
        },
      ],
    },
  ],
  [
    /^\/api\/public\/schools\/[^/]+$/,
    {
      slug: 'fixture-school',
      name: 'Fixture School',
      address: '1 Fixture Road',
      city: 'Testville',
      province: 'ab',
      country: 'ca',
      postal_code: 'T2P 1A1',
      district: 'Fixture District',
      authority_id: 'CBE',
      school_category: 'public',
      timezone: 'America/Edmonton',
      website_url: 'https://example.edu',
      logo_url: null,
      min_grade: 'K',
      max_grade: '12',
      is_active: 1,
    },
  ],
  // Clubs (#5538): rows carry the sensitive fields the backend emits
  // (payerUserId, stripe/checkout internals, birthYear, createdByUserId)
  // so the adapter's allowlist mappers are exercised.
  [
    /^\/api\/users\/me\/org-members$/,
    [
      {
        id: 'member-1',
        schoolSlug: 'fixture-1',
        firstName: 'Fixture',
        lastName: 'Member',
        knownAs: null,
        role: 'player',
        isMinor: true,
        status: 'active',
        relationship: 'guardian',
        orgSlug: 'fixture-1',
        birthdate: '2015-01-01',
        email: 'hidden@example.com',
        createdAt: '2026-09-01T10:00:00Z',
        updatedAt: '2026-09-01T10:00:00Z',
      },
    ],
  ],
  [
    /^\/api\/orgs\/[^/]+\/members$/,
    {
      members: [
        {
          id: 'member-1',
          schoolSlug: 'fixture-1',
          firstName: 'Fixture',
          lastName: 'Member',
          knownAs: null,
          role: 'player',
          isMinor: true,
          status: 'active',
          birthdate: '2015-01-01',
          createdAt: '2026-09-01T10:00:00Z',
          updatedAt: '2026-09-01T10:00:00Z',
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    },
  ],
  [
    /^\/api\/orgs\/[^/]+\/seasons\/[^/]+\/registrations$/,
    [
      {
        id: 'reg-1',
        seasonId: 'season-1',
        memberId: 'member-1',
        memberName: 'Fixture Member',
        payerUserId: 'user-9',
        status: 'registered',
        amountCents: 15000,
        paymentStatus: 'paid',
        paymentMethod: 'wallet',
        stripePaymentIntentId: 'pi_fixture',
        stripeCheckoutSessionId: 'cs_fixture',
        aidCodeId: 'aid-1',
        checkoutExpiresAt: '2026-09-02T10:00:00Z',
        paidAt: '2026-09-01T11:00:00Z',
        notes: null,
        siblingDiscountCents: 0,
        aidDiscountCents: 0,
        instalmentCount: null,
        instalmentIntervalDays: null,
        createdAt: '2026-09-01T10:00:00Z',
        updatedAt: '2026-09-01T11:00:00Z',
      },
    ],
  ],
  [
    /^\/api\/orgs\/[^/]+\/seasons$/,
    [
      {
        id: 'season-1',
        schoolSlug: 'fixture-1',
        name: 'Fixture season',
        description: null,
        startDate: '2026-09-01',
        endDate: '2027-06-30',
        priceCents: 15000,
        capacity: 20,
        enrolledCount: 1,
        siblingDiscountPercent: 10,
        isActive: true,
        createdAt: '2026-09-01T10:00:00Z',
        updatedAt: '2026-09-01T10:00:00Z',
        registrations: [
          {
            id: 'reg-1',
            seasonId: 'season-1',
            memberId: 'member-1',
            memberName: 'Fixture Member',
            payerUserId: 'user-9',
            status: 'registered',
            amountCents: 15000,
            paymentStatus: 'paid',
            paymentMethod: 'wallet',
            stripePaymentIntentId: 'pi_fixture',
            stripeCheckoutSessionId: 'cs_fixture',
            aidCodeId: 'aid-1',
            checkoutExpiresAt: '2026-09-02T10:00:00Z',
            paidAt: '2026-09-01T11:00:00Z',
            notes: null,
            siblingDiscountCents: 0,
            aidDiscountCents: 0,
            instalmentCount: null,
            instalmentIntervalDays: null,
            createdAt: '2026-09-01T10:00:00Z',
            updatedAt: '2026-09-01T11:00:00Z',
          },
        ],
      },
    ],
  ],
  [
    /^\/api\/orgs\/[^/]+\/seasons\/[^/]+\/teams$/,
    [
      {
        id: 'team-1',
        schoolSlug: 'fixture-1',
        seasonId: 'season-1',
        name: 'Fixture team',
        sortOrder: 0,
        staff: [
          {
            id: 'staff-1',
            teamId: 'team-1',
            memberId: 'member-2',
            role: 'coach',
            memberName: 'Coach Fixture',
            userId: 'user-8',
            createdAt: '2026-09-01T10:00:00Z',
          },
        ],
        rosterCount: 1,
        createdAt: '2026-09-01T10:00:00Z',
        updatedAt: '2026-09-01T10:00:00Z',
      },
    ],
  ],
  [
    /^\/api\/orgs\/[^/]+\/teams\/[^/]+$/,
    {
      id: 'team-1',
      schoolSlug: 'fixture-1',
      seasonId: 'season-1',
      name: 'Fixture team',
      sortOrder: 0,
      staff: [
        {
          id: 'staff-1',
          teamId: 'team-1',
          memberId: 'member-2',
          role: 'coach',
          memberName: 'Coach Fixture',
          createdAt: '2026-09-01T10:00:00Z',
        },
      ],
      rosterCount: 1,
      createdAt: '2026-09-01T10:00:00Z',
      updatedAt: '2026-09-01T10:00:00Z',
      roster: [
        {
          id: 'roster-1',
          teamId: 'team-1',
          seasonId: 'season-1',
          registrationId: 'reg-1',
          memberId: 'member-1',
          playerNumber: '7',
          registrationStatus: 'registered',
          memberName: 'Fixture Member',
          member: {
            id: 'member-1',
            firstName: 'Fixture',
            lastName: 'Member',
            knownAs: null,
            role: 'player',
            isMinor: true,
            status: 'active',
            birthdate: '2015-01-01',
          },
          createdAt: '2026-09-01T10:00:00Z',
        },
      ],
    },
  ],
  [
    /^\/api\/orgs\/[^/]+\/fixtures\/[^/]+$/,
    {
      id: 'fixture-1',
      schoolSlug: 'fixture-1',
      teamId: 'team-1',
      seasonId: 'season-1',
      kind: 'game',
      title: 'Fixture game',
      fixtureDate: '2026-10-10',
      startsAt: '10:00',
      endsAt: '11:30',
      location: 'Fixture Field',
      opponent: 'Other Club',
      homeAway: 'home',
      status: 'scheduled',
      notes: null,
      createdByUserId: 'user-9',
      createdAt: '2026-09-01T10:00:00Z',
      updatedAt: '2026-09-01T10:00:00Z',
      teamName: 'Fixture team',
      rsvpCounts: { attending: 1, declined: 0, maybe: 0 },
      rsvps: [
        {
          memberId: 'member-1',
          status: 'attending',
          note: 'Family note',
          memberName: 'Fixture Member',
          respondedAt: '2026-09-02T10:00:00Z',
        },
      ],
    },
  ],
  [
    /^\/api\/orgs\/[^/]+\/fixtures$/,
    [
      {
        id: 'fixture-1',
        schoolSlug: 'fixture-1',
        teamId: 'team-1',
        seasonId: 'season-1',
        kind: 'practice',
        title: 'Fixture practice',
        fixtureDate: '2026-10-03',
        startsAt: '17:00',
        endsAt: '18:30',
        location: null,
        opponent: null,
        homeAway: null,
        status: 'scheduled',
        notes: null,
        createdByUserId: 'user-9',
        createdAt: '2026-09-01T10:00:00Z',
        updatedAt: '2026-09-01T10:00:00Z',
      },
    ],
  ],
  [
    /^\/api\/public\/orgs\/[^/]+\/races\/[^/]+\/results$/,
    {
      race: { id: 'race-1', name: 'Fixture race', raceDate: '2026-11-01', status: 'published' },
      results: [
        {
          bibNumber: 12,
          name: 'Fixture M.',
          category: 'Fixture cat',
          ageGroup: 'U12',
          chipTimeMs: 1800000,
          gunTimeMs: 1805000,
          placeOverall: 1,
          placeCategory: 1,
          birthYear: 2014,
          entryId: 'entry-1',
        },
      ],
    },
  ],
  [
    /^\/api\/orgs\/[^/]+\/races\/[^/]+\/entries$/,
    [
      {
        id: 'entry-1',
        raceId: 'race-1',
        memberId: 'member-1',
        categoryId: 'cat-1',
        ageGroupId: 'age-1',
        waveId: 'wave-1',
        birthYear: 2014,
        bibNumber: 12,
        status: 'registered',
        paymentStatus: 'paid',
        paymentMethod: 'card',
        amountCents: 2500,
        checkoutGroupId: 'cg-1',
        stripeCheckoutSessionId: 'cs_fixture',
        stripePaymentIntentId: 'pi_fixture',
        checkoutExpiresAt: '2026-10-01T10:00:00Z',
        payerUserId: 'user-9',
        paidAt: '2026-09-20T10:00:00Z',
        showNameOnPublicResults: true,
        createdAt: '2026-09-20T10:00:00Z',
        updatedAt: '2026-09-20T10:00:00Z',
        memberName: 'Fixture Member',
      },
    ],
  ],
  [
    /^\/api\/orgs\/[^/]+\/races\/[^/]+$/,
    {
      id: 'race-1',
      schoolSlug: 'fixture-1',
      seasonId: 'season-1',
      name: 'Fixture race',
      raceDate: '2026-11-01',
      startTime: '09:00',
      location: 'Fixture Park',
      status: 'published',
      registrationOpensAt: '2026-09-01',
      registrationClosesAt: '2026-10-15',
      waiverRequired: true,
      donationUrl: null,
      createdAt: '2026-09-01T10:00:00Z',
      updatedAt: '2026-09-01T10:00:00Z',
      categories: [{ id: 'cat-1', name: 'Fixture cat', distanceM: 5000, priceCents: 2500 }],
      ageGroups: [{ id: 'age-1', name: 'U12', birthYearMin: 2013, birthYearMax: 2014 }],
      waves: [{ id: 'wave-1', name: 'Wave 1', startAt: '09:00', capacity: 50 }],
      entries: [
        {
          id: 'entry-1',
          raceId: 'race-1',
          memberId: 'member-1',
          categoryId: 'cat-1',
          ageGroupId: 'age-1',
          waveId: 'wave-1',
          birthYear: 2014,
          bibNumber: 12,
          status: 'registered',
          paymentStatus: 'paid',
          paymentMethod: 'card',
          amountCents: 2500,
          checkoutGroupId: 'cg-1',
          stripeCheckoutSessionId: 'cs_fixture',
          stripePaymentIntentId: 'pi_fixture',
          checkoutExpiresAt: '2026-10-01T10:00:00Z',
          payerUserId: 'user-9',
          paidAt: '2026-09-20T10:00:00Z',
          showNameOnPublicResults: true,
          createdAt: '2026-09-20T10:00:00Z',
          updatedAt: '2026-09-20T10:00:00Z',
          memberName: 'Fixture Member',
        },
      ],
    },
  ],
  [
    /^\/api\/orgs\/[^/]+\/races$/,
    [
      {
        id: 'race-1',
        schoolSlug: 'fixture-1',
        seasonId: 'season-1',
        name: 'Fixture race',
        raceDate: '2026-11-01',
        startTime: '09:00',
        location: 'Fixture Park',
        status: 'published',
        registrationOpensAt: '2026-09-01',
        registrationClosesAt: '2026-10-15',
        waiverRequired: true,
        donationUrl: null,
        createdAt: '2026-09-01T10:00:00Z',
        updatedAt: '2026-09-01T10:00:00Z',
        categories: [],
        ageGroups: [],
        waves: [],
        entries: [],
      },
    ],
  ],
];

// GET /api/confirmations/:id answers the caller's own confirmation status
// (#5363); the adapter forwards the data envelope as-is.
const CONFIRMATION_STATUS = { status: 'pending', expiresAt: '2026-11-02T10:05:00Z' };

// Wallet history is an envelope: the adapter reads `data.transactions`.
const WALLET_TRANSACTIONS = {
  transactions: [
    {
      id: 'tx-1',
      type: 'debit',
      amountCents: -550,
      balanceBeforeCents: 1000,
      balanceAfterCents: 450,
      description: null,
      paymentMethod: 'wallet',
      status: 'completed',
      createdAt: '2026-11-01T10:00:00Z',
      updatedAt: '2026-11-01T10:00:00Z',
      schoolSlug: 'test-school',
      schoolName: 'Test School',
      currency: 'CAD',
    },
  ],
  pagination: { perPage: 20, nextCursor: null, hasMore: false },
};

const fixtureBackend = {
  async fetch(input: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof input === 'string' ? new Request(input, init) : input;
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/api/wallet/transactions') {
      return Response.json({ data: WALLET_TRANSACTIONS });
    }
    // Shape of the single-school balance read (apps/backend wallet/balance.ts).
    if (req.method === 'GET' && url.pathname === '/api/wallet/balance') {
      return Response.json({
        data: {
          balanceCents: 1250,
          balance: '$12.50',
          currency: 'CAD',
          schoolSlug: 'test-school',
          schoolName: 'Test School',
        },
      });
    }
    if (req.method === 'GET' && /^\/api\/confirmations\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: CONFIRMATION_STATUS });
    }
    // A free event: register_for_event reads the price before it registers
    // (#3805), and a free event needs no charge confirmation. The shape
    // follows getEventDetail plus the detail route's own keys.
    if (req.method === 'GET' && /^\/api\/events\/[^/]+\/detail$/.test(url.pathname)) {
      return Response.json({
        data: {
          id: 'event-1',
          schoolSlug: 'test-school',
          name: 'Fixture event',
          description: null,
          eventDate: '2026-11-20',
          startsAt: null,
          endsAt: null,
          location: null,
          maxCapacity: null,
          ticketPriceCents: 0,
          status: 'active',
          sold: 0,
          isClosed: 0,
          visibility: 'public',
          registrationOpen: true,
          shifts: [],
          mySignups: [],
          contributions: { booths: [], items: [] },
          myPledges: [],
        },
      });
    }
    // The attendee list route always sends its pagination envelope
    // (success(rows, { perPage, nextCursor, hasMore })).
    if (req.method === 'GET' && /^\/api\/events\/[^/]+\/tickets$/.test(url.pathname)) {
      return Response.json({
        data: [
          {
            id: 'ticket-1',
            eventId: 'event-1',
            firstName: 'Ada',
            lastName: 'Fixture',
            quantity: 1,
            status: 'paid',
            checkedInAt: null,
            email: 'hidden@example.com',
          },
        ],
        pagination: { perPage: 50, nextCursor: null, hasMore: false },
      });
    }
    // Write routes answer with the shapes their backend handlers return, so
    // the declared required keys are exercised by the contract test.
    if (req.method === 'POST' && /^\/api\/events\/[^/]+\/register$/.test(url.pathname)) {
      return Response.json({
        data: { id: 'ticket-1', eventId: 'event-1', quantity: 1, totalCents: 0, status: 'paid' },
      });
    }
    if (req.method === 'POST' && /^\/api\/events\/tickets\/[^/]+\/cancel$/.test(url.pathname)) {
      return Response.json({ data: { id: 'ticket-1', status: 'cancelled' } });
    }
    if (req.method === 'POST' && /^\/api\/events\/tickets\/[^/]+\/check-in$/.test(url.pathname)) {
      return Response.json({ data: { id: 'ticket-1', status: 'checked_in' } });
    }
    if (req.method === 'POST' && url.pathname === '/api/volunteers/signups') {
      return Response.json({ data: { id: 'signup-1', shiftId: 'shift-1', userId: 'user-1', status: 'signed_up' } });
    }
    if (req.method === 'POST' && /^\/api\/volunteers\/signups\/[^/]+\/cancel$/.test(url.pathname)) {
      return Response.json({ data: { id: 'signup-1', status: 'cancelled' } });
    }
    if (req.method === 'POST' && url.pathname === '/api/programs/registrations') {
      return Response.json({
        data: {
          id: 'reg-1',
          programId: 'fixture-1',
          status: 'registered',
          amountCents: 0,
          paymentStatus: 'not_required',
          paymentMethod: null,
        },
      });
    }
    if (req.method === 'POST' && /^\/api\/programs\/registrations\/[^/]+\/cancel$/.test(url.pathname)) {
      return Response.json({ data: { id: 'reg-1', status: 'cancelled' } });
    }
    if (req.method === 'POST' && /^\/api\/programs\/registrations\/[^/]+\/admit$/.test(url.pathname)) {
      return Response.json({ data: { id: 'reg-1', status: 'registered' } });
    }
    if (req.method === 'POST' && url.pathname === '/api/volunteers/shifts') {
      return Response.json({
        data: {
          id: 'shift-1',
          schoolSlug: 'test-school',
          title: 'Fixture shift',
          shiftDate: '2026-11-20',
          startTime: '09:00',
          endTime: '11:00',
          slots: 2,
          status: 'open',
        },
      });
    }
    // Contribution write routes answer with the literal shapes their backend
    // handlers return (apps/backend routes/events/contributions.ts).
    if (req.method === 'POST' && /^\/api\/events\/[^/]+\/contributions\/[^/]+\/pledges$/.test(url.pathname)) {
      return Response.json({
        data: {
          id: 'pledge-1',
          itemId: 'item-1',
          eventId: 'event-1',
          userId: 'user-1',
          quantity: 1,
          status: 'pledged',
        },
      });
    }
    if (req.method === 'POST' && /^\/api\/events\/[^/]+\/contributions\/pledges\/[^/]+\/cancel$/.test(url.pathname)) {
      return Response.json({ data: { id: 'pledge-1', status: 'cancelled' } });
    }
    if (req.method === 'POST' && /^\/api\/events\/[^/]+\/contributions\/items$/.test(url.pathname)) {
      return Response.json({
        data: {
          id: 'item-1',
          eventId: 'event-1',
          boothId: null,
          name: 'Fixture item',
          description: null,
          unit: 'item',
          quantityNeeded: null,
          pledgedQty: 0,
          sortOrder: 0,
          status: 'open',
        },
      });
    }
    if (req.method === 'PATCH' && /^\/api\/events\/[^/]+\/contributions\/items\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { updated: true, itemId: 'item-1' } });
    }
    if (req.method === 'POST' && /^\/api\/events\/[^/]+\/contributions\/booths$/.test(url.pathname)) {
      return Response.json({
        data: { id: 'booth-1', eventId: 'event-1', name: 'Fixture booth', sortOrder: 0, status: 'active' },
      });
    }
    if (req.method === 'PATCH' && /^\/api\/events\/[^/]+\/contributions\/booths\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { updated: true, boothId: 'booth-1' } });
    }
    // Lunch, event and restaurant writes answer with the literal shapes their
    // backend handlers return (apps/backend routes/lunch, routes/events, routes/schools).
    if (req.method === 'POST' && url.pathname === '/api/lunch/orders/draft') {
      return Response.json({ data: { orderId: 'order-1', itemTotalCents: 550 } });
    }
    if (req.method === 'POST' && /^\/api\/lunch\/orders\/[^/]+\/finalize$/.test(url.pathname)) {
      return Response.json({ data: { orderId: 'order-1', status: 'finalized', itemTotalCents: 550, tipCents: 0 } });
    }
    if (req.method === 'PATCH' && /^\/api\/lunch\/orders\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { orderId: 'order-1', status: 'draft' } });
    }
    if (req.method === 'DELETE' && /^\/api\/lunch\/orders\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { orderId: 'order-1', status: 'discarded' } });
    }
    if (req.method === 'POST' && url.pathname === '/api/events') {
      return Response.json({
        data: { ids: ['event-1'], schoolSlug: 'test-school', name: 'Fixture event', eventDate: '2026-11-20' },
      });
    }
    if (req.method === 'PATCH' && /^\/api\/events\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { updated: true, eventId: 'event-1' } });
    }
    if (req.method === 'POST' && url.pathname === '/api/fundraising') {
      return Response.json(
        { data: { id: 'camp-1', schoolSlug: 'test-school', name: 'Fixture campaign' } },
        { status: 201 },
      );
    }
    if (req.method === 'PATCH' && /^\/api\/fundraising\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { id: 'camp-1', schoolSlug: 'test-school', updated: true } });
    }
    if (req.method === 'POST' && /^\/api\/events\/[^/]+\/cancel$/.test(url.pathname)) {
      return Response.json({ data: { cancelled: true, eventId: 'event-1' } });
    }
    if (req.method === 'POST' && /^\/api\/schools\/[^/]+\/restaurants$/.test(url.pathname)) {
      return Response.json({ data: { id: 'restaurant-1', restaurantId: 'restaurant-1' } });
    }
    if (req.method === 'POST' && /^\/api\/restaurants\/[^/]+\/items$/.test(url.pathname)) {
      return Response.json({ data: { id: 'item-1' } });
    }
    if (req.method === 'PATCH' && /^\/api\/restaurants\/[^/]+\/items\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { updated: true } });
    }
    if (req.method === 'DELETE' && /^\/api\/restaurants\/[^/]+\/items\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { deleted: true } });
    }
    if (req.method === 'POST' && /^\/api\/schools\/[^/]+\/menu\/daily$/.test(url.pathname)) {
      return Response.json({ data: { id: 'daily-1' } });
    }
    // POST /api/schools/:slug/publish — the literal success payload of
    // routes/schools/publish.ts (#5099).
    if (req.method === 'POST' && /^\/api\/schools\/[^/]+\/publish$/.test(url.pathname)) {
      return Response.json({
        data: {
          schoolSlug: 'test-school',
          publishedAt: '2026-11-02T10:00:00Z',
          operationId: 'op-1',
          operationStatus: 'succeeded',
          reports: { generated: 1, errors: [] },
          labels: { marked: 0 },
          cleanup: { cancelled: 0 },
          calendar: { events: 0, menuDays: 0, cdnMonths: 0 },
          caches: { userCalendarsInvalidated: 0 },
        },
      });
    }
    // donate_to_campaign always debits, so it only completes after the
    // confirmation round-trip its dedicated test performs (#5105).
    if (req.method === 'POST' && url.pathname === '/api/donations') {
      const body = (await req
        .clone()
        .json()
        .catch(() => ({}))) as { amount_cents?: number };
      return Response.json({ data: { donationId: 'don-1', amountCents: body.amount_cents ?? 0 } }, { status: 201 });
    }
    // Club writes (#5538): echo the backend's success shapes.
    if (req.method === 'POST' && /^\/api\/orgs\/[^/]+\/seasons$/.test(url.pathname)) {
      return Response.json(
        { data: { id: 'season-1', schoolSlug: 'fixture-1', name: 'Fixture season' } },
        { status: 201 },
      );
    }
    if (req.method === 'PATCH' && /^\/api\/orgs\/[^/]+\/seasons\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { id: 'season-1' } });
    }
    if (req.method === 'POST' && /^\/api\/orgs\/[^/]+\/seasons\/[^/]+\/teams$/.test(url.pathname)) {
      return Response.json(
        { data: { id: 'team-1', schoolSlug: 'fixture-1', seasonId: 'season-1', name: 'Fixture team' } },
        { status: 201 },
      );
    }
    if (req.method === 'PATCH' && /^\/api\/orgs\/[^/]+\/teams\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { id: 'team-1' } });
    }
    if (req.method === 'DELETE' && /^\/api\/orgs\/[^/]+\/teams\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { id: 'team-1', deleted: true } });
    }
    if (req.method === 'PUT' && /^\/api\/orgs\/[^/]+\/teams\/[^/]+\/staff$/.test(url.pathname)) {
      return Response.json({
        data: {
          id: 'team-1',
          staff: [
            {
              id: 'staff-1',
              teamId: 'team-1',
              memberId: 'member-1',
              role: 'coach',
              memberName: 'Fixture Coach',
              createdAt: '2026-01-01T00:00:00Z',
            },
          ],
        },
      });
    }
    if (req.method === 'PUT' && /^\/api\/orgs\/[^/]+\/teams\/[^/]+\/roster$/.test(url.pathname)) {
      return Response.json({ data: { id: 'team-1', rosterCount: 1 } });
    }
    if (req.method === 'POST' && /^\/api\/orgs\/[^/]+\/teams\/[^/]+\/fixtures$/.test(url.pathname)) {
      return Response.json(
        {
          data: {
            id: 'fixture-1',
            schoolSlug: 'fixture-1',
            teamId: 'team-1',
            seasonId: 'season-1',
            kind: 'game',
            title: 'Fixture fixture',
            fixtureDate: '2026-01-05',
            startsAt: null,
            endsAt: null,
            location: null,
            opponent: null,
            homeAway: null,
            status: 'scheduled',
            notes: null,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        },
        { status: 201 },
      );
    }
    if (req.method === 'PATCH' && /^\/api\/orgs\/[^/]+\/fixtures\/[^/]+$/.test(url.pathname)) {
      return Response.json({ data: { id: 'fixture-1' } });
    }
    if (req.method === 'PUT' && /^\/api\/orgs\/[^/]+\/fixtures\/[^/]+\/rsvp$/.test(url.pathname)) {
      return Response.json({ data: { fixtureId: 'fixture-1', memberId: 'member-1', status: 'attending' } });
    }
    if (req.method === 'GET') {
      const match = LIST_FIXTURES.find(([pattern]) => pattern.test(url.pathname));
      if (match) return Response.json({ data: match[1] });
    }
    return mockBackend.fetch(req);
  },
};

const ENV = {
  ...TEST_ENV,
  PAXAVER_API_CA: fixtureBackend,
  PAXAVER_API_US: fixtureBackend,
  PAXAVER_API_MX: fixtureBackend,
};

// sign_out posts to the regional /revoke endpoint; accept it so the tool runs.
const innerFetch = globalThis.fetch;
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith('/revoke')) return new Response(null, { status: 200 });
  return innerFetch(input, init);
});

async function rpc(
  method: string,
  params: Json | undefined,
  id: number,
  token = FULL_TOKEN,
  env: Record<string, unknown> = ENV,
): Promise<Json> {
  const res = await request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    },
    env,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Json;
}

// Values for each required argument, typed from its input schema.
function sampleArgs(tool: ToolEntry): Json {
  const args: Json = {};
  for (const name of tool.inputSchema.required ?? []) {
    if (name === 'student_id') args[name] = 'student-1';
    else if (name === 'school_slug') args[name] = 'test-school';
    // Real months — 'fixture-1' fails copy_menu_month's YYYY-MM check, and
    // the two must differ.
    else if (name === 'source_month') args[name] = '2026-11';
    else if (name === 'target_month') args[name] = '2026-12';
    else args[name] = sampleValue(tool.inputSchema.properties[name] ?? {});
  }
  return args;
}

function sampleValue(schema: Json): unknown {
  const enumValues = schema.enum as unknown[] | undefined;
  if (enumValues) return enumValues.find((v) => v !== null) ?? null;
  if (schema.format === 'date') return '2026-01-05';
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
  switch (type) {
    case 'integer':
    case 'number':
      return 1;
    case 'boolean':
      return false;
    case 'array':
      return [];
    case 'object':
      return {};
    default:
      return 'fixture-1';
  }
}

// sign_out only runs for a token that carries the client_id it revokes for.
const SIGNOUT_TOKEN = await makeToken('user-full', undefined, { clientId: 'mcp-client-1' });

const listed = await rpc('tools/list', {}, 1);
const tools = (listed.result as { tools: ToolEntry[] }).tools;
const ajv = new Ajv({ allErrors: true });

describe('tool outputSchema contract', () => {
  it('tools/list advertises tools with output schemas', () => {
    expect(tools.filter((t) => t.outputSchema).length).toBeGreaterThan(0);
  });

  // donate_to_campaign always charges the wallet, so a single tools/call
  // can never complete — it needs the confirmation round-trip covered by
  // its dedicated test below.
  const withOutput = tools.filter(
    (t): t is ToolEntry & { outputSchema: Json } => t.outputSchema !== undefined && t.name !== 'donate_to_campaign',
  );

  it.each(withOutput.map((t) => [t.name, t] as const))(
    '%s returns structuredContent that is an object matching its outputSchema',
    async (name, tool) => {
      const validate = ajv.compile(tool.outputSchema);
      // The validator itself must reject a bare array, or the check proves nothing.
      expect(validate([])).toBe(false);

      const token = name === 'sign_out' ? SIGNOUT_TOKEN : FULL_TOKEN;
      const callParams: Json = { name, arguments: sampleArgs(tool) };
      const json = await rpc('tools/call', callParams, 2, token);
      expect(json.error, JSON.stringify(json.error)).toBeUndefined();
      const result = json.result as { structuredContent?: unknown; content?: unknown[] };
      expect(result.content?.length).toBeGreaterThan(0);
      const structured = result.structuredContent;
      expect(Array.isArray(structured)).toBe(false);
      expect(structured !== null && typeof structured === 'object').toBe(true);
      expect(validate(structured), JSON.stringify(validate.errors)).toBe(true);
    },
  );

  it('get_my_wallet_balance returns the declared balanceFormatted from the backend balance', async () => {
    const json = await rpc('tools/call', { name: 'get_my_wallet_balance', arguments: {} }, 5);
    const structured = (json.result as { structuredContent: Json }).structuredContent;
    expect(structured.balanceCents).toBe(1250);
    expect(structured.balanceFormatted).toBe('$12.50');
  });

  it('donate_to_campaign returns structuredContent matching its outputSchema after the confirmed call', async () => {
    const tool = tools.find((t) => t.name === 'donate_to_campaign');
    expect(tool?.outputSchema).toBeDefined();
    const validate = ajv.compile(tool!.outputSchema!);
    const env = { ...ENV, INTERNAL_SERVICE_SECRET: 'test-internal-secret' };
    const meta = { _meta: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } } } };
    const args = { campaign_id: 'camp-1', amount_cents: 500 };

    const first = await rpc('tools/call', { name: 'donate_to_campaign', arguments: args, ...meta }, 2, FULL_TOKEN, env);
    const requestState = (first.result as { requestState?: string } | undefined)?.requestState;
    expect(requestState).toBeTruthy();

    const json = await rpc(
      'tools/call',
      {
        name: 'donate_to_campaign',
        arguments: args,
        ...meta,
        requestState,
        inputResponses: { confirm_charge: { action: 'accept', content: { confirm: true } } },
      },
      3,
      FULL_TOKEN,
      env,
    );
    expect(json.error, JSON.stringify(json.error)).toBeUndefined();
    const structured = (json.result as { structuredContent?: unknown }).structuredContent;
    expect(Array.isArray(structured)).toBe(false);
    expect(validate(structured), JSON.stringify(validate.errors)).toBe(true);
  });

  it('list tools wrap their rows under the array property their schema declares', async () => {
    const cases: Array<[string, Json, string]> = [
      ['list_my_lunch_orders', {}, 'orders'],
      ['list_school_events', {}, 'events'],
      ['list_my_event_registrations', {}, 'tickets'],
      ['list_my_volunteer_signups', {}, 'signups'],
      ['list_shift_signups', {}, 'signups'],
      ['list_volunteer_requests', {}, 'requests'],
      ['list_school_restaurants', { school_slug: 'test-school' }, 'restaurants'],
      ['list_restaurant_menu_items', { restaurant_id: 'restaurant-1' }, 'items'],
      ['list_fundraising_campaigns', {}, 'campaigns'],
    ];
    for (const [name, args, key] of cases) {
      const json = await rpc('tools/call', { name, arguments: args }, 3);
      const structured = (json.result as { structuredContent: Json }).structuredContent;
      expect(Array.isArray(structured[key]), `${name}.${key}`).toBe(true);
    }
  });
});
