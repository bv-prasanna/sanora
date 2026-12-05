import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { PrismaClient, UserRole } from "@prisma/client";

test("branch assignments isolate projects and partner access requires approved agreement", { skip: !process.env.DATABASE_URL }, async () => {
  const oldEnv = process.env.NODE_ENV, oldSecret = process.env.JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "sanora-branch-integration-secret-at-least-32-chars";
  const prisma = new PrismaClient();
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const password = "Branch-test-123!";
  const passwordHash = await bcrypt.hash(password, 10);
  const emails = ["admin", "director", "manager", "other", "partner", "customer"].map(role => role + "-" + suffix + "@sanora.test");
  const ids: string[] = [], branchIds: string[] = [], projectIds: string[] = [];
  let server: import("node:http").Server | undefined;
  try {
    const roles = [UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.BRANCH_MANAGER, UserRole.BRANCH_MANAGER, UserRole.BRANCH_PARTNER, UserRole.CUSTOMER];
    const users = await Promise.all(emails.map((email, i) => prisma.user.create({ data: { name: "Branch test " + i, email, passwordHash, role: roles[i]! } })));
    ids.push(...users.map(user => user.id));
    const [admin, director, manager, other, partner, customer] = users;
    const { app } = await import("../../dist/src/server.js");
    server = app.listen(0);
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = "http://127.0.0.1:" + address.port;
    const request = (path: string, token?: string, body?: unknown) => fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const login = async (email: string) => {
      const response = await request("/api/auth/login", undefined, { email, password });
      assert.equal(response.status, 200);
      return (await response.json() as { token: string }).token;
    };
    const [adminToken, directorToken, managerToken, otherToken, partnerToken] = await Promise.all(emails.slice(0, 5).map(login));
    const createdBranch = await request("/api/branches", adminToken, { code: "B-" + suffix, name: "Bengaluru Branch", city: "Bengaluru", state: "Karnataka" });
    assert.equal(createdBranch.status, 201);
    const branch = (await createdBranch.json() as { branch: { id: string } }).branch;
    branchIds.push(branch.id);
    const otherBranchResponse = await request("/api/branches", adminToken, { code: "O-" + suffix, name: "Other Branch", city: "Mysuru", state: "Karnataka" });
    assert.equal(otherBranchResponse.status, 201);
    const otherBranch = (await otherBranchResponse.json() as { branch: { id: string } }).branch;
    branchIds.push(otherBranch.id);
    assert.equal((await request("/api/branches/" + branch.id + "/members", adminToken, { userId: manager!.id })).status, 201);
    assert.equal((await request("/api/branches/" + otherBranch.id + "/members", adminToken, { userId: other!.id })).status, 201);

    const agreementResponse = await request("/api/branches/" + branch.id + "/partner-agreements", adminToken, {
      userId: partner!.id, startDate: new Date(Date.now() - 60_000).toISOString()
    });
    assert.equal(agreementResponse.status, 201);
    const agreement = (await agreementResponse.json() as { agreement: { id: string } }).agreement;
    const projectResponse = await request("/api/projects", adminToken, { name: "Branch scoped project", customerId: customer!.id, branchId: branch.id });
    assert.equal(projectResponse.status, 201);
    const project = (await projectResponse.json() as { project: { id: string } }).project;
    projectIds.push(project.id);
    assert.equal(await prisma.branchAttribution.count({ where: { sourceType: "PROJECT", sourceId: project.id } }), 1);
    const adminAttributions = await request("/api/branches/" + branch.id + "/attributions", adminToken);
    assert.equal(adminAttributions.status, 200);
    const attributionRows = (await adminAttributions.json() as { attributions: Array<{ sourceType: string; sourceId: string; source: { id: string } | null }> }).attributions;
    assert.ok(attributionRows.some(row => row.sourceType === "PROJECT" && row.sourceId === project.id && row.source?.id === project.id));
    assert.equal((await request("/api/branches/" + branch.id + "/attributions", managerToken)).status, 200);
    assert.equal((await request("/api/branches/" + otherBranch.id + "/attributions", managerToken)).status, 404);
    assert.equal((await request("/api/branches/" + branch.id + "/attributions", partnerToken)).status, 403);
    const unassignedProjectResponse = await request("/api/projects", adminToken, { name: "Unallocated project candidate", customerId: customer!.id });
    assert.equal(unassignedProjectResponse.status, 201);
    const unassignedProject = (await unassignedProjectResponse.json() as { project: { id: string } }).project;
    projectIds.push(unassignedProject.id);
    const attributionCandidates = await request("/api/branch-attribution-candidates", adminToken);
    assert.ok((await attributionCandidates.json() as { projects: Array<{ id: string }> }).projects.some(item => item.id === unassignedProject.id));
    assert.equal((await request("/api/projects/" + unassignedProject.id + "/branch-attribution", adminToken, { branchId: branch.id, notes: "Allocated through the branch workflow" })).status, 201);
    const candidatesAfterAssignment = await request("/api/branch-attribution-candidates", adminToken);
    assert.ok(!(await candidatesAfterAssignment.json() as { projects: Array<{ id: string }> }).projects.some(item => item.id === unassignedProject.id));
    assert.equal((await request("/api/projects/" + project.id, partnerToken)).status, 404);
    assert.equal((await request("/api/branch-partner-agreements/" + agreement.id + "/approve", adminToken, {})).status, 403);
    assert.equal((await request("/api/branch-partner-agreements/" + agreement.id + "/approve", directorToken, {})).status, 200);
    assert.equal((await request("/api/projects/" + project.id, managerToken)).status, 200);
    const partnerProjectResponse = await request("/api/projects/" + project.id, partnerToken);
    assert.equal(partnerProjectResponse.status, 200);
    const partnerProject = (await partnerProjectResponse.json() as { project: Record<string, unknown> }).project;
    assert.equal("estimates" in partnerProject, false);
    assert.equal("commitments" in partnerProject, false);
    for (const sensitivePath of [
      "ledger", "statement", "statement.csv", "purchase-orders", "labour",
      "top-ups", "scope-changes"
    ]) {
      const restricted = await request("/api/projects/" + project.id + "/" + sensitivePath, partnerToken);
      assert.equal(restricted.status, 403, "partner must not access " + sensitivePath);
      assert.equal((await restricted.json() as { error: { code: string } }).error.code, "PARTNER_FINANCIAL_ACCESS_RESTRICTED");
    }
    assert.equal((await request("/api/projects/" + project.id + "/members", partnerToken)).status, 403);
    assert.equal((await request("/api/projects/" + project.id + "/finance-queue", partnerToken)).status, 403);
    assert.equal((await request("/api/projects/" + project.id + "/work-plan", partnerToken)).status, 200);
    assert.equal((await request("/api/projects/" + project.id + "/updates", partnerToken)).status, 200);
    assert.equal((await request("/api/projects/" + project.id + "/inspections", partnerToken)).status, 200);
    assert.equal((await request("/api/projects/" + project.id, otherToken)).status, 404);
    const invitedEmail = "branch-invited-" + suffix + "@sanora.test";
    const invitationResponse = await request("/api/customer-invitations", managerToken, { name: "Branch invited customer", email: invitedEmail });
    assert.equal(invitationResponse.status, 201);
    const invitation = await invitationResponse.json() as { invitation: { id: string }; invitationUrl: string };
    const storedInvitation = await prisma.customerInvitation.findUniqueOrThrow({ where: { id: invitation.invitation.id } });
    assert.equal(storedInvitation.branchId, branch.id);
    const activationToken = new URL(invitation.invitationUrl, "https://sanora.test").searchParams.get("token");
    assert.ok(activationToken);
    const activationResponse = await request("/api/public/customer-invitations/accept", undefined, { token: activationToken, password });
    assert.equal(activationResponse.status, 200);
    const invitedCustomer = await prisma.user.findUniqueOrThrow({ where: { email: invitedEmail } });
    ids.push(invitedCustomer.id);
    const managerCustomerList = await request("/api/customers", managerToken);
    assert.ok((await managerCustomerList.json() as { customers: Array<{ id: string }> }).customers.some(item => item.id === invitedCustomer.id));

    const managerCreatedProjectResponse = await request("/api/projects", managerToken, { name: "Manager-created branch project", customerId: invitedCustomer.id });
    assert.equal(managerCreatedProjectResponse.status, 201);
    const managerCreatedProject = (await managerCreatedProjectResponse.json() as { project: { id: string; branchId: string } }).project;
    projectIds.push(managerCreatedProject.id);
    assert.equal(managerCreatedProject.branchId, branch.id);
    const crossBranchCreate = await request("/api/projects", managerToken, { name: "Cross-branch attempt", customerId: customer!.id, branchId: otherBranch.id });
    assert.equal(crossBranchCreate.status, 403);
    const managerStaff = await request("/api/staff", managerToken);
    assert.equal(managerStaff.status, 200);
    const managerStaffIds = (await managerStaff.json() as { staff: Array<{ id: string }> }).staff.map(item => item.id);
    assert.ok(managerStaffIds.includes(manager!.id));
    assert.ok(!managerStaffIds.includes(other!.id));
    assert.equal((await request("/api/staff", partnerToken)).status, 403);

    const managerList = await request("/api/projects", managerToken);
    const managerProjectIds = (await managerList.json() as { projects: Array<{ id: string }> }).projects.map(item => item.id);
    assert.ok(managerProjectIds.includes(project.id));
    assert.ok(managerProjectIds.includes(managerCreatedProject.id));
    assert.equal((await request("/api/customers", partnerToken)).status, 403);

    const ruleResponse = await request("/api/branches/" + branch.id + "/share-rules", adminToken, {
      businessType: "CONSTRUCTION", rateBasisPoints: 1250, effectiveFrom: new Date(Date.now() - 60_000).toISOString()
    });
    assert.equal(ruleResponse.status, 201);
    const rule = (await ruleResponse.json() as { rule: { id: string; version: number } }).rule;
    assert.equal(rule.version, 1);
    const initialPreview = await request("/api/branch-share-rules/" + rule.id + "/preview", adminToken, { baseAmount: 100000 });
    assert.equal(initialPreview.status, 200);
    const preview = (await initialPreview.json() as { preview: { eligibleBase: string; totalShare: string; allocationValid: boolean } }).preview;
    assert.equal(preview.eligibleBase, "100000.00");
    assert.equal(preview.totalShare, "12500.00");
    assert.equal(preview.allocationValid, true);
    const deductionPreviewResponse = await request("/api/branch-share-rules/" + rule.id + "/preview", adminToken, {
      baseAmount: 100000, taxAmount: 5000, discountAmount: 2000, refundAmount: 1000,
      passThroughExpenseAmount: 500, materialLabourCostAmount: 10000, financeChargeAmount: 100, referralRewardAmount: 400
    });
    assert.equal(deductionPreviewResponse.status, 200);
    const deductionPreview = (await deductionPreviewResponse.json() as { preview: { eligibleBase: string; totalShare: string } }).preview;
    assert.equal(deductionPreview.eligibleBase, "81000.00");
    assert.equal(deductionPreview.totalShare, "10125.00");
    assert.equal((await request("/api/branch-share-rules/" + rule.id + "/approve", adminToken, {})).status, 403);
    assert.equal((await request("/api/branch-share-rules/" + rule.id + "/approve", directorToken, {})).status, 200);
    const overlappingRuleResponse = await request("/api/branches/" + branch.id + "/share-rules", adminToken, {
      businessType: "CONSTRUCTION", rateBasisPoints: 1500, effectiveFrom: new Date(Date.now() - 30_000).toISOString()
    });
    assert.equal(overlappingRuleResponse.status, 201);
    const overlappingRule = (await overlappingRuleResponse.json() as { rule: { id: string } }).rule;
    assert.equal((await request("/api/branch-share-rules/" + overlappingRule.id + "/preview", adminToken, { baseAmount: 100000 })).status, 200);
    assert.equal((await request("/api/branch-share-rules/" + overlappingRule.id + "/approve", directorToken, {})).status, 409);
    const otherAgreementResponse = await request("/api/branches/" + otherBranch.id + "/partner-agreements", adminToken, {
      userId: partner!.id, startDate: new Date(Date.now() - 60_000).toISOString(), participationWeightBps: 5000
    });
    assert.equal(otherAgreementResponse.status, 201);
    const otherAgreement = (await otherAgreementResponse.json() as { agreement: { id: string } }).agreement;
    assert.equal((await request("/api/branch-partner-agreements/" + otherAgreement.id + "/approve", directorToken, {})).status, 200);
    const invalidWeightRuleResponse = await request("/api/branches/" + otherBranch.id + "/share-rules", adminToken, {
      businessType: "PROPERTY", rateBasisPoints: 500, allocationMethod: "FIXED_WEIGHTS", effectiveFrom: new Date(Date.now() - 60_000).toISOString()
    });
    assert.equal(invalidWeightRuleResponse.status, 201);
    const invalidWeightRule = (await invalidWeightRuleResponse.json() as { rule: { id: string } }).rule;
    const approvalWithoutPreview = await request("/api/branch-share-rules/" + invalidWeightRule.id + "/approve", directorToken, {});
    assert.equal(approvalWithoutPreview.status, 409);
    assert.equal((await approvalWithoutPreview.json() as { error: { code: string } }).error.code, "BRANCH_SHARE_RULE_PREVIEW_REQUIRED");
    assert.equal((await request("/api/branch-share-rules/" + invalidWeightRule.id + "/preview", adminToken, { baseAmount: 100000 })).status, 200);
    const invalidWeightApproval = await request("/api/branch-share-rules/" + invalidWeightRule.id + "/approve", directorToken, {});
    assert.equal(invalidWeightApproval.status, 409);
    assert.equal((await invalidWeightApproval.json() as { error: { code: string } }).error.code, "BRANCH_PARTNER_WEIGHTS_INVALID");

    const propertyRuleAResponse = await request("/api/branches/" + branch.id + "/share-rules", adminToken, {
      businessType: "PROPERTY", rateBasisPoints: 500, allocationMethod: "FIXED_WEIGHTS", effectiveFrom: new Date(Date.now() - 60_000).toISOString()
    });
    const propertyRuleBResponse = await request("/api/branches/" + branch.id + "/share-rules", adminToken, {
      businessType: "PROPERTY", rateBasisPoints: 750, allocationMethod: "FIXED_WEIGHTS", effectiveFrom: new Date(Date.now() - 60_000).toISOString()
    });
    assert.equal(propertyRuleAResponse.status, 201);
    assert.equal(propertyRuleBResponse.status, 201);
    const propertyRuleA = (await propertyRuleAResponse.json() as { rule: { id: string; version: number } }).rule;
    const propertyRuleB = (await propertyRuleBResponse.json() as { rule: { id: string; version: number } }).rule;
    assert.deepEqual([propertyRuleA.version, propertyRuleB.version], [1, 2]);
    assert.equal((await request("/api/branch-share-rules/" + propertyRuleA.id + "/preview", adminToken, { baseAmount: 200000 })).status, 200);
    assert.equal((await request("/api/branch-share-rules/" + propertyRuleB.id + "/preview", adminToken, { baseAmount: 200000 })).status, 200);
    const concurrentApprovals = await Promise.all([
      request("/api/branch-share-rules/" + propertyRuleA.id + "/approve", directorToken, {}),
      request("/api/branch-share-rules/" + propertyRuleB.id + "/approve", directorToken, {})
    ]);
    const approvalStatuses = concurrentApprovals.map(response => response.status);
    assert.deepEqual([...approvalStatuses].sort((a, b) => a - b), [200, 409]);
    const propertyWinner = approvalStatuses[0] === 200 ? propertyRuleA : propertyRuleB;
    const visibleRules = await request("/api/branches/" + branch.id + "/share-rules", managerToken);
    assert.equal((await visibleRules.json() as { rules: unknown[] }).rules.length, 2);
    assert.equal((await request("/api/branch-share-rules/" + rule.id + "/retire", directorToken, { reason: "Updated commercial arrangement" })).status, 200);
    assert.equal((await request("/api/branch-share-rules/" + propertyWinner.id + "/retire", directorToken, { reason: "Replacing prior property rule" })).status, 200);
    const rulesAfterRetirement = await request("/api/branches/" + branch.id + "/share-rules", managerToken);
    assert.equal((await rulesAfterRetirement.json() as { rules: unknown[] }).rules.length, 0);

    assert.equal((await request("/api/branch-partner-agreements/" + agreement.id + "/suspend", directorToken, { reason: "Temporary compliance review" })).status, 200);
    assert.equal((await request("/api/projects/" + project.id, partnerToken)).status, 404);
    assert.equal((await request("/api/branch-partner-agreements/" + agreement.id + "/terminate", directorToken, { reason: "Partnership ended by mutual decision" })).status, 200);

    const revokeMembership = await fetch(base + "/api/branches/" + branch.id + "/members/" + manager!.id, {
      method: "DELETE", headers: { Authorization: "Bearer " + adminToken }
    });
    assert.equal(revokeMembership.status, 200);
    assert.equal((await request("/api/projects/" + project.id, managerToken)).status, 404);
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    if (projectIds.length) await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    if (branchIds.length) await prisma.branch.deleteMany({ where: { id: { in: branchIds } } });
    if (ids.length) {
      await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
      await prisma.notification.deleteMany({ where: { recipientId: { in: ids } } });
      await prisma.customerInvitation.deleteMany({ where: { OR: [{ userId: { in: ids } }, { invitedById: { in: ids } }] } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.$disconnect();
    if (oldEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldEnv;
    if (oldSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = oldSecret;
  }
});
