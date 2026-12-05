import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { PrismaClient, UserRole } from "@prisma/client";

test("database-backed API covers login, project access and scope-change consent/review", {
  skip: !process.env.DATABASE_URL
}, async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousSecret = process.env.JWT_SECRET;
  const previousS3Bucket = process.env.S3_BUCKET;
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "sanora-database-integration-secret-at-least-32-chars";
  const prisma = new PrismaClient();
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const staffEmail = "integration-staff-" + suffix + "@sanora.test";
  const customerEmail = "integration-customer-" + suffix + "@sanora.test";
  let staffId = "";
  let customerId = "";
  let financeMakerId = "";
  let financeCheckerId = "";
  let directorId = "";
  let salesId = "";
  let siteEngineerId = "";
  let otherCustomerId = "";
  let otherProjectId = "";
  let projectId = "";
  let vendorId = "";
  let propertyId = "";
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
    const financeMaker = await prisma.user.create({
      data: { name: "Integration Finance Maker", email: "integration-finance-maker-" + suffix + "@sanora.test", passwordHash, role: UserRole.FINANCE, active: true }
    });
    financeMakerId = financeMaker.id;
    const financeChecker = await prisma.user.create({
      data: { name: "Integration Finance Checker", email: "integration-finance-checker-" + suffix + "@sanora.test", passwordHash, role: UserRole.FINANCE, active: true }
    });
    financeCheckerId = financeChecker.id;
    const director = await prisma.user.create({
      data: { name: "Integration Property Reviewer", email: "integration-property-reviewer-" + suffix + "@sanora.test", passwordHash, role: UserRole.DIRECTOR, active: true }
    });
    directorId = director.id;
    const sales = await prisma.user.create({
      data: { name: "Integration Sales User", email: "integration-sales-" + suffix + "@sanora.test", passwordHash, role: UserRole.SALES, active: true }
    });
    salesId = sales.id;
    const otherCustomer = await prisma.user.create({
      data: { name: "Integration Other Customer", email: "integration-other-customer-" + suffix + "@sanora.test", passwordHash, role: UserRole.CUSTOMER, active: true }
    });
    otherCustomerId = otherCustomer.id;
    const siteEngineer = await prisma.user.create({
      data: { name: "Integration Site Engineer", email: "integration-site-engineer-" + suffix + "@sanora.test", passwordHash, role: UserRole.SITE_ENGINEER, active: true }
    });
    siteEngineerId = siteEngineer.id;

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

    const anonymousCorrelation = await request("/api/projects", {
      headers: { "X-Correlation-ID": "security-test-001" }
    });
    assert.equal(anonymousCorrelation.status, 401);
    assert.equal(anonymousCorrelation.headers.get("x-correlation-id"), "security-test-001");
    const anonymousBody = await anonymousCorrelation.json() as { error: { code: string }; correlationId: string };
    assert.equal(anonymousBody.error.code, "UNAUTHORIZED");
    assert.equal(anonymousBody.correlationId, "security-test-001");

    const staffLogin = await request("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: staffEmail, password })
    });
    assert.equal(staffLogin.status, 200);
    assert.ok(staffLogin.headers.get("x-correlation-id"));
    const staffSession = await staffLogin.json() as { token: string };
    assert.ok(staffSession.token);
    const jwtPayload = JSON.parse(Buffer.from(staffSession.token.split(".")[1], "base64url").toString("utf8")) as { sub: string; iss: string; aud: string; exp: number };
    assert.equal(jwtPayload.sub, staffId);
    assert.equal(jwtPayload.iss, "sanora-api");
    assert.equal(jwtPayload.aud, "sanora-client");
    assert.ok(jwtPayload.exp > Math.floor(Date.now() / 1000));

    const customerLogin = await request("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: customerEmail, password })
    });
    assert.equal(customerLogin.status, 200);
    const customerSession = await customerLogin.json() as { token: string };
    assert.ok(customerSession.token);

    const financeMakerLogin = await request("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: financeMaker.email, password })
    });
    assert.equal(financeMakerLogin.status, 200);
    const financeMakerSession = await financeMakerLogin.json() as { token: string };
    assert.ok(financeMakerSession.token);
    const financeCheckerLogin = await request("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: financeChecker.email, password })
    });
    assert.equal(financeCheckerLogin.status, 200);
    const financeCheckerSession = await financeCheckerLogin.json() as { token: string };
    assert.ok(financeCheckerSession.token);
    const directorLogin = await request("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: director.email, password })
    });
    assert.equal(directorLogin.status, 200);
    const directorSession = await directorLogin.json() as { token: string };
    assert.ok(directorSession.token);
    const salesLogin = await request("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: sales.email, password })
    });
    assert.equal(salesLogin.status, 200);
    const salesSession = await salesLogin.json() as { token: string };
    assert.ok(salesSession.token);
    const siteEngineerLogin = await request("/api/auth/login", {
      method: "POST", body: JSON.stringify({ email: siteEngineer.email, password })
    });
    assert.equal(siteEngineerLogin.status, 200);
    const siteEngineerSession = await siteEngineerLogin.json() as { token: string };
    assert.ok(siteEngineerSession.token);

    const createdProject = await request("/api/projects", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ name: "Integration alteration project", customerId, location: "Bengaluru" })
    });
    assert.equal(createdProject.status, 201);
    const projectResult = await createdProject.json() as { project: { id: string } };
    projectId = projectResult.project.id;
    const otherProjectResponse = await request("/api/projects", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ name: "Other customer integration project", customerId: otherCustomerId, location: "Mysuru" })
    });
    assert.equal(otherProjectResponse.status, 201);
    otherProjectId = (await otherProjectResponse.json() as { project: { id: string } }).project.id;
    await prisma.projectMember.createMany({ data: [{ projectId, userId: salesId, access: "UPDATE" }, { projectId, userId: siteEngineerId, access: "UPDATE" }] });

    const customerProjects = await request("/api/projects", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerProjects.status, 200);
    const visibleProjects = await customerProjects.json() as { projects: Array<{ id: string }> };
    assert.ok(visibleProjects.projects.some(project => project.id === projectId));
    assert.ok(!visibleProjects.projects.some(project => project.id === otherProjectId));

    const crossProjectAccess = await request("/api/projects/" + otherProjectId + "/inspections", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(crossProjectAccess.status, 404);
    assert.equal((await crossProjectAccess.json() as { error: { code: string } }).error.code, "PROJECT_NOT_FOUND");

    const customerExpenseAttempt = await request("/api/projects/" + projectId + "/ledger", {
      method: "POST",
      headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ type: "MATERIAL_EXPENSE", amount: 100, description: "Customer expense attempt" })
    });
    assert.equal(customerExpenseAttempt.status, 403);
    assert.equal((await customerExpenseAttempt.json() as { error: { code: string } }).error.code, "CUSTOMER_LEDGER_RESTRICTED");

    const salesExpenseAttempt = await request("/api/projects/" + projectId + "/ledger", {
      method: "POST",
      headers: { Authorization: "Bearer " + salesSession.token, "Idempotency-Key": "sales-expense-" + suffix },
      body: JSON.stringify({ type: "MATERIAL_EXPENSE", amount: 100, description: "Sales role expense attempt" })
    });
    assert.equal(salesExpenseAttempt.status, 403);
    assert.equal((await salesExpenseAttempt.json() as { error: { code: string } }).error.code, "STAFF_ROLE_REQUIRED");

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

    const expenseSubmission = await request("/api/projects/" + projectId + "/ledger", {
      method: "POST",
      headers: { Authorization: "Bearer " + financeMakerSession.token, "Idempotency-Key": "expense-" + suffix },
      body: JSON.stringify({
        type: "MATERIAL_EXPENSE", amount: 1250, description: "Integration test material invoice",
        vendorOrWorker: "Integration Materials", invoiceNumber: "INV-" + suffix
      })
    });
    assert.equal(expenseSubmission.status, 201);
    const submittedExpense = await expenseSubmission.json() as { entry: { id: string; status: string } };
    assert.equal(submittedExpense.entry.status, "PENDING");

    const missingIdempotency = await request("/api/projects/" + projectId + "/ledger", {
      method: "POST",
      headers: { Authorization: "Bearer " + financeMakerSession.token },
      body: JSON.stringify({ type: "MATERIAL_EXPENSE", amount: 1, description: "Missing idempotency header" })
    });
    assert.equal(missingIdempotency.status, 400);
    assert.equal((await missingIdempotency.json() as { error: { code: string } }).error.code, "IDEMPOTENCY_KEY_REQUIRED");

    const selfApproval = await request("/api/ledger/" + submittedExpense.entry.id + "/approve", {
      method: "POST", headers: { Authorization: "Bearer " + financeMakerSession.token }
    });
    assert.equal(selfApproval.status, 403);
    assert.equal((await selfApproval.json() as { error: { code: string } }).error.code, "EXPENSE_SELF_APPROVAL_BLOCKED");

    const expenseApproval = await request("/api/ledger/" + submittedExpense.entry.id + "/approve", {
      method: "POST", headers: { Authorization: "Bearer " + financeCheckerSession.token }
    });
    assert.equal(expenseApproval.status, 200);
    const approvedExpense = await expenseApproval.json() as { entry: { status: string; approvedById: string } };
    assert.equal(approvedExpense.entry.status, "APPROVED");
    assert.equal(approvedExpense.entry.approvedById, financeCheckerId);

    const sameCheckerPosting = await request("/api/ledger/" + submittedExpense.entry.id + "/post", {
      method: "POST", headers: { Authorization: "Bearer " + financeCheckerSession.token }
    });
    assert.equal(sameCheckerPosting.status, 403);
    assert.equal((await sameCheckerPosting.json() as { error: { code: string } }).error.code, "EXPENSE_POSTER_MUST_DIFFER_FROM_APPROVER");

    const expensePosting = await request("/api/ledger/" + submittedExpense.entry.id + "/post", {
      method: "POST", headers: { Authorization: "Bearer " + financeMakerSession.token }
    });
    assert.equal(expensePosting.status, 200);
    const postedExpense = await expensePosting.json() as { entry: { status: string } };
    assert.equal(postedExpense.entry.status, "POSTED");

    const duplicateExpensePosting = await request("/api/ledger/" + submittedExpense.entry.id + "/post", {
      method: "POST", headers: { Authorization: "Bearer " + financeMakerSession.token }
    });
    assert.equal(duplicateExpensePosting.status, 409);

    const expenseLedger = await request("/api/projects/" + projectId + "/ledger", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(expenseLedger.status, 200);
    const expenseLedgerData = await expenseLedger.json() as {
      entries: Array<{ status: string; type: string; amount: string | number }>;
      summary: { fundsReceived: string | number; actualExpenses: string | number; availableFunds: string | number };
    };
    assert.equal(expenseLedgerData.entries.length, 2);
    assert.equal(expenseLedgerData.entries.filter(entry => entry.status === "POSTED").length, 2);
    assert.equal(Number(expenseLedgerData.summary.fundsReceived), 5000);
    assert.equal(Number(expenseLedgerData.summary.actualExpenses), 1250);
    assert.equal(Number(expenseLedgerData.summary.availableFunds), 3750);

    const vendor = await prisma.vendor.create({ data: { name: "Integration Vendor " + suffix } });
    vendorId = vendor.id;
    const purchaseOrderSubmission = await request("/api/projects/" + projectId + "/purchase-orders", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        vendorId, notes: "Integration material procurement",
        lines: [{ description: "Cement bags", specification: "OPC 53 grade", quantity: 10, unit: "bag", unitRate: 50 }]
      })
    });
    assert.equal(purchaseOrderSubmission.status, 201);
    const purchaseOrderData = await purchaseOrderSubmission.json() as {
      purchaseOrder: { id: string; status: string; lines: Array<{ id: string; receivedQty: string | number }> }
    };
    assert.equal(purchaseOrderData.purchaseOrder.status, "DRAFT");
    const purchaseOrderId = purchaseOrderData.purchaseOrder.id;
    const purchaseOrderLineId = purchaseOrderData.purchaseOrder.lines[0]!.id;

    const purchaseOrderSubmit = await request("/api/purchase-orders/" + purchaseOrderId + "/submit", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
    });
    assert.equal(purchaseOrderSubmit.status, 200);
    assert.equal((await purchaseOrderSubmit.json() as { purchaseOrder: { status: string } }).purchaseOrder.status, "SUBMITTED");

    // Replaying submit after the first successful transition must be a stable
    // conflict, never a second successful state transition/audit event.
    const duplicatePurchaseOrderSubmit = await request("/api/purchase-orders/" + purchaseOrderId + "/submit", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
    });
    assert.equal(duplicatePurchaseOrderSubmit.status, 409);
    assert.equal((await duplicatePurchaseOrderSubmit.json() as { error: { code: string } }).error.code, "PURCHASE_ORDER_NOT_DRAFT");

    // Race two requests against a separate draft. Exactly one may claim the
    // transition; the loser must receive a conflict and create no duplicate audit.
    const raceOrderResponse = await request("/api/projects/" + projectId + "/purchase-orders", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        vendorId, notes: "Concurrent submit integration test",
        lines: [{ description: "Sand", quantity: 2, unit: "ton", unitRate: 100 }]
      })
    });
    assert.equal(raceOrderResponse.status, 201);
    const raceOrder = await raceOrderResponse.json() as { purchaseOrder: { id: string } };
    const concurrentSubmissions = await Promise.all([
      request("/api/purchase-orders/" + raceOrder.purchaseOrder.id + "/submit", {
        method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
      }),
      request("/api/purchase-orders/" + raceOrder.purchaseOrder.id + "/submit", {
        method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
      })
    ]);
    assert.deepEqual(concurrentSubmissions.map(response => response.status).sort(), [200, 409]);
    const losingSubmission = concurrentSubmissions.find(response => response.status === 409)!;
    assert.equal((await losingSubmission.json() as { error: { code: string } }).error.code, "PURCHASE_ORDER_ALREADY_SUBMITTED");
    assert.equal(await prisma.auditLog.count({
      where: { entityType: "PurchaseOrder", entityId: raceOrder.purchaseOrder.id, action: "PURCHASE_ORDER_SUBMITTED" }
    }), 1);

    const purchaseOrderSelfApproval = await request("/api/purchase-orders/" + purchaseOrderId + "/approve", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
    });
    assert.equal(purchaseOrderSelfApproval.status, 403);
    assert.equal((await purchaseOrderSelfApproval.json() as { error: { code: string } }).error.code, "PURCHASE_ORDER_SELF_APPROVAL_BLOCKED");

    const purchaseOrderApproval = await request("/api/purchase-orders/" + purchaseOrderId + "/approve", {
      method: "POST", headers: { Authorization: "Bearer " + financeCheckerSession.token }
    });
    assert.equal(purchaseOrderApproval.status, 200);
    assert.equal((await purchaseOrderApproval.json() as { purchaseOrder: { status: string } }).purchaseOrder.status, "APPROVED");

    const excessReceipt = await request("/api/purchase-orders/" + purchaseOrderId + "/receipts", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ receiptNumber: "GRN-EXCESS-" + suffix, lines: [{ lineId: purchaseOrderLineId, receivedQty: 11 }] })
    });
    assert.equal(excessReceipt.status, 400);
    assert.equal((await excessReceipt.json() as { error: { code: string } }).error.code, "INVALID_RECEIPT_QUANTITY");

    const partialReceipt = await request("/api/purchase-orders/" + purchaseOrderId + "/receipts", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ receiptNumber: "GRN-PART-" + suffix, lines: [{ lineId: purchaseOrderLineId, receivedQty: 6 }] })
    });
    assert.equal(partialReceipt.status, 201);
    assert.equal((await partialReceipt.json() as { purchaseOrder: { status: string } }).purchaseOrder.status, "PARTIALLY_RECEIVED");

    const finalReceipt = await request("/api/purchase-orders/" + purchaseOrderId + "/receipts", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ receiptNumber: "GRN-FINAL-" + suffix, lines: [{ lineId: purchaseOrderLineId, receivedQty: 4 }] })
    });
    assert.equal(finalReceipt.status, 201);
    assert.equal((await finalReceipt.json() as { purchaseOrder: { status: string } }).purchaseOrder.status, "RECEIVED");
    const receivedLine = await prisma.purchaseOrderLine.findUniqueOrThrow({ where: { id: purchaseOrderLineId } });
    assert.equal(Number(receivedLine.receivedQty), 10);
    assert.equal(await prisma.materialReceipt.count({ where: { purchaseOrderId } }), 2);
    const extraReceipt = await request("/api/purchase-orders/" + purchaseOrderId + "/receipts", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ receiptNumber: "GRN-EXTRA-" + suffix, lines: [{ lineId: purchaseOrderLineId, receivedQty: 1 }] })
    });
    assert.equal(extraReceipt.status, 409);
    assert.equal((await extraReceipt.json() as { error: { code: string } }).error.code, "PURCHASE_ORDER_NOT_APPROVED");
    const postedCountAfterReceipts = await prisma.ledgerEntry.count({ where: { projectId, status: "POSTED" } });
    assert.equal(postedCountAfterReceipts, 2, "material receipts must not post expenses without invoice/finance verification");

    const receiptRaceOrderResponse = await request("/api/projects/" + projectId + "/purchase-orders", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        vendorId, notes: "Concurrent material receipt integration test",
        lines: [{ description: "Cement", quantity: 10, unit: "bag", unitRate: 400 }]
      })
    });
    assert.equal(receiptRaceOrderResponse.status, 201);
    const receiptRaceOrder = await receiptRaceOrderResponse.json() as {
      purchaseOrder: { id: string; lines: Array<{ id: string }> }
    };
    const receiptRaceOrderId = receiptRaceOrder.purchaseOrder.id;
    const receiptRaceLineId = receiptRaceOrder.purchaseOrder.lines[0]!.id;
    const receiptRaceSubmit = await request("/api/purchase-orders/" + receiptRaceOrderId + "/submit", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
    });
    assert.equal(receiptRaceSubmit.status, 200);
    const receiptRaceApproval = await request("/api/purchase-orders/" + receiptRaceOrderId + "/approve", {
      method: "POST", headers: { Authorization: "Bearer " + financeCheckerSession.token }
    });
    assert.equal(receiptRaceApproval.status, 200);
    const concurrentReceipts = await Promise.all([
      request("/api/purchase-orders/" + receiptRaceOrderId + "/receipts", {
        method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
        body: JSON.stringify({ receiptNumber: "GRN-RACE-A-" + suffix, lines: [{ lineId: receiptRaceLineId, receivedQty: 7 }] })
      }),
      request("/api/purchase-orders/" + receiptRaceOrderId + "/receipts", {
        method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
        body: JSON.stringify({ receiptNumber: "GRN-RACE-B-" + suffix, lines: [{ lineId: receiptRaceLineId, receivedQty: 7 }] })
      })
    ]);
    assert.deepEqual(concurrentReceipts.map(response => response.status).sort(), [201, 409]);
    const rejectedReceipt = concurrentReceipts.find(response => response.status === 409)!;
    assert.equal((await rejectedReceipt.json() as { error: { code: string } }).error.code, "RECEIPT_QUANTITY_CONFLICT");
    const raceReceivedLine = await prisma.purchaseOrderLine.findUniqueOrThrow({ where: { id: receiptRaceLineId } });
    assert.equal(Number(raceReceivedLine.receivedQty), 7);
    const raceReceipts = await prisma.materialReceipt.findMany({
      where: { purchaseOrderId: receiptRaceOrderId }, select: { id: true }
    });
    assert.equal(raceReceipts.length, 1);
    const receiptRaceAuditCount = await prisma.auditLog.count({
      where: { entityType: "MaterialReceipt", entityId: raceReceipts[0]!.id, action: "MATERIAL_RECEIPT_RECORDED" }
    });
    assert.equal(receiptRaceAuditCount, 1);

    const labourSubmission = await request("/api/projects/" + projectId + "/labour", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        workerName: "Integration Mason Crew", workDate: new Date().toISOString(),
        workType: "Masonry", description: "Integration labour measurement",
        quantity: 2, unit: "day", rate: 750
      })
    });
    assert.equal(labourSubmission.status, 201);
    const submittedLabour = await labourSubmission.json() as { labourRecord: { id: string; status: string; amount: string | number } };
    assert.equal(submittedLabour.labourRecord.status, "SUBMITTED");
    assert.equal(Number(submittedLabour.labourRecord.amount), 1500);

    const labourSelfApproval = await request("/api/labour/" + submittedLabour.labourRecord.id + "/approve", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
    });
    assert.equal(labourSelfApproval.status, 403);
    assert.equal((await labourSelfApproval.json() as { error: { code: string } }).error.code, "LABOUR_SELF_APPROVAL_BLOCKED");

    const labourApproval = await request("/api/labour/" + submittedLabour.labourRecord.id + "/approve", {
      method: "POST", headers: { Authorization: "Bearer " + financeCheckerSession.token }
    });
    assert.equal(labourApproval.status, 200);
    assert.equal((await labourApproval.json() as { labourRecord: { status: string } }).labourRecord.status, "APPROVED");
    const duplicateLabourApproval = await request("/api/labour/" + submittedLabour.labourRecord.id + "/approve", {
      method: "POST", headers: { Authorization: "Bearer " + financeMakerSession.token }
    });
    assert.equal(duplicateLabourApproval.status, 409);
    assert.equal((await duplicateLabourApproval.json() as { error: { code: string } }).error.code, "LABOUR_RECORD_NOT_SUBMITTED");

    const labourLedgerEntry = await prisma.ledgerEntry.findUniqueOrThrow({
      where: { idempotencyKey: "labour-record:" + submittedLabour.labourRecord.id }
    });
    assert.equal(labourLedgerEntry.status, "PENDING");
    assert.equal(labourLedgerEntry.createdById, financeCheckerId);

    const labourExpenseApproval = await request("/api/ledger/" + labourLedgerEntry.id + "/approve", {
      method: "POST", headers: { Authorization: "Bearer " + financeMakerSession.token }
    });
    assert.equal(labourExpenseApproval.status, 200);
    const labourExpensePosting = await request("/api/ledger/" + labourLedgerEntry.id + "/post", {
      method: "POST", headers: { Authorization: "Bearer " + financeCheckerSession.token }
    });
    assert.equal(labourExpensePosting.status, 200);
    assert.equal((await labourExpensePosting.json() as { entry: { status: string } }).entry.status, "POSTED");

    const customerFinalLedger = await request("/api/projects/" + projectId + "/ledger", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerFinalLedger.status, 200);
    const customerFinalLedgerData = await customerFinalLedger.json() as {
      entries: Array<{ status: string; type: string; amount: string | number }>;
      summary: { fundsReceived: string | number; actualExpenses: string | number; availableFunds: string | number };
    };
    assert.equal(customerFinalLedgerData.entries.length, 3);
    assert.equal(Number(customerFinalLedgerData.summary.fundsReceived), 5000);
    assert.equal(Number(customerFinalLedgerData.summary.actualExpenses), 2750);
    assert.equal(Number(customerFinalLedgerData.summary.availableFunds), 2250);

    const financeRaceExpenseResponse = await request("/api/projects/" + projectId + "/ledger", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token, "Idempotency-Key": "expense-race-" + suffix },
      body: JSON.stringify({
        type: "MATERIAL_EXPENSE", amount: 321,
        description: "Concurrent Finance approval integration check",
        reference: "INV-RACE-" + suffix
      })
    });
    assert.equal(financeRaceExpenseResponse.status, 201);
    const financeRaceExpense = await financeRaceExpenseResponse.json() as { entry: { id: string; status: string } };
    assert.equal(financeRaceExpense.entry.status, "PENDING");
    const concurrentExpenseApprovals = await Promise.all([
      request("/api/ledger/" + financeRaceExpense.entry.id + "/approve", {
        method: "POST", headers: { Authorization: "Bearer " + financeMakerSession.token }
      }),
      request("/api/ledger/" + financeRaceExpense.entry.id + "/approve", {
        method: "POST", headers: { Authorization: "Bearer " + directorSession.token }
      })
    ]);
    assert.deepEqual(concurrentExpenseApprovals.map(response => response.status).sort(), [200, 409]);
    const rejectedExpenseApproval = concurrentExpenseApprovals.find(response => response.status === 409)!;
    assert.equal((await rejectedExpenseApproval.json() as { error: { code: string } }).error.code, "LEDGER_ALREADY_REVIEWED");
    const approvedRaceExpense = await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: financeRaceExpense.entry.id } });
    assert.equal(approvedRaceExpense.status, "APPROVED");
    assert.ok([financeMakerId, directorId].includes(approvedRaceExpense.approvedById!));
    const postingSession = approvedRaceExpense.approvedById === financeMakerId ? directorSession : financeMakerSession;
    const concurrentExpensePostings = await Promise.all([
      request("/api/ledger/" + financeRaceExpense.entry.id + "/post", {
        method: "POST", headers: { Authorization: "Bearer " + postingSession.token }
      }),
      request("/api/ledger/" + financeRaceExpense.entry.id + "/post", {
        method: "POST", headers: { Authorization: "Bearer " + postingSession.token }
      })
    ]);
    assert.deepEqual(concurrentExpensePostings.map(response => response.status).sort(), [200, 409]);
    const rejectedExpensePosting = concurrentExpensePostings.find(response => response.status === 409)!;
    assert.equal((await rejectedExpensePosting.json() as { error: { code: string } }).error.code, "LEDGER_ALREADY_POSTED");
    const postedRaceExpense = await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: financeRaceExpense.entry.id } });
    assert.equal(postedRaceExpense.status, "POSTED");
    assert.equal(postedRaceExpense.approvedById, approvedRaceExpense.approvedById);
    assert.equal(await prisma.auditLog.count({
      where: { entityType: "LedgerEntry", entityId: financeRaceExpense.entry.id, action: "LEDGER_ENTRY_APPROVED" }
    }), 1);
    assert.equal(await prisma.auditLog.count({
      where: { entityType: "LedgerEntry", entityId: financeRaceExpense.entry.id, action: "LEDGER_ENTRY_POSTED" }
    }), 1);

    const customerInspectionCreate = await request("/api/projects/" + projectId + "/inspections", {
      method: "POST",
      headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ title: "Customer must not create inspections", checks: [{ title: "Customer supplied check" }] })
    });
    assert.equal(customerInspectionCreate.status, 403);

    const inspectionCreate = await request("/api/projects/" + projectId + "/inspections", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        category: "SAFETY", title: "Integration safety inspection",
        description: "Verify required site safety controls.",
        scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        customerVisible: false,
        checks: [
          { title: "Access routes are clear", isRequired: true },
          { title: "Required protective equipment is available", isRequired: true }
        ]
      })
    });
    assert.equal(inspectionCreate.status, 201);
    const createdInspection = await inspectionCreate.json() as {
      inspection: { id: string; status: string; customerVisible: boolean; checks: Array<{ id: string; result: string }> }
    };
    assert.equal(createdInspection.inspection.status, "SCHEDULED");
    assert.equal(createdInspection.inspection.customerVisible, false);
    assert.equal(createdInspection.inspection.checks.length, 2);
    const inspectionId = createdInspection.inspection.id;
    const inspectionCheckIds = createdInspection.inspection.checks.map(check => check.id);

    const privateInspectionList = await request("/api/projects/" + projectId + "/inspections", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(privateInspectionList.status, 200);
    assert.equal((await privateInspectionList.json() as { inspections: unknown[] }).inspections.length, 0);

    const publishInspection = await request("/api/inspections/" + inspectionId, {
      method: "PATCH",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ customerVisible: true })
    });
    assert.equal(publishInspection.status, 200);
    assert.equal((await publishInspection.json() as { inspection: { customerVisible: boolean } }).inspection.customerVisible, true);

    const customerInspectionList = await request("/api/projects/" + projectId + "/inspections", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerInspectionList.status, 200);
    assert.equal((await customerInspectionList.json() as { inspections: Array<{ id: string }> }).inspections[0]?.id, inspectionId);

    const customerInspectionEdit = await request("/api/inspections/" + inspectionId, {
      method: "PATCH",
      headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ customerVisible: false })
    });
    assert.equal(customerInspectionEdit.status, 403);

    const inspectionStart = await request("/api/inspections/" + inspectionId, {
      method: "PATCH",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ status: "IN_PROGRESS" })
    });
    assert.equal(inspectionStart.status, 200);
    assert.equal((await inspectionStart.json() as { inspection: { status: string } }).inspection.status, "IN_PROGRESS");

    const incompleteInspectionClose = await request("/api/inspections/" + inspectionId, {
      method: "PATCH",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ status: "PASSED", resultSummary: "Checks completed successfully." })
    });
    assert.equal(incompleteInspectionClose.status, 409);
    assert.equal((await incompleteInspectionClose.json() as { error: { code: string } }).error.code, "INSPECTION_CHECKS_INCOMPLETE");

    const inspectionPass = await request("/api/inspections/" + inspectionId, {
      method: "PATCH",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        status: "PASSED", resultSummary: "All required safety checks passed.",
        checks: inspectionCheckIds.map(id => ({ id, result: "PASS", notes: "Verified in integration fixture." }))
      })
    });
    assert.equal(inspectionPass.status, 200);
    const passedInspection = await inspectionPass.json() as { inspection: { status: string; checks: Array<{ result: string }> } };
    assert.equal(passedInspection.inspection.status, "PASSED");
    assert.ok(passedInspection.inspection.checks.every(check => check.result === "PASS"));

    const lockedInspectionEdit = await request("/api/inspections/" + inspectionId, {
      method: "PATCH",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ checks: [{ id: inspectionCheckIds[0], result: "FAIL" }] })
    });
    assert.equal(lockedInspectionEdit.status, 409);
    assert.equal((await lockedInspectionEdit.json() as { error: { code: string } }).error.code, "INSPECTION_LOCKED");

    const customerDocumentUpload = await request("/api/projects/" + projectId + "/documents/upload-url", {
      method: "POST",
      headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ fileName: "customer.pdf", contentType: "application/pdf", sizeBytes: 1024 })
    });
    assert.equal(customerDocumentUpload.status, 403);

    const unsupportedDocument = await request("/api/projects/" + projectId + "/documents/upload-url", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ fileName: "unsafe.bin", contentType: "application/octet-stream", sizeBytes: 1024 })
    });
    assert.equal(unsupportedDocument.status, 415);
    assert.equal((await unsupportedDocument.json() as { error: { code: string } }).error.code, "DOCUMENT_TYPE_NOT_ALLOWED");

    const sitePhotoWithoutUpdate = await request("/api/projects/" + projectId + "/documents/upload-url", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ fileName: "site.jpg", contentType: "image/jpeg", sizeBytes: 1024, category: "SITE_PHOTO" })
    });
    assert.equal(sitePhotoWithoutUpdate.status, 400);
    assert.equal((await sitePhotoWithoutUpdate.json() as { error: { code: string } }).error.code, "SITE_PHOTO_UPDATE_REQUIRED");

    process.env.S3_BUCKET = "";
    const storageNotConfigured = await request("/api/projects/" + projectId + "/documents/upload-url", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ fileName: "project-plan.pdf", contentType: "application/pdf", sizeBytes: 1024 })
    });
    assert.equal(storageNotConfigured.status, 503);
    assert.equal((await storageNotConfigured.json() as { error: { code: string } }).error.code, "DOCUMENT_STORAGE_NOT_CONFIGURED");

    const customerSiteUpdate = await request("/api/projects/" + projectId + "/updates", {
      method: "POST",
      headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ category: "SITE_PROGRESS", title: "Customer site update", description: "Customer cannot create staff site updates." })
    });
    assert.equal(customerSiteUpdate.status, 403);

    const invalidGpsUpdate = await request("/api/projects/" + projectId + "/updates", {
      method: "POST",
      headers: { Authorization: "Bearer " + siteEngineerSession.token },
      body: JSON.stringify({ category: "SITE_PROGRESS", title: "Incomplete GPS", description: "Latitude without longitude.", latitude: 12.9 })
    });
    assert.equal(invalidGpsUpdate.status, 400);
    assert.equal((await invalidGpsUpdate.json() as { error: { code: string } }).error.code, "VALIDATION_ERROR");

    const invalidCoordinateUpdate = await request("/api/projects/" + projectId + "/updates", {
      method: "POST",
      headers: { Authorization: "Bearer " + siteEngineerSession.token },
      body: JSON.stringify({ category: "SITE_PROGRESS", title: "Out of range GPS", description: "Coordinate outside valid latitude range.", latitude: 95, longitude: 77.5 })
    });
    assert.equal(invalidCoordinateUpdate.status, 400);

    const siteEngineerPublishAttempt = await request("/api/projects/" + projectId + "/updates", {
      method: "POST",
      headers: { Authorization: "Bearer " + siteEngineerSession.token },
      body: JSON.stringify({
        category: "SITE_PROGRESS", title: "Premature customer publication",
        description: "Site engineer cannot publish directly to customer.",
        latitude: 12.9716, longitude: 77.5946, customerVisible: true
      })
    });
    assert.equal(siteEngineerPublishAttempt.status, 403);
    assert.equal((await siteEngineerPublishAttempt.json() as { error: { code: string } }).error.code, "UPDATE_VISIBILITY_REQUIRES_MANAGER");

    const privateSiteUpdate = await request("/api/projects/" + projectId + "/updates", {
      method: "POST",
      headers: { Authorization: "Bearer " + siteEngineerSession.token },
      body: JSON.stringify({
        category: "SITE_PROGRESS", title: "Integration site progress",
        description: "Site work recorded with paired GPS coordinates.",
        latitude: 12.9716, longitude: 77.5946, customerVisible: false
      })
    });
    assert.equal(privateSiteUpdate.status, 201);
    const createdSiteUpdate = await privateSiteUpdate.json() as { update: { id: string; customerVisible: boolean; latitude: string | number; longitude: string | number } };
    assert.equal(createdSiteUpdate.update.customerVisible, false);
    assert.equal(Number(createdSiteUpdate.update.latitude), 12.9716);
    assert.equal(Number(createdSiteUpdate.update.longitude), 77.5946);

    const customerSiteUpdatesBeforePublish = await request("/api/projects/" + projectId + "/updates", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerSiteUpdatesBeforePublish.status, 200);
    assert.equal((await customerSiteUpdatesBeforePublish.json() as { updates: unknown[] }).updates.length, 0);

    const publishSiteUpdate = await request("/api/project-updates/" + createdSiteUpdate.update.id + "/customer-visibility", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ customerVisible: true })
    });
    assert.equal(publishSiteUpdate.status, 200);
    assert.equal((await publishSiteUpdate.json() as { update: { customerVisible: boolean } }).update.customerVisible, true);

    const customerSiteUpdatesAfterPublish = await request("/api/projects/" + projectId + "/updates", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerSiteUpdatesAfterPublish.status, 200);
    const visibleSiteUpdates = await customerSiteUpdatesAfterPublish.json() as { updates: Array<{ id: string; latitude: string | number; longitude: string | number }> };
    assert.equal(visibleSiteUpdates.updates.length, 1);
    assert.equal(visibleSiteUpdates.updates[0]?.id, createdSiteUpdate.update.id);

    const customerPublishAttempt = await request("/api/project-updates/" + createdSiteUpdate.update.id + "/customer-visibility", {
      method: "POST",
      headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ customerVisible: false })
    });
    assert.equal(customerPublishAttempt.status, 403);

    const linkedSitePhoto = await request("/api/projects/" + projectId + "/documents/upload-url", {
      method: "POST",
      headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        fileName: "site-progress.jpg", contentType: "image/jpeg", sizeBytes: 2048,
        category: "SITE_PHOTO", projectUpdateId: createdSiteUpdate.update.id, customerVisible: true
      })
    });
    assert.equal(linkedSitePhoto.status, 503);
    assert.equal((await linkedSitePhoto.json() as { error: { code: string } }).error.code, "DOCUMENT_STORAGE_NOT_CONFIGURED");

    const customerPropertyCreate = await request("/api/properties", {
      method: "POST", headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ code: "CUST-" + suffix, name: "Customer property attempt", category: "PLOT", city: "Bengaluru", state: "Karnataka" })
    });
    assert.equal(customerPropertyCreate.status, 403);

    const invalidPropertyCoordinates = await request("/api/properties", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ code: "BAD-" + suffix, name: "Invalid coordinates", category: "PLOT", city: "Bengaluru", state: "Karnataka", latitude: 12.9 })
    });
    assert.equal(invalidPropertyCoordinates.status, 400);
    assert.equal((await invalidPropertyCoordinates.json() as { error: { code: string } }).error.code, "VALIDATION_ERROR");

    const propertyCreate = await request("/api/properties", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        code: "BLR-" + suffix, name: "Integration Residential Layout", category: "LAYOUT",
        description: "Integration-only property inventory fixture.", address: "Test address",
        locality: "Test locality", city: "Bengaluru", state: "Karnataka", latitude: 12.9716, longitude: 77.5946
      })
    });
    assert.equal(propertyCreate.status, 201);
    const createdProperty = await propertyCreate.json() as { property: { id: string; status: string; country: string } };
    propertyId = createdProperty.property.id;
    assert.equal(createdProperty.property.status, "DRAFT");
    assert.equal(createdProperty.property.country, "India");

    const firstPropertyUnit = await request("/api/properties/" + propertyId + "/units", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ unitNumber: "A-101", area: 1200, areaUnit: "SQ_FT", facing: "East", roadWidth: 30, askingPrice: 6500000 })
    });
    assert.equal(firstPropertyUnit.status, 201);
    const firstUnit = await firstPropertyUnit.json() as { unit: { id: string; status: string } };
    assert.equal(firstUnit.unit.status, "AVAILABLE");

    const secondPropertyUnit = await request("/api/properties/" + propertyId + "/units", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ unitNumber: "A-102", area: 1200, areaUnit: "SQ_FT", facing: "North", askingPrice: 6600000 })
    });
    assert.equal(secondPropertyUnit.status, 201);

    const duplicatePropertyUnit = await request("/api/properties/" + propertyId + "/units", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ unitNumber: "A-101", area: 1200 })
    });
    assert.equal(duplicatePropertyUnit.status, 409);
    assert.equal((await duplicatePropertyUnit.json() as { error: { code: string } }).error.code, "DUPLICATE_REQUEST");

    const invalidPropertyUnit = await request("/api/properties/" + propertyId + "/units", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ unitNumber: "A-103", area: -1 })
    });
    assert.equal(invalidPropertyUnit.status, 400);

    const customerDraftProperties = await request("/api/properties", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerDraftProperties.status, 200);
    assert.equal((await customerDraftProperties.json() as { properties: unknown[] }).properties.length, 0);

    const customerDraftProperty = await request("/api/properties/" + propertyId, {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerDraftProperty.status, 404);

    const propertySubmit = await request("/api/properties/" + propertyId + "/submit", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
    });
    assert.equal(propertySubmit.status, 200);
    assert.equal((await propertySubmit.json() as { property: { status: string } }).property.status, "IN_REVIEW");

    const lockedPropertyEdit = await request("/api/properties/" + propertyId, {
      method: "PATCH", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ description: "Should not be editable while under review." })
    });
    assert.equal(lockedPropertyEdit.status, 409);
    assert.equal((await lockedPropertyEdit.json() as { error: { code: string } }).error.code, "PROPERTY_OFFERING_LOCKED");

    const lockedUnitAdd = await request("/api/properties/" + propertyId + "/units", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ unitNumber: "A-104", area: 1000 })
    });
    assert.equal(lockedUnitAdd.status, 409);
    assert.equal((await lockedUnitAdd.json() as { error: { code: string } }).error.code, "PROPERTY_UNITS_LOCKED");

    const financePropertyReview = await request("/api/properties/" + propertyId + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + financeCheckerSession.token },
      body: JSON.stringify({ decision: "APPROVE" })
    });
    assert.equal(financePropertyReview.status, 403);

    const propertySelfReview = await request("/api/properties/" + propertyId + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ decision: "APPROVE" })
    });
    assert.equal(propertySelfReview.status, 403);
    assert.equal((await propertySelfReview.json() as { error: { code: string } }).error.code, "PROPERTY_MAKER_CANNOT_REVIEW");

    const missingPropertyRejectionReason = await request("/api/properties/" + propertyId + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ decision: "REJECT" })
    });
    assert.equal(missingPropertyRejectionReason.status, 400);

    const propertyReview = await request("/api/properties/" + propertyId + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + directorSession.token },
      body: JSON.stringify({ decision: "APPROVE", notes: "Integration fixture reviewed." })
    });
    assert.equal(propertyReview.status, 200);
    assert.equal((await propertyReview.json() as { property: { status: string } }).property.status, "APPROVED");

    const propertyPublish = await request("/api/properties/" + propertyId + "/publish", {
      method: "POST", headers: { Authorization: "Bearer " + directorSession.token }
    });
    assert.equal(propertyPublish.status, 200);
    assert.equal((await propertyPublish.json() as { property: { status: string } }).property.status, "PUBLISHED");

    const duplicatePropertyPublish = await request("/api/properties/" + propertyId + "/publish", {
      method: "POST", headers: { Authorization: "Bearer " + directorSession.token }
    });
    assert.equal(duplicatePropertyPublish.status, 409);
    assert.equal((await duplicatePropertyPublish.json() as { error: { code: string } }).error.code, "PROPERTY_NOT_APPROVED");

    const reservePropertyUnit = await request("/api/property-units/" + firstUnit.unit.id + "/status", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ status: "RESERVED", reason: "Customer reservation workflow test." })
    });
    assert.equal(reservePropertyUnit.status, 200);
    const bookPropertyUnit = await request("/api/property-units/" + firstUnit.unit.id + "/status", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ status: "BOOKED", reason: "Booking confirmed in integration fixture." })
    });
    assert.equal(bookPropertyUnit.status, 200);
    const sellPropertyUnit = await request("/api/property-units/" + firstUnit.unit.id + "/status", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ status: "SOLD", reason: "Sale completed in integration fixture." })
    });
    assert.equal(sellPropertyUnit.status, 200);

    const invalidSoldUnitTransition = await request("/api/property-units/" + firstUnit.unit.id + "/status", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ status: "AVAILABLE", reason: "Invalid transition attempt." })
    });
    assert.equal(invalidSoldUnitTransition.status, 409);
    assert.equal((await invalidSoldUnitTransition.json() as { error: { code: string } }).error.code, "INVALID_PROPERTY_UNIT_TRANSITION");

    const customerPublishedProperties = await request("/api/properties", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerPublishedProperties.status, 200);
    const customerPropertyData = await customerPublishedProperties.json() as {
      properties: Array<{ id: string; status: string; units: Array<{ unitNumber: string; status: string }> }>
    };
    assert.equal(customerPropertyData.properties.length, 1);
    assert.equal(customerPropertyData.properties[0]?.id, propertyId);
    assert.deepEqual(customerPropertyData.properties[0]?.units.map(unit => unit.unitNumber), ["A-102"]);
    assert.ok(customerPropertyData.properties[0]?.units.every(unit => unit.status === "AVAILABLE"));

    const customerSchemeCreate = await request("/api/properties/" + propertyId + "/schemes", {
      method: "POST", headers: { Authorization: "Bearer " + customerSession.token },
      body: JSON.stringify({ code: "CUST-SCHEME-" + suffix, name: "Customer scheme attempt", planType: "FIXED", totalPrice: 1000, lines: [] })
    });
    assert.equal(customerSchemeCreate.status, 403);

    const invalidFixedScheme = await request("/api/properties/" + propertyId + "/schemes", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        code: "FIXED-BAD-" + suffix, name: "Invalid fixed schedule", planType: "FIXED", totalPrice: 6500000,
        lines: [{ sequence: 1, label: "Monthly", lineType: "RECURRING", frequency: "MONTHLY", installmentCount: 10, fixedAmount: 500000 }]
      })
    });
    assert.equal(invalidFixedScheme.status, 400);
    assert.equal((await invalidFixedScheme.json() as { error: { code: string } }).error.code, "VALIDATION_ERROR");

    const invalidFlexibleScheme = await request("/api/properties/" + propertyId + "/schemes", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        code: "FLEX-BAD-" + suffix, name: "Invalid flexible schedule", planType: "FLEXIBLE", totalPrice: 6500000,
        lines: [{ sequence: 1, label: "Monthly contribution", lineType: "RECURRING", frequency: "MONTHLY", installmentCount: 12, minimumAmount: 300000, suggestedAmount: 200000, maximumAmount: 500000 }]
      })
    });
    assert.equal(invalidFlexibleScheme.status, 400);

    const fixedSchemeCreate = await request("/api/properties/" + propertyId + "/schemes", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        code: "FIXED-" + suffix, name: "Fixed monthly and lump-sum plan",
        description: "Fixed instalment schedule for integration validation.", planType: "FIXED", totalPrice: 6500000,
        lines: [
          { sequence: 1, label: "Monthly instalments", lineType: "RECURRING", frequency: "MONTHLY", installmentCount: 10, dueOffsetDays: 30, fixedAmount: 500000 },
          { sequence: 2, label: "Final lump sum", lineType: "LUMP_SUM", frequency: "ONCE", installmentCount: 1, dueOffsetDays: 330, fixedAmount: 1500000 }
        ]
      })
    });
    assert.equal(fixedSchemeCreate.status, 201);
    const fixedScheme = await fixedSchemeCreate.json() as { scheme: { id: string; status: string; planType: string; lines: Array<{ sequence: number; fixedAmount: string | number; installmentCount: number }> } };
    assert.equal(fixedScheme.scheme.status, "DRAFT");
    assert.equal(fixedScheme.scheme.planType, "FIXED");
    assert.equal(fixedScheme.scheme.lines.length, 2);
    assert.deepEqual(fixedScheme.scheme.lines.map(line => line.sequence), [1, 2]);
    assert.equal(fixedScheme.scheme.lines.reduce((sum, line) => sum + Number(line.fixedAmount) * line.installmentCount, 0), 6500000);

    const duplicateSchemeCode = await request("/api/properties/" + propertyId + "/schemes", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        code: "FIXED-" + suffix, name: "Duplicate scheme code", planType: "FIXED", totalPrice: 6500000,
        lines: [{ sequence: 1, label: "Full amount", lineType: "LUMP_SUM", frequency: "ONCE", installmentCount: 1, fixedAmount: 6500000 }]
      })
    });
    assert.equal(duplicateSchemeCode.status, 409);
    assert.equal((await duplicateSchemeCode.json() as { error: { code: string } }).error.code, "DUPLICATE_REQUEST");

    const flexibleSchemeCreate = await request("/api/properties/" + propertyId + "/schemes", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        code: "FLEX-" + suffix, name: "Flexible contribution plan",
        description: "Flexible recurring contributions with a final lump sum.", planType: "FLEXIBLE", totalPrice: 6500000,
        lines: [
          { sequence: 1, label: "Monthly contribution", lineType: "RECURRING", frequency: "MONTHLY", installmentCount: 12, dueOffsetDays: 30, minimumAmount: 100000, suggestedAmount: 300000, maximumAmount: 500000 },
          { sequence: 2, label: "Optional lump sum", lineType: "LUMP_SUM", frequency: "ONCE", installmentCount: 1, dueOffsetDays: 365, minimumAmount: 500000, suggestedAmount: 1000000, maximumAmount: 2000000 }
        ]
      })
    });
    assert.equal(flexibleSchemeCreate.status, 201);
    const flexibleScheme = await flexibleSchemeCreate.json() as { scheme: { id: string; status: string; planType: string; lines: Array<{ minimumAmount: string | number; suggestedAmount: string | number }> } };
    assert.equal(flexibleScheme.scheme.planType, "FLEXIBLE");
    assert.equal(flexibleScheme.scheme.lines.length, 2);
    assert.equal(Number(flexibleScheme.scheme.lines[0]?.minimumAmount), 100000);

    const customerDraftSchemes = await request("/api/property-schemes", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerDraftSchemes.status, 200);
    assert.equal((await customerDraftSchemes.json() as { schemes: unknown[] }).schemes.length, 0);

    const fixedSchemeSubmit = await request("/api/property-schemes/" + fixedScheme.scheme.id + "/submit", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
    });
    assert.equal(fixedSchemeSubmit.status, 200);
    assert.equal((await fixedSchemeSubmit.json() as { scheme: { status: string } }).scheme.status, "IN_REVIEW");

    const lockedSchemeEdit = await request("/api/property-schemes/" + fixedScheme.scheme.id, {
      method: "PATCH", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        name: "Changed after submission", planType: "FIXED", totalPrice: 6500000,
        lines: [{ sequence: 1, label: "Full amount", lineType: "LUMP_SUM", frequency: "ONCE", installmentCount: 1, fixedAmount: 6500000 }]
      })
    });
    assert.equal(lockedSchemeEdit.status, 409);

    const financeSchemeReview = await request("/api/property-schemes/" + fixedScheme.scheme.id + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + financeCheckerSession.token },
      body: JSON.stringify({ decision: "APPROVE" })
    });
    assert.equal(financeSchemeReview.status, 403);

    const schemeSelfReview = await request("/api/property-schemes/" + fixedScheme.scheme.id + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ decision: "APPROVE" })
    });
    assert.equal(schemeSelfReview.status, 403);
    assert.equal((await schemeSelfReview.json() as { error: { code: string } }).error.code, "PROPERTY_SCHEME_MAKER_CANNOT_REVIEW");

    const missingSchemeRejectionReason = await request("/api/property-schemes/" + fixedScheme.scheme.id + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({ decision: "REJECT" })
    });
    assert.equal(missingSchemeRejectionReason.status, 400);

    const fixedSchemeReview = await request("/api/property-schemes/" + fixedScheme.scheme.id + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + directorSession.token },
      body: JSON.stringify({ decision: "APPROVE", notes: "Fixed plan arithmetic and schedule reviewed." })
    });
    assert.equal(fixedSchemeReview.status, 200);
    assert.equal((await fixedSchemeReview.json() as { scheme: { status: string } }).scheme.status, "APPROVED");

    const fixedSchemePublish = await request("/api/property-schemes/" + fixedScheme.scheme.id + "/publish", {
      method: "POST", headers: { Authorization: "Bearer " + directorSession.token }
    });
    assert.equal(fixedSchemePublish.status, 200);
    assert.equal((await fixedSchemePublish.json() as { scheme: { status: string } }).scheme.status, "PUBLISHED");

    const flexibleSchemeSubmit = await request("/api/property-schemes/" + flexibleScheme.scheme.id + "/submit", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
    });
    assert.equal(flexibleSchemeSubmit.status, 200);

    const flexibleSchemeReject = await request("/api/property-schemes/" + flexibleScheme.scheme.id + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + directorSession.token },
      body: JSON.stringify({ decision: "REJECT", notes: "Please clarify the flexible contribution bounds." })
    });
    assert.equal(flexibleSchemeReject.status, 200);
    assert.equal((await flexibleSchemeReject.json() as { scheme: { status: string } }).scheme.status, "REJECTED");

    const flexibleSchemeUpdate = await request("/api/property-schemes/" + flexibleScheme.scheme.id, {
      method: "PATCH", headers: { Authorization: "Bearer " + staffSession.token },
      body: JSON.stringify({
        name: "Flexible contribution plan - revised", planType: "FLEXIBLE", totalPrice: 6500000,
        lines: [
          { sequence: 1, label: "Monthly contribution", lineType: "RECURRING", frequency: "MONTHLY", installmentCount: 12, dueOffsetDays: 30, minimumAmount: 100000, suggestedAmount: 300000, maximumAmount: 500000 },
          { sequence: 2, label: "Optional lump sum", lineType: "LUMP_SUM", frequency: "ONCE", installmentCount: 1, dueOffsetDays: 365, minimumAmount: 500000, suggestedAmount: 1000000, maximumAmount: 2000000 }
        ]
      })
    });
    assert.equal(flexibleSchemeUpdate.status, 200);
    assert.equal((await flexibleSchemeUpdate.json() as { scheme: { name: string; lines: unknown[] } }).scheme.name, "Flexible contribution plan - revised");

    const flexibleSchemeResubmit = await request("/api/property-schemes/" + flexibleScheme.scheme.id + "/submit", {
      method: "POST", headers: { Authorization: "Bearer " + staffSession.token }
    });
    assert.equal(flexibleSchemeResubmit.status, 200);
    const flexibleSchemeApprove = await request("/api/property-schemes/" + flexibleScheme.scheme.id + "/review", {
      method: "POST", headers: { Authorization: "Bearer " + directorSession.token },
      body: JSON.stringify({ decision: "APPROVE", notes: "Flexible plan limits reviewed." })
    });
    assert.equal(flexibleSchemeApprove.status, 200);
    const flexibleSchemePublish = await request("/api/property-schemes/" + flexibleScheme.scheme.id + "/publish", {
      method: "POST", headers: { Authorization: "Bearer " + directorSession.token }
    });
    assert.equal(flexibleSchemePublish.status, 200);

    const customerPublishedSchemes = await request("/api/property-schemes", {
      headers: { Authorization: "Bearer " + customerSession.token }
    });
    assert.equal(customerPublishedSchemes.status, 200);
    const publishedSchemeData = await customerPublishedSchemes.json() as { schemes: Array<{ id: string; planType: string; lines: Array<{ sequence: number }> }> };
    assert.equal(publishedSchemeData.schemes.length, 2);
    assert.deepEqual(publishedSchemeData.schemes.map(scheme => scheme.id).sort(), [fixedScheme.scheme.id, flexibleScheme.scheme.id].sort());
    assert.ok(publishedSchemeData.schemes.every(scheme => scheme.lines.length === 2));

    const auditCount = await prisma.auditLog.count({
      where: { actorId: { in: [staffId, customerId] }, entityType: "ScopeChangeRequest" }
    });
    assert.equal(auditCount, 3);
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    const userIds = [staffId, customerId, financeMakerId, financeCheckerId, directorId, salesId, siteEngineerId, otherCustomerId].filter(Boolean);
    if (userIds.length) {
      await prisma.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
      await prisma.notification.deleteMany({ where: { recipientId: { in: userIds } } });
    }
    if (projectId) await prisma.project.deleteMany({ where: { id: projectId } });
    if (propertyId) await prisma.propertyOffering.deleteMany({ where: { id: propertyId } });
    if (otherProjectId) await prisma.project.deleteMany({ where: { id: otherProjectId } });
    if (vendorId) await prisma.vendor.deleteMany({ where: { id: vendorId } });
    if (staffId) await prisma.user.deleteMany({ where: { id: staffId } });
    if (customerId) await prisma.user.deleteMany({ where: { id: customerId } });
    if (financeMakerId) await prisma.user.deleteMany({ where: { id: financeMakerId } });
    if (financeCheckerId) await prisma.user.deleteMany({ where: { id: financeCheckerId } });
    if (directorId) await prisma.user.deleteMany({ where: { id: directorId } });
    if (salesId) await prisma.user.deleteMany({ where: { id: salesId } });
    if (siteEngineerId) await prisma.user.deleteMany({ where: { id: siteEngineerId } });
    if (otherCustomerId) await prisma.user.deleteMany({ where: { id: otherCustomerId } });
    await prisma.$disconnect();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
    if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret;
    if (previousS3Bucket === undefined) delete process.env.S3_BUCKET; else process.env.S3_BUCKET = previousS3Bucket;
  }
});
