import test from "node:test";
import assert from "node:assert/strict";
import { validateCustomerScopeDecision, validateScopeChangeReview } from "../dist/src/domain/scope-change.js";

test("internal approval requires explicit customer acceptance", () => {
  assert.throws(() => validateScopeChangeReview("SUBMITTED", "PENDING", "APPROVED"), /Customer acceptance is required/);
  assert.throws(() => validateScopeChangeReview("SUBMITTED", "DECLINED", "APPROVED"), /Customer acceptance is required/);
  assert.deepEqual(validateScopeChangeReview("SUBMITTED", "ACCEPTED", "APPROVED"), { from: "SUBMITTED", to: "APPROVED" });
});

test("review decisions are final once the request leaves submitted state", () => {
  assert.throws(() => validateScopeChangeReview("APPROVED", "ACCEPTED", "REJECTED"), /Only submitted/);
  assert.throws(() => validateScopeChangeReview("REJECTED", "PENDING", "APPROVED"), /Only submitted/);
});

test("customer may decide only once while a request is submitted", () => {
  assert.deepEqual(validateCustomerScopeDecision("SUBMITTED", "PENDING", "ACCEPTED"), { from: "PENDING", to: "ACCEPTED" });
  assert.deepEqual(validateCustomerScopeDecision("SUBMITTED", "PENDING", "DECLINED"), { from: "PENDING", to: "DECLINED" });
  assert.throws(() => validateCustomerScopeDecision("SUBMITTED", "ACCEPTED", "DECLINED"), /no longer awaiting/);
  assert.throws(() => validateCustomerScopeDecision("APPROVED", "PENDING", "ACCEPTED"), /no longer awaiting/);
});
