# Sanora application security baseline

**Status date:** 2026-12-05  
**Scope:** API, customer/staff portal, project data, private documents and CI security controls.  
**Purpose:** security implementation and evidence register. This is not a penetration-test report or production certification.

## Implemented controls

| Control | Implementation/evidence | Status |
|---|---|---|
| Password storage | bcrypt password hashes; invitation activation requires a 12–128 character password | Implemented foundation; credential lifecycle needs broader review |
| JWT signing | HS256 explicitly selected; tokens carry `sub`, issuer, audience and configured expiry | Implemented in this change |
| JWT verification | Algorithm, issuer, audience, non-empty subject and session ID validated; live unrevoked/unexpired session and active account/current role reloaded from PostgreSQL on every request | Implemented in this change |
| Authorization | Route authentication, role gates, project membership and customer/project isolation checks | Foundation implemented; exhaustive route/action/tenant matrix remains |
| HTTP headers | Helmet enabled; Express powered-by header disabled | Implemented; production CSP/HSTS policy needs deployment review |
| CORS | Explicit configured origin list; credentials enabled | Implemented; production origin list must be exact |
| Rate limiting | Global API limiter and public-enquiry/invitation limiters | Implemented; dedicated login limiter added |
| Request validation | Zod schemas, JSON body limit and stable validation errors | Implemented; route-by-route schema audit remains |
| Correlation | Bounded `X-Correlation-ID` accepted or generated and returned; included in error responses | Implemented in this change |
| Auditability | Audit records for financial and sensitive workflow transitions; metadata redaction helper | Implemented foundation; tamper-evident/append-only operational retention not yet proven |
| Private documents | Short-lived presigned URLs, ownership/project checks, customer visibility separate from upload, file-signature checks and fail-closed ClamAV INSTREAM scan before availability | Implemented foundation; validate scanner deployment, archive limits, bucket policy and retention before production |
| Financial integrity | Idempotency keys, conditional state transitions, maker-checker and PostgreSQL concurrency tests | Implemented foundation; expand workflow matrix |
| CI permissions | Workflow token limited to repository contents read for current validation workflow | Implemented for existing CI |

## Security changes in this release

- JWTs now use a required `sub` subject instead of relying on a custom `id` claim.
- Every login now creates a persisted `AuthSession` with the JWT `jti` and matching expiry. Every authenticated API request requires that session to exist, remain unrevoked and remain unexpired. `POST /api/auth/logout` revokes the current session and `POST /api/auth/logout-all` revokes every active session for the account; replaying still-cryptographically-valid JWTs is rejected. The portal requests revocation when the user signs out.
- Document completion checks file signatures and streams the private object through ClamAV; missing/unavailable scanner blocks completion, infected content is marked `REJECTED`, and only a clean verdict permits `AVAILABLE`.
- Verification pins `HS256` and requires issuer `sanora-api` and audience `sanora-client`.
- Invalid/missing/expired sessions return a consistent `401` `UNAUTHORIZED` error with a correlation ID.
- Every request receives a bounded correlation ID; supplied values outside the accepted character/length policy are replaced.
- Login has a dedicated five-attempt / 15-minute rate limiter and stable `429 LOGIN_RATE_LIMITED` response.
- Placeholder JWT secrets are rejected at startup in addition to the minimum 32-character requirement.

## Required before production

| Priority | Gap | Required evidence / release gate |
|---|---|---|
| Critical | Malware scanning and file-signature validation | Validate ClamAV deployment isolation, signature updates, resource limits and alerting; add richer quarantine review and clean-file promotion workflow |
| Critical | Document archive/parser safety | MIME sniffing/signature checks, archive/decompression limits, safe download disposition, retention/deletion and backup/restore policy |
| Critical | Secrets and deployment | Production random JWT secret, secret manager, rotation/revocation procedure, no secrets in Git/history/build logs, exact trusted proxy count and HTTPS |
| High | Authentication lifecycle | MFA for privileged staff, password reset/change with revoke-all-sessions, session listing/revocation for admins, refresh strategy and account lockout/abuse monitoring |
| High | Authorization completeness | PostgreSQL-backed role × action × project/branch matrix, cross-customer and cross-project negative tests for every sensitive resource |
| High | Security monitoring | Structured logs with correlation IDs, redaction, alerting for auth abuse, privilege changes, failed scans, storage errors and suspicious access |
| High | CI supply chain | CodeQL/SAST, dependency update automation, dependency vulnerability review, secret scanning and branch protection required checks |
| High | API abuse | Per-route limits for login/invitations/public forms/document downloads, payload and pagination bounds, proxy/IP trust verification |
| Medium | Browser security | Review CSP and inline-script requirements; CSRF protection if cookie authentication is adopted; secure cookie attributes and session strategy |
| Medium | Data resilience | Encrypted backups, restore drill, retention schedule, audit-log retention and access review |
| Medium | Assurance | External penetration test, threat-model review, load test and incident-response exercise |

## Operational configuration

- Set `JWT_SECRET` to at least 32 cryptographically random characters; never use the example value.
- Set `CORS_ORIGIN` to the exact trusted HTTPS origins. Production startup fails when this is unset; do not use `*`.
- Deploy behind a known ingress and set `TRUST_PROXY_HOPS` to the actual trusted proxy count; production startup requires it explicitly and rejects negative/non-integer values. Do not assume a single proxy in every environment.
- Terminate TLS at a trusted edge and enforce HTTPS/HSTS there.
- Keep S3/R2 buckets private and credentials scoped to the required bucket operations.
- Do not log passwords, bearer tokens, invitation tokens, presigned URLs, payment credentials or raw document contents.
- Treat a `201` response from an upload-url endpoint as URL issuance only, not as a clean/available document.

## Verification

Run `npm test` and `npm run test:coverage` with PostgreSQL 16 available. The integration suite verifies anonymous `401 UNAUTHORIZED`, response correlation IDs, JWT `sub`/`jti`/issuer/audience/expiry claims, persisted session expiry, individual and account-wide logout revocation, and rejection of replayed tokens. The static route contract verifies authentication middleware on every non-public API route.

Security checks are not complete merely because these tests pass. Scanner deployment/operations, archive inspection, real object-store policy, deployment secrets, role-matrix testing, browser/device testing and independent penetration testing remain release gates.
