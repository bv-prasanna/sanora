import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

async function portalFiles() {
  const [html, js, css] = await Promise.all([
    readFile(new URL("../portal.html", import.meta.url), "utf8"),
    readFile(new URL("../portal.js", import.meta.url), "utf8"),
    readFile(new URL("../portal.css", import.meta.url), "utf8")
  ]);
  return { html, js, css };
}

test("all portal data-entry forms have a connected accessible status region", async () => {
  const { html } = await portalFiles();
  const formFeedback = {
    loginForm: "loginMessage",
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
    propertySchemeCreateForm: "propertySchemeMessage",
    branchCreateForm: "branchCreateMessage",
    branchMemberForm: "branchMemberMessage",
    branchAgreementForm: "branchAgreementMessage",
    branchShareRuleForm: "branchShareRuleMessage"
  };
  for (const [formId, messageId] of Object.entries(formFeedback)) {
    assert.match(html, new RegExp('<form[^>]*id="' + formId + '"'), formId + " exists");
    assert.match(html, new RegExp('<[^>]+id="' + messageId + '"[^>]*role="status"[^>]*aria-live="polite"'), messageId + " is an accessible live status region");
  }
  // Site diary filters are intentionally local and do not submit a server-side action.
  assert.match(html, /<form[^>]*id="siteDiaryFilters"/);
});

test("portal HTML IDs are unique and every static JavaScript ID selector exists", async () => {
  const { html, js } = await portalFiles();
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, "duplicate HTML IDs are not allowed");
  const idSet = new Set(ids);
  const selectors = [...js.matchAll(/\$\("#([A-Za-z][\w-]*)"\)/g)].map(match => match[1]);
  const missing = [...new Set(selectors.filter(id => !idSet.has(id)))];
  assert.deepEqual(missing, [], "all static JavaScript selectors must resolve in portal.html");
});

test("portal feedback helper writes plain text and status regions cover operational workflows", async () => {
  const { html, js, css } = await portalFiles();
  assert.match(js, /node\.textContent = value \|\| ""/);
  assert.match(js, /node\.dataset\.kind = kind/);
  for (const id of ["opsMessage", "dashboardMessage", "statementMessage", "topUpMessage", "inspectionMessage", "siteUpdateMessage", "planningMessage", "scopeChangeMessage", "documentUploadMessage", "propertyMessage", "propertyUnitMessage", "propertySchemeMessage", "branchCreateMessage", "branchMemberMessage", "branchAgreementMessage", "branchShareRuleMessage"]) {
    assert.match(html, new RegExp('id="' + id + '"[^>]*role="status"[^>]*aria-live="polite"'));
  }
  assert.match(css, /@media/);
});


test("every portal input, select and textarea has an accessible name", async () => {
  const { html } = await portalFiles();
  const controls = [...html.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)];
  const accessibleNames = controls.map(match => {
    const id = match[2].match(/\bid="([^"]+)"/)[1];
    const beforeControl = html.slice(0, match.index);
    return html.includes('for="' + id + '"') ||
      beforeControl.lastIndexOf("<label") > beforeControl.lastIndexOf("</label>");
  });
  assert.equal(accessibleNames.length, controls.length);
  assert.ok(accessibleNames.every(Boolean), "all portal form controls must be labelled");
});

test("every portal button has a non-empty accessible name", async () => {
  const { html } = await portalFiles();
  const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)];
  const accessibleNames = buttons.map(match => match[2].replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#\d+;|&[a-z]+;/gi, " ").trim());
  assert.equal(accessibleNames.length, buttons.length);
  assert.ok(accessibleNames.every(name => name.length > 0), "icon-only and action buttons must expose an accessible name");
});

test("portal runtime JavaScript parses before browser execution", async () => {
  execFileSync(process.execPath, ["--check", fileURLToPath(new URL("../portal.js", import.meta.url))], { stdio: "pipe" });
});

test("Finance queue actions expose pending state and prevent duplicate clicks", async () => {
  const { js, html } = await portalFiles();
  assert.match(js, /async function financeAction\(path, successMessage, button\)/);
  assert.match(js, /button\.disabled = true/);
  assert.match(js, /button\.setAttribute\("aria-busy", "true"\)/);
  assert.match(js, /Processing your Finance action/);
  assert.match(js, /if \(button\?\.isConnected\)/);
  assert.match(js, /button\.disabled = false/);
  assert.match(js, /financeAction\([^\n]*, action\)/);
  assert.match(html, /id="dashboardMessage"[^>]*role="status"[^>]*aria-live="polite"/);
});
