import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const tags = (html, name) => [...html.matchAll(new RegExp("<" + name + "\\b[^>]*>", "g"))].map(match => match[0]);
const attr = (tag, name) => tag.match(new RegExp("\\b" + name + '="([^"]*)"'))?.[1];

test("every portal form has an explicitly mapped live feedback region", async () => {
  const html = await read("portal.html");
  const formIds = tags(html, "form").map(tag => attr(tag, "id")).filter(Boolean);
  const expected = {
    loginForm: "loginMessage",
    branchCreateForm: "branchCreateMessage",
    branchMemberForm: "branchMemberMessage",
    branchAgreementForm: "branchAgreementMessage",
    branchShareRuleForm: "branchShareRuleMessage",
    branchAttributionForm: "branchAttributionMessage",
    receptionForm: "receptionMessage",
    customerInviteForm: "customerInviteMessage",
    projectCreateForm: "projectCreateMessage",
    projectMemberForm: "projectMemberMessage",
    topUpForm: "topUpMessage",
    estimateCreateForm: "estimateFormMessage",
    vendorCreateForm: "vendorFormMessage",
    purchaseOrderCreateForm: "poFormMessage",
    labourCreateForm: "labourFormMessage",
    inspectionForm: "inspectionMessage",
    siteUpdateForm: "siteUpdateMessage",
    milestoneForm: "planningMessage",
    taskForm: "planningMessage",
    scopeChangeForm: "scopeChangeMessage",
    documentUploadForm: "documentUploadMessage",
    propertyCreateForm: "propertyMessage",
    propertyUnitForm: "propertyUnitMessage",
    propertySchemeCreateForm: "propertySchemeMessage"
  };
  const localOnlyForms = new Set(["siteDiaryFilters"]);
  assert.deepEqual(formIds.filter(id => !localOnlyForms.has(id)).sort(), Object.keys(expected).sort());
  assert.deepEqual(formIds.filter(id => localOnlyForms.has(id)), ["siteDiaryFilters"]);
  const statusById = new Map();
  for (const tag of [...html.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*>/gi)].map(match => match[0])) {
    if (attr(tag, "role") === "status") statusById.set(attr(tag, "id"), tag);
  }
  for (const [formId, statusId] of Object.entries(expected)) {
    assert.ok(formIds.includes(formId), "missing form " + formId);
    const status = statusById.get(statusId);
    assert.ok(status, formId + " must have " + statusId);
    assert.equal(attr(status, "aria-live"), "polite", statusId + " must announce updates politely");
  }
});

test("all live status regions across the portal declare an announcement mode", async () => {
  const html = await read("portal.html");
  const statusTags = [...html.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*role="status"[^>]*>/gi)].map(match => match[0]);
  assert.ok(statusTags.length >= 18, "expected status regions for key portal states");
  for (const tag of statusTags) {
    assert.equal(attr(tag, "aria-live"), "polite", "status region missing aria-live: " + tag);
  }
});

test("public enquiry and activation controls retain accessible labels and live feedback", async () => {
  const [landing, activation] = await Promise.all([read("index.html"), read("accept-invitation.html")]);
  assert.match(landing, /<main[ >]/);
  assert.match(landing, /id="formNote"[^>]*role="status"[^>]*aria-live="polite"/);
  for (const name of ["name", "phone", "email", "interest", "message"]) {
    assert.match(landing, new RegExp('<label[^>]*>[\\s\\S]*?name="' + name + '"'));
  }
  assert.match(activation, /id="activationForm"/);
  assert.match(activation, /for="password"/);
  assert.match(activation, /for="confirmPassword"/);
  assert.match(activation, /id="activationMessage"[^>]*role="status"[^>]*aria-live="polite"/);
});
