import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { PrismaClient, UserRole } from "@prisma/client";

test("database-backed API covers login, project access and scope-change consent/review", {
  skip: !process.env.DATABASE_URL
}, async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousSecret = process.env.JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "sanora-database-integration-secret-at-least-32-chars";
  const prisma = new PrismaClient();
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const staffEmail = "integration-staff-" + suffix + "@sanora.test";
  const customerEmail = "integration-customer-" + suffix + "@sanora.test";
  let staffId = "";
  let customerId = "";
  let projectId = "";
  let server: import("node:http").Server | undefined;

  try {
    const password = "Integration-pass-123!";
    const passwordHash = await bcrypt.hash(password, 10);
    const staff = await prisma.user.create({
      data: { name: "Integration Manager", email: staffEmail, passwordHash, role: UserRole.SUPER_ADMIN, active: true }
    });
    staffId = staff.id;
    const customer = await prisma.user.create({
      data: { name: "Integration Customer", email: customerEmail, passwordHash, role: UserRole.CUSTOMER, active: true }
    });
    customerId = customer.id;

    const { app } = await import("../../dist/src/server.js");
    server = app.listen(0);
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = "http://127.0.0.1:" + address.port;
    const request = async (path: string, init: RequestInit = {}) => fetch(baseUrl + path, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers || {}) }
    });

    const staffLogin = await request("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: staffEmail, password })
    });
    assert.equal(staffLogin.status, 200);
    const staffSession = await staffLogin.json() as { token: string };
    assert.ok(staffSession.token);

    const customerLogin = await request("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: customerEmail, password })
    });
    assert.equal(customerLogin.status, 200);
    const customerSession = await customerLogin.json() as { token: string };
    assert.ok(customerSession.token);

    const createdProject = await request("/api/projects", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ name: "Integration alteration project", customerId, location: "Bengaluru" })
    });
    assert.equal(createdProject.status, 201);
    const projectResult = await createdProject.json() as { project: { id: string } };
    projectId = projectResult.project.id;

    const customerProjects = await request("/api/projects", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerProjects.status, 200);
    const visibleProjects = await customerProjects.json() as { projects: Array<{ id: string }> };
    assert.ok(visibleProjects.projects.some(project => project.id === projectId));

    const submitted = await request("/api/projects/" + projectId + "/scope-changes", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        title: "Additional waterproofing",
        description: "Add waterproofing to the agreed terrace area.",
        reason: "The site inspection identified an uncovered section.",
        estimatedCostImpact: 12500,
        estimatedDaysImpact: 2
      })
    });
    assert.equal(submitted.status, 201);
    const submittedResult = await submitted.json() as { scopeChange: { id: string; status: string } };
    assert.equal(submittedResult.scopeChange.status, "SUBMITTED");

    const customerDecision = await request("/api/scope-changes/" + submittedResult.scopeChange.id + "/customer-decision", {
      method: "PATCH",
      headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ decision: "ACCEPTED" })
    });
    assert.equal(customerDecision.status, 200);

    const customerRegister = await request("/api/projects/" + projectId + "/scope-changes", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    const customerRegisterBody = await customerRegister.text();
    assert.equal(customerRegister.status, 200, customerRegisterBody);
    const customerScopeData = JSON.parse(customerRegisterBody) as { scopeChanges: Array<Record<string, unknown>> };
    assert.equal(customerScopeData.scopeChanges[0]?.reviewNotes, undefined);
    assert.equal(customerScopeData.scopeChanges[0]?.reviewedById, undefined);

    const internalReview = await request("/api/scope-changes/" + submittedResult.scopeChange.id + "/review", {
      method: "PATCH",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ status: "APPROVED", reviewNotes: "Approved after customer acceptance." })
    });
    assert.equal(internalReview.status, 200);

    const duplicateReview = await request("/api/scope-changes/" + submittedResult.scopeChange.id + "/review", {
      method: "PATCH",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ status: "REJECTED" })
    });
    assert.equal(duplicateReview.status, 409);

    const topUpSubmission = await request("/api/projects/" + projectId + "/top-ups", {
      method: "POST",
      headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ amount: "5000.00", paymentMode: "UPI", reference: "UTR-" + suffix, notes: "Integration receipt check" })
    });
    assert.equal(topUpSubmission.status, 201);
    const submittedTopUp = await topUpSubmission.json() as { topUp: { id: string; status: string } };
    assert.equal(submittedTopUp.topUp.status, "SUBMITTED");

    const pendingLedger = await request("/api/projects/" + projectId + "/ledger", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(pendingLedger.status, 200);
    const pendingLedgerData = await pendingLedger.json() as { entries: unknown[]; summary: { fundsReceived: string | number } };
    assert.equal(pendingLedgerData.entries.length, 0);
    assert.equal(Number(pendingLedgerData.summary.fundsReceived), 0);

    const reconciliation = await request("/api/top-ups/" + submittedTopUp.topUp.id + "/reconcile", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ decision: "CONFIRM" })
    });
    assert.equal(reconciliation.status, 200);

    const postedLedger = await request("/api/projects/" + projectId + "/ledger", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(postedLedger.status, 200);
    const postedLedgerData = await postedLedger.json() as {
      entries: Array<{ status: string; type: string; amount: string | number }>;
      summary: { fundsReceived: string | number; availableBalance: string | number };
    };
    assert.equal(postedLedgerData.entries.length, 1);
    assert.equal(postedLedgerData.entries[0]?.status, "POSTED");
    assert.equal(postedLedgerData.entries[0]?.type, "TOP_UP");
    assert.equal(Number(postedLedgerData.summary.fundsReceived), 5000);

    const confirmedStatement = await request("/api/projects/" + projectId + "/statement", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(confirmedStatement.status, 200);
    const statementData = await confirmedStatement.json() as { statement: { topUpRequests: Array<{ status: string; amount: string }> } };
    assert.equal(statementData.statement.topUpRequests[0]?.status, "CONFIRMED");
    assert.equal(statementData.statement.topUpRequests[0]?.amount, "5000.00");

    const duplicateReconciliation = await request("/api/top-ups/" + submittedTopUp.topUp.id + "/reconcile", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ decision: "CONFIRM" })
    });
    assert.equal(duplicateReconciliation.status, 409);

    const duplicateReference = await request("/api/projects/" + projectId + "/top-ups", {
      method: "POST",
      headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ amount: "5000.00", paymentMode: "UPI", reference: "UTR-" + suffix })
    });
    assert.equal(duplicateReference.status, 409);

    const auditCount = await prisma.auditLog.count({
      where: { actorId: { in: [staffId, customerId] }, entityType: "ScopeChangeRequest" }
    });
    assert.equal(auditCount, 3);
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    if (staffId || customerId) {
      await prisma.auditLog.deleteMany({ where: { actorId: { in: [staffId, customerId].filter(Boolean) } } });
      await prisma.notification.deleteMany({ where: { recipientId: { in: [staffId, customerId].filter(Boolean) } } });
    }
    if (projectId) await prisma.project.deleteMany({ where: { id: projectId } });
    if (staffId) await prisma.user.deleteMany({ where: { id: staffId } });
    if (customerId) await prisma.user.deleteMany({ where: { id: customerId } });
    await prisma.$disconnect();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
    if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret;
  }
});
