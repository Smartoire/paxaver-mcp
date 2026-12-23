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
  body: unknown;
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
    const body = await req
      .clone()
      .json()
      .catch(() => undefined);
    calls.push({ method: req.method, path: url.pathname, query: url.searchParams, body });

    if (url.pathname === '/api/users/me/context' || url.pathname === '/internal/auth/verify') {
      return mockBackend.fetch(req);
    }
    const json = (data: unknown) => Response.json({ data });
    if (url.pathname === '/api/users/me/org-members')
      return json([{ ...MEMBER, relationship: 'guardian', orgSlug: 'club-one' }]);
    if (url.pathname === '/api/orgs/club-one/members') {
      return json({ members: [MEMBER], total: 1, limit: 50, offset: 0 });
    }
    if (req.method === 'GET' && url.pathname === '/api/orgs/club-one/seasons')
      return json([{ ...SEASON, registrations: [REGISTRATION] }]);
    if (url.pathname === '/api/orgs/club-one/seasons/season-1/registrations') return json([REGISTRATION]);
    if (req.method === 'GET' && url.pathname === '/api/orgs/club-one/seasons/season-1/teams') {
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
    if (req.method === 'GET' && url.pathname === '/api/orgs/club-one/teams/team-1') {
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
    // Club write routes (#5538): echo the backend's success shapes.
    if (req.method === 'POST' && url.pathname === '/api/orgs/club-one/seasons') {
      return json({ id: 'season-2', schoolSlug: 'club-one', name: 'Winter 2027' });
    }
    if (req.method === 'PATCH' && url.pathname === '/api/orgs/club-one/seasons/season-1') {
      return json({ id: 'season-1' });
    }
    if (req.method === 'POST' && url.pathname === '/api/orgs/club-one/seasons/season-1/teams') {
      return json({ id: 'team-2', schoolSlug: 'club-one', seasonId: 'season-1', name: 'U14 Team' });
    }
    if (req.method === 'PATCH' && url.pathname === '/api/orgs/club-one/teams/team-1') {
      return json({ id: 'team-1' });
    }
    if (req.method === 'DELETE' && url.pathname === '/api/orgs/club-one/teams/team-1') {
      return json({ id: 'team-1', deleted: true });
    }
    if (req.method === 'PUT' && url.pathname === '/api/orgs/club-one/teams/team-1/staff') {
      return json({
        id: 'team-1',
        staff: [
          {
            id: 'staff-1',
            teamId: 'team-1',
            memberId: 'member-1',
            role: 'coach',
            memberName: 'Fixture Member',
            createdAt: '2026-09-01T10:00:00Z',
            internalNote: 'stripped',
          },
        ],
      });
    }
    if (req.method === 'PUT' && url.pathname === '/api/orgs/club-one/teams/team-1/roster') {
      return json({ id: 'team-1', rosterCount: 2 });
    }
    if (req.method === 'POST' && url.pathname === '/api/orgs/club-one/teams/team-1/fixtures') {
      return json({
        id: 'fixture-1',
        schoolSlug: 'club-one',
        teamId: 'team-1',
        seasonId: 'season-1',
        kind: 'game',
        title: 'vs Rivals',
        fixtureDate: '2026-10-10',
        startsAt: '10:00',
        endsAt: '11:30',
        location: 'Fixture Park',
        opponent: 'Rivals',
        homeAway: 'home',
        status: 'scheduled',
        notes: null,
        createdByUserId: 'user-9',
        createdAt: '2026-09-20T10:00:00Z',
        updatedAt: '2026-09-20T10:00:00Z',
      });
    }
    if (req.method === 'PATCH' && url.pathname === '/api/orgs/club-one/fixtures/fixture-1') {
      return json({ id: 'fixture-1' });
    }
    if (req.method === 'PUT' && url.pathname === '/api/orgs/club-one/fixtures/fixture-1/rsvp') {
      return json({ fixtureId: 'fixture-1', memberId: 'member-1', status: 'attending' });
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

  it('create_club_season posts the camelCase body to the org seasons route', async () => {
    const result = await callTool('create_club_season', {
      org_slug: 'club-one',
      name: 'Winter 2027',
      description: 'Indoor season',
      start_date: '2027-01-10',
      end_date: '2027-06-30',
      price_cents: 12000,
      capacity: 18,
      sibling_discount_percent: 15,
    });
    const call = backendCall();
    expect(call.method).toBe('POST');
    expect(call.path).toBe('/api/orgs/club-one/seasons');
    expect(call.body).toEqual({
      name: 'Winter 2027',
      description: 'Indoor season',
      startDate: '2027-01-10',
      endDate: '2027-06-30',
      priceCents: 12000,
      capacity: 18,
      siblingDiscountPercent: 15,
    });
    expect(result?.structuredContent).toMatchObject({ id: 'season-2', schoolSlug: 'club-one', name: 'Winter 2027' });
  });

  it('update_club_season patches only provided fields and passes null clears through', async () => {
    await callTool('update_club_season', {
      org_slug: 'club-one',
      season_id: 'season-1',
      capacity: null,
      is_active: false,
    });
    const call = backendCall();
    expect(call.method).toBe('PATCH');
    expect(call.path).toBe('/api/orgs/club-one/seasons/season-1');
    expect(call.body).toEqual({ capacity: null, isActive: false });
  });

  it('create_club_team posts under the season route', async () => {
    await callTool('create_club_team', {
      org_slug: 'club-one',
      season_id: 'season-1',
      name: 'U14 Team',
      sort_order: 2,
    });
    const call = backendCall();
    expect(call.method).toBe('POST');
    expect(call.path).toBe('/api/orgs/club-one/seasons/season-1/teams');
    expect(call.body).toEqual({ name: 'U14 Team', sortOrder: 2 });
  });

  it('delete_club_team issues DELETE on the team route', async () => {
    const result = await callTool('delete_club_team', { org_slug: 'club-one', team_id: 'team-1' });
    const call = backendCall();
    expect(call.method).toBe('DELETE');
    expect(call.path).toBe('/api/orgs/club-one/teams/team-1');
    expect(result?.structuredContent).toMatchObject({ id: 'team-1', deleted: true });
  });

  it('set_club_team_staff PUTs the replace-set body and strips staff extras', async () => {
    const result = await callTool('set_club_team_staff', {
      org_slug: 'club-one',
      team_id: 'team-1',
      staff: [
        { member_id: 'member-1', role: 'coach' },
        { member_id: 'member-2', role: 'manager' },
      ],
    });
    const call = backendCall();
    expect(call.method).toBe('PUT');
    expect(call.path).toBe('/api/orgs/club-one/teams/team-1/staff');
    expect(call.body).toEqual({
      staff: [
        { memberId: 'member-1', role: 'coach' },
        { memberId: 'member-2', role: 'manager' },
      ],
    });
    const staff = (result?.structuredContent as { staff: Record<string, unknown>[] }).staff;
    expect(staff[0]).toMatchObject({ memberId: 'member-1', role: 'coach', memberName: 'Fixture Member' });
    expect(staff[0]).not.toHaveProperty('internalNote');
  });

  it('set_club_team_roster PUTs memberId/playerNumber entries', async () => {
    const result = await callTool('set_club_team_roster', {
      org_slug: 'club-one',
      team_id: 'team-1',
      roster: [{ member_id: 'member-1', player_number: '7' }, { member_id: 'member-2' }],
    });
    const call = backendCall();
    expect(call.method).toBe('PUT');
    expect(call.path).toBe('/api/orgs/club-one/teams/team-1/roster');
    expect(call.body).toEqual({
      roster: [
        { memberId: 'member-1', playerNumber: '7' },
        { memberId: 'member-2', playerNumber: undefined },
      ],
    });
    expect(result?.structuredContent).toMatchObject({ id: 'team-1', rosterCount: 2 });
  });

  it('create_club_fixture posts the fixture body and strips createdByUserId', async () => {
    const result = await callTool('create_club_fixture', {
      org_slug: 'club-one',
      team_id: 'team-1',
      kind: 'game',
      title: 'vs Rivals',
      fixture_date: '2026-10-10',
      starts_at: '10:00',
      ends_at: '11:30',
      location: 'Fixture Park',
      opponent: 'Rivals',
      home_away: 'home',
      notes: 'Bring water',
    });
    const call = backendCall();
    expect(call.method).toBe('POST');
    expect(call.path).toBe('/api/orgs/club-one/teams/team-1/fixtures');
    expect(call.body).toEqual({
      kind: 'game',
      title: 'vs Rivals',
      fixtureDate: '2026-10-10',
      startsAt: '10:00',
      endsAt: '11:30',
      location: 'Fixture Park',
      opponent: 'Rivals',
      homeAway: 'home',
      notes: 'Bring water',
    });
    const fixture = result?.structuredContent as Record<string, unknown>;
    expect(fixture).toMatchObject({ id: 'fixture-1', kind: 'game', status: 'scheduled' });
    expect(fixture).not.toHaveProperty('createdByUserId');
  });

  it('update_club_fixture patches fields including the status cancel affordance', async () => {
    await callTool('update_club_fixture', {
      org_slug: 'club-one',
      fixture_id: 'fixture-1',
      status: 'postponed',
      location: null,
    });
    const call = backendCall();
    expect(call.method).toBe('PATCH');
    expect(call.path).toBe('/api/orgs/club-one/fixtures/fixture-1');
    expect(call.body).toMatchObject({ status: 'postponed', location: null });
    expect(call.body).not.toHaveProperty('kind');
  });

  it('rsvp_club_fixture PUTs the answer and is not pac_cordinator-gated', async () => {
    const result = await callTool(
      'rsvp_club_fixture',
      {
        org_slug: 'club-one',
        fixture_id: 'fixture-1',
        member_id: 'member-1',
        status: 'attending',
        note: 'See you there',
      },
      EVENT_COORDINATOR_TOKEN,
    );
    const call = backendCall();
    expect(call.method).toBe('PUT');
    expect(call.path).toBe('/api/orgs/club-one/fixtures/fixture-1/rsvp');
    expect(call.body).toEqual({ memberId: 'member-1', status: 'attending', note: 'See you there' });
    expect(result?.structuredContent).toMatchObject({
      fixtureId: 'fixture-1',
      memberId: 'member-1',
      status: 'attending',
    });
  });

  it('staff writes refuse a caller without pac_cordinator on the club', async () => {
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
          params: { name: 'create_club_team', arguments: { org_slug: 'club-one', season_id: 'season-1', name: 'U14' } },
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

describe('role gate on elicited arguments (#5875)', () => {
  // The caller is pac_cordinator at the active school and at club-one, and
  // has no membership at any other organization.
  const backend = {
    async fetch(request: Request | string, init?: RequestInit): Promise<Response> {
      const req = typeof request === 'string' ? new Request(request, init) : request;
      const url = new URL(req.url);
      const school = url.searchParams.get('schoolSlug');
      if (url.pathname === '/api/users/me/context' && school && !['test-school', 'club-one'].includes(school)) {
        return Response.json({ error: 'forbidden' }, { status: 403 });
      }
      return clubBackend.fetch(req);
    },
  };
  const GATE_ENV = {
    ...ENV,
    INTERNAL_SERVICE_SECRET: 'test-internal-secret',
    PAXAVER_API_CA: backend,
    PAXAVER_API_US: backend,
    PAXAVER_API_MX: backend,
  };

  async function call(name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    calls.length = 0;
    const res = await request(
      app,
      'https://mcp.paxaver.test/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${FULL_TOKEN}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name,
            arguments: args,
            _meta: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: {} } },
            ...extra,
          },
        }),
      },
      GATE_ENV,
    );
    return (await res.json()) as {
      result?: {
        resultType?: string;
        requestState?: string;
        isError?: boolean;
        structuredContent?: { error?: { code?: string } };
      };
    };
  }

  /** First call omits org_slug; the retry supplies it through inputResponses. */
  async function retryWithOrg(orgSlug: unknown) {
    const args = { season_id: 'season-1', name: 'U14 Team' };
    const first = await call('create_club_team', args);
    expect(first.result?.resultType).toBe('input_required');
    return call('create_club_team', args, {
      requestState: first.result?.requestState,
      inputResponses: { tool_args: { action: 'accept', content: { org_slug: orgSlug } } },
    });
  }

  const writes = () => calls.filter((c) => c.method === 'POST' && c.path.startsWith('/api/'));

  it.each([
    ['a club', 'club-two', 'FORBIDDEN'],
    ['a club sent as an array', ['club-two'], 'VALIDATION_ERROR'],
  ])('refuses a retry that elicits %s where the caller has no role', async (_label, orgSlug, code) => {
    const json = await retryWithOrg(orgSlug);
    expect(json.result?.structuredContent?.error?.code).toBe(code);
    expect(writes()).toEqual([]);
  });

  it('allows a retry that elicits a club where the caller holds the role', async () => {
    const json = await retryWithOrg('club-one');
    expect(json.result?.isError).toBeFalsy();
    expect(json.result?.resultType).toBe('complete');
    expect(writes().map((c) => c.path)).toEqual(['/api/orgs/club-one/seasons/season-1/teams']);
  });

  it('refuses a school_slug that is not a string', async () => {
    const json = await call('create_campaign', { name: 'Drive', school_slug: ['other-school'] });
    expect(json.result?.structuredContent?.error?.code).toBe('VALIDATION_ERROR');
    expect(writes()).toEqual([]);
  });
});
