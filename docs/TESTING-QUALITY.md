# Sanora UI, UX and test quality

## Pages and workflow surfaces reviewed

- **Public landing page** — enquiry submission now exposes a polite live status region for pending, success and error states. The mobile navigation has a persistent controlled region and announces its expanded/collapsed state.
- **Customer activation page** — missing/expired invitation, password length, password mismatch, activation success and API failure messages are exposed through a live status region. The invitation token is removed from the address bar before submission.
- **Project portal** — all 16 server-backed entry forms (plus the local-only site-diary filter) have associated live status regions. The site-diary filter is intentionally local and does not need a server submission message. Static checks verify unique IDs and that JavaScript ID selectors exist in the page.
- **Offline page** — explains that project balances, approvals, documents and live site updates require reconnection, and provides a route back to the workspace.

## Commands

```sh
npm test
npm run test:coverage
```

Both commands compile TypeScript and copy the required runtime ES modules into `dist/` first. This also validates the production start artifact's shared-policy module layout. The test command runs the Node unit suite, HTTP smoke tests for API health/security headers/auth guards, and JavaScript syntax checks. The coverage command runs the same suite with Node's built-in coverage instrumentation and enforces minimum **98% line, branch and function coverage**.

Thresholds can be raised with `COVERAGE_LINES`, `COVERAGE_BRANCHES` and `COVERAGE_FUNCTIONS`.

## Measured coverage

The CI run for the portal audit and test-hardening changes reported:

| Metric | Measured | Gate |
|---|---:|---:|
| Line coverage | 100.00% | 98% |
| Branch coverage | 98.23% | 98% |
| Function coverage | 100.00% | 98% |

The baseline run contained 37 distinct test cases; the new page-level contract suite adds three checks for complete form-to-status mapping, live-region announcement attributes and public/activation labels. Coverage is measured for the compiled domain modules and shared App Skeleton modules loaded by the test suite, plus the tests themselves.

## Important scope limitation

These figures are **not whole-application coverage**. The HTTP smoke tests exercise the live Express app for health/security headers and unauthenticated/invalid-session guards. They do not yet instrument the full Express route handlers in `src/server.ts` or verify database-backed workflows against a disposable PostgreSQL instance. The suite also does not execute the portal in a real browser. The landing, activation and portal UX tests include static markup/selector assertions; they are not a substitute for browser end-to-end tests. Real email/WhatsApp delivery and private object-storage permissions also need environment-backed integration checks.

Additional route-contract tests now audit every registered Express endpoint: only the four explicitly allowlisted public routes may omit authentication, and the terminal 404/error middleware must remain after all route declarations. These are static security contracts; they do not replace database-backed role/project access and finance/scope-change integration tests.

Next quality milestones are API integration tests for role/project access and finance/scope-change decisions, followed by browser tests for the public enquiry, activation and role-based portal workflows. Do not treat this report as production-readiness certification.
