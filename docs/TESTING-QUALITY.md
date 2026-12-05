# Sanora UI, UX and test quality

**Status date:** 2026-12-05  
**Commands:** `npm test` and `npm run test:coverage`

## Page and interaction checks

- **Public landing page:** enquiry form has pending, success and error announcements through a polite live region; mobile navigation exposes its expanded/collapsed state.
- **Customer activation:** missing/invalid invitation, password validation, completion and API failure feedback are exposed accessibly; invitation tokens are removed from the address bar before submission.
- **Customer/staff portal:** all 19 server-backed forms have connected live status regions; site-diary filters are local-only. Tests also enforce unique HTML IDs, valid static JavaScript ID selectors, accessible names for every input/select/textarea and non-empty accessible names for every button.
- **PWA/offline:** tests cover service-worker registration failure, install availability, accepted/dismissed/failed install prompts, cache isolation, API/private-request bypass and offline navigation fallback.
- **Responsive styling:** static checks confirm responsive CSS is present. These checks do not replace real-browser visual regression or device testing.

## Automated test results

Latest verified CI run including property inventory and fixed/flexible payment-plan workflows:

| Suite | Result |
|---|---:|
| Full `npm test` run | 83 passed, 0 failed |
| `npm run test:coverage` run | 81 passed, 0 failed |

The full test command includes the PostgreSQL-backed integration suite in `tests/integration/`. The coverage command currently runs the top-level `tests/*.test.ts` suite; it does not run the database integration test a second time.

## Measured coverage

Latest successful configured coverage gate:

| Metric | Measured | Minimum |
|---|---:|---:|
| Line coverage | **100.00%** | 98% |
| Branch coverage | **98.06%** | 98% |
| Function coverage | **99.31%** | 98% |

The measured set covers the compiled domain modules, shared App Skeleton modules and top-level test files loaded by the coverage harness. The threshold is enforced by `scripts/check-coverage.mjs`.

**Scope limitation:** these values are not whole-application coverage. The Express route handlers in `src/server.ts` are exercised by PostgreSQL-backed API tests but are not instrumented in the configured coverage run. Browser runtime JavaScript, visual UI, native mobile code and external provider behaviour are also outside this percentage. Do not describe the 98% gate as 98% coverage of the entire product.

## PostgreSQL-backed workflow integration

CI provisions a disposable PostgreSQL 16 service, applies the Prisma schema and exercises real HTTP requests against the Express app. Covered flows now include:

- Staff/customer authentication, project creation, customer project visibility and cross-customer isolation.
- Customer scope-change decision, internal review, duplicate review conflict and customer-safe response shaping.
- Customer top-up submission, finance reconciliation, duplicate payment reference rejection and posted-balance calculation.
- Expense submission, maker self-approval rejection, independent Finance approval and separate posting, idempotency-key validation and duplicate posting conflict.
- Purchase-order draft/submit/approval, maker-checker rejection, over-receipt rejection, partial/final receipts and quantity reconciliation.
- Labour capture, self-approval rejection, supervisor approval, pending-ledger handoff and separate Finance posting.
- Safety inspection visibility, checklist completion, allowed state transitions and locked passed-inspection edits.
- Property offering/unit creation, draft/review/approval/publication, maker-checker separation, customer-only published inventory and AVAILABLE → RESERVED → BOOKED → SOLD transitions.
- Fixed property plans with exact instalment arithmetic, flexible contribution bounds, recurring and lump-sum lines, rejected-plan editing/resubmission, independent review and customer-only published plan visibility.
- Document upload permission boundaries, unsupported file-type rejection (415), site-photo/update linkage validation (400), storage-not-configured failure (503), MIME/signature mismatch, ClamAV clean/infected/invalid/unavailable responses, bounded streaming, source-stream failure and upload size enforcement. These scanner tests use a local TCP test daemon; they do not make external object-storage calls.

These tests use disposable records and do not call live payment or messaging providers.

## HTTP status and error contracts

The API contract tests verify authentication middleware on every route and ensure the terminal 404/error middleware remains last. Database-backed tests assert stable status/error pairs for representative workflows, including:

- `201` for created project/workflow records.
- `400` for invalid request data or invalid receipt/checklist input.
- `403` for customer/staff permission failures and maker-checker violations.
- `404` for project/customer resource isolation.
- `409` for duplicate or invalid workflow transitions.
- `415` for unsupported document content types where exercised.
- `503` for unavailable configured infrastructure or malware scanner where exercised.
- `401` for missing/invalid sessions and `429` for failed-login throttling.

The exact status is part of the API contract; UI messages should preserve the server's stable error code while presenting plain-language recovery guidance.

## Remaining quality milestones

1. Validate the fail-closed ClamAV integration against the deployed scanner and real private object store; add archive/decompression inspection, real bucket-policy checks and end-to-end customer/staff download permission tests.
2. Implement property scheme enrolment, unit allocation, due calendars, receipts, reconciled payments, outstanding balances, cancellation/refund and accounting workflows after commercial/legal sign-off.
3. Add more negative and concurrent transition tests across inspections, top-ups, procurement, property approvals and project access.
4. Add real-browser E2E for public enquiry, customer activation, staff login, customer portal and responsive navigation. Static HTML contracts are not visual E2E.
5. Test email/WhatsApp delivery, retries, webhooks and notification dead-letter handling in provider sandboxes.
6. Validate mobile PWA behaviour on physical Android/iOS devices. The installable PWA is not a native Android/iOS application.
7. Complete backup/restore drills, load/performance tests, production monitoring, security review and business/legal/accounting sign-off.

Do not treat this report as a production-readiness certification or as a whole-product completion percentage.


## Security regression coverage

The API security contract now checks that every non-public route is authenticated, JWT verification pins HS256 and requires the expected issuer/audience and a non-empty subject, login throttling/correlation middleware are registered, and production requires explicit CORS/trusted-proxy settings. PostgreSQL-backed API integration verifies that an anonymous protected request returns `401 UNAUTHORIZED`, echoes a valid correlation ID, and that issued JWT claims include the database user ID in `sub`, issuer, audience and expiry. Invalid correlation IDs are replaced with generated IDs. The login limiter returns a stable `429 LOGIN_RATE_LIMITED` response.

Unit tests exercise supported file signatures, MIME-spoof rejection, ClamAV clean/infected/invalid/unavailable responses, bounded streaming, file-size limits and fail-closed scanner configuration. The API only transitions a document to AVAILABLE after signature validation and a clean ClamAV verdict. These tests do not replace scanner deployment/operations, archive inspection, MFA/session revocation, exhaustive role × action × project authorization tests, SAST/dependency/secret scanning, real bucket-policy checks, penetration testing and operational restore/incident drills. See [SECURITY-BASELINE.md](./SECURITY-BASELINE.md).
