# UK readiness audit — Phase 1 (December 2026)

Audit of `origin/main` at `eb07063`, done on branch `feature/uk-hardening`. Phase 1 was read-only.
The **Phase 2** section lists the fixes made afterwards on the same branch, with their test results.

**Bottom line.**
- **India:** no India calculation changed because of the UK work. The India-related API tests (514) pass.
- **UK:** works as a demo-quality layer, not yet as a production payroll and compliance system.
  - Payroll is monthly only.
  - Nothing is submitted to HMRC: FPS and the VAT return are calculated and exported only.
  - The UK employee profile is mostly missing: no employment types, pay basis, postcode or contract records.
  - There were correctness defects. The highest-risk ones are fixed in this pass; the rest are listed below.
- **SaaS:** no cross-tenant data read was found. There are high-severity gaps in session lifetime, plan enforcement and login protection.

---

## 1. Baseline (before any change)

| Check | Result |
|---|---|
| `pnpm build:shared` | Pass |
| `pnpm -r typecheck` | Pass |
| API unit tests | 69 files, 1,086 tests, all pass |
| Tracker unit tests | 10 files, 122 tests, all pass |
| Shared package tests | 2 files, all pass |
| Web unit tests | None exist |
| Lint | No linter is configured in the repo |
| Playwright e2e (9 suites) | Not run. It needs the full stack, and CI does not run it either. |
| `prisma generate` locally | Blocked by Windows `EPERM`, because the running dev API holds the engine DLL. The generated client was already current, so typecheck still passed. |

## 2. Architecture (as found)

- **Monorepo (pnpm):**
  - `apps/api`: NestJS 11 and Prisma 6, 178 models in 10 schema files.
  - `apps/web`: React 18 and Vite.
  - `apps/tracker`: Electron 37.
  - `packages/shared`: zod contracts, permissions, navigation, region helpers.
  - `e2e`: Playwright.
- **Tenant isolation** comes from one Prisma `$extends` (`core/prisma/prisma.service.ts`).
  - It adds `tenantId` to every read, update and delete, and stamps it on creates, for each model that has the column.
  - `prisma.raw` is unscoped and reserved for platform and system code.
  - Background jobs run inside `runAsTenant`.
- **Region:**
  - `Tenant.region` is `IN` (default) or `GB`.
  - `packages/shared/src/region.ts` holds per-region currency, time zone, tax year, wording and money/date helpers. They read an "active region" resolver.
  - The API resolver reads an in-memory tenant→region cache (`core/region/region-cache.ts`), refreshed every 60 s.
  - Daily jobs written for India time are mirrored at UK local time for GB tenants (`region-cron.service.ts`).
  - UK logic sits in UK-only files (`payroll/uk/*`, `finance/lib/vat.ts`, `compliance-uk.ts`, `people/rtw/*`, `uk-leave-pack.ts`) or behind `isUk()` / `currentRegion()` branches. In those branches the India code stays verbatim in the `else`.
- **Roles:** employee, lead, manager, hr and admin. "Admin / CEO" is one system role, `admin`. Tenants can edit role permissions on Roles & access.

## 3. India feature inventory and regression status

| Area | Status | Tests |
|---|---|---|
| PF, ESI, PT, TDS (FY 2026-27) | Unchanged by UK work | `payroll/statutory.spec`, `payroll-calc.spec`, payslip specs |
| GST invoices, input GST, GSTR-3B | Unchanged (`lib/gst.ts` has no diff) | `gst.spec`, `invoice-rules.spec`, `finance.services.spec` |
| IST time handling | Equivalent; Kolkata keeps the fixed +330 offset with no Intl call | day-calc, rules, compliance specs |
| India holidays | Unchanged | None (gap) |
| IFSC, PAN, Aadhaar | Unchanged | `people.rules.spec`, `identity.spec` |

India behaviour changed by **non-UK** commits after the UK merge. These are intentional, but they change pay figures:
- A half-day leave now charges loss of pay (LOP) for the unworked half (`payroll-days.ts:83`, `leave-calc.ts:185`).
- Timesheet item decisions are now saved one by one instead of with the overall approval (`ApprovalsPage`).

**India test gaps:**
- No test of the India/UK engine selection in `payroll-engine.service`.
- No test of India holiday lists, the India compliance calendar or the NEFT bank file.
- No e2e test asserts any rupee, PF, TDS or GST figure.

## 4. UK feature inventory

Classification key: **Complete** = complete and verified · **Needs work** = implemented but needs improvement · **Partial** = partially implemented · **UI only** · **Stub** · **Missing** · **External** = requires an external integration.

### 4.1 Regional configuration and country switch

| Feature | Status | Notes |
|---|---|---|
| IN/GB per tenant, GBP, Europe/London with DST | Complete | `region.ts`, `region.spec` |
| UK wording (Clock in, Rotas, Line manager…) | Complete | India text is never altered (tested) |
| Switch page with confirmation and audit | Complete | `RegionPage.tsx`, `region.service.ts` |
| Switch limited to Admin / CEO | **Fixed in Phase 2** | Was grantable to any role through Roles & access |
| Switch blocked by financial history | **Fixed in Phase 2** | Was pay runs and invoices only; now also purchase bills and posted vouchers |
| India GSTIN kept across a switch | **Fixed in Phase 2** | Was erased on IN→GB |
| Region cache fails safe | **Fixed in Phase 2** | A failed first load silently treated every UK tenant as India |
| UK postcode, phone, company number, address format | Missing | Address is one free-text field |
| England / Wales / Scotland / Northern Ireland rules | Partial | Used for tax regime and bank holidays only |

### 4.2 People, onboarding, Right to Work

| Feature | Status | Notes |
|---|---|---|
| NI number (validated, AES-GCM encrypted, masked) | Needs work | Nobody can see the full value. Only Payroll can edit it. Joiner submissions are not audited. |
| Sort code / account number | Needs work | Validated only in onboarding. Sort code stored in plain text. |
| Employment type (fixed-term, part-time, zero-hours) | Missing | Enum is `FULL_TIME / INTERN / CONTRACT` |
| Pay basis (hourly / weekly) | Missing | Annual salary only |
| Contract details, employment history | Missing | — |
| Right to Work: methods, statuses, history, dashboard | Complete | `people/rtw/*` |
| RTW reminders 60/30/7 days | Needs work | Sent to HR only. Admins with the `*` permission get nothing. |
| "Joiner without a check" alert | Needs work | Can never fire on the start day; active staff without a check are never flagged |
| RTW blocks activation / onboarding completion | Missing | A joiner can start work with no check (legal risk) |
| Starter checklist A/B/C, P45, student loans | Complete | — |
| Starting tax code | Needs work | Always 1257L; Payroll can override it. Statement C should be BR. |
| Pension info, UK contract template | Missing | Offer and NDA templates are India-specific |

### 4.3 Payroll

| Feature | Status | Notes |
|---|---|---|
| PAYE: L/M/N/T, K (50% limit), BR, D0–D3, NT, 0T, S/C regimes | Needs work | Scottish bands and the D2/D3 crash are **fixed in Phase 2**. Emergency W1/M1/X suffix does not switch the basis. |
| NI: 17 categories, director annual method | Needs work | Monthly only. Director pro-rata missing. |
| Pension auto-enrolment | Needs work | State Pension age fixed at 66 (rising to 67 from 2026). No opt-out refund, re-enrolment or provider file. |
| Student loans 1/2/4/5, postgraduate | Complete (logic) | Several plans together use the lowest threshold only |
| SSP / SMP / SAP / SPP / ShPP / SPBP / SNCP | Partial | No eligibility checks (earnings limit, service, evidence). The 90% period restarts with each request. No week caps except SMP/SAP. Bank holidays drop SMP. |
| Pay frequencies | Monthly only | No weekly, fortnightly or four-weekly |
| Corrections / supplementary runs | Missing | Schema fields exist but are unused |
| Payslip (tax code, masked NI, year-to-date) | Needs work | No employer PAYE reference. Company "PAN" is relabelled as NI number. |
| Bank file | Partial | CSV, not BACS Standard 18 |
| FPS | Partial / External | CSV export only. "Mark as sent" was labelled **Sent**: **wording fixed in Phase 2**. |
| EPS, P60, P45 | Missing | Due dates appear in the calendar only |
| Rates config | Needs work | One versioned 2026/27 table. Overrides are unvalidated JSON. **2027/28 silently copies 2026/27.** |
| No India idle deduction for UK | Complete | — |
| Late-mark unpaid days | **Risk** | UK pay still deducts late-arrival penalties. That needs a written contract term (ERA 1996 s.13). |
| Finance journal | Needs work | Relief-at-source pension and salary sacrifice are posted wrongly; net wages are understated |

**2026/27 rates check against GOV.UK.** All employer figures match except the three Scottish values (now fixed) and the State Pension age. Checked:
- personal allowance and rest-of-UK and Welsh bands;
- NI thresholds and rates;
- student loan thresholds;
- SSP £123.25 with no waiting days;
- family pay £194.32;
- auto-enrolment trigger and band;
- minimum wage.

### 4.4 Time, leave and holidays

| Feature | Status | Notes |
|---|---|---|
| UK leave pack (13 types) | Needs work | No yearly caps on paternity, carer's or unpaid leave |
| 5.6 weeks / 28 days | Needs work | Full-time check only. Mid-year joiners can fall below the minimum. |
| Part-time pro-rata, hourly leave, irregular-hours 12.07% | Missing / UI only | The irregular-hours flag is never read |
| Leave year | Missing | Year-end is fixed at 1 January |
| Leaver holiday pay | Missing | — |
| Bank holidays E&W / SCT / NI 2026–27 | Complete | The missing Scottish 15 June 2026 holiday is **added in Phase 2** |
| Bank holidays for remote / no-location staff | Needs work | Lost once any location has a nation |
| DST in day boundaries | Needs work | Night shifts are 1 h off on clock-change nights. No tests. |
| Working Time Regulations (48 h, rest periods, opt-out) | Missing | — |
| Tracker in UK mode | **Risk** | The tracker's work date is fixed to IST, so UK evening work lands on the next day |

### 4.5 VAT, finance and compliance

| Feature | Status | Notes |
|---|---|---|
| VAT 20 / 5 / 0 / exempt / outside the scope | Needs work | One treatment per invoice |
| Reverse charge on imported services | **Missing** | VAT boxes 1, 4, 6 and 7 are wrong for a UK firm buying overseas SaaS |
| Input VAT estimate | Bug | Estimates 20/120 even when the supplier charged no VAT |
| Credit notes | Partial | Full cancellation only |
| VAT return | Partial | Live recalculation, no frozen filed figures, no MTD |
| UK chart of accounts | Complete | — |
| UK compliance calendar | Needs work | Dates correct. Confirmation statement wrongly defaults to the year end. No quarterly PAYE or first-accounts rule. |
| HMRC RTI / MTD | External | Nothing calls HMRC |

## 5. Security and SaaS risks (by severity)

**High:**
1. A tenant suspended for non-payment keeps access: refresh tokens are not revoked and tenant status is not checked on refresh.
2. Downgrading to Free keeps paid modules: plan limits are checked only when roles are edited.
3. Tracker device tokens are full user tokens valid for 365 days.
4. No login rate limiting, lockout or MFA.
5. Biometric devices authenticate by serial number only.
6. Any employee could read another person's private file by filing its ID in their own vault: **fixed in Phase 2**.
7. `region.manage` was grantable to any role: **fixed in Phase 2**.

**Medium:**
- Mock payment gateway fallback when Razorpay keys are absent.
- Hiring and restoring employees bypass the seat limit.
- Unchecked foreign keys supplied by the client: department, shift and employee IDs.
- Sockets ignore revocation.
- No helmet, HSTS or CSP. CORS allows `localhost:*` in production.
- Salary figures and the sort code are stored in plain text, and one static encryption key covers everything.
- `employees.manage` can open every private file in the tenant.
- Personal data appears in plain text in the audit log.

**Tests:** none for cross-tenant isolation.

## 6. Database impact (for the remaining work)

Phase 2 needed **no migration**. GSTIN parking uses the existing `Setting` table (`region.taxIds`).

The planned work needs only additive migrations:
- **Employee:** employment-type values (`PART_TIME`, `FIXED_TERM`, `ZERO_HOURS`), `contractEndDate`, `weeklyHours` / `fte`, `payBasis`, postcode.
- **Right to Work:** a partial unique index for one current check per employee, plus foreign keys to employee and file.
- **Payroll:** pay frequency on the run and profile; correction-run usage of the existing `runType` / `parentRunId`.
- **VAT:** per-line treatment, and a reverse-charge flag on purchases.
- **Leave:** leave-year settings.

None of these touches India rows. Default values keep India behaviour.

## 7. Phase 2: changes made on `feature/uk-hardening`

| Change | Files | Tests |
|---|---|---|
| `region.manage` is Admin-only: refused for other roles on grant, bulk replace and copy; the API also checks the role itself | `shared/permissions.ts`, `rbac/roles.service.ts`, `region/region.service.ts` | `region.service.spec.ts` |
| Switch blockers add recorded purchases and posted vouchers | `region.service.ts` | same |
| GSTIN / VAT number parked per region and restored when switching back; recorded in the audit | `region.service.ts` | same |
| Region cache: retry at startup, then refuse to start instead of defaulting UK tenants to India | `region.service.ts` | same |
| Vault: a self upload may only file the caller's own uploaded file | `documents/vault.service.ts` | `vault.service.spec.ts` (4) |
| Scottish 2026/27 bands corrected to the GOV.UK employer table; rates version `2026-27.2` | `payroll/uk/uk-rates.ts` | 2 hand-calculated Scottish tests |
| Rest-of-UK D2/D3 rejected by validation and the parser; a stored one now flags one person instead of failing the run | `shared/contracts/uk-payroll.ts`, `uk-statutory.ts` | 2 tests |
| Scottish World Cup bank holiday, 15 June 2026 | `time/lib/holiday-lists.ts` | updated list test |
| FPS and filing wording no longer implies an HMRC submission | `UkPayroll.tsx`, `uk-payroll.service.ts`, `FilingPage.tsx`, `RegionPage.tsx` | — |

`region.service.spec.ts` (22 tests) covers:
- Admin can switch; HR, manager, lead and employee are refused (403);
- audit entry with from/to;
- only the caller's tenant row and fields change; other tenants are untouched; no payroll, invoice, purchase or ledger rows are written;
- each blocker, and that only a platform admin can force;
- the GSTIN round trip;
- startup retry and refusal;
- Roles & access grant, bulk replace and copy all refuse `region.manage`.

**Results after the changes:**
- typecheck passes;
- API: 71 files, 1,115 tests pass;
- tracker: 122 tests pass;
- shared: 16 tests pass;
- web and API production builds pass.

Behaviour notes:
- Existing roles that were already granted `region.manage` keep the key in their list but are refused by the API.
- The "Mark filed" dialog now shows a one-line note for India tenants too. No India calculation changed.

## 7a. Phase 3, part 1: Right to Work gate (done)

Applies only to UK tenants. For India tenants `RtwService.workBlocker` returns `null` without any database read.

| Change | Files |
|---|---|
| On the start date, a UK joiner without a valid check stays ONBOARDING (so they can't clock in). HR and RTW managers are alerted daily until a check is recorded. | `employees/employees.service.ts` (`dailyLifecycle`) |
| Recording a valid check emits `rtw.checked`; the joiner then completes onboarding and becomes ACTIVE if their start date has come | `rtw/rtw.service.ts`, `people.jobs.ts`, `employees.service.ts` (`activateIfDue`) |
| Onboarding cannot complete, and HR's override is refused (409 `RTW_REQUIRED`), without a valid check | `onboarding/onboarding.service.ts` |
| Superseding the old check and inserting the new one now happen in one transaction | `rtw/rtw.service.ts` |
| Monday summary of people already working without a valid check (imported staff, lapsed checks) | `rtw/rtw.service.ts`, `rtw/rtw.rules.ts` |

**Tests:** 12 new, in `rtw/rtw.gate.spec.ts`.

**Results:**
- typecheck passes;
- API: 72 files, 1,127 tests pass;
- tracker: 122 tests pass;
- shared: 16 tests pass;
- both builds pass.

**Not changed, by decision:**
- Creating an employee with "skip onboarding" (used to import existing staff) is still allowed without a check. Such people appear in the Monday summary instead.
- The audit's "admins with `*` get no alerts" finding does not apply: no seeded role holds `*`, and Admin has `rtw.manage` by default.

**Still open:**
- A database-level "one current check" index needs an additive migration.
- The onboarding screen does not yet say *why* a UK onboarding is waiting: the right to work check.

## 7b. SaaS tenancy: plans, seats, expiry and suspension (done)

Applies to every tenant, India and UK alike. A workspace with no `Subscription` row (the operator's own, and tenants created before billing existed) is unaffected: it keeps every feature and has no seat limit.

| Change | Files |
|---|---|
| Fixes high risk 1. A suspended workspace is locked out. Every request except sign-out gets 403 `WORKSPACE_SUSPENDED`. Session refresh is refused and all of the tenant's refresh tokens are revoked. The web app returns to sign-in. | `billing/entitlements.guard.ts`, `entitlements.logic.ts`, `core/auth/auth.service.ts`, `web/lib/api.ts` |
| Suspension after 30 days unpaid now matches a suspension by Lexisora. It emails the admins, ends every session, writes an audit entry and pushes a realtime update. | `billing/billing.service.ts` (`dunning`) |
| Fixes high risk 2. Plan features are enforced on every request and in the session. Permissions the plan does not include are dropped: paid keys on Free, after a downgrade, or after a cancellation. Roles keep their stored keys, so an upgrade restores access without editing roles. | `core/auth/auth.middleware.ts`, `auth.service.ts` (`sessionUser`), `billing/entitlements.service.ts` |
| Fixes the medium seat-limit risk. Every new or restored login needs a free seat, whichever screen creates it: Add employee, import (reported per row), hire a candidate, or restore a deleted record. | `employees/employees.service.ts` (`create`, `restore`) |
| Lexisora's subscription prices show in ₹ for UK workspaces. Previously a UK tenant saw "£179" for a ₹179 price. New `formatRupees`; the workspace's own money still follows its region. | `shared/format.ts`, `billing.service.ts`, `BillingPage.tsx`, `CheckoutPage.tsx` |
| Enterprise terms never expire on their own because they are renewed offline. Lexisora platform admins are alerted daily once one has run past its end date. | `billing/billing.jobs.ts`, `billing.service.ts` |

Core and People reach these rules through `core/auth/entitlement-hooks.ts`, which Platform fills in at start-up. Before that, each hook does nothing.

**Tests:** 16 new, in `billing/saas-tenancy.spec.ts`. They cover:
- Company A (India, Free) and Company B (UK, Growth) side by side;
- plan filtering, including downgrade and cancellation;
- the seat limit on Free and on Growth, through `create` and `restore`;
- the suspended guard and session refresh;
- dunning suspension;
- the Enterprise term alert;
- rupee formatting for a UK workspace.

**Results:**
- typecheck passes;
- API: 73 files, 1,143 tests pass;
- tracker: 122 tests pass;
- shared: 16 tests pass;
- API and web builds pass.

**Needs a business decision (not built):**
- Pricing in other currencies (USD or GBP) and the GST treatment of services billed to overseas customers. Today every customer is invoiced in INR with Indian GST.
- A custom price per tenant, such as a flat monthly fee. Today the price is per seat: ₹179 a month on monthly billing, or ₹149 a month billed yearly. Discounts use promo codes; Enterprise is priced offline.

## 7c. Roadmap phase 1: employee lifecycle and Compliance centre (done)

Applies to both regions. Right to work and HMRC items show only for UK tenants; GST, TDS and PF deadlines only for India.

**Database** (additive migration `20261207000000_employee_lifecycle`):
- `Employee.probationEndDate` and `Employee.contractEndDate`
- `EmployeeDocument.expiresOn`
- new tables `CareerEvent` and `ResignationRequest`

Existing rows keep NULL values.

| Feature | What it does |
|---|---|
| Probation | New joiners get an end date from company policy (default 6 months, `0` = none, never for interns; HR changes it in the Compliance centre). The manager and HR are reminded 14 and 7 days before and on the day. HR confirms or extends from Profile → Career; the employee is told. |
| Career history | "Record promotion / transfer" changes the profile through the normal update (ID card, audit). Ordinary edits to designation, department or manager are also kept, as snapshots. |
| Resignation | Employees submit from Profile → Career; HR and the manager get an email. The employee can withdraw until HR decides. HR accepts on `/resignations` (opens the existing exit checklist) or declines with a note. Shows in "Awaiting your approval". |
| Contract and document expiry | HR sets "Contract ends"; employees and HR set "Valid until" on documents. Reminders go out when the warning window opens (default 30 days), 7 days before, on the day and the day after. |
| Timeline | Profile → Career lists joining, career events, salary revisions (only for those allowed to see pay), appraisals, right to work checks (UK), resignation and exit. |
| Compliance centre `/compliance` | New permission `compliance.view` (HR, Admin). Each module registers its own items: probation, contracts, documents, document verification, resignations, overdue exits, UK right to work, policy acknowledgements, training, tax filings (overdue or due soon) and UK FPS not marked as uploaded. One failing module does not hide the others. |
| Filing deadline alerts | Whoever has `filing.manage` is alerted 7 days and 1 day before a return is due, on the day, and the day after (India GST/TDS/PF, UK VAT/PAYE/FPS/CT). |
| Monday digest | HR gets a weekly email listing overdue probation reviews, contracts that have ended and expired documents. |

**Tests:** 27 new, in `people/lifecycle/lifecycle.spec.ts`.

**Results:**
- typecheck passes;
- API: 74 files, 1,170 tests pass;
- tracker: 122 tests pass;
- shared: 16 tests pass;
- both builds pass.

## 7d. Roadmap phases 2–8: approvals, self-service, workforce, analytics, mobile, integrations, AI assistant (done)

All database changes are additive (new tables, nullable or defaulted columns). No table, column or row is removed or rewritten. India keeps its behaviour: new settings start **off** or neutral (overtime off, working-time checks off for India, AI assistant off, no webhooks).

**Migrations to apply** (`pnpm --filter @lexisora/api db:sync`):
- `20261207000000_employee_lifecycle` (section 7c)
- `20261207010000_approval_delegation`
- `20261207020000_expense_claims`
- `20261207030000_workforce`
- `20261207040000_integrations`

| Area | What was added |
|---|---|
| Smart approvals | `/inbox`: every queue waiting on me, oldest first, with SLA tags. Out-of-office delegation (`ApprovalDelegation`, at most 90 days, one hop, no chains): leave, corrections, timesheets, expenses, overtime and shift swaps move to the delegate and come back when it ends. One reminder after `reminderHours`; a single escalation up the chain after `escalateAfterDays` (setting `approvals.sla`). |
| Self-service | `/my` workspace (today, waiting requests, balances, payslip, expenses). Expense claims (`ExpenseClaim`): receipt required by default, category limits, approver routing with delegation; on approval a non-taxable `PayrollAdjustment` (REIMBURSEMENT) is created and paid in the next run (India and UK: kept out of PAYE/NI and PF/ESI). Can also be marked as paid outside payroll. |
| Workforce | `/workforce`: overtime from attendance (policy `time.overtime`, **off by default**; approved overtime becomes an OVERTIME pay adjustment). Shift swaps (colleague accepts, manager approves, one-day assignments). UK working time (`time.workingTime`, defaults 48 h average over 17 weeks, 11 h daily rest, 6-day run; **off for India**), with 48-hour opt-out records. Shown in the Compliance centre. All limits are settings with a "check current law" note. |
| HR analytics | `/analytics` (`analytics.view`, HR and Admin): headcount, joiners and leavers, turnover, absence, lateness, leave, overtime, payroll cost (only for `payroll.manage`), departments, straight-line forecast labelled as an estimate. Insights are rule-based, department-level only, skip groups under 3 people, and are worded as "worth a look", never as verdicts about a person. Charts are plain SVG with a table view. |
| Mobile | Installable PWA (`manifest.webmanifest`, icons, `sw.js`). The service worker caches only the app shell and hashed assets, never `/api`, `/socket.io` or files. A phone tab bar (Home, Attendance, Approvals, Time off, More). Punches from the installed app are recorded as MOBILE only for people with `mobile.access`. |
| Integration centre | `/integrations` (`integrations.manage`, Admin): real status of email, Slack/Teams/webhooks, background jobs, video calls, GitLab, biometric devices, desktop tracker and the AI assistant. Government filing shows as **"Not available yet"** (HMRC RTI for UK; EPFO/ESIC/TDS for India); nothing is simulated. Failed jobs (after retries), webhook deliveries and mail are logged (`IntegrationLog`, recipients masked). Retry only for safe jobs (attendance recalculation, timesheets, ID cards, certificates) and webhook re-sends; payroll is never re-run from here. Webhooks (`OutboundWebhook`): Slack, Teams Workflows or signed HTTPS (HMAC-SHA256). The URL is encrypted; HTTPS only; private and local addresses refused at save and on every send (DNS checked); no redirects; paused after 20 failures in a row. Messages carry no names except celebrations, and no pay amounts. |
| AI HR assistant | `/assistant` (`assistant.use`). Off until the server has `ANTHROPIC_API_KEY` **and** an Admin turns it on for the company. It uses Claude (`claude-opus-5-5` by default, `AI_MODEL`) with read-only tools that each check the asker's permissions, before the call and again on every call. Tools see only the asker's own records (job details, leave balances and requests, attendance, payslips, expense claims, holidays, approval counts) and published policies the asker may read (the PDF is passed to the model). No tool can look up another employee. The system prompt forbids decisions (disciplinary, pay, approvals) and guessing figures. Conversations are not stored; the audit log keeps only which tools ran and token counts. |

**New permissions** (granted to the default roles at startup by `PermissionSyncService`):
- `approvals.delegate.manage`
- `expenses.self`, `expenses.approve`, `expenses.manage`
- `analytics.view`
- `integrations.manage` (Admin only)
- `assistant.use`

**Tests added:**

| Spec file | Tests |
|---|---|
| `delegation.spec.ts` | 19 |
| `expenses.spec.ts` | 15 |
| `workforce.spec.ts` | 16 |
| `analytics.spec.ts` (shared) | 19 |
| `integrations.spec.ts` (shared) | 27 |
| `integrations.spec.ts` (API) | 15 |
| `assistant.spec.ts` | 11 |

`org-approver.spec` gained a fixture stub; no test was removed.

**Results (7 December 2026):**
- shared, API and web typechecks pass;
- API: 79 files, 1,246 tests pass;
- shared: 62 tests pass;
- tracker: 122 tests pass;
- web and API builds pass.

The built API starts and maps every new route. It then stops at the existing region safety check because the local database (`localhost:5434`) was not running during the check.

**Still to do before production:**
1. Apply the migrations.
2. Set `ANTHROPIC_API_KEY` if the assistant is wanted.
3. Add the assistant to the employee privacy notice before turning it on (questions and the asker's own records go to Anthropic).
4. Review the overtime and working-time defaults per company.

**Live verification on the dev database (2026-12-07):**
- The schema changes were applied as a reviewed SQL diff: only CREATE TYPE, CREATE TABLE, CREATE INDEX and ADD COLUMN, with no DROP, ALTER COLUMN, TRUNCATE or DELETE. They were not applied with `db push --accept-data-loss`, and a re-diff showed no drift.
- Booted the API. As admin, these 16 endpoints returned 200: `integrations`, `integrations/log`, `webhooks`, `assistant/status`, `assistant/settings`, `analytics/overview`, `approvals/inbox`, `approvals/sla`, `delegations`, `workforce/overtime/policy`, `workforce/overtime/team`, `workforce/swaps`, `workforce/working-time`, `expenses`, `compliance/overview` and `resignations`.
- Signed in as an ordinary India employee:
  - their own `assistant/status`, `expenses/mine`, `workforce/overtime/mine`, `approvals/inbox` and `employees/:id/career` returned 200;
  - the admin-only `integrations`, `analytics`, `compliance`, `region` and the HR `resignations` list returned 403, as intended.
- A webhook to the private address `169.254.169.254` was refused. Asking the assistant while it is off returned `AI_DISABLED`, so no AI call was made. The region stayed India.

## 8. Recommended plan (next phases, in order)

**Phase 3, UK core HR:**
1. ~~RTW gate on activation and onboarding completion; start-day alert~~ (done, section 7a).
2. ~~One current check, done atomically~~ (done in a transaction; the database index is still to do).
3. Employment types, FTE and hours, pay basis, contract end date, postcode and phone validation.
4. UK offer and contract templates.
5. Full NI number shown to HR, with audit.

**Phase 4, time and leave:**
1. Stop late-mark pay deductions for UK unless a contract-term setting is on.
2. Tracker work date in tenant time.
3. Part-time and part-year pro-rata against 5.6 weeks; leave-year setting; leaver holiday pay.
4. Bank holidays for remote staff.
5. Clock-change night-shift fix with tests.
6. Working-time records.

**Phase 5, payroll and finance:**
1. Payroll journal for relief-at-source pension and salary sacrifice.
2. P45 tax-year handling and FPS year-to-date.
3. Tax year from the payment date.
4. Statutory pay eligibility, caps and bank-holiday days.
5. State Pension age.
6. Validated, versioned rate overrides and a 2027/28 table (due 6 April 2027).
7. Reverse charge and correct input-VAT estimate.
8. Frozen VAT return figures.
9. Weekly, fortnightly and four-weekly pay.
10. P60, P45 and EPS.
11. Research HMRC RTI and MTD (official developer documentation) before building any live submission.

**Phase 7, SaaS and security:**
1. Revoke sessions on suspension; check tenant status on refresh.
2. Enforce the plan per request.
3. Scope device tokens to tracker routes.
4. Login throttling and lockout, then MFA for admin and HR.
5. Biometric device secret.
6. FK tenant checks.
7. Helmet and CSP.
8. Cross-tenant isolation tests.

**CI:** add a linter, and run the Playwright suite against the CI database.
