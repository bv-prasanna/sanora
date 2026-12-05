import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("branch network schema keeps membership, agreements, attribution and share rules separate", async () => {
  const schema = await readFile(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
  for (const model of ["Branch", "BranchMembership", "BranchPartnerAgreement", "BranchShareRule", "BranchAttribution"]) {
    assert.ok(schema.includes("model " + model + " {"), model + " model exists");
  }
  assert.ok(schema.includes("rateBasisPoints  Int"));
  assert.ok(schema.includes("@@unique([sourceType, sourceId])"));
  assert.ok(!/joiningDeposit|franchiseDeposit|depositAmount/i.test(schema), "branch partner agreement must not introduce a joining deposit");
});

test("branch project access is scoped and partner access requires an active agreement", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.ok(source.includes("prisma.branchMembership.findFirst"));
  assert.ok(source.includes("branchId: project.branchId, userId: user.id"));
  assert.ok(source.includes("status: BranchPartnerAgreementStatus.ACTIVE"));
  assert.ok(source.includes("branch: { status: BranchStatus.ACTIVE }"));
  assert.ok(source.includes('where = { branchId: { in: branchIds } }'));
  assert.ok(source.includes('app.post("/api/projects/:id/branch-attribution", authenticate, allow(...branchAdminRoles)'));
  assert.ok(source.includes('app.post("/api/leads/:id/branch-attribution", authenticate, allow(...branchAdminRoles)'));
});

test("branch partner agreements and share rules require independent approval", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.ok(source.includes('app.post("/api/branch-partner-agreements/:id/approve", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR)'));
  assert.ok(source.includes('app.post("/api/branch-share-rules/:id/approve", authenticate, allow(UserRole.SUPER_ADMIN, UserRole.DIRECTOR)'));
  assert.ok(source.includes("isMakerCheckerValid(agreement.createdById, req.user!.id)"));
  assert.ok(source.includes("isMakerCheckerValid(rule.createdById, req.user!.id)"));
});
