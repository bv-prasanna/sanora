import test from "node:test";
import assert from "node:assert/strict";
import { validateTaskTransition } from "../src/skeleton/policies.mjs";

test("task workflow permits normal delivery progression", () => {
  assert.equal(validateTaskTransition("TODO", "IN_PROGRESS", "staff-1", true).to, "IN_PROGRESS");
  assert.equal(validateTaskTransition("IN_PROGRESS", "IN_REVIEW", "staff-1", true).to, "IN_REVIEW");
  assert.equal(validateTaskTransition("IN_REVIEW", "COMPLETED", "staff-1", true).to, "COMPLETED");
});

test("task workflow rejects skipping review or reopening cancelled work", () => {
  assert.throws(() => validateTaskTransition("TODO", "COMPLETED", "staff-1", true), /Invalid status transition/);
  assert.throws(() => validateTaskTransition("CANCELLED", "IN_PROGRESS", "staff-1", true), /Invalid status transition/);
});

test("task workflow requires an authorised actor", () => {
  assert.throws(() => validateTaskTransition("TODO", "IN_PROGRESS", "staff-1", false), /not authorized/);
});

import { validateMilestoneTransition } from "../src/skeleton/policies.mjs";

test("milestone workflow requires planned work to start before completion", () => {
  assert.equal(validateMilestoneTransition("PLANNED", "IN_PROGRESS", "manager-1", true).to, "IN_PROGRESS");
  assert.throws(() => validateMilestoneTransition("PLANNED", "COMPLETED", "manager-1", true), /Invalid status transition/);
  assert.throws(() => validateMilestoneTransition("CANCELLED", "IN_PROGRESS", "manager-1", true), /Invalid status transition/);
});


import { validateProjectTransition } from "../src/skeleton/policies.mjs";
import { createWorkflow, transition } from "../vendor/app-skeleton/modules/workflow/index.mjs";

test("project workflow permits only the configured lifecycle paths", () => {
  const allowed = [
    ["ENQUIRY", "ESTIMATION"], ["ENQUIRY", "CANCELLED"],
    ["ESTIMATION", "AWAITING_APPROVAL"], ["ESTIMATION", "ENQUIRY"], ["ESTIMATION", "CANCELLED"],
    ["AWAITING_APPROVAL", "PLANNING"], ["AWAITING_APPROVAL", "ESTIMATION"], ["AWAITING_APPROVAL", "CANCELLED"],
    ["PLANNING", "IN_PROGRESS"], ["PLANNING", "ON_HOLD"], ["PLANNING", "CANCELLED"],
    ["IN_PROGRESS", "ON_HOLD"], ["IN_PROGRESS", "HANDOVER"],
    ["ON_HOLD", "IN_PROGRESS"], ["ON_HOLD", "CANCELLED"],
    ["HANDOVER", "COMPLETED"]
  ];
  for (const [from, to] of allowed) {
    assert.equal(validateProjectTransition(from, to, "manager-1", true).to, to);
  }
  for (const terminal of ["COMPLETED", "CANCELLED"]) {
    assert.throws(() => validateProjectTransition(terminal, "IN_PROGRESS", "manager-1", true), /Invalid status transition/);
  }
});

test("workflow engine handles non-array transition entries and empty reasons safely", () => {
  const workflow = createWorkflow({ initial: "NEW", transitions: { NEW: "DONE" } });
  assert.deepEqual(workflow.statuses, ["NEW"]);
  assert.equal(transition(workflow, "NEW", "D", { actorId: "manager-1", allowed: true, reason: null }).reason, "");
  assert.equal(transition(workflow, "NEW", "D", { actorId: "manager-1", allowed: true }).reason, "");
});
