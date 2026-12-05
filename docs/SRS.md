# SANORA SPACES — Software Requirements Specification (SRS)

**Version:** 1.0  
**Status:** Engineering baseline; acceptance and release gates remain open  
**Date:** 2026-12-05  
**Business authority:** BRD v1.6 (BRD.md)  
**Delivery tracking:** REQUIREMENTS-TRACEABILITY.md

## 1. Purpose and scope
This SRS translates Sanora Spaces business requirements into observable system behaviour for developers, QA, implementation partners and maintainers. The platform covers the public company website, construction operations, transparent project funding, customer portal, property inventory and related operational workflows.

In scope: identity/access; customer and project onboarding; estimates, BOQ and planning; funding ledger and statements; procurement and labour; site diary, GPS/photo evidence, inspections and safety; private documents; property inventory and payment-plan templates; leads, reception and notifications; and future branch/referral workflows.

Conditional or separately approved scope: payment/bank integrations, customer enrolment and collections under property plans, branch profit-share settlements, and native Android/iOS apps. Regulated investment/deposit/chit products and unapproved custody or pooling of customer funds are excluded.

## 2. User classes
| User class | Primary responsibilities |
|---|---|
| Super Admin / Director | Company configuration, approvals, finance oversight, audit |
| Corporate Operations | Customer/project onboarding, planning, coordination |
| Branch Manager / Partner | Assigned locality pipeline and permitted branch/project visibility |
| Sales / Front Desk | Enquiries, leads, site visits, follow-up |
| Site Engineer | Site diary, progress, measurements, labour, inspections |
| Procurement | Vendors, purchase orders, receipts and evidence |
| Finance | Receipts, expenses, approvals, posting and reconciliation |
| Customer | Own project, estimates, top-ups, statements, milestones and published documents |
| Auditor | Approved read-only records and audit evidence |

Authorization must be role-based and additionally scoped by project, customer and (when implemented) branch. A role name alone is never sufficient authorization.

## 3. Functional requirements

Priority: M = mandatory for target operating release; S = subsequent/conditional. Current delivery status is in REQUIREMENTS-TRACEABILITY.md.

### 3.1 Identity and access
- FR-IAM-01 (M): authenticate users using securely stored password hashes; never store plaintext passwords.
- FR-IAM-02 (M): enforce server-side authorization for every protected API and resource.
- FR-IAM-03 (M): re-check account active state and current role on authenticated requests.
- FR-IAM-04 (M): enforce customer/project membership isolation and prevent cross-customer disclosure.
- FR-IAM-05 (M): support single-use, expiring customer invitation tokens and safe token handling.
- FR-IAM-06 (M): audit security-sensitive identity and permission changes.
- FR-IAM-07 (M): provide session expiry, logout/revocation and secure browser session handling before production.
- FR-IAM-08 (M): enforce least privilege and maker-checker separation for privileged approvals.

### 3.2 Customer and project lifecycle
- FR-PRJ-01 (M): create customer-linked projects with unique codes and controlled lifecycle status.
- FR-PRJ-02 (M): manage project membership with VIEW, UPDATE and MANAGE access.
- FR-PRJ-03 (M): maintain versioned estimates, assumptions, exclusions, quantities, rates and customer decisions.
- FR-PRJ-04 (M): support milestones, tasks, dependencies, schedules and weighted progress.
- FR-PRJ-05 (M): record scope changes with customer decisions, internal review and reasoned transitions.
- FR-PRJ-06 (M): prevent invalid transitions and preserve history.

### 3.3 Project funding and accounting
- FR-FIN-01 (M): record customer top-ups as receipts; receipt is not automatically revenue or expense.
- FR-FIN-02 (M): distinguish pending, approved and posted financial entries.
- FR-FIN-03 (M): require independent approval for sensitive financial actions.
- FR-FIN-04 (M): prevent duplicate posting with idempotency and database constraints.
- FR-FIN-05 (M): correct posted records using linked reversals/adjustments, not silent edits.
- FR-FIN-06 (M): show actual posted expenses separately from pending commitments.
- FR-FIN-07 (M): reconcile balances from confirmed receipts, posted expenses and refunds/reversals.
- FR-FIN-08 (M): provide customer-readable statements with evidence visibility controls.
- FR-FIN-09 (S): integrate payment gateways, bank matching, refunds and period close after legal/accounting approval.

### 3.4 Procurement and labour
- FR-OPS-01 (M): manage vendors and purchase orders through controlled draft, submit, approve and receipt states.
- FR-OPS-02 (M): enforce maker-checker and prevent concurrent duplicate purchase-order submission.
- FR-OPS-03 (M): validate receipts against approved quantities and support partial/final receipts.
- FR-OPS-04 (M): capture labour records with project, date, worker/vendor, measurement and evidence.
- FR-OPS-05 (M): require supervisor/finance approval before labour cost posting.
- FR-OPS-06 (M): reconcile commitments, receipts, invoices and posted expenses without double counting.

### 3.5 Site, quality and safety
- FR-SITE-01 (M): capture dated site diary updates with author, category, project and optional location evidence.
- FR-SITE-02 (M): link photos to an update and synchronize customer visibility with the parent update.
- FR-SITE-03 (M): capture inspection checklists and controlled status transitions.
- FR-SITE-04 (M): lock passed inspections except through an audited corrective workflow.
- FR-SITE-05 (M): support NCR/corrective action assignment, due date, evidence and closure.
- FR-SITE-06 (M): handle denied GPS/camera permissions and offline/retry conditions safely.

### 3.6 Documents
- FR-DOC-01 (M): store project files in private object storage; public bucket access is prohibited.
- FR-DOC-02 (M): use short-lived signed URLs and verify uploaded object metadata server-side.
- FR-DOC-03 (M): keep files unavailable until upload completion and verification succeed.
- FR-DOC-04 (M): default files to internal visibility; customer publication requires explicit authorized review.
- FR-DOC-05 (M): enforce file type/size limits and project membership checks on every operation.
- FR-DOC-06 (M): add file-signature inspection, malware scanning/quarantine, retention and deletion controls before production.

### 3.7 Property inventory and payment plans
- FR-PROP-01 (M): manage property offerings and unit inventory with draft/review/approval/publication lifecycle.
- FR-PROP-02 (M): control unit availability transitions with reason and audit history.
- FR-PROP-03 (M): support fixed/flexible payment-plan templates with validated recurring and lump-sum schedules.
- FR-PROP-04 (M): require independent review before publication.
- FR-PROP-05 (S): add enrolment, unit allocation, due calendars, receipts, reconciliation, cancellation and refunds only after legal/accounting approval.
- FR-PROP-06 (M): provide clear disclosures and prohibit unapproved investment or assured-return claims.

### 3.8 Leads and communications
- FR-COM-01 (M): capture public enquiries with validation, abuse controls and safe feedback.
- FR-COM-02 (M): track assignment, lead status, follow-up and conversion to customer/project.
- FR-COM-03 (M): record communication attempts/provider outcomes without storing secrets or unnecessary sensitive content.
- FR-COM-04 (M): respect communication preferences/consent and provide retry/dead-letter observability.
- FR-COM-05 (S): verify provider delivery and webhook behaviour in sandbox before production sends.

### 3.9 Branches and referrals
- FR-BR-01 (S): manage branches, territories, partner agreements and effective-dated participation.
- FR-BR-02 (S): attribute leads/projects/property transactions with controlled, audited split credit.
- FR-BR-03 (S): calculate branch share using versioned rules and explicit calculation bases.
- FR-BR-04 (S): maintain separate property and construction referral programmes and ledgers.
- FR-BR-05 (S): support maker-checker settlement and monthly reconciliation.
- FR-BR-06 (M): do not impose branch joining deposits under the approved business model.

## 4. External interfaces
- Web UI: responsive public website and authenticated portal.
- API: JSON over HTTPS with stable status codes and machine-readable error codes.
- Database: PostgreSQL via Prisma; migrations must be reviewed and repeatable.
- Object storage: private S3-compatible storage with least-privilege credentials.
- Messaging: email and WhatsApp adapters; credentials remain server-side.
- Payments/banking: provider integration requires signed webhooks, idempotency and reconciliation.

## 5. Data and audit requirements
- Persist UTC timestamps and render local time explicitly.
- Use decimal-safe types for money and quantities; never binary floating point for financial arithmetic.
- Enforce uniqueness and state invariants in the database where possible.
- Audit actor, action, entity, timestamp and redacted metadata for sensitive operations.
- Never log passwords, session tokens, invitation tokens, presigned URLs, payment credentials or sensitive document contents.
- Apply approved retention/deletion policies.

## 6. Non-functional requirements
- Security: threat modelling, least privilege, strict validation, secure session lifecycle, rate limits, safe errors, secrets management and security testing.
- Recovery: monitored health/readiness, tested database/object-store backups and documented recovery objectives.
- Performance: pagination, bounded payloads, indexed query paths and load tests.
- Accessibility: keyboard operation, labels, focus management, visible errors and screen-reader announcements.
- Usability: pending/success/error feedback for asynchronous forms; confirmation/reason for destructive and financial actions.
- Maintainability: migrations, environment configuration, deployment/rollback, architecture and support runbooks.
- Observability: structured logs, request IDs, metrics and alerts without secret/PII leakage.

## 7. Acceptance and release gates
A requirement is accepted only when implementation, authorization, validation, persistence, audit, negative-path tests, UI feedback and documentation are evidenced. Unit tests or a configured coverage threshold alone do not establish product completion.

Production is blocked until high/critical security findings are closed; private storage and malware scanning are verified; sessions/secrets are hardened; backup/restore drills pass; provider sandbox/webhook tests pass where enabled; browser/device, performance and accessibility gates pass; and business/legal/accounting sign-offs are recorded.

## 8. Related specifications
BRD.md; REQUIREMENTS-TRACEABILITY.md; TESTING-QUALITY.md; SECURE-DOCUMENT-STORAGE.md; CONSTRUCTION-FUNDING-MODEL.md.
