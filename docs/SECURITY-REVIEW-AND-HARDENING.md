# SANORA SPACES — Security Review & Hardening Register

**Review date:** 2026-12-05  
**Status:** Evidence-based source review; not a penetration-test certificate  
**Scope:** Express API, Prisma/PostgreSQL, browser portal, project documents and external integrations

## 1. Executive assessment
The repository contains meaningful baseline controls: Helmet headers, configured CORS, bounded JSON bodies, global rate limiting, JWT verification, bcrypt password hashing dependency, database-backed active-account/current-role refresh on authenticated requests, role/project authorization helpers, Zod validation, no-store API responses, audit metadata redaction, idempotency constraints, maker-checker workflows, private S3-compatible presigned document flows and route-authentication contract tests.

These controls reduce risk but do not establish production security. The customer portal stores its bearer token in sessionStorage and sends it in the Authorization header. sessionStorage is cleared with the tab/session but remains JavaScript-readable and therefore exposed to successful XSS. The existing SECURITY-BASELINE.md and document-storage guidance recommend same-origin HttpOnly, Secure, SameSite cookies for hardened production sessions. Test evidence does not cover every route handler, real browser behaviour, production object-store policy/scanning or live provider behaviour.

**Release decision:** Do not declare the platform production-secure or enable broad rollout until P0/P1 items are evidenced closed.

## 2. Evidence observed

| Control | Evidence observed | Assessment |
|---|---|---|
| Security headers | Helmet middleware; x-powered-by disabled | Baseline present; review CSP/HSTS for deployed origins |
| CORS | Configured from CORS_ORIGIN with credentials | Validate exact production allowlist; reject wildcard/misconfiguration |
| Body limit | JSON parser limited to 1 MiB | Baseline present; define route-specific limits |
| Rate limiting | Global 120 requests/minute plus dedicated login and public-enquiry limiters | Add dedicated invitation, upload and finance limits; verify proxy/IP behaviour |
| Authentication | HS256-only JWT verification with issuer/audience/subject checks; DB lookup of active user/current role; default token lifetime 8h | Revocation/rotation and secure browser storage remain open |
| Secret configuration | Startup rejects missing/short/placeholder JWT secret; production requires explicit TRUST_PROXY_HOPS and CORS_ORIGIN | Add secret-store, rotation and deployment checks |
| Authorization | Role middleware and project membership/access helper | Partial; prove every resource route and role/action/project combination |
| Input validation | Zod schemas used | Audit every body, query, path ID, length and numeric boundary |
| Data isolation | Project/customer membership checks | Expand indirect identifier, export, document and branch boundary tests |
| Audit | AuditLog model and metadata redaction helper | Prove all security/financial changes are atomically audited |
| Financial integrity | Idempotency, maker-checker and selected concurrency tests | Expand to all posting, reversal, receipt and approval paths |
| Document access | Private storage, short-lived signed URLs, metadata verification, file-signature validation and fail-closed ClamAV streaming scan | Deploy/monitor scanner; verify bucket policy, retention and restore |
| Route contract | Static test enforces auth on non-public routes and middleware order | Does not prove runtime authorization |
| Error handling | Central error middleware and stable error contracts | Verify no stack/SQL/token/provider secret leakage |
| Supply chain | CodeQL workflow configuration exists; package manifest and CI available | Verify successful scan evidence, Dependabot, secret scanning, licence policy and branch protection |
| Recovery | Requirement documented | No verified restore drill in reviewed evidence |
| Browser security | Portal/PWA contracts exist | Real-browser XSS, CSRF, cookie and private-cache tests remain |

The repository also maintains a canonical implementation register in SECURITY-BASELINE.md. This review supplements it with a prioritized release register; keep the two aligned when controls change.

## 3. Priority remediation register

### P0 — production release blockers
| ID | Required control | Acceptance evidence |
|---|---|---|
| SEC-001 | Replace browser-readable token persistence with same-origin HttpOnly, Secure, SameSite sessions or a reviewed equivalent | Cookie flag tests, CSRF strategy, login/logout/expiry E2E |
| SEC-002 | Implement session revocation/rotation and logout; invalidate sessions after password reset, account disablement and sensitive role changes | DB-backed revocation, replay and expired-session tests |
| SEC-003 | Verify authorization at every object boundary: documents, photos, statements, notifications, property and finance | Role × action × ownership/project integration matrix; IDOR negative tests |
| SEC-004 | Malware scan/quarantine uploads and inspect file signatures; do not trust filename/MIME alone | Safe scanner fixture, quarantine/release tests, fail-closed behaviour |
| SEC-005 | Verify private storage, least privilege and exact CORS origins; prevent public ACL/policy | Automated bucket-policy checks and live upload/download authorization |
| SEC-006 | Encrypt backups, define retention and test PostgreSQL/object-store restore | Dated restore-drill report with measured RPO/RTO |
| SEC-007 | Managed production secrets, rotation and environment validation; no secrets in repo/frontend/logs/artifacts | Secret scan clean; rotation runbook and deployment verification |
| SEC-008 | Legal/accounting review of property payment plans and customer-fund handling before accepting funds | Signed approval and approved disclosures; feature flags remain off until approved |

### P1 — high priority
| ID | Required control | Acceptance evidence |
|---|---|---|
| SEC-101 | Per-route limits for login, invitations, enquiries, document URLs and finance; trusted-proxy configuration | Throttle and abuse tests plus production proxy configuration |
| SEC-102 | CSRF defence for cookie-authenticated state-changing requests | SameSite plus token/origin strategy and cross-site negative tests |
| SEC-103 | CSP and browser security policy review | Report-only findings reviewed, then enforced policy and browser tests |
| SEC-104 | Strict validation for every route and safe output encoding | Malformed, oversized, unexpected and boundary-input tests |
| SEC-105 | Verify webhook signatures, timestamp/replay windows and idempotency | Provider sandbox signature/replay tests |
| SEC-106 | Redacted structured security logs, request IDs and alerts for auth failures/privilege changes | Redaction tests and monitored alert evidence |
| SEC-107 | Dependency vulnerability, SAST and secret scanning in required CI | Required CI jobs and exception policy |
| SEC-108 | Finance approval/reversal/concurrent posting coverage | DB integration tests for races, duplicates and maker self-approval |
| SEC-109 | Branch/customer/project access and export/download scope tests | Exhaustive authorization matrix including branch partner isolation |

### P2 — operational maturity
- Independent penetration test and remediation retest.
- Load and denial-of-service resilience testing.
- Incident response and breach-notification runbook.
- Periodic access recertification and inactive-account review.
- Retention, deletion and legal-hold process.
- Admin MFA and step-up authentication for high-risk actions.
- PWA local-cache review; private customer data must not be cached offline.
- Production access procedures and security awareness.

## 4. Secure implementation rules
1. Deny by default; every route is explicitly public or authenticated, and every resource operation checks ownership/project/branch access.
2. Use least privilege for service accounts, storage, database, CI and operators.
3. Financial mutations are transactional, idempotent, maker-checker protected and audited.
4. Never trust browser-provided role, owner, amount, status, MIME type, GPS or approval state.
5. Use parameterized ORM queries and strict validation.
6. Return stable safe errors; do not expose stack traces or provider internals.
7. Never log credentials, tokens, presigned URLs, full payment data or sensitive document contents.
8. Keep secrets server-side and rotate through a managed secret store.
9. Keep files private; issue short-lived links only after current authorization.
10. Treat callbacks as untrusted until signature, replay and idempotency checks pass.

## 5. Required CI security gates
- Type check, schema and migration validation.
- Unit, database integration, authorization and concurrency tests.
- Route authentication/order contracts.
- Dependency vulnerability, licence and secret scans.
- Static analysis.
- Browser tests for XSS, CSRF, cookie/session and access isolation.
- Upload signature, malware/quarantine and private-download tests.
- Coverage thresholds with explicit scope; never label module-only coverage as whole-product coverage.

## 6. Release checklist
- [ ] P0 findings closed and independently reviewed.
- [ ] P1 findings closed or formally risk-accepted.
- [ ] Production cookie/session lifecycle verified.
- [ ] Role/project/branch resource boundaries tested.
- [ ] Private storage policy and malware scan verified.
- [ ] Secrets rotated and secret scan clean.
- [ ] Backup and restore drill passed.
- [ ] Provider sandbox/webhook tests passed before enablement.
- [ ] Browser/device, performance and accessibility checks passed.
- [ ] Legal/accounting sign-off for schemes and customer funds recorded.

This register records findings and required work. It does not claim remediation is implemented merely because it is specified here.


## 7. Additional implementation evidence verified on 2026-12-05

- JWTs are signed with HS256 and verified with an explicit algorithm allowlist, issuer, audience and non-empty subject. Default lifetime is eight hours; configurable JWT_EXPIRES_IN must be reviewed for production.
- Production startup fails when TRUST_PROXY_HOPS or CORS_ORIGIN is not explicitly configured. Proxy hop count must match the actual trusted ingress chain.
- Login and public enquiry routes have dedicated rate limiters; global API limiting is also present.
- Correlation IDs are accepted only when they match a bounded safe-character pattern; otherwise the server generates a UUID.
- Document upload signature checks cover PDF, JPEG, PNG, WebP, DOC, DOCX and XLSX signatures. The upload stream is scanned by ClamAV; missing scanner, timeout, invalid response or scanner connection failure blocks the upload. Scanner deployment, network isolation, monitoring and signature database updates remain operational responsibilities.
- CodeQL workflow exists for the main branch and pull requests. The latest inspected main-branch CodeQL run completed successfully; enforced branch protection still needs GitHub settings verification.
- Browser bearer token remains in sessionStorage. It is not HttpOnly and cannot be revoked server-side by the current stateless JWT flow; implement server-side session/revocation before production rollout.

## 8. Clarification of severity and scope

SEC-001 to SEC-109 remain tracked requirements, not claims that all controls are absent. Existing baseline controls above should be retained and regression-tested. Close each item only with implementation commit, automated test, deployment evidence where applicable, and reviewer sign-off.
