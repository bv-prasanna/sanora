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
