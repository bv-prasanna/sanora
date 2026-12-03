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
    const health = await healthResponse.json() as { status: string; service: string; timestamp: string };
    assert.equal(health.status, "ok");
    assert.equal(health.service, "sanora-api");
    assert.ok(Number.isFinite(Date.parse(health.timestamp)));

    const missingSession = await fetch(baseUrl + "/api/auth/me");
    assert.equal(missingSession.status, 401);
    assert.equal(missingSession.headers.get("cache-control")?.includes("no-store"), true);
    assert.equal((await missingSession.json()).error.code, "AUTH_REQUIRED");

    const invalidSession = await fetch(baseUrl + "/api/projects", {
      headers: { Authorization: "Bearer not-a-valid-session" }
    });
    assert.equal(invalidSession.status, 401);
    assert.equal((await invalidSession.json()).error.code, "SESSION_INVALID");
  } finally {
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous.nodeEnv;
    if (previous.jwtSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previous.jwtSecret;
    if (previous.databaseUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previous.databaseUrl;
  }
});
