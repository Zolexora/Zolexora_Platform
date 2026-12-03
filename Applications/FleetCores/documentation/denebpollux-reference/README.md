# Deneb Pollux reference investigation

## Purpose

This directory holds a **local, evidence-led reference investigation** of
`https://app.denebpollux.com/app`. It is not a source-code import or a plan to
copy the product. Its purpose is to compare workflows with Zolexora Fleetcores and
then choose the faster, safer, and more maintainable design for each feature.

## Scope and boundary

- Capture only the public application shell and assets first.
- Use an authorised, least-privilege test account for authenticated flows.
- Do not bypass authentication, probe other tenants, modify records, or run
  destructive/security tests.
- Treat every route, endpoint, collection name, and label found in a client
  bundle as a **static candidate**, not proof that it can be reached or used.

## Phase 1: public application capture

Captured on 2026-12-01 using a standard desktop-browser user agent:

- Login/application HTML and response headers
- Main Meteor JavaScript bundle (about 8 MB)
- Main stylesheet
- SHA-256 checksums for the captured files

The downloaded files remain in `public-artifacts/` as an ignored local cache;
they must not be committed as Zolexora source or redistributed.

### Observed technical baseline

| Area | Publicly observed result |
| --- | --- |
| Web framework | Meteor 2.16 single-page application |
| Server indicator | Express response header |
| Static delivery | CloudFront-hosted application assets |
| Client routing | 224 static route candidates recovered from the main bundle |
| Realtime client capability | Meteor subscription and WebSocket references |
| Error/feature tooling | Sentry and LaunchDarkly references |
| External capability references | Maps, WhatsApp, Razorpay, PDF, payment, and duty-location services |

The public response included standard HTTPS protections such as HSTS,
`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, a referrer policy,
and a content-security policy. The effective security of authenticated APIs and
server-side authorization cannot be determined from this capture.

### Recovered functional map

The following is organized from static route names, so it is a feature
inventory to verify—not an implementation claim.

| Domain | Candidate workflows |
| --- | --- |
| Access | login, enrolment, password reset, email verification, SSO, profile |
| Booking operations | booking creation/editing, booking statuses, duties, auto-allotment, availability, dispatch/tracking |
| Parties | customers, customer groups/contacts/custom fields, suppliers, supplier groups, supplier drivers and vehicles |
| Fleet | drivers, vehicles, vehicle groups, fuel, fuel stations/costs, vehicle expenses |
| Commercial setup | client pricing, supplier pricing, billing items, taxes, duty types, labels |
| Finance | billing, invoices, purchases, purchase payments, receipts, payment requests, credit/debit notes, petty cash, payroll |
| Organisation | business profile, branches, bank accounts, employees, employee bands, permission profiles, messages, SMS, email, exports |
| Operations support | duty supporters, call logs, external GPS, licence tracking, feedback forms |
| Governance | report requests, webhooks/history, verification, developer settings, usage invoices |

## Evidence limitations

REA attempted a full static JavaScript application graph for the 8 MB bundle.
Its provider stopped with `SIGTERM` before parsing the bundle, so it produced
no graph, endpoint, or call-flow findings. This is recorded as a tooling
limitation, not evidence that those relationships do not exist. Route and
feature candidates above were recovered from literal client-bundle references.

## Next phases

1. Capture the authorised sign-in flow and authenticated navigation map.
2. Record read-only network shapes per page: endpoint/method, request fields,
   response schema, pagination, filtering, and realtime subscriptions.
3. Build a feature-by-feature comparison matrix against FleetCores—keep only useful
   workflows and redesign weaker ones.
4. Review FleetCores API/database implementations for indexes, query plans,
   authorization boundaries, rate limits, and payload size; do not infer the
   reference product's database schema from its client bundle.

## Required access for Phase 2

Use a dedicated read-only test account with non-production data. Do not send a
password in chat. Provide it through an approved secret channel or authenticate
an isolated browser session that can be inspected locally. Before each active
scenario, we will agree on the precise page and read-only actions to capture.

## Phase 2: authorised read-only session (in progress)

An authorised audit account was supplied through Infisical and used only in an
isolated temporary browser profile. The observed authenticated session confirms
the following, without retaining tenant data:

- A two-step login flow: email, then password.
- A dashboard with a command-style search, alerts, expiry monitoring, and
  top-level Duties, Operations, Reports, and Masters navigation.
- A booking list with status tabs, text/date filtering, sortable columns, and
  50-row pagination.
- A create-booking workflow covering customer/passenger, route, vehicle group,
  duty type, schedule, garage/reporting timing, dispatch/billing, price and
  extra-rate overrides, notes, attachments, labels, and an unconfirmed flag.
- Separate customer and supplier pricing screens. Each is a duty-type/city
  filtered vehicle-group grid with additional-KM and additional-hour fields.
- Searchable customer, driver, and vehicle masters; billing, purchase invoices,
  receipts, payment gateway, vehicle fuel, and report-request screens.

### Protocol observation

The authenticated browser opened a SockJS WebSocket on the same application
origin and used Meteor DDP messages. The observed subscription names include:

- `vehicle_groups`, `duty_types`, `cities`
- `customer_pricing`
- `_roles`, `meteor.loginServiceConfiguration`, and autoupdate metadata
- `sos_alerts_active`, `duty_need_attention_count`, and a usage-invoice flag

This proves a real-time Meteor subscription model is in use. It does **not**
prove server-side collection layout, publication filters, authorization rules,
or query/index design. Raw DDP frames can contain session-resume material and
tenant data, so they are deliberately not saved or exported.

See [feature-inventory.md](feature-inventory.md) for the sanitized working
inventory and comparison criteria.
