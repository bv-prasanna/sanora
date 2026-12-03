import test from "node:test";
import assert from "node:assert/strict";
import { redact, createAuditEvent, appendAudit } from "../vendor/app-skeleton/modules/audit/index.mjs";
import { selectRule, roundBasisPoints, calculateQuote } from "../vendor/app-skeleton/modules/billing/index.mjs";
import { allowedSimple, requireSimple } from "../vendor/app-skeleton/modules/authorization/simple.mjs";
import { createWorkflow, transition } from "../vendor/app-skeleton/modules/workflow/index.mjs";
import { estimateProjectTotal } from "../src/skeleton/policies.mjs";

test("audit redaction handles arrays, dates, deep objects, oversized values and secrets", () => {
  const date = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(redact(date), date);
  assert.equal(redact(null), null);
  assert.equal(redact(7), 7);
  assert.equal(redact("x".repeat(2001)).length, 2011);
  assert.equal(redact(Array.from({ length: 205 }, (_, i) => i)).length, 200);
  assert.equal(Object.keys(redact(Object.fromEntries(Array.from({ length: 205 }, (_, i) => ["k" + i, i])))).length, 200);
  const deep = { a: { b: { c: { d: { e: { f: "hidden" } } } } } };
  assert.equal(redact(deep).a.b.c.d.e.f, "[MAX_DEPTH]");
  assert.deepEqual(redact({ cardNumber: "1234", safe: ["ok", { api_key: "secret" }] }), {
    cardNumber: "[REDACTED]", safe: ["ok", { api_key: "[REDACTED]" }]
  });
});

test("audit events validate required fields, redact metadata and remain immutable", async () => {
  const event = createAuditEvent({
    id: "evt-1", tenantId: "tenant-1", actorId: "user-1", action: "PROJECT_UPDATED",
    resource: "project", resourceId: "project-1", metadata: { accessToken: "secret", changed: true },
    correlationId: "corr-1", occurredAt: "2026-01-01T00:00:00.000Z"
  });
  assert.equal(event.metadata.accessToken, "[REDACTED]");
  assert.equal(event.resourceId, "project-1");
  assert.equal(Object.isFrozen(event), true);
  assert.equal(createAuditEvent({
    id: "evt-2", tenantId: "tenant-1", actorId: "user-1", action: "READ",
    resource: "project", correlationId: "corr-2"
  }).location, null);
  for (const patch of [
    { id: "" }, { tenantId: "" }, { actorId: "" }, { action: "" }, { resource: "" },
    { correlationId: "" }, { outcome: "unknown" }, { occurredAt: "not-a-date" }
  ]) {
    assert.throws(() => createAuditEvent({
      id: "evt", tenantId: "tenant", actorId: "actor", action: "READ",
      resource: "project", correlationId: "corr", ...patch
    }), /Invalid audit event/);
  }
  await assert.rejects(() => appendAudit({}, event), /Append-only audit store required/);
  let stored;
  assert.equal(await appendAudit({ append: async value => { stored = value; return "saved"; } }, event), "saved");
  assert.equal(stored, event);
});

test("pricing rule selection filters invalid candidates and ranks specificity, priority and ID", () => {
  const at = new Date("2026-06-15T12:00:00.000Z");
  const context = { tenantId: "t1", sectionId: "s1", productId: "p1", quantity: 3 };
  assert.throws(() => selectRule({}, context), /Rules array required/);
  assert.throws(() => selectRule([], context, { at: new Date("invalid") }), /Invalid quote time/);
  const rules = [
    { id: "tenant", tenantId: "t1", scope: "tenant", priority: 99 },
    { id: "inactive", tenantId: "t1", scope: "product", targetId: "p1", active: false },
    { id: "other-tenant", tenantId: "t2", scope: "product", targetId: "p1" },
    { id: "bad-scope", tenantId: "t1", scope: "unknown", targetId: "p1" },
    { id: "wrong-target", tenantId: "t1", scope: "product", targetId: "p2" },
    { id: "future", tenantId: "t1", scope: "product", targetId: "p1", validFrom: "2027-01-01T00:00:00.000Z" },
    { id: "expired", tenantId: "t1", scope: "product", targetId: "p1", validTo: "2026-01-01T00:00:00.000Z" },
    { id: "quantity", tenantId: "t1", scope: "product", targetId: "p1", minQuantity: 4 },
    { id: "section", tenantId: "t1", scope: "section", targetId: "s1", priority: 1 },
    { id: "product-b", tenantId: "t1", scope: "product", targetId: "p1", priority: 1 },
    { id: "product-a", tenantId: "t1", scope: "product", targetId: "p1", priority: 1 }
  ];
  assert.equal(selectRule(rules, context, { at }).id, "product-a");
  assert.equal(selectRule([{ id: "a", tenantId: "t1", scope: "tenant" }, { id: "b", tenantId: "t1", scope: "section", targetId: "s1" }], context, { at }).id, "b");
  assert.equal(selectRule([], context, { at }), null);
  assert.equal(selectRule([{ id: "boundary", tenantId: "t1", scope: "product", targetId: "p1", validFrom: at.toISOString(), validTo: at.toISOString(), minQuantity: 3 }], context, { at }).id, "boundary");
});

test("minor-unit rounding validates values and detects unsafe amounts", () => {
  assert.equal(roundBasisPoints(100, 1250), 13);
  for (const [minor, bps] of [[-1, 1], [1.5, 1], [1, -1], [1, 100001]]) {
    assert.throws(() => roundBasisPoints(minor, bps), /Invalid money or rate/);
  }
  assert.throws(() => roundBasisPoints(Number.MAX_SAFE_INTEGER, 100000), /Amount too large/);
});

test("quotes support fixed and percentage rules, discounts and valid tax combinations", () => {
  const fixed = calculateQuote({
    tenantId: "t1", unitPriceMinor: 1000, quantity: 2, discountBps: 1000,
    priceRule: { id: "fixed", tenantId: "t1", type: "fixed", valueMinor: 1500 },
    taxes: [{ tenantId: "t1", component: "CGST", rateBps: 900 }, { tenantId: "t1", component: "SGST", rateBps: 900 }]
  });
  assert.equal(fixed.unitMinor, 1500);
  assert.equal(fixed.subtotalMinor, 3000);
  assert.equal(fixed.discountMinor, 300);
  assert.equal(fixed.priceRuleId, "fixed");
  const adjusted = calculateQuote({ tenantId: "t1", unitPriceMinor: 1000, priceRule: { tenantId: "t1", type: "adjustment_bps", bps: 1000 } });
  assert.equal(adjusted.unitMinor, 1100);
  const igst = calculateQuote({ tenantId: "t1", unitPriceMinor: 1000, taxes: [{ tenantId: "t1", component: "IGST", rateBps: 1800 }] });
  assert.equal(igst.taxMinor, 180);
  assert.equal(calculateQuote({ tenantId: "t1", unitPriceMinor: 1000, priceRule: { tenantId: "t1", type: "adjustment_bps", bps: -10000 } }).unitMinor, 0);
});

test("quotes reject invalid amounts, rules, tenants and tax combinations", () => {
  for (const args of [
    { tenantId: "", unitPriceMinor: 100 },
    { tenantId: "t1", unitPriceMinor: -1 },
    { tenantId: "t1", unitPriceMinor: 100, quantity: 0 },
    { tenantId: "t1", unitPriceMinor: 100, quantity: 100001 },
    { tenantId: "t1", unitPriceMinor: 100, discountBps: 10001 },
    { tenantId: "t1", unitPriceMinor: 100, taxes: "bad" }
  ]) assert.throws(() => calculateQuote(args), /Invalid quote/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, priceRule: { tenantId: "t2", type: "fixed", valueMinor: 50 } }), /Pricing tenant mismatch/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, priceRule: { tenantId: "t1", type: "unknown" } }), /Unknown price rule/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, priceRule: { tenantId: "t1", type: "fixed", valueMinor: -1 } }), /Invalid final price/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, priceRule: { tenantId: "t1", type: "adjustment_bps", bps: 100001 } }), /Invalid price adjustment/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: Number.MAX_SAFE_INTEGER, quantity: 2 }), /Amount too large/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, taxes: [{ tenantId: "t2", component: "CGST", rateBps: 900 }] }), /Invalid tax component/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, taxes: [{ tenantId: "t1", component: "UNKNOWN", rateBps: 900 }] }), /Invalid tax component/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, taxes: [{ tenantId: "t1", component: "CGST", rateBps: 900 }, { tenantId: "t1", component: "CGST", rateBps: 900 }] }), /Invalid tax component/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, taxes: [{ tenantId: "t1", component: "IGST", rateBps: 900 }, { tenantId: "t1", component: "SGST", rateBps: 900 }] }), /Conflicting tax components/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, taxes: [{ tenantId: "t1", component: "IGST", rateBps: 900 }, { tenantId: "t1", component: "CGST", rateBps: 900 }] }), /Conflicting tax components/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, taxes: [null] }), /Invalid tax component/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: 100, taxes: [{ tenantId: "t1", component: "CGST", rateBps: 100001 }] }), /Invalid money or rate/);
  assert.throws(() => calculateQuote({ tenantId: "t1", unitPriceMinor: Number.MAX_SAFE_INTEGER - 1, taxes: [{ tenantId: "t1", component: "CESS", rateBps: 1 }] }), /Amount too large/);
});

test("simple authorization denies malformed requests and requires an explicit grant", () => {
  const roleGrants = { ADMIN: { projects: ["view", "edit"] } };
  assert.equal(allowedSimple({ roles: ["ADMIN"], roleGrants, resource: "projects", action: "view" }), true);
  assert.equal(allowedSimple({ roles: ["ADMIN"], roleGrants, resource: "projects", action: "delete" }), false);
  assert.equal(allowedSimple({ roles: ["ADMIN"], roleGrants, resource: "projects", action: "execute" }), false);
  assert.equal(allowedSimple({ roles: "ADMIN", roleGrants, resource: "projects", action: "view" }), false);
  assert.equal(allowedSimple({ roles: ["ADMIN"], roleGrants, resource: "", action: "view" }), false);
  assert.throws(() => requireSimple({ roles: ["ADMIN"], roleGrants, resource: "projects", action: "delete" }), /Access denied/);
  assert.equal(requireSimple({ roles: ["ADMIN"], roleGrants, resource: "projects", action: "edit" }), true);
});

test("generic workflows validate definitions, authorisation and transitions", () => {
  assert.throws(() => createWorkflow({ initial: "", transitions: {} }), /Workflow definition required/);
  const workflow = createWorkflow({ initial: "NEW", transitions: { NEW: ["DONE"], DONE: [] } });
  assert.deepEqual(workflow.statuses, ["NEW", "DONE"]);
  assert.throws(() => transition(workflow, "NEW", "DONE", { actorId: "", allowed: true }), /not authorized/);
  assert.throws(() => transition(workflow, "NEW", "DONE", { actorId: "u1", allowed: false }), /not authorized/);
  assert.throws(() => transition(workflow, "NEW", "UNKNOWN", { actorId: "u1", allowed: true }), /Invalid status transition/);
  assert.throws(() => createWorkflow({ initial: "NEW", transitions: null }), /Workflow definition required/);
  assert.throws(() => transition(undefined, "NEW", "DONE", { actorId: "u1", allowed: true }), /Invalid status transition/);
  const result = transition(workflow, "NEW", "DONE", { actorId: "u1", reason: " approved ", allowed: true });
  assert.equal(result.reason, "approved");
  assert.equal(result.actorId, "u1");
  assert.ok(Number.isFinite(Date.parse(result.at)));
});

test("BOQ estimate validation rejects invalid quantities, rates and unsafe totals", () => {
  assert.throws(() => estimateProjectTotal([{ quantity: 0, unitRate: 10 }]), /Invalid BOQ quantity or rate/);
  assert.throws(() => estimateProjectTotal([{ quantity: 1, unitRate: -1 }]), /Invalid BOQ quantity or rate/);
  assert.throws(() => estimateProjectTotal([{ quantity: 1e20, unitRate: 10 }]), /Invalid BOQ quantity or rate/);
  assert.throws(() => estimateProjectTotal([{ quantity: 1e10, unitRate: 1e9 }]), /BOQ line exceeds safe range|BOQ total exceeds safe range/);
  assert.deepEqual(estimateProjectTotal([]), { totalPaise: 0, totalRupees: "0.00", currency: "INR" });
  assert.throws(() => estimateProjectTotal([{ quantity: 1e7, unitRate: 4.6e6 }, { quantity: 1e7, unitRate: 4.6e6 }]), /BOQ total exceeds safe range/);
});
