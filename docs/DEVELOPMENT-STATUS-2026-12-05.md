# Sanora Spaces — Development Status & 98% Delivery Roadmap

**Snapshot:** 2026-12-05  
**Repository:** bv-prasanna/sanora  
**Baseline:** main  
**Latest inspected commit:** faec27ad70c7f7e7457f6af9f91c708d4b1889c2 (5 Dec 2026)

## 1. Executive status
The repository contains a substantial web/API and PostgreSQL foundation. Recent merged work includes construction planning/site operations, finance and procurement controls, document workflows, customer portal functions, property inventory and fixed/flexible payment-plan templates.

Current evidence does not support a defensible single 98% product-completion claim. The configured coverage report measures selected compiled modules and test files, not the complete Express API, browser runtime, external integrations or native mobile applications. Production readiness remains blocked by open security, operational, integration and legal/accounting gates.

## 2. Verified repository evidence
- GitHub repository is accessible and writable; default branch is main.
- Latest inspected main commit: faec27a, "Security: harden sessions, rate limits and document scanning (#58)".
- Latest associated GitHub Actions push runs inspected: Sanora CI and Sanora CodeQL both completed successfully.
- TESTING-QUALITY.md reports 83 full-suite tests passing and 81 tests in the configured coverage command.
- Reported configured coverage: 100.00% lines, 98.06% branches, 99.31% functions, with explicit limitation that these are not whole-product figures.
- PostgreSQL-backed suite covers project/customer isolation, scope changes, top-ups, finance approvals, procurement/receipts, labour, safety inspections, property inventory and fixed/flexible payment-plan workflows.
- API route contract tests enforce authentication on non-public routes and middleware ordering.
- Package scripts provide build, type-check, tests and coverage commands. A live local build/test was not run as part of this repository review; latest main CI and CodeQL results were inspected.

## 3. Module delivery assessment

| Area | Evidence-based status | Remaining work |
|---|---|---|
| Public website/enquiries | Partial | Production content/domain, abuse and delivery verification |
| Identity/access | Partial | Secure cookie/session lifecycle, MFA/step-up, full authorization matrix |
| Customer/project onboarding | Partial | Lead-to-customer-to-project E2E, consent/document gates |
| Project lifecycle/estimates/scope | Partial | Lifecycle acceptance, BOQ linkage and edge-case integration |
| Funding/ledger/statements | Partial | Reversals/refunds, bank/gateway reconciliation, concurrent posting |
| Procurement/material receipts | Partial | Invoice/commitment matching, returns/wastage/tax and full role tests |
| Labour | Partial | Attendance/measurement evidence, adjustments and payment proof |
| Site diary/GPS/photos | Partial | Offline sync, device permission cases, production media scanning |
| Inspections/safety | Partial | NCR/corrective-action closure and field-user E2E |
| Documents | Partial | Malware scan, signature inspection, bucket policy, retention and restore |
| Property inventory | Partial | Enquiry-to-booking/sale lifecycle, bulk import and production media |
| Property plan templates | Partial | Enrolment, unit allocation, due calendar, receipts/refunds; legal/accounting approval |
| Branch partners/profit share | Not implemented per traceability baseline | Branch records, attribution, versioned share rules and settlement |
| Referral programmes | Not implemented per traceability baseline | Independent programmes, rewards, clawbacks and settlement |
| Monthly close/bank reconciliation | Not implemented per traceability baseline | Period lock, matching, exceptions and audit close |
| Notifications/communications | Partial | Provider sandbox, signed webhooks, retry/dead-letter operations |
| Web/PWA | Partial | Browser E2E, physical device validation and offline privacy |
| Native Android/iOS | Not implemented | Separate native build/release scope |
| Reporting/dashboard | Partial | Branch, referral, financial close, procurement and audit reports |
| Security/operations | Partial | P0/P1 register, backup/restore, monitoring and independent review |

## 4. Work order to reach 98% acceptance

The target means 98% of approved, in-scope acceptance criteria passing, not 98% source-code coverage. Native apps, legally gated property schemes and integrations awaiting credentials must be reported separately and not counted as delivered.

### Wave 0 — specification and release controls
1. Maintain BRD, SRS, traceability, test evidence and security review as separate versioned documents.
2. Map each BRD requirement to a functional requirement, API/UI workflow, test case, owner and acceptance evidence.
3. Agree first-release scope; keep legally gated functions disabled.

### Wave 1 — P0 security and financial integrity
1. Harden session storage, expiry, revocation, logout and CSRF protection.
2. Complete role × action × project/customer/branch authorization and IDOR tests.
3. Add upload signature validation, malware scanning/quarantine and private storage policy checks.
4. Verify secrets, dependency scanning, redacted logs and safe error handling.
5. Expand concurrency/idempotency and reversal tests for financial posting paths.

### Wave 2 — construction operating workflows
1. Complete BOQ and estimate-to-procurement-to-receipt-to-expense traceability.
2. Complete site diary/photo/GPS/offline capture and weighted physical progress.
3. Complete labour attendance, approvals, deductions and payment evidence.
4. Add NCR/corrective action, safety closure and handover workflows.
5. Complete customer approvals, change orders, statements and document review.

### Wave 3 — commercial and customer workflows
1. Complete property enquiry-to-reservation/booking/sale lifecycle.
2. Complete property-plan enrolment/payment calendar only after legal/accounting approval.
3. Complete payment gateway/bank reconciliation and refunds after provider sandbox tests.
4. Complete reception email/WhatsApp consent, delivery, retries, signed webhooks and failure queue.
5. Implement branch partner, referral and profit-share modules if included in approved launch scope.

### Wave 4 — release validation
1. Add browser E2E for enquiry, activation, staff login, customer portal, finance, procurement, site engineer and property workflows.
2. Validate responsive UI, accessibility, keyboard and screen-reader flows on real browsers/devices.
3. Run load/performance tests, dependency/SAST/secret scans and independent penetration test.
4. Execute backup/restore and disaster-recovery drills.
5. Complete UAT, deployment/rollback runbook, monitoring and business/legal/accounting sign-off.

## 5. Completion measurement
Use a weighted acceptance register:
- Mandatory business requirements: 60%.
- Security, privacy and financial integrity: 20%.
- QA, accessibility, performance and operational readiness: 20%.

Count a requirement as passed only when code, tests, authorization, audit, UI feedback, documentation and required operational evidence exist. Blockers cannot be hidden by averaging. Any P0 security issue, failed financial reconciliation, cross-customer access flaw or missing backup/restore evidence blocks production regardless of percentage.

## 6. External prerequisites
- Production email/WhatsApp credentials and verified sender/webhook configuration.
- Private S3-compatible bucket, exact CORS/access policies and malware scanning service.
- Payment/banking provider account, sandbox credentials and signed webhook secrets.
- Production domain/TLS, database and managed secret store.
- Approved data retention and backup policy.
- Legal/accounting review for customer fund handling and property contribution schemes.
- Named UAT users and sign-off owners.

## 7. Next engineering evidence
Start the next implementation cycle with the P0 security register, then run full repository CI. Link every code change to an acceptance requirement and test. A documentation update alone must never be reported as implementation completion.
