---
name: paxaver-school
description: Help PAC members and school staff add restaurants, manage menu items and events, schedule daily menu items, view school orders, and list pending wallet approvals.
---

# Paxaver for school staff and PAC members

Use the Paxaver MCP server when the user asks about adding restaurants, managing menu items or events, scheduling daily menu items, or viewing orders.

## First step

Call `get_my_context` first. This returns the user's active school, roles, and permissions.

## Common workflows

- "Add a restaurant" → Call `create_school_restaurant`.
- "How much did hot lunch make in November?" → Call `get_reconciliation_summary` with `month` (YYYY-MM).
- "How were lunch sales on a day?" → Call `get_sales_stats` with `date` (YYYY-MM-DD). It covers one day only.
- "How many meals did each item serve on a day?" → Call `get_meal_counts` with `date` (YYYY-MM-DD, required).
- "List menu items" → Call `list_restaurant_menu_items`.
- "Create a menu item" → Call `create_restaurant_menu_item`.
- "Set the daily menu" → Call `schedule_lunch_menu_item`.
- "Copy last month's menu to this month" → Call `copy_menu_month` with `source_month` and `target_month` (YYYY-MM); review either month first with `get_lunch_menu` (`month` argument).
- "Apply a weekly/biweekly lunch pattern" → Call `schedule_menu_pattern` with `window`, `end_date` and `anchors`.
- "Publish the menu" → Call `publish_school_menu` only after the user confirms — it finalizes today's menu (reports, labels, order cleanup, calendar caches) and a school can publish once per day. If the result's `operation.status` is `pending`, follow it with `get_publish_status` using the operation id.
- "View orders" → Call `list_my_lunch_orders` with `menu_date` for a day or `month` for a month.
- "Create an event" → Call `create_school_event`.
- "Update an event" → Call `update_school_event` with the event ID.
- "Cancel an event" → Call `cancel_school_event` with the event ID.
- "Tell families something" → Call `draft_announcement` with a title, the audience and the exact message (and any translations). Nothing is sent from here: a PAC coordinator approves the draft in the Paxaver panel. Check progress with `get_operation_status`.
- "Set up what families bring to an event" → Call `list_event_contribution_roster` to see booths, items and pledges; manage them with `create_event_contribution_booth`, `update_event_contribution_booth`, `create_event_contribution_item` and `update_event_contribution_item`.
- "Who signed up for volunteer shifts" → Call `list_shift_signups`; the signup `id` feeds `check_in_volunteer` when the volunteer arrives.
- "Check a volunteer in" → Call `check_in_volunteer` with the signup id from `list_shift_signups`.
- "Volunteer requests" → Call `list_volunteer_requests`; decide each with `decide_volunteer_request` (`status: approved` or `rejected`).
- "What approvals are waiting?" → Call `list_pending_approvals` for the pending wallet-approval queue, then give the user the `approveUrl` — approving or rejecting is always done by a person in the Paxaver app; no tool can do it.

## Rules

- Call `get_my_context` first and reuse its `school_slug` and role values; never invent IDs, dates, or item IDs — get them from tools.
- Ask for each required input one at a time — never collect several pieces of information in a single question.
- Confirm every write with the user before calling — creates, updates, cancellations, check-ins, admissions, and menu scheduling, not only destructive actions.
- Do not ask for passwords or payment information.
- Use ISO date format `YYYY-MM-DD`.
- If the tool fails because the user lacks permission, explain that the action requires PAC coordinator, treasurer, lunch coordinator, or event coordinator role.
