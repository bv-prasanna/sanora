# Sanora Spaces — Requirements Traceability & Delivery Baseline

**Source baseline:** `docs/BRD.md` v1.4 plus the construction funding clarification and linked product specifications.  
**Purpose:** make progress measurable across backend, frontend, mobile, integrations, quality and operational readiness.  
**Status date:** 2026-12-04.

This is a delivery-control document, not a declaration of production readiness. A feature is not considered complete merely because a schema, endpoint or static page exists. Completion requires its user workflow, authorization, validation, error/status feedback, persistence, auditability and relevant tests to work together.

## Status definitions

- **Implemented foundation** — core capability exists; remaining acceptance and production checks are listed.
- **Partially implemented** — meaningful functionality exists, but one or more required workflow paths or operational controls remain.
- **Not implemented** — no production feature is currently evidenced in the application.
- **Validation pending** — implementation exists, but the required automated or operational proof has not yet been completed.

## BRD traceability

| BRD requirement area | Current delivery status | Evidence in repository | Remaining acceptance work |
|---|---|---|---|
| Product vision and public company presence | Partially implemented | `index.html`, public enquiry API, responsive styles | Final content and asset review, real-device/browser checks, production domain and enquiry delivery verification |
| Roles, identity and access | Partially implemented | Prisma roles, authentication, project membership/access checks, route-security contracts | Exhaustive role × action × project/branch matrix; invitation lifecycle and negative DB-backed access tests for every sensitive route |
| Property inventory and catalogue | Partially implemented | `PropertyOffering`/`PropertyUnit` models, role-gated inventory APIs, draft/review/approval/publication, unit availability transitions, responsive portal forms/cards and PostgreSQL integration tests | Media/documents, maps, bulk import/search/pagination, property enquiries, unit reservation/booking and lead-to-sale lifecycle |
| Configurable property schemes | Partially implemented | `PropertyScheme`/`PropertySchemeLine` models, fixed/flexible plan validation, recurring and lump-sum schedules, exact fixed-price reconciliation, maker-checker review, publication and customer read-only plan view | Customer enrolment, unit allocation, generated due calendars, receipts, payment collection/reconciliation, outstanding balances, cancellation/refund and legal approval gates |
| Property and construction referral programmes | Not implemented | BRD requirements only | Independent attribution, configurable reward rules, eligibility, clawbacks, approval, ledger and settlement |
| Branch and branch-partner network | Not implemented | Role enums and BRD only; role enum alone is not a branch module | Branch/territory records, partner agreements, effective dates, attribution and cross-branch access controls |
| Branch profit-share ledger | Not implemented | BRD requirements only | Versioned share rules, transaction attribution, maker-checker, monthly accrual, reconciliation and settlement |
| Monthly financial close | Not implemented | BRD requirements only | Period lock, bank/payment reconciliation, exceptions, adjustments, approval and close/reopen audit trail |
| Customer/project onboarding | Partially implemented | Customer invitations, role-based project access, project/customer API flows | Full lead-to-customer-to-project conversion, consent/document completeness and end-to-end onboarding tests |
| Construction lifecycle and planning | Partially implemented | Projects, estimates, milestones, tasks, dependencies, weighted progress, schedules and scope-change register | Full lifecycle transition matrix, change-to-estimate/plan linkage, project handover and completion controls |
| Transparent construction funding/account | Partially implemented | Top-up submission/reconciliation, posted ledger, project statement, commitments, idempotency and maker-checker controls | More reconciliation edge cases, reversals/refunds, concurrent posting tests, bank/payment integration and customer acceptance |
| Procurement and material receipts | Partially implemented | Vendors, purchase orders, approval and receipt endpoints/models | Receipt/invoice/commitment linkage, returns/wastage, tax/freight/discount detail, role and concurrency tests |
| Labour capture and verification | Partially implemented | Labour records, approval handoff to pending ledger expense | Attendance/measurement evidence, adjustments/deductions, payment proof and complete lifecycle tests |
| Site execution, GPS diary, quality and safety | Partially implemented | Site updates/diary, location fields, inspections and checklist models | Device permission/failure paths, offline capture/sync, photo evidence, corrective-action closure and field-user E2E |
| Documents and project files | Partially implemented | Private object-storage presign/confirm/download flows and access metadata | Production bucket policy/CORS, malware scanning, retention, backup/restore and verified customer/staff permission tests |
| Customer portal and live project tracking | Partially implemented | Portal live data, project statement, milestones/tasks, scope-change decisions and document surfaces | Browser-based customer journey tests, privacy regression tests and responsive visual checks |
| Reception and communications | Partially implemented | Reception desk lead/communication workflows, email/WhatsApp provider adapters | Provider delivery/read webhooks, retry/dead-letter operations, consent enforcement and verified provider sandbox tests |
| Notifications | Partially implemented | In-app notifications and provider integration foundations | Delivery observability, retry policies, template localization and provider failure tests |
| Role-based web/mobile applications | Partially implemented | Responsive web portal, property inventory and payment-plan workspaces, role-gated actions and installable PWA/offline shell | Real-device validation, accessibility audit and complete role-specific navigation/action tests; native Android/iOS packaging remains unimplemented |
| Native Android/iOS apps | Not implemented | PWA is not a native app | Native packaging, device permissions, secure storage, push, store signing/release and device test matrix |
| Reports and operational dashboards | Partially implemented | Staff operations overview and project/customer statements | Finance close, branch, referral, property inventory, procurement and audit reports |
| Security and non-functional quality | Partially implemented | Helmet/security headers, rate limiting, authentication, route contracts, validation, idempotency and audit logging | Threat model, load/performance tests, dependency/security review, backup/restore drill and production secret/session review |
| UI/UX status and accessibility | Partially implemented | Live status regions, form feedback contracts, mobile navigation state, PWA install feedback | Real-browser keyboard/screen-reader checks, visual regression, responsive breakpoints and complete empty/loading/error/success-state audit |
| Automated quality and coverage | Partially implemented | 66 full-suite tests, PostgreSQL-backed API integration and configured coverage gate: 100.00% lines, 98.23% branches, 99.53% functions for the documented coverage scope | Extend integration coverage across all workflows; separately instrument route/frontend code; add browser/device E2E and publish coverage scope/trend |

## Quality gates

A requirement is eligible to be marked complete only when applicable checks pass:

1. **Backend:** schema and migration validation, typed request validation, role/project/branch authorization, domain invariants, atomic state transitions, idempotency and audit trail.
2. **HTTP contract:** correct status code and stable machine-readable error code for success, validation, forbidden, not found, conflict, rate limit and provider/storage failure.
3. **Frontend:** loading, empty, success, validation, server error, retry and offline states; accessible labels/live announcements; no dead controls; responsive layout.
4. **Mobile/PWA:** install/update lifecycle, offline boundary, network recovery, device permission failure and small-screen interaction.
5. **Integration:** disposable PostgreSQL tests for persistence, transaction boundaries, maker-checker, customer privacy, duplicate/concurrent actions and financial calculations; provider sandbox tests where available.
6. **Operations:** secrets, monitoring, backups, restore, storage policy, deployment and legal/accounting sign-off.

## Coverage interpretation

The latest successful CI run executes 66 full-suite tests (64 in the configured coverage run) and reports 100.00% line, 98.23% branch and 99.53% function coverage. The configured `npm run test:coverage` gate enforces 98% line, branch and function coverage for the compiled domain/shared modules included by the coverage harness. It is **not** a whole-application percentage: Express route handlers, browser runtime JavaScript, visual UI, native mobile code and external provider behaviour are not all included in that denominator. PostgreSQL-backed integration tests add workflow evidence but do not change the scope of the configured coverage report.

Do not publish a single overall completion percentage until each BRD acceptance criterion is decomposed into an atomic, testable item and the denominator is agreed. Report separate backend, frontend, mobile, integration, operational and quality completion rates from that inventory. Do not count a partially implemented module as complete.

## Next delivery sequence

1. Complete PostgreSQL integration coverage for finance maker-checker, purchase-order receipt lifecycle and labour-to-ledger posting.
2. Add DB-backed tests for inspection/safety closure, customer privacy, role/project access and concurrent state transitions.
3. Add browser end-to-end tests for public enquiry, customer activation, staff login, customer portal and mobile navigation/status flows.
4. Close document storage, provider delivery, retry and operational observability gaps.
5. Build missing BRD business lines: property catalogue/schemes, referral programmes, branches/partner profit share and monthly close.
6. Validate native mobile scope separately from the PWA; do not describe the PWA as an Android/iOS native app.
