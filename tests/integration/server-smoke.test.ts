import test from "node:test";
import assert from "node:assert/strict";

test("API health, security headers and unauthenticated route guards respond without database access", async t => {
  const previous = {
    nodeEnv: process.env.NODE_ENV,
    jwtSecret: process.env.JWT_SECRET,
    databaseUrl: process.env.DATABASE_URL
  };
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "sanora-smoke-test-secret-at-least-32-characters";
  process.env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:5432/sanora_test?schema=public";

  try {
    const { app } = await import("../../dist/src/server.js");
    const server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    t.after(async () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }));

    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = "http://127.0.0.1:" + address.port;

    const healthResponse = await fetch(baseUrl + "/health");
    assert.equal(healthResponse.status, 200);
    assert.equal(healthResponse.headers.get("x-powered-by"), null);
    assert.ok(healthResponse.headers.get("x-correlation-id"));
    const health = await healthResponse.json() as { status: string; service: string; timestamp: string };
    assert.equal(health.status, "ok");
    assert.equal(health.service, "sanora-api");
    assert.ok(Number.isFinite(Date.parse(health.timestamp)));

    const missingSession = await fetch(baseUrl + "/api/auth/me");
    assert.equal(missingSession.status, 401);
    assert.equal(missingSession.headers.get("cache-control")?.includes("no-store"), true);
    const missingSessionBody = await missingSession.json() as { error: { code: string }; correlationId: string };
    assert.equal(missingSessionBody.error.code, "UNAUTHORIZED");
    assert.equal(missingSessionBody.correlationId, missingSession.headers.get("x-correlation-id"));

    const invalidSession = await fetch(baseUrl + "/api/projects", {
      headers: { Authorization: "Bearer not-a-valid-session" }
    });
    assert.equal(invalidSession.status, 401);
    const invalidSessionBody = await invalidSession.json() as { error: { code: string }; correlationId: string };
    assert.equal(invalidSessionBody.error.code, "UNAUTHORIZED");
    assert.equal(invalidSessionBody.correlationId, invalidSession.headers.get("x-correlation-id"));

    // These routes are declared later in server.ts. They must remain reachable
    // before the terminal 404 handler and must execute their own auth guards.
    const lateRegisteredRoute = await fetch(baseUrl + "/api/projects/00000000-0000-4000-8000-000000000001/documents");
    assert.equal(lateRegisteredRoute.status, 401);
    assert.equal((await lateRegisteredRoute.json()).error.code, "UNAUTHORIZED");

    const invalidEnquiry = await fetch(baseUrl + "/api/public/enquiries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "A", phone: "123", interest: "" })
    });
    assert.equal(invalidEnquiry.status, 400);
    assert.equal((await invalidEnquiry.json()).error.code, "VALIDATION_ERROR");

    const spamTrap = await fetch(baseUrl + "/api/public/enquiries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Spam Bot", phone: "1234567890", interest: "Construction", companyWebsite: "https://spam.invalid" })
    });
    assert.equal(spamTrap.status, 201);
    assert.match((await spamTrap.json()).message, /enquiry has been received/i);

    const unknownRoute = await fetch(baseUrl + "/api/this-route-does-not-exist");
    assert.equal(unknownRoute.status, 404);
    assert.equal((await unknownRoute.json()).error.code, "ROUTE_NOT_FOUND");
  } finally {
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous.nodeEnv;
    if (previous.jwtSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previous.jwtSecret;
    if (previous.databaseUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previous.databaseUrl;
  }
});
