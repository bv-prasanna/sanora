# Sanora Spaces — Requirements Traceability & Delivery Baseline

**Source baseline:** `docs/BRD.md` v1.6 plus the construction funding clarification and linked product specifications.  
**Purpose:** make progress measurable across backend, frontend, mobile, integrations, quality and operational readiness.  
**Status date:** 2026-12-06.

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
| Roles, identity and access | Partially implemented | Prisma roles, authentication, project membership/access checks, route-security contracts; JWT subject/issuer/audience/algorithm validation, persisted expiring/revocable sessions, per-request active-role refresh, login throttling and correlation IDs | Exhaustive role × action × project/branch matrix; MFA, password reset/change with revoke-all-sessions, session management and negative DB-backed access tests for every sensitive route |
| Property inventory and catalogue | Partially implemented | `PropertyOffering`/`PropertyUnit` models, role-gated inventory APIs, draft/review/approval/publication, unit availability transitions, responsive portal forms/cards and PostgreSQL integration tests | Media/documents, maps, bulk import/search/pagination, property enquiries, unit reservation/booking and lead-to-sale lifecycle |
| Configurable property schemes | Partially implemented | `PropertyScheme`/`PropertySchemeLine` models, fixed/flexible plan validation, recurring and lump-sum schedules, exact fixed-price reconciliation, maker-checker review, publication and customer read-only plan view | Customer enrolment, unit allocation, generated due calendars, receipts, payment collection/reconciliation, outstanding balances, cancellation/refund and legal approval gates |
| Property and construction referral programmes | Not implemented | BRD requirements only | Independent attribution, configurable reward rules, eligibility, clawbacks, approval, ledger and settlement |
| Branch and branch-partner network | Partially implemented | Branch/BranchMembership/BranchPartnerAgreement models, branch administration portal, branch-scoped customer invitations and staff directory, effective-dated maker-checker partner approvals, agreement suspension/termination, membership revocation, share-rule retirement, lead/project attribution and branch-scoped project/customer/lead access | Branch dashboards/exports, controlled reassignment/split credit, complete staff permissions, broader concurrent race tests, browser E2E and legal review |
| Branch profit-share ledger | Partially implemented foundation | Versioned PROPERTY/CONSTRUCTION/PROPERTY_SCHEME/OTHER percentage share rules, explicit bases/exclusions/caps/floors/rounding/milestones, equal/fixed partner allocation, worked preview snapshots, effective dates and independent approval | Per-area/fixed/tiered/custom calculation engines, accrual generation from approved financial events, payout ledger, monthly reconciliation, settlement and legal/accounting approval |
| Monthly financial close | Not implemented | BRD requirements only | Period lock, bank/payment reconciliation, exceptions, adjustments, approval and close/reopen audit trail |
| Customer/project onboarding | Partially implemented | Customer invitations, role-based project access, project/customer API flows | Full lead-to-customer-to-project conversion, consent/document completeness and end-to-end onboarding tests |
| Construction lifecycle and planning | Partially implemented | Projects, estimates, milestones, tasks, dependencies, weighted progress, schedules and scope-change register | Full lifecycle transition matrix, change-to-estimate/plan linkage, project handover and completion controls |
| Transparent construction funding/account | Partially implemented | Top-up submission/reconciliation, posted ledger, project statement, commitments, idempotency and maker-checker controls | More reconciliation edge cases, reversals/refunds, concurrent posting tests, bank/payment integration and customer acceptance |
| Procurement and material receipts | Partially implemented | Vendors, purchase orders, approval and receipt endpoints/models | Receipt/invoice/commitment linkage, returns/wastage, tax/freight/discount detail, role and concurrency tests |
| Labour capture and verification | Partially implemented | Labour records, approval handoff to pending ledger expense | Attendance/measurement evidence, adjustments/deductions, payment proof and complete lifecycle tests |
| Site execution, GPS diary, quality and safety | Partially implemented | Site updates/diary, location fields, inspections and checklist models | Device permission/failure paths, offline capture/sync, photo evidence, corrective-action closure and field-user E2E |
| Documents and project files | Partially implemented | Private object-storage presign/confirm/download flows and access metadata | File-signature validation and fail-closed ClamAV scan before AVAILABLE; production scanner operations, archive inspection, bucket policy/CORS, retention, backup/restore and verified customer/staff permission tests |
| Customer portal and live project tracking | Partially implemented | Portal live data, project statement, milestones/tasks, scope-change decisions and document surfaces | Browser-based customer journey tests, privacy regression tests and responsive visual checks |
| Reception and communications | Partially implemented | Reception desk lead/communication workflows, email/WhatsApp provider adapters | Provider delivery/read webhooks, retry/dead-letter operations, consent enforcement and verified provider sandbox tests |
| Notifications | Partially implemented | In-app notifications and provider integration foundations | Delivery observability, retry policies, template localization and provider failure tests |
| Role-based web/mobile applications | Partially implemented | Responsive web portal, property inventory and payment-plan workspaces, role-gated actions and installable PWA/offline shell | Real-device validation, accessibility audit and complete role-specific navigation/action tests; native Android/iOS packaging remains unimplemented |
| Native Android/iOS apps | Not implemented | PWA is not a native app | Native packaging, device permissions, secure storage, push, store signing/release and device test matrix |
| Reports and operational dashboards | Partially implemented | Staff operations overview and project/customer statements | Finance close, branch, referral, property inventory, procurement and audit reports |
| Security and non-functional quality | Partially implemented | Helmet, CORS allowlist, rate limiting (including login), Zod validation, JWT HS256/subject/issuer/audience validation, current-account/role refresh, correlation IDs, route contracts, idempotency and audit logging | Fail-closed malware scanning, MFA/password reset and session management, exhaustive role matrix, SAST/dependency/secret scanning gates, production secret/proxy/CSP review, monitoring, threat model, penetration test, load test and backup/restore drill |
| UI/UX status and accessibility | Partially implemented | Live status regions, form feedback contracts, mobile navigation state, PWA install feedback | Real-browser keyboard/screen-reader checks, visual regression, responsive breakpoints and complete empty/loading/error/success-state audit |
| Automated quality and coverage | Partially implemented | 90 full-suite tests (87 in the configured coverage run), PostgreSQL-backed API integration and configured coverage gate: 100.00% lines, 98.09% branches, 99.32% functions for the documented coverage scope | Extend integration coverage across all workflows; separately instrument route/frontend code; add browser/device E2E and publish coverage scope/trend |

## Quality gates

A requirement is eligible to be marked complete only when applicable checks pass:

1. **Backend:** schema and migration validation, typed request validation, role/project/branch authorization, domain invariants, atomic state transitions, idempotency and audit trail.
2. **HTTP contract:** correct status code and stable machine-readable error code for success, validation, forbidden, not found, conflict, rate limit and provider/storage failure.
3. **Frontend:** loading, empty, success, validation, server error, retry and offline states; accessible labels/live announcements; no dead controls; responsive layout.
4. **Mobile/PWA:** install/update lifecycle, offline boundary, network recovery, device permission failure and small-screen interaction.
5. **Integration:** disposable PostgreSQL tests for persistence, transaction boundaries, maker-checker, customer privacy, duplicate/concurrent actions and financial calculations; provider sandbox tests where available.
6. **Operations:** secrets, monitoring, backups, restore, storage policy, deployment and legal/accounting sign-off.

## Coverage interpretation

The latest successful CI run on branch head `a666417574e088462f6ff0e9768252dc0f34932d` executes 90 full-suite tests (87 in the configured coverage run) and reports 100.00% line, 98.09% branch and 99.32% function coverage. The configured `npm run test:coverage` gate enforces 98% line, branch and function coverage for the compiled domain/shared modules included by the coverage harness. It is **not** a whole-application percentage: Express route handlers, browser runtime JavaScript, visual UI, native mobile code and external provider behaviour are not all included in that denominator. PostgreSQL-backed integration tests add workflow evidence but do not change the scope of the configured coverage report.

Do not publish a single overall completion percentage until each BRD acceptance criterion is decomposed into an atomic, testable item and the denominator is agreed. Report separate backend, frontend, mobile, integration, operational and quality completion rates from that inventory. Do not count a partially implemented module as complete.

## Next delivery sequence

1. Complete document upload confirmation, private download, configured bucket-policy, malware-scanning and retention/restore validation.
2. Build property customer enrolment, unit allocation/reservation, generated due calendars, payment collection/reconciliation, receipts, outstanding balances and cancellation/refund workflows after commercial/legal/accounting sign-off.
3. Implement the independent referral programme: attribution, configurable reward rules, eligibility, clawbacks, approval, ledger and settlement.
4. Implement branches and partner agreements, territory-scoped permissions, project attribution and a versioned branch profit-share ledger with reconciliation/settlement.
5. Implement monthly financial close with bank/payment reconciliation, period locks, exceptions, approval and audited reopen.
6. Add real-browser E2E for public enquiry, customer activation, staff login, property catalogue/scheme visibility, customer portal and responsive navigation.
7. Close email/WhatsApp delivery webhooks, retries, dead-letter handling and production observability.
8. Validate mobile PWA behaviour on physical Android/iOS devices and decide/build native Android/iOS separately; do not describe the PWA as a native app.


## Security delivery update — 2026-12-05

Security implementation and evidence are tracked in [SECURITY-BASELINE.md](./SECURITY-BASELINE.md). This release adds JWT subject/issuer/audience/algorithm validation, correlation IDs, consistent unauthenticated response contracts and dedicated login throttling. These are security improvements, not a production-security certification. Malware scanning/signature validation, MFA/session revocation, exhaustive authorization matrix, automated security scanning gates, operational controls and independent testing remain open.


## Branch network implementation update — 2026-12-05

The branch foundation includes branch records, active memberships, effective-dated partner agreements, maker-checker share rules, project/lead attribution, branch-scoped project/customer/lead access and an initial portal workspace for branch setup, membership, partner agreement drafts and share-rule approval. Branch Partners are read-only and require an active effective agreement. No joining deposit is modelled or collected.

Detailed API and workflow boundaries are documented in docs/BRANCH-PARTNER-OPERATIONS.md. Profit-share accrual, referral programmes, payout settlement, controlled reassignment, complete dashboards and legal/accounting sign-off remain incomplete.


## Branch operations scope update — 2026-12-05

The initial portal now supports branch creation, branch membership assignment/revocation, customer invitation assignment to a branch, project branch selection, partner agreement draft/approval/suspension/termination and share-rule draft/approval/retirement. Branch Manager project/customer/staff/lead queries are branch scoped; Branch Partner views require an active approved agreement and remain read-only.


## Branch partner data-access hardening — 2026-12-06

- Branch Partner project list/detail responses use explicit field allowlists; estimates and commitments are not serialized.
- Branch Partner access is denied for project ledger, statement/CSV, purchase orders, labour records, top-ups and scope-change records. Project membership and finance-queue routes remain unavailable.
- Partner-visible work plan, updates, inspections and documents are limited to customer-visible records; document download checks customer visibility and update visibility.
- Branch Partner role is excluded from staff/customer/lead management routes and from project member management.
- PostgreSQL integration tests now assert sensitive-route denial, response field minimisation and the allowed read-only project surfaces. These tests are part of the current CI validation and must pass before merge.
- This is least-privilege hardening for the partner role, not proof that every role/action combination across the entire application has been exhaustively tested. The full authorization matrix, browser E2E and independent security review remain open.


## Latest branch-network verification — 2026-12-06

- GitHub Actions Sanora CI: **passed** on branch head `a666417574e088462f6ff0e9768252dc0f34932d`.
- GitHub Actions CodeQL: **passed** on the same head.
- TypeScript type-check: passed.
- Full automated suite: 90 tests passed, 0 failed.
- Configured coverage suite: 87 tests passed, 0 failed; 100.00% line, 98.09% branch and 99.32% function coverage for the documented harness scope.
- These figures are not whole-product completion percentages and do not replace browser E2E, provider tests, real-device validation, deployment/UAT or independent security assessment.


## Branch attribution workflow update — 2026-12-06

- Added a corporate-only candidate endpoint for unallocated projects and leads (bounded to the latest 200 of each).
- Added a branch portal workflow to select an unallocated project or enquiry and attribute it to the selected branch with an optional reason.
- Added a scoped attribution register showing source type, project/lead name, status, attribution date and assigning actor. Branch Managers can read only their own branch; Branch Partners are denied.
- Attribution remains immutable in the initial workflow. Reassignment and split-credit need a separate dual-approved audit workflow.


## Branch attribution and partner portal UX — 2026-12-06

- Corporate administrators can now select from unallocated project/enquiry candidates and assign the record to a branch with an auditable note.
- The branch workspace displays the branch attribution register; branch managers are restricted to their own active branch and partners cannot access the register.
- Branch Partner portal navigation and data loading now avoid finance, procurement, labour, estimate, scope-change, lead-inbox and operations-summary surfaces. Their project view is limited to the project overview and customer-visible updates, inspections, work plan and documents.
- Branch Partner API and browser role behaviour must both remain least-privilege; a server-side 403 is not sufficient if the UI still calls restricted endpoints and fails the entire page load.
