import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("scope change portal passes the fetched register into the project renderer", async () => {
  const portal = await readFile(new URL("../portal.js", import.meta.url), "utf8");
  assert.match(portal, /function renderProject\([^)]*updates,\s*scopeChanges,\s*inspections/);
  assert.match(portal, /renderProject\(projectResult\.project,\s*ledger,\s*orders,\s*labour,\s*updates,\s*scopeChanges,\s*inspections/);
});

test("scope change actions expose live feedback and gate internal approval on customer acceptance", async () => {
  const [portal, html] = await Promise.all([
    readFile(new URL("../portal.js", import.meta.url), "utf8"),
    readFile(new URL("../portal.html", import.meta.url), "utf8")
  ]);
  assert.match(html, /id="scopeChangeMessage"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(portal, /button\.disabled = decision === "APPROVED" && item\.customerDecision !== "ACCEPTED"/);
  assert.match(portal, /message\("#scopeChangeMessage", error\.message, "error"\)/);
  assert.match(portal, /Your response needed/);
  assert.match(portal, /Awaiting Sanora approval/);
});
