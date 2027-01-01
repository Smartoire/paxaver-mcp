/**
 * Authorization policy tests: capability table, role gating, tool visibility.
 */

import { describe, it, expect } from 'vitest';
import { ALL_TOOLS } from '../src/schemas.js';
import {
  canSeeTool,
  checkToolAuthorization,
  resolveToolName,
  TOOL_ALIASES,
  TOOL_POLICIES,
  getToolPolicy,
} from '../src/lib/policies.js';

describe('Authorization policy', () => {
  it('canonical catalog exposes exactly 100 tools, 54 parent-visible', () => {
    expect(ALL_TOOLS.length).toBe(100);
    const parent = { isPlatformAdmin: false, permissions: [] };
    const parentVisible = ALL_TOOLS.filter((t) => canSeeTool(t.name, parent));
    expect(parentVisible.length).toBe(54);
  });

  it('calendar and notification reads are own-data only: never visible or callable by a child', () => {
    const child = { isPlatformAdmin: false, permissions: [], assistantMode: 'child' as const };
    for (const name of ['get_my_calendar', 'list_my_notifications']) {
      expect(TOOL_POLICIES[name]?.classifications).toContain('PRIVACY_SENSITIVE');
      expect(canSeeTool(name, child), `${name} visible to child`).toBe(false);
      expect(checkToolAuthorization(name, child), `${name} callable by child`).toBe('forbidden');
    }
  });

  it('every canonical tool has a policy entry', () => {
    for (const tool of ALL_TOOLS) {
      expect(TOOL_POLICIES[tool.name], `missing policy for ${tool.name}`).toBeDefined();
    }
  });

  it('legacy names are aliases, never catalog entries', () => {
    const catalog = new Set(ALL_TOOLS.map((t) => t.name));
    for (const legacy of Object.keys(TOOL_ALIASES)) {
      expect(catalog.has(legacy), `${legacy} is in the canonical catalog`).toBe(false);
      const canonical = TOOL_ALIASES[legacy];
      expect(canonical, `alias ${legacy} has no target`).toBeDefined();
      expect(TOOL_POLICIES[canonical!], `alias ${legacy} targets a tool without a policy`).toBeDefined();
    }
    // order_lunch skipped the wallet-only draft review flow and is removed:
    // no catalog entry, alias or policy.
    expect(catalog.has('order_lunch')).toBe(false);
    expect(TOOL_ALIASES['order_lunch']).toBeUndefined();
    expect(TOOL_POLICIES['order_lunch']).toBeUndefined();
  });

  it('aliases resolve to canonical names', () => {
    expect(resolveToolName('get_menu')).toBe('get_lunch_menu');
    expect(resolveToolName('finalize_order')).toBe('pay_lunch_order_draft');
    expect(resolveToolName('get_lunch_menu')).toBe('get_lunch_menu');
  });

  it('admin tools are hidden from non-admin users', () => {
    const ctx = { isPlatformAdmin: false, permissions: [] };
    expect(canSeeTool('create_school_restaurant', ctx)).toBe(false);
    expect(canSeeTool('archive_restaurant_menu_item', ctx)).toBe(false);
    expect(canSeeTool('create_school_event', ctx)).toBe(false);
  });

  it('report tools follow their backend route guards: treasurer sees reconciliation only', () => {
    const treasurer = { isPlatformAdmin: false, permissions: ['treasurer'] };
    expect(canSeeTool('get_reconciliation_summary', treasurer)).toBe(true);
    expect(canSeeTool('get_sales_stats', treasurer)).toBe(false);
    const member = { isPlatformAdmin: false, permissions: ['pac_member'] };
    expect(canSeeTool('get_sales_stats', member)).toBe(true);
    // The meal-counts export guard admits pac_cordinator only.
    expect(canSeeTool('get_meal_counts', treasurer)).toBe(false);
    expect(canSeeTool('get_meal_counts', member)).toBe(false);
    const coordinator = { isPlatformAdmin: false, permissions: ['pac_cordinator'] };
    expect(canSeeTool('get_meal_counts', coordinator)).toBe(true);
  });

  it('admin tools are visible to pac_cordinator', () => {
    const ctx = { isPlatformAdmin: false, permissions: ['pac_cordinator'] };
    expect(canSeeTool('create_school_restaurant', ctx)).toBe(true);
    expect(canSeeTool('archive_restaurant_menu_item', ctx)).toBe(true);
  });

  it('announcement drafts are limited to PAC coordinators', () => {
    // The backend gates every announcement route on an approved
    // pac_cordinator (isApprovedPacCoordinator) — pac_member cannot
    // succeed, so the tools stay hidden from it (#5611).
    const member = { isPlatformAdmin: false, permissions: ['pac_member'] };
    const eventOnly = { isPlatformAdmin: false, permissions: ['event_cordinator'] };
    expect(checkToolAuthorization('draft_announcement', member)).toBe('forbidden');
    expect(canSeeTool('draft_announcement', member)).toBe(false);
    expect(canSeeTool('get_operation_status', member)).toBe(false);
    expect(checkToolAuthorization('draft_announcement', eventOnly)).toBe('forbidden');
    expect(canSeeTool('get_operation_status', eventOnly)).toBe(false);
    expect(getToolPolicy('draft_announcement')?.requiresConfirmation).toBe(true);
    expect(getToolPolicy('get_operation_status')?.mutates).toBe(false);
  });

  it('publish tools are limited to the two publish roles (#5099)', () => {
    // The backend gates both publish routes on pac_cordinator or
    // lunch_cordinator — every other member role stays hidden.
    for (const role of ['pac_cordinator', 'lunch_cordinator']) {
      const ctx = { isPlatformAdmin: false, permissions: [role] };
      expect(canSeeTool('publish_school_menu', ctx), role).toBe(true);
      expect(canSeeTool('get_publish_status', ctx), role).toBe(true);
      expect(checkToolAuthorization('publish_school_menu', ctx), role).toBe('ok');
    }
    for (const permissions of [[], ['pac_member'], ['event_cordinator'], ['treasurer']]) {
      const ctx = { isPlatformAdmin: false, permissions };
      expect(canSeeTool('publish_school_menu', ctx), permissions.join(',')).toBe(false);
      expect(canSeeTool('get_publish_status', ctx), permissions.join(',')).toBe(false);
      expect(checkToolAuthorization('publish_school_menu', ctx), permissions.join(',')).toBe('forbidden');
      expect(checkToolAuthorization('get_publish_status', ctx), permissions.join(',')).toBe('forbidden');
    }
    expect(getToolPolicy('publish_school_menu')?.mutates).toBe(true);
    expect(getToolPolicy('publish_school_menu')?.requiresConfirmation).toBe(true);
    expect(getToolPolicy('get_publish_status')?.mutates).toBe(false);
  });

  it('list_pending_approvals is visible to the two sign-off roles only', () => {
    for (const role of ['pac_cordinator', 'treasurer']) {
      const ctx = { isPlatformAdmin: false, permissions: [role] };
      expect(canSeeTool('list_pending_approvals', ctx), role).toBe(true);
      expect(checkToolAuthorization('list_pending_approvals', ctx), role).toBe('ok');
    }
    for (const permissions of [[], ['event_cordinator'], ['pac_member'], ['lunch_cordinator']]) {
      const ctx = { isPlatformAdmin: false, permissions };
      expect(canSeeTool('list_pending_approvals', ctx), permissions.join(',')).toBe(false);
      expect(checkToolAuthorization('list_pending_approvals', ctx), permissions.join(',')).toBe('forbidden');
    }
  });

  it('read tools are visible to all authenticated users', () => {
    const ctx = { isPlatformAdmin: false, permissions: [] };
    expect(canSeeTool('get_my_context', ctx)).toBe(true);
    expect(canSeeTool('get_my_wallet_balance', ctx)).toBe(true);
    expect(canSeeTool('get_lunch_menu', ctx)).toBe(true);
  });

  it('platform admin sees all tools', () => {
    const ctx = { isPlatformAdmin: true, permissions: [] };
    expect(canSeeTool('create_school_restaurant', ctx)).toBe(true);
    expect(canSeeTool('archive_restaurant_menu_item', ctx)).toBe(true);
  });

  it('forbidden tool call returns "forbidden"', () => {
    const ctx = { isPlatformAdmin: false, permissions: [] };
    expect(checkToolAuthorization('create_school_restaurant', ctx)).toBe('forbidden');
  });

  it('authorized tool call returns "ok"', () => {
    const ctx = { isPlatformAdmin: false, permissions: ['pac_cordinator'] };
    expect(checkToolAuthorization('create_school_restaurant', ctx)).toBe('ok');
  });

  it('financial tools are classified FINANCIAL + require confirmation', () => {
    expect(getToolPolicy('pay_lunch_order_draft')?.classifications).toContain('FINANCIAL');
    expect(getToolPolicy('pay_lunch_order_draft')?.requiresConfirmation).toBe(true);
    expect(getToolPolicy('change_lunch_order')?.classifications).toContain('FINANCIAL');
    expect(getToolPolicy('change_lunch_order')?.requiresConfirmation).toBe(true);
    expect(getToolPolicy('change_lunch_order')?.mutates).toBe(true);
    expect(getToolPolicy('register_for_event')?.classifications).toContain('FINANCIAL');
    expect(getToolPolicy('register_for_program')?.classifications).toContain('FINANCIAL');
    expect(getToolPolicy('register_for_program')?.requiresConfirmation).toBe(true);
  });

  it('destructive tools are classified DESTRUCTIVE', () => {
    expect(getToolPolicy('archive_restaurant_menu_item')?.classifications).toContain('DESTRUCTIVE');
    expect(getToolPolicy('cancel_school_event')?.classifications).toContain('DESTRUCTIVE');
  });

  it('family benefits info tools are read-only and never visible or callable by a child', () => {
    const parent = { isPlatformAdmin: false, permissions: [] };
    const child = { isPlatformAdmin: false, permissions: [], assistantMode: 'child' as const };
    for (const name of ['list_family_benefits_info', 'get_family_benefit_info']) {
      const policy = getToolPolicy(name);
      expect(policy?.mutates, name).toBe(false);
      expect(policy?.requiresConfirmation, name).toBe(false);
      expect(policy?.classifications, name).toEqual(['READ']);
      expect(canSeeTool(name, parent), `${name} hidden from parent`).toBe(true);
      expect(checkToolAuthorization(name, parent), `${name} refused for parent`).toBe('ok');
      expect(canSeeTool(name, child), `${name} visible to child`).toBe(false);
      expect(checkToolAuthorization(name, child), `${name} callable by child`).toBe('forbidden');
    }
  });

  it('read tools are not mutating', () => {
    expect(getToolPolicy('get_my_context')?.mutates).toBe(false);
    expect(getToolPolicy('get_my_wallet_balance')?.mutates).toBe(false);
    expect(getToolPolicy('get_lunch_menu')?.mutates).toBe(false);
  });

  it('a tool without a policy is "forbidden"', () => {
    const ctx = { isPlatformAdmin: false, permissions: [] };
    expect(checkToolAuthorization('nonexistent_tool', ctx)).toBe('forbidden');
  });
});
