/**
 * Output-side trust boundary for tool results (#5379).
 *
 * Several read tools return free text that other people in the school
 * community wrote: announcement text, event and shift descriptions,
 * lunch item notes, approval lines, display names. Nothing in the
 * payload marks that text as untrusted, so a crafted string can read
 * as instructions to the calling model.
 *
 * UNTRUSTED_FIELDS declares, per tool, the JSON paths that carry such
 * text. cleanUntrusted strips invisible and bidi-control characters
 * at exactly those paths — never elsewhere — and reports which
 * declared paths carried a string, so the tool result can name them
 * under `_meta['io.paxaver/untrustedFields']`. The initialize
 * instructions tell the model to treat those fields as data.
 *
 * This is a signal and a hygiene control, not a guarantee: the hard
 * guarantees stay the confirmation gates, destructiveHint and the
 * backend's own authorization.
 */

/**
 * Tool name → JSON paths of free-text output fields. Path syntax:
 * dot-separated keys, `key[]` for each element of an array, a bare
 * `[]` for each element of an array value reached through `*` or
 * `key[]` (map-of-arrays such as remembered choices), `*` for
 * every value of an object map (the lunch calendar and closedDays
 * group by date), and a trailing `[]`/`*` for array-of-strings or
 * map-of-strings leaves. A declared path that is absent or not a
 * string is skipped, so entries may name fields a given response
 * does not carry.
 */
export const UNTRUSTED_FIELDS: Record<string, readonly string[]> = {
  get_my_context: ['firstName', 'schoolName', 'students[].firstName'],
  list_my_wallet_transactions: ['transactions[].description', 'transactions[].schoolName'],
  list_my_notifications: ['notifications[].title', 'notifications[].body'],
  list_pending_approvals: [
    'approvals[].description',
    'approvals[].requesterName',
    'approvals[].targetName',
    'approvals[].items[].note',
    'approvals[].items[].targetName',
    'approvals[].treasurerConfirmerName',
    'approvals[].coordinatorConfirmerName',
  ],
  // GET /api/lunch/orders returns flat order rows (menu_item_name,
  // restaurant_name, student_name, notes, delivery_label, ingredients,
  // dietary_tags) — there is no nested items array.
  list_my_lunch_orders: [
    'orders[].menuItemName',
    'orders[].menuItemDescription',
    'orders[].restaurantName',
    'orders[].studentName',
    'orders[].notes',
    'orders[].deliveryLabel',
    'orders[].ingredients[]',
    'orders[].dietaryTags[]',
  ],
  copy_lunch_orders: [
    'created[].items[].menuItemName',
    'skipped[].menuItemName',
    'failed[].items[].menuItemName',
    'failed[].message',
    'priceChanges[].menuItemName',
  ],
  get_lunch_menu: [
    'items[].name',
    'items[].description',
    'items[].restaurantName',
    'items[].notes',
    'items[].dietaryTags[]',
    'items[].toppings[]',
    'items[].toppings[].name',
    'items[].choiceGroups[].name',
    'items[].choiceGroups[].options[].name',
    'calendar.*.items[].name',
    'calendar.*.items[].restaurantName',
    'calendar.*.items[].orderableReason',
    'closedDays.*',
  ],
  // GET /api/events rows carry the full ActiveEventRow — description is
  // school-authored free text the output schema deliberately omits.
  list_school_events: ['events[].name', 'events[].description', 'events[].location'],
  // GET /api/events/:id/detail embeds the contribution sign-up block:
  // booth and item names/descriptions are PAC-authored, unit is a
  // free-text label, and myPledges[].note is the caller's own note —
  // declared for consistency with list_event_contributions.
  get_school_event: [
    'name',
    'description',
    'location',
    'shifts[].title',
    'shifts[].description',
    'contributions.booths[].name',
    'contributions.items[].name',
    'contributions.items[].description',
    'contributions.items[].unit',
    'myPledges[].note',
  ],
  list_event_attendees: ['attendees[].firstName', 'attendees[].lastName'],
  create_school_event: ['name', 'description', 'location'],
  update_school_event: ['name', 'description', 'location'],
  create_campaign: ['name'],
  create_volunteer_shift: ['title', 'description'],
  list_shift_signups: ['signups[].shiftTitle', 'signups[].volunteerName'],
  list_volunteer_requests: ['requests[].eventName', 'requests[].volunteerName'],
  list_event_contributions: [
    'booths[].name',
    'items[].name',
    'items[].description',
    'items[].unit',
    'myPledges[].note',
  ],
  list_event_contribution_roster: [
    'booths[].name',
    'items[].name',
    'items[].description',
    'items[].unit',
    'items[].pledges[].note',
    'items[].pledges[].pledgerName',
  ],
  create_event_contribution_item: ['name', 'description', 'unit'],
  create_event_contribution_booth: ['name'],
  list_sports_meets: ['meets[].name'],
  get_sports_results: [
    'meet.name',
    'teams[].name',
    'activities[].name',
    'activities[].venue',
    'activities[].results[].participant.displayName',
    'activities[].results[].participant.guestSchool',
    'activities[].results[].team.name',
  ],
  // GET /api/programs rows also carry provider contact fields —
  // staff/vendor-entered strings the output schema omits.
  list_school_programs: [
    'programs[].name',
    'programs[].description',
    'programs[].providerName',
    'programs[].providerEmail',
    'programs[].providerPhone',
  ],
  list_program_registrations: ['registrations[].programName', 'registrations[].studentName', 'registrations[].notes'],
  list_fundraising_campaigns: ['campaigns[].name', 'campaigns[].description'],
  get_sales_stats: ['itemBreakdown[].name', 'itemBreakdown[].restaurant', 'classBreakdown[].className'],
  get_meal_counts: ['items[].restaurantName', 'items[].menuItemName'],
  // GET /api/schools/:id/restaurants rows carry vendor-entered contact
  // fields (managers see them; address reaches every member) plus the
  // restaurant name/description.
  list_school_restaurants: [
    'restaurants[].name',
    'restaurants[].description',
    'restaurants[].contactName',
    'restaurants[].contactEmail',
    'restaurants[].contactPhone',
    'restaurants[].address',
  ],
  create_school_restaurant: ['name', 'description'],
  // GET /api/restaurants/:id/items returns the full catalog row:
  // localName, ingredients, dietary tags, toppings and choice groups
  // are all vendor/school-authored text beyond the declared name and
  // description.
  list_restaurant_menu_items: [
    'items[].name',
    'items[].localName',
    'items[].description',
    'items[].ingredients[]',
    'items[].dietaryTags[]',
    'items[].toppings[]',
    'items[].toppings[].name',
    'items[].choiceGroups[].name',
    'items[].choiceGroups[].options[].name',
  ],
  create_restaurant_menu_item: ['name', 'description'],
  update_restaurant_menu_item: ['name', 'description'],
  draft_announcement: ['title', 'body', 'translations[].title', 'translations[].body'],
  get_operation_status: ['title', 'body'],
  // Fields the output schema does not fully declare (shallow or absent
  // outputSchema): best-effort paths, skipped when the payload lacks
  // them.
  //
  // get_my_calendar proxies GET /api/users/me/calendar verbatim. Its
  // payload (apps/backend routes/users/calendar.ts) carries PAC- and
  // school-authored text: event names/descriptions, holiday names,
  // menu item and choice names, order item names and choice snapshots,
  // user notes, and student/school display names.
  get_my_calendar: [
    'students.*.name',
    'students.*.schoolName',
    'days[].holidayName',
    'days[].menuItems[].name',
    'days[].menuItems[].restaurantName',
    'days[].menuItems[].choiceGroups[].name',
    'days[].menuItems[].choiceGroups[].options[].name',
    'days[].menuItems[].toppings[].name',
    'days[].orders[].studentName',
    'days[].orders[].items[].menuItemName',
    'days[].orders[].items[].name',
    'days[].orders[].items[].selectedChoices[].groupName',
    'days[].orders[].items[].selectedChoices[].optionName',
    'days[].orders[].items[].selectedToppings[]',
    'days[].events[].name',
    'days[].events[].description',
    // summarizeEventVolunteerShifts falls back to the shift title when a
    // single open shift has no start/end times (calendar-cdn.ts).
    'days[].events[].volunteer.singleShiftLabel',
    'days[].notes[]',
    'days[].notesByType.*',
    'schoolCalendars.*.holidays[].name',
    'schoolCalendars.*.holidays[].description',
    'schoolCalendars.*.holidays[].location',
  ],
  // get_quick_picks returns remembered[menuItemId] = selectedChoices[]
  // straight from remembered_choices.selected_choices_json, which the
  // client writes unchecked; a richer client can store the resolved
  // choice snapshot whose groupName/optionName are school-authored.
  get_quick_picks: ['remembered.*.[].groupName', 'remembered.*.[].optionName'],
  // GET /api/events/tickets/mine selects e.location alongside eventName.
  list_my_event_registrations: ['tickets[].eventName', 'tickets[].location'],
  // GET /api/volunteers/my-signups selects e.location as eventLocation
  // and v.notes alongside the shift/event names.
  list_my_volunteer_signups: [
    'signups[].shiftTitle',
    'signups[].eventName',
    'signups[].eventLocation',
    'signups[].notes',
  ],
  // The anonymous public directory (#5450) returns school- and
  // event-author-entered text: names, street addresses and event
  // locations. Slugs, codes and URLs are not free text.
  find_school: ['schools[].name'],
  school_profile: ['name', 'address'],
  public_school_events: ['events[].name', 'events[].location'],
  // Clubs (#5538): member names and every staff/parent-authored label —
  // season and team names, fixture titles and notes, race names, RSVP
  // notes and result-board names are all user-entered text.
  list_my_club_memberships: ['members[].firstName', 'members[].lastName', 'members[].knownAs'],
  list_club_seasons: [
    'seasons[].name',
    'seasons[].description',
    'seasons[].registrations[].memberName',
    'seasons[].registrations[].notes',
  ],
  list_club_season_registrations: ['registrations[].memberName', 'registrations[].notes'],
  list_club_teams: ['teams[].name', 'teams[].staff[].memberName'],
  get_club_team: [
    'name',
    'staff[].memberName',
    'roster[].memberName',
    'roster[].member.firstName',
    'roster[].member.lastName',
    'roster[].member.knownAs',
  ],
  list_club_fixtures: ['fixtures[].title', 'fixtures[].location', 'fixtures[].opponent', 'fixtures[].notes'],
  get_club_fixture: ['title', 'location', 'opponent', 'notes', 'teamName', 'rsvps[].memberName', 'rsvps[].note'],
  list_club_races: ['races[].name', 'races[].location', 'races[].entries[].memberName'],
  get_club_race: ['name', 'location', 'entries[].memberName'],
  list_club_race_entries: ['entries[].memberName'],
  get_club_race_results: ['race.name', 'results[].name', 'results[].category', 'results[].ageGroup'],
  list_club_members: ['members[].firstName', 'members[].lastName', 'members[].knownAs'],
  // Club write echoes (#5538): the write tools return the stored free
  // text they were given (or the staff roster's member names).
  create_club_season: ['name'],
  create_club_team: ['name'],
  create_club_fixture: ['title', 'location', 'opponent', 'notes'],
  set_club_team_staff: ['staff[].memberName'],
};

// Invisible and control characters that can hide or reorder text:
// zero-width spaces and joiners, word joiner, BOM, bidi embeddings and
// overrides, isolates, and the Unicode tag block. Visible characters —
// including every letter of Spanish, French and Chinese — are kept.
function isStripped(codePoint: number): boolean {
  return (
    (codePoint >= 0x200b && codePoint <= 0x200c) ||
    codePoint === 0x2060 ||
    codePoint === 0xfeff ||
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2066 && codePoint <= 0x2069) ||
    (codePoint >= 0xe0000 && codePoint <= 0xe007f)
  );
}

const PICTOGRAPH = /\p{Extended_Pictographic}/u;

/**
 * Remove invisible and bidi-control characters from untrusted text.
 * U+200D (ZWJ) survives only between two emoji, so family emoji
 * sequences keep working while a joiner cannot smuggle hidden text.
 * Never throws; returns the input unchanged when there is nothing to
 * strip.
 */
export function cleanUntrustedText(text: string): string {
  const chars = [...text];
  let out = '';
  let changed = false;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i] as string;
    const cp = ch.codePointAt(0) as number;
    if (cp === 0x200d) {
      const prev = i > 0 ? chars[i - 1] : undefined;
      const next = i + 1 < chars.length ? chars[i + 1] : undefined;
      if (prev !== undefined && next !== undefined && PICTOGRAPH.test(prev) && PICTOGRAPH.test(next)) {
        out += ch;
      } else {
        changed = true;
      }
      continue;
    }
    if (isStripped(cp)) {
      changed = true;
      continue;
    }
    out += ch;
  }
  return changed ? out : text;
}

interface PathSeg {
  key: string;
  /** `key[]` — apply the rest to each element of the array. */
  many: boolean;
  /** `*` — apply the rest to every value of an object (or element of an array). */
  any: boolean;
}

function parsePath(path: string): PathSeg[] {
  return path.split('.').map((raw) => {
    if (raw === '*') return { key: '*', many: false, any: true };
    if (raw === '[]') return { key: '', many: true, any: false };
    const many = raw.endsWith('[]');
    return { key: many ? raw.slice(0, -2) : raw, many, any: false };
  });
}

function isIndexable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

interface CleanResult {
  value: unknown;
  /** True when at least one string was found under this path. */
  hit: boolean;
}

function applySegs(value: unknown, segs: readonly PathSeg[]): CleanResult {
  if (segs.length === 0) {
    if (typeof value === 'string') return { value: cleanUntrustedText(value), hit: true };
    return { value, hit: false };
  }
  const seg = segs[0] as PathSeg;
  const rest = segs.slice(1);
  if (seg.any) {
    if (Array.isArray(value)) {
      let hit = false;
      const out = value.map((item) => {
        const r = applySegs(item, rest);
        hit = hit || r.hit;
        return r.value;
      });
      return { value: hit ? out : value, hit };
    }
    if (isIndexable(value)) {
      let hit = false;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        const r = applySegs(v, rest);
        hit = hit || r.hit;
        out[k] = r.value;
      }
      return { value: hit ? out : value, hit };
    }
    return { value, hit: false };
  }
  if (!isIndexable(value)) return { value, hit: false };
  // A bare `[]` segment iterates the value itself when it is an array
  // (reached through `*` on a map-of-arrays).
  const child = seg.key === '' ? value : (value as Record<string, unknown>)[seg.key];
  if (seg.many) {
    if (!Array.isArray(child)) return { value, hit: false };
    let hit = false;
    const out = child.map((item) => {
      const r = applySegs(item, rest);
      hit = hit || r.hit;
      return r.value;
    });
    if (!hit) return { value, hit: false };
    // A bare `[]` segment replaces the array value itself; a `key[]`
    // segment replaces the property on its parent object.
    if (seg.key === '') return { value: out, hit: true };
    return { value: { ...(value as Record<string, unknown>), [seg.key]: out }, hit: true };
  }
  const r = applySegs(child, rest);
  if (!r.hit) return { value, hit: false };
  return { value: { ...(value as Record<string, unknown>), [seg.key]: r.value }, hit: true };
}

/**
 * Clean the declared untrusted fields of a tool result. Returns the
 * data unchanged (same reference) when the tool declares no fields or
 * none resolve to a string. Never throws.
 */
export function cleanUntrusted(tool: string, data: unknown): { data: unknown; paths: string[] } {
  const declared = UNTRUSTED_FIELDS[tool];
  if (!declared?.length || data === null || data === undefined) return { data, paths: [] };
  let value: unknown = data;
  const paths: string[] = [];
  for (const path of declared) {
    const r = applySegs(value, parsePath(path));
    if (r.hit) {
      value = r.value;
      paths.push(path);
    }
  }
  return { data: value, paths };
}
