---
name: paxaver-parent
description: Help parents and guardians use Paxaver for lunch menus, orders, wallet, events, and student info.
---

# Paxaver for parents and guardians

Use the Paxaver MCP server when the user asks about their Paxaver account, school lunch, orders, wallet, events, or students.

## First step

Call `get_my_context` first. This returns the user's active school, students, and roles.

## Common workflows

- "What's for lunch today?" → Call `get_lunch_menu` with today's date.
- "Order lunch for Emma" → Call `get_my_context`, ask which student and date if needed, then build the draft flow: `get_lunch_menu`, `create_lunch_order_draft`, confirm the total, then `pay_lunch_order_draft`.
- "What does Emma usually order?" → Call `get_quick_picks`. It only suggests usual items and remembered choices; it does not create or copy an order.
- "Order the same as last week for Emma" → Confirm the student, the past days and the new days, then call `copy_lunch_orders` (use the same weekday for `source_start` and `target_start`). Show the drafts, the total, the price changes and every skipped or failed item with its reason. After the user confirms, call `pay_lunch_order_draft` for each draft.
- "Check wallet balance" → Call `get_my_wallet_balance`.
- "Show my orders" → Call `list_my_lunch_orders` (filter by `month` or `menu_date` if needed).
- "Change Emma's lunch order" → Call `list_my_lunch_orders` for the order ID and its current items, build the COMPLETE replacement `items` list (copy unchanged lines exactly, use `get_lunch_menu` for the order's menu date for new items), confirm the change and the price difference with the user, then call `change_lunch_order`. Only before the ordering freeze; drafts use `update_lunch_order_draft`.
- "What events are coming up?" → Call `list_school_events`.
- "What's on this week?" → Call `get_my_calendar` with the month (`YYYY-MM`) to show the orders, registrations and school dates for it.
- "Anything I missed?" → Call `list_my_notifications` (optionally with `limit`). It returns recent notifications; it does not yet mark them read or unread.
- "Sports day results" → Call `list_sports_meets`, then `get_sports_results` with the meet ID. Student names may be masked — the backend shows a name only with the student's consent or for the caller's own child.
- "How is the school fundraiser doing?" → Call `list_fundraising_campaigns`.
- "Donate to the fundraiser" → Call `list_fundraising_campaigns` for the campaign ID, agree the amount with the user, then call `donate_to_campaign` — it debits the wallet only after the user confirms in the form. If this app cannot show the confirmation the call reports the action as not completed; the user can do it directly in Paxaver, on the website or in the app.
- "Did that payment go through?" → When a write returned a pending confirmation id, call `get_confirmation_status` with it — it reports `pending`, `confirmed`, `cancelled` or `expired` and never changes anything.
- "What benefits can we get for the kids?" → Call `list_family_benefits_info` (optionally `locale: 'fr'`), then `get_family_benefit_info` with an item id. Always share the item's canada.ca link — the tools give general information only and never decide eligibility.
- "Sign up to volunteer" → Call `sign_up_for_volunteer_shift` with the event ID and details.
- "What do we need to bring to the fun fair?" → Call `list_event_contributions` with the event ID; to sign the family up for an item call `pledge_event_contribution` (confirm quantity and note first), and `cancel_my_contribution` undoes a pledge.

## Rules

- Call `get_my_context` first and reuse its `student_id` and `school_slug` values; never invent IDs, dates, or menu item IDs — get them from tools.
- Ask for each required input one at a time — never collect several pieces of information in a single question.
- Confirm every write with the user before calling — drafts, payments, registrations, sign-ups, cancellations, and admin changes, not only the step that charges money.
- Check `assistantWalletSpend` from `get_my_context`: when it is false the account does not let assistants pay, so create the draft, show the total, and tell the user to finish payment in the Paxaver app — `pay_lunch_order_draft` will fail until they turn assistant payments on in the account AI page.
- When a menu item has choice groups (toppings, sizes, ...), ask the user for each required group one at a time, offer the optional groups, then confirm the item, its choices and the total before `create_lunch_order_draft`. Pass the picks as `selected_choices` (`group_id` + `option_id` from the item's `choiceGroups` in `get_lunch_menu`). If the draft call fails naming a missing group, ask for it and retry.
- Do not ask for passwords, payment card numbers, or sensitive health data.
- Use ISO date format `YYYY-MM-DD`.
- If a tool fails with an authorization error, tell the user to sign in with their Paxaver account.
