import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

async function read(path) {
  return readFile(new URL("../" + path, import.meta.url), "utf8");
}

test("public enquiry form announces pending, success and error feedback accessibly", async () => {
  const [html, js] = await Promise.all([read("index.html"), read("app.js")]);
  assert.match(html, /id="formNote"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(js, /note\.textContent = "Submitting your enquiry securely…"/);
  assert.match(js, /note\.dataset\.kind = "success"/);
  assert.match(js, /note\.dataset\.kind = "error"/);
  assert.match(js, /button\.disabled = true/);
  assert.match(js, /button\.disabled = false/);
});

test("mobile navigation exposes its expanded state and controlled menu ID", async () => {
  const [html, js] = await Promise.all([read("index.html"), read("app.js")]);
  assert.match(html, /class="menu-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="mobileNavigation"/);
  assert.match(html, /<nav id="mobileNavigation"[^>]*hidden><\/nav>/);
  assert.match(js, /const mobileNav = document\.getElementById\("mobileNavigation"\)/);
  assert.match(js, /mobileNav\.hidden = false/);
  assert.match(js, /mobileNav\.hidden = true/);
  assert.match(js, /menu\.setAttribute\("aria-expanded", "true"\)/);
  assert.match(js, /menu\.setAttribute\("aria-expanded", "false"\)/);
  assert.match(js, /menu\.setAttribute\("aria-label", "Close menu"\)/);
});

test("customer activation page has live feedback for missing, invalid and completed invitations", async () => {
  const [html, js] = await Promise.all([read("accept-invitation.html"), read("accept-invitation.js")]);
  assert.match(html, /id="activationMessage"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(js, /if \(!token\)/);
  assert.match(js, /password\.length < 12/);
  assert.match(js, /password !== confirmation/);
  assert.match(js, /message\.dataset\.kind = "success"/);
  assert.match(js, /message\.dataset\.kind = "error"/);
  assert.match(js, /signIn\.hidden = false/);
  assert.match(js, /window\.history\.replaceState/);
});

test("offline page clearly explains which project features require reconnection", async () => {
  const html = await read("offline.html");
  assert.match(html, /project balances, approvals, documents and live site updates require an internet connection/);
  assert.match(html, /href="portal\.html"/);
});
