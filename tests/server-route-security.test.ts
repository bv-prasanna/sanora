import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("every API route is explicitly public or protected by authentication", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  const routePattern = /^app\.(get|post|patch|put|delete)\("([^"]+)"([^\n]*)/gm;
  const publicRoutes = new Set([
    "GET /health",
    "POST /api/public/enquiries",
    "POST /api/auth/login",
    "POST /api/public/customer-invitations/accept"
  ]);
  const routes = [...source.matchAll(routePattern)].map(match => ({
    method: match[1].toUpperCase(),
    path: match[2],
    declaration: match[0]
  }));
  assert.ok(routes.length >= 60, "route audit should cover the complete API surface");
  const unclassified = [];
  for (const route of routes) {
    const key = route.method + " " + route.path;
    if (publicRoutes.has(key)) continue;
    if (!/\bauthenticate\b/.test(route.declaration)) unclassified.push(key);
  }
  assert.deepEqual(unclassified, [], "every non-public API route must include authentication middleware");
  const discoveredPublic = routes.filter(route => publicRoutes.has(route.method + " " + route.path)).map(route => route.method + " " + route.path).sort();
  assert.deepEqual(discoveredPublic, [...publicRoutes].sort(), "the public-route allowlist must exactly match registered routes");
});

test("customer scope decisions use an explicit customer role gate rather than staff edit permission", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  const declaration = source.split("\n").find(line => line.includes('app.patch("/api/scope-changes/:id/customer-decision"'));
  assert.ok(declaration?.includes("authenticate") && declaration.includes("requireRole(UserRole.CUSTOMER)"));
  assert.equal(declaration?.includes("allow(UserRole.CUSTOMER)"), false);
});

test("terminal 404 and error middleware are registered after every API route", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  const routePattern = /^app\.(get|post|patch|put|delete)\("/gm;
  const routePositions = [...source.matchAll(routePattern)].map(match => match.index);
  const notFoundPosition = source.indexOf("app.use((req, res) => res.status(404)");
  const errorHandlerPosition = source.indexOf("app.use((err: unknown");
  assert.ok(routePositions.length >= 60, "expected all API route declarations");
  assert.ok(notFoundPosition > Math.max(...routePositions), "404 handler must follow all route declarations");
  assert.ok(errorHandlerPosition > notFoundPosition, "central error handler must follow the 404 handler");
});


test("JWT sessions validate a non-empty subject, fixed algorithm, issuer and audience", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(source, /jwt\.verify\(token, jwtSecret!, \{[\s\S]*algorithms: \["HS256"\],[\s\S]*issuer: jwtIssuer,[\s\S]*audience: jwtAudience/);
  assert.match(source, /typeof decoded\.sub !== "string" \|\| !decoded\.sub/);
  assert.match(source, /subject: user\.id, jwtid: sessionId, issuer: jwtIssuer, audience: jwtAudience, algorithm: "HS256"/);
  assert.match(source, /where: \{ id: claims\.sub! \}/);
});

test("API security middleware emits correlation IDs and login has a dedicated limiter", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(source, /x-correlation-id/);
  assert.match(source, /res\.setHeader\("X-Correlation-ID", correlationId\)/);
  assert.match(source, /const loginLimiter = rateLimit\([\s\S]*LOGIN_RATE_LIMITED/);
  assert.match(source, /app\.post\("\/api\/auth\/login", loginLimiter,/);
  assert.match(source, /code: "UNAUTHORIZED"/);
});


test("trusted proxy hop count is explicitly configurable and validated", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(source, /TRUST_PROXY_HOPS/);
  assert.match(source, /Number\.isInteger\(trustProxyHops\)/);
  assert.match(source, /app\.set\("trust proxy", trustProxyHops\)/);
});


test("production startup requires explicit CORS and reverse-proxy configuration", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(source, /NODE_ENV === "production" && process\.env\.TRUST_PROXY_HOPS === undefined/);
  assert.match(source, /NODE_ENV === "production" && !process\.env\.CORS_ORIGIN/);
});


test("authenticated sessions require a live database record and support logout revocation", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  assert.ok(schema.includes("model AuthSession {"));
  assert.ok(schema.includes("expiresAt DateTime"));
  assert.ok(schema.includes("revokedAt DateTime?"));
  assert.ok(source.includes('typeof decoded.jti !== "string"'));
  assert.ok(source.includes("prisma.authSession.findFirst"));
  assert.ok(source.includes("revokedAt: null, expiresAt: { gt: new Date() }"));
  assert.ok(source.includes("jwtid: sessionId"));
  assert.ok(source.includes('app.post("/api/auth/logout", authenticate'));
  assert.ok(source.includes('app.post("/api/auth/logout-all", authenticate'));
  assert.ok(source.includes("prisma.authSession.updateMany"));
});
