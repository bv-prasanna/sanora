import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("branch network schema keeps membership, agreements, attribution and share rules separate", async () => {
  const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  for (const model of ["Branch", "BranchMembership", "BranchPartnerAgreement", "BranchShareRule", "BranchAttribution"]) {
    assert.ok(schema.includes("model " + model + " {"), model + " model exists");
  }
  assert.ok(schema.includes("rateBasisPoints  Int"));
  assert.ok(schema.includes("BranchShareCalculationBase"));
  assert.ok(schema.includes("previewSnapshot  Json?"));
  assert.ok(schema.includes("version          Int"));
  assert.ok(schema.includes("@@unique([sourceType, sourceId])"));
  assert.ok(!/joiningDeposit|franchiseDeposit|depositAmount/i.test(schema), "branch partner agreement must not introduce a joining deposit");
});

test("branch project access is scoped and partner access requires an active agreement", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.ok(source.includes("prisma.branchMembership.findFirst"));
  assert.ok(source.includes("branchId: project.branchId, userId: user.id"));
  assert.ok(source.includes("status: BranchPartnerAgreementStatus.ACTIVE"));
  assert.ok(source.includes("branch: { status: BranchStatus.ACTIVE, startDate: { lte: new Date() }"));
  assert.ok(source.includes('where = { branchId: { in: branchIds } }'));
  assert.ok(source.includes('app.post("/api/projects/:id/branch-attribution", authenticate, allow(...branchAdminRoles)'));
  assert.ok(source.includes('app.post("/api/leads/:id/branch-attribution", authenticate, allow(...branchAdminRoles)'));
  assert.ok(source.includes('app.get("/api/branches/:id/attributions"'));
  assert.ok(source.includes('app.get("/api/branch-attribution-candidates"'));
  assert.ok(source.includes("customerInvitation.findMany"));
  assert.ok(source.includes("invitationBranchId"));
  assert.ok(source.includes("branchUserIds = [...new Set(memberships.map(item => item.userId))]"));
});

test("branch partner agreements and share rules require independent approval", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.ok(source.includes('app.post("/api/branch-partner-agreements/:id/approve", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR)'));
  assert.ok(source.includes('app.post("/api/branch-share-rules/:id/approve", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR)'));
  assert.ok(source.includes("isMakerCheckerValid(agreement.createdById, req.user!.id)"));
  assert.ok(source.includes("isMakerCheckerValid(rule.createdById, req.user!.id)"));
  assert.ok(source.includes("Prisma.TransactionIsolationLevel.Serializable"));
  assert.ok(source.includes("BranchPartnerAllocationMethod.FIXED_WEIGHTS"));
  assert.ok(source.includes("totalWeight !== 10000"));
  assert.ok(source.includes('app.delete("/api/branches/:id/members/:userId", authenticate, allow(...branchAdminRoles)'));
  assert.ok(source.includes('app.post("/api/branch-partner-agreements/:id/suspend"'));
  assert.ok(source.includes('app.post("/api/branch-partner-agreements/:id/terminate"'));
  assert.ok(source.includes('app.post("/api/branch-share-rules/:id/retire"'));
  assert.ok(source.includes('app.post("/api/branch-share-rules/:id/preview"'));
  assert.ok(source.includes("BRANCH_SHARE_RULE_PREVIEW_REQUIRED"));
  assert.ok(source.includes("totalWeight !== 10000"));
});

test("branch portal controls are role-gated and partner views remain read-only", async () => {
  const html = await readFile(new URL("../portal.html", import.meta.url), "utf8");
  const js = await readFile(new URL("../portal.js", import.meta.url), "utf8");
  assert.ok(html.includes('id="branchOperations"'));
  assert.ok(html.includes('id="branchCreateForm"'));
  assert.ok(html.includes('id="branchAttributionList"'));
  assert.ok(html.includes('id="branchAttributionForm"'));
  assert.ok(js.includes("/branch-attribution-candidates"));
  assert.ok(js.includes("/attributions"));
  assert.ok(html.includes('id="branchAgreementForm"'));
  assert.ok(html.includes('id="branchShareRuleForm"'));
  assert.ok(html.includes('id="branchShareCalculationBase"'));
  assert.ok(html.includes('id="branchShareSampleBase"'));
  assert.ok(html.includes('id="branchMemberList"'));
  assert.ok(js.includes("const isBranchAdmin = () =>"));
  assert.ok(js.includes("const isBranchReader = () =>"));
  assert.ok(js.includes('const leadRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SALES"]'));
  assert.ok(js.includes('partnerReadOnly ? Promise.resolve({ summary: {}, entries: [], note: "Financial records are not included in the branch partner workspace." })'));
  assert.ok(js.includes('$("#operationsOverview").hidden = currentUser?.role === "CUSTOMER" || partnerReadOnly;'));
  assert.ok(js.includes('if (currentUser?.role !== "BRANCH_PARTNER") renderTopUps(project.id)'));
  assert.ok(js.includes('branchCandidates.filter(item => item.role === "BRANCH_PARTNER")'));
  assert.ok(js.includes('const customerAdminRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SALES"]'));
});

test("branch invitation and project selectors are wired into the portal", async () => {
  const html = await readFile(new URL("../portal.html", import.meta.url), "utf8");
  const js = await readFile(new URL("../portal.js", import.meta.url), "utf8");
  assert.ok(html.includes('id="inviteBranchId"'));
  assert.ok(html.includes('id="projectBranchId"'));
  assert.ok(js.includes('branchId: form.get("branchId") || undefined'));
  assert.ok(js.includes('const partnerReadOnly = currentUser?.role === "BRANCH_PARTNER"'));
  assert.ok(js.includes('"/members/" + encodeURIComponent(item.user.id)'));
});
