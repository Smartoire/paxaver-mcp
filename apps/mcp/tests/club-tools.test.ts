/**
 * Club tools (#5538): the org_slug plumbing and the field allowlists.
 *
 * Asserts that club calls hit the /api/orgs routes with org_slug in the
 * path (never school_slug), that list query filters map to the backend's
 * camelCase names, that the staff roster tool stays role-gated, and that
 * payer ids, stripe/checkout internals, birth years and creator account
 * ids never reach structuredContent.
 */

import { describe, it, expect } from 'vitest';
import app from '../src/index.js';
import { request } from './request.js';
import { FULL_TOKEN, EVENT_COORDINATOR_TOKEN, TEST_ENV, mockBackend } from './jwt-auth.js';

interface BackendCall {
  method: string;
  path: string;
  query: URLSearchParams;
}

const calls: BackendCall[] = [];

const SEASON = {
  id: 'season-1',
  schoolSlug: 'club-one',
  name: 'Fall 2026',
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
};

const REGISTRATION = {
  id: 'reg-1',
  seasonId: 'season-1',
  memberId: 'member-1',
  memberName: 'Fixture Member',
  payerUserId: 'user-9',
  status: 'registered',
  amountCents: 15000,
  paymentStatus: 'paid',
  paymentMethod: 'wallet',
  stripePaymentIntentId: 'pi_secret',
  stripeCheckoutSessionId: 'cs_secret',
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
};

const MEMBER = {
  id: 'member-1',
  schoolSlug: 'club-one',
  firstName: 'Fixture',
  lastName: 'Member',
  knownAs: null,
  role: 'player',
  isMinor: true,
  status: 'active',
  birthdate: '2015-01-01',
  email: 'hidden@example.com',
  createdAt: '2026-09-01T10:00:00Z',
  updatedAt: '2026-09-01T10:00:00Z',
};

const RACE_ENTRY = {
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
  stripeCheckoutSessionId: 'cs_secret',
  stripePaymentIntentId: 'pi_secret',
  checkoutExpiresAt: '2026-10-01T10:00:00Z',
  payerUserId: 'user-9',
  paidAt: '2026-09-20T10:00:00Z',
  showNameOnPublicResults: true,
  createdAt: '2026-09-20T10:00:00Z',
  updatedAt: '2026-09-20T10:00:00Z',
  memberName: 'Fixture Member',
};

const clubBackend = {
  async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
    const req = typeof request === 'string' ? new Request(request, init) : request;
    const url = new URL(req.url);
    calls.push({ method: req.method, path: url.pathname, query: url.searchParams });

    if (url.pathname === '/api/users/me/context' || url.pathname === '/internal/auth/verify') {
      return mockBackend.fetch(req);
    }
    const json = (data: unknown) => Response.json({ data });
    if (url.pathname === '/api/users/me/org-members')
      return json([{ ...MEMBER, relationship: 'guardian', orgSlug: 'club-one' }]);
    if (url.pathname === '/api/orgs/club-one/members') {
      return json({ members: [MEMBER], total: 1, limit: 50, offset: 0 });
    }
    if (url.pathname === '/api/orgs/club-one/seasons') return json([{ ...SEASON, registrations: [REGISTRATION] }]);
    if (url.pathname === '/api/orgs/club-one/seasons/season-1/registrations') return json([REGISTRATION]);
    if (url.pathname === '/api/orgs/club-one/seasons/season-1/teams') {
      return json([
        {
          id: 'team-1',
          schoolSlug: 'club-one',
          seasonId: 'season-1',
          name: 'U12 Team',
          sortOrder: 0,
          staff: [],
          rosterCount: 1,
          createdAt: '2026-09-01T10:00:00Z',
          updatedAt: '2026-09-01T10:00:00Z',
        },
      ]);
    }
    if (url.pathname === '/api/orgs/club-one/teams/team-1') {
      return json({
        id: 'team-1',
        schoolSlug: 'club-one',
        seasonId: 'season-1',
        name: 'U12 Team',
        sortOrder: 0,
        staff: [],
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
            member: MEMBER,
            createdAt: '2026-09-01T10:00:00Z',
          },
        ],
      });
    }
    if (url.pathname === '/api/orgs/club-one/fixtures') {
      return json([
        {
          id: 'fixture-1',
          schoolSlug: 'club-one',
          teamId: 'team-1',
          seasonId: 'season-1',
          kind: 'game',
          title: 'Home game',
          fixtureDate: '2026-10-10',
          startsAt: '10:00',
          endsAt: '11:30',
          location: 'Fixture Field',
          opponent: 'Rivals',
          homeAway: 'home',
          status: 'scheduled',
          notes: null,
          createdByUserId: 'user-9',
          createdAt: '2026-09-01T10:00:00Z',
          updatedAt: '2026-09-01T10:00:00Z',
        },
      ]);
    }
    if (url.pathname === '/api/orgs/club-one/fixtures/fixture-1') {
      return json({
        id: 'fixture-1',
        schoolSlug: 'club-one',
        teamId: 'team-1',
        seasonId: 'season-1',
        kind: 'game',
        title: 'Home game',
        fixtureDate: '2026-10-10',
        startsAt: '10:00',
        endsAt: '11:30',
        location: 'Fixture Field',
        opponent: 'Rivals',
        homeAway: 'home',
        status: 'scheduled',
        notes: null,
        createdByUserId: 'user-9',
        createdAt: '2026-09-01T10:00:00Z',
        updatedAt: '2026-09-01T10:00:00Z',
        teamName: 'U12 Team',
        rsvpCounts: { attending: 1, declined: 0, maybe: 0 },
        rsvps: [
          {
            memberId: 'member-1',
            status: 'attending',
            note: 'Bring snacks',
            memberName: 'Fixture Member',
            respondedAt: '2026-09-02T10:00:00Z',
          },
        ],
      });
    }
    if (url.pathname === '/api/orgs/club-one/races') {
      return json([
        {
          id: 'race-1',
          schoolSlug: 'club-one',
          seasonId: 'season-1',
          name: 'Club 5K',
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
          entries: [RACE_ENTRY],
        },
      ]);
    }
    if (url.pathname === '/api/orgs/club-one/races/race-1') {
      return json({
        id: 'race-1',
        schoolSlug: 'club-one',
        seasonId: 'season-1',
        name: 'Club 5K',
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
        entries: [RACE_ENTRY],
      });
    }
    if (url.pathname === '/api/orgs/club-one/races/race-1/entries') return json([RACE_ENTRY]);
    if (url.pathname === '/api/public/orgs/club-one/races/race-1/results') {
      return json({
        race: { id: 'race-1', name: 'Club 5K', raceDate: '2026-11-01', status: 'published' },
        results: [
          {
            bibNumber: 12,
            name: 'Fixture M.',
            category: 'Open',
            ageGroup: 'U12',
            chipTimeMs: 1800000,
            gunTimeMs: 1805000,
            placeOverall: 1,
            placeCategory: 1,
            birthYear: 2014,
            entryId: 'entry-1',
          },
        ],
      });
    }
    return new Response(JSON.stringify({ data: { ok: true } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};

const ENV = { ...TEST_ENV, PAXAVER_API_CA: clubBackend, PAXAVER_API_US: clubBackend, PAXAVER_API_MX: clubBackend };

async function callTool(name: string, args: Record<string, unknown>, token = FULL_TOKEN) {
  calls.length = 0;
  const res = await request(
    app,
    'https://mcp.paxaver.test/mcp',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    },
    ENV,
  );
  expect(res.status).toBe(200);
  const json = (await res.json()) as {
    result?: { structuredContent?: Record<string, unknown>; isError?: boolean };
    error?: unknown;
  };
  expect(json.error).toBeUndefined();
  return json.result;
}

function backendCall(): BackendCall {
  const call = calls.find((c) => c.path !== '/api/users/me/context' && c.path !== '/internal/auth/verify');
  expect(call).toBeDefined();
  return call!;
}

describe('club tools', () => {
  it('routes org_slug into the /api/orgs path, never school_slug', async () => {
    await callTool('list_club_seasons', { org_slug: 'club-one' });
    const call = backendCall();
    expect(call.method).toBe('GET');
    expect(call.path).toBe('/api/orgs/club-one/seasons');
  });

  it('list_my_club_memberships reads /api/users/me/org-members', async () => {
    const result = await callTool('list_my_club_memberships', {});
    expect(backendCall().path).toBe('/api/users/me/org-members');
    const members = (result?.structuredContent as { members: Record<string, unknown>[] }).members;
    expect(members[0]).toMatchObject({ id: 'member-1', orgSlug: 'club-one', relationship: 'guardian' });
    expect(members[0]).not.toHaveProperty('birthdate');
    expect(members[0]).not.toHaveProperty('email');
  });

  it('strips payment and checkout internals from season registrations', async () => {
    const result = await callTool('list_club_seasons', { org_slug: 'club-one' });
    const seasons = (result?.structuredContent as { seasons: { registrations: Record<string, unknown>[] }[] }).seasons;
    const reg = seasons[0]!.registrations[0]!;
    expect(reg).toMatchObject({ id: 'reg-1', status: 'registered', amountCents: 15000 });
    for (const key of [
      'payerUserId',
      'stripePaymentIntentId',
      'stripeCheckoutSessionId',
      'checkoutExpiresAt',
      'aidCodeId',
    ]) {
      expect(reg).not.toHaveProperty(key);
    }
  });

  it('maps fixture filters to the backend camelCase query names', async () => {
    await callTool('list_club_fixtures', {
      org_slug: 'club-one',
      season_id: 'season-1',
      team_id: 'team-1',
      from: '2026-10-01',
      to: '2026-10-31',
    });
    const call = backendCall();
    expect(call.path).toBe('/api/orgs/club-one/fixtures');
    expect(call.query.get('seasonId')).toBe('season-1');
    expect(call.query.get('teamId')).toBe('team-1');
    expect(call.query.get('from')).toBe('2026-10-01');
    expect(call.query.get('to')).toBe('2026-10-31');
  });

  it('strips createdByUserId from fixtures and keeps the RSVP detail', async () => {
    const result = await callTool('get_club_fixture', { org_slug: 'club-one', fixture_id: 'fixture-1' });
    const fixture = result?.structuredContent as Record<string, unknown>;
    expect(fixture).not.toHaveProperty('createdByUserId');
    expect(fixture.teamName).toBe('U12 Team');
    expect((fixture.rsvps as Record<string, unknown>[])[0]).toMatchObject({
      status: 'attending',
      note: 'Bring snacks',
    });
  });

  it('strips birthYear, payerUserId and stripe fields from race entries', async () => {
    const result = await callTool('list_club_race_entries', { org_slug: 'club-one', race_id: 'race-1' });
    const entries = (result?.structuredContent as { entries: Record<string, unknown>[] }).entries;
    const entry = entries[0];
    expect(entry).toMatchObject({ id: 'entry-1', bibNumber: 12, memberName: 'Fixture Member' });
    for (const key of [
      'birthYear',
      'payerUserId',
      'stripePaymentIntentId',
      'stripeCheckoutSessionId',
      'checkoutGroupId',
      'checkoutExpiresAt',
    ]) {
      expect(entry).not.toHaveProperty(key);
    }
  });

  it('get_club_race_results forwards only the public results fields', async () => {
    const result = await callTool('get_club_race_results', { org_slug: 'club-one', race_id: 'race-1' });
    expect(backendCall().path).toBe('/api/public/orgs/club-one/races/race-1/results');
    const body = result?.structuredContent as { race: Record<string, unknown>; results: Record<string, unknown>[] };
    expect(body.race).toEqual({ id: 'race-1', name: 'Club 5K', raceDate: '2026-11-01', status: 'published' });
    expect(body.results[0]).toMatchObject({ bibNumber: 12, name: 'Fixture M.', placeOverall: 1 });
    expect(body.results[0]).not.toHaveProperty('birthYear');
    expect(body.results[0]).not.toHaveProperty('entryId');
  });

  it('list_club_members maps paging args and strips member PII', async () => {
    const result = await callTool('list_club_members', { org_slug: 'club-one', role: 'player', limit: 10, offset: 5 });
    const call = backendCall();
    expect(call.path).toBe('/api/orgs/club-one/members');
    expect(call.query.get('role')).toBe('player');
    expect(call.query.get('limit')).toBe('10');
    expect(call.query.get('offset')).toBe('5');
    const body = result?.structuredContent as { members: Record<string, unknown>[]; total: number };
    expect(body.total).toBe(1);
    expect(body.members[0]).not.toHaveProperty('birthdate');
    expect(body.members[0]).not.toHaveProperty('email');
  });

  it('list_club_members refuses a caller without pac_cordinator on the club', async () => {
    const res = await request(
      app,
      'https://mcp.paxaver.test/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${EVENT_COORDINATOR_TOKEN}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_club_members', arguments: { org_slug: 'club-one' } },
        }),
      },
      ENV,
    );
    const json = (await res.json()) as {
      result?: { isError?: boolean; structuredContent?: { error?: { code?: string } } };
    };
    expect(json.result?.isError).toBe(true);
    expect(json.result?.structuredContent?.error?.code).toBe('FORBIDDEN');
  });
});
