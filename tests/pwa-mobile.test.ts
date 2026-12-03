import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

function pwaHarness(options: { ios?: boolean; standalone?: boolean; registrationFails?: boolean } = {}) {
  const listeners = new Map<string, (event?: any) => any>();
  const status = { textContent: "" };
  const button = { hidden: true, disabled: false, clickHandler: null as null | (() => Promise<void>), addEventListener(_name: string, handler: () => Promise<void>) { this.clickHandler = handler; } };
  const document = { getElementById(id: string) { return id === "pwaStatus" ? status : id === "pwaInstallButton" ? button : null; } };
  const registration = { scope: "/" };
  const navigator: any = {
    userAgent: options.ios ? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" : "Mozilla/5.0 (Android)",
    standalone: false,
    serviceWorker: { register: async () => { if (options.registrationFails) throw new Error("registration failed"); return registration; } }
  };
  const window: any = {
    navigator,
    matchMedia: () => ({ matches: options.standalone === true }),
    addEventListener(name: string, handler: (event?: any) => any) { listeners.set(name, handler); }
  };
  runInNewContext(source("pwa.js"), { window, navigator, document, console });
  return { listeners, status, button, window, navigator, registration };
}

test("PWA registers the root service worker after page load", async () => {
  const h = pwaHarness();
  let registered = false;
  h.navigator.serviceWorker.register = async (path: string) => { registered = path === "/service-worker.js"; return h.registration; };
  h.listeners.get("load")?.();
  await Promise.resolve();
  assert.equal(registered, true);
});

test("PWA reports service-worker registration failures accessibly", async () => {
  const h = pwaHarness({ registrationFails: true });
  h.listeners.get("load")?.();
  await Promise.resolve();
  await Promise.resolve();
  assert.match(h.status.textContent, /offline app support could not be enabled/i);
});

test("PWA provides iOS add-to-home-screen guidance only when not installed", () => {
  const browser = pwaHarness({ ios: true });
  assert.match(browser.status.textContent, /Share → Add to Home Screen/);
  const installed = pwaHarness({ ios: true, standalone: true });
  assert.equal(installed.status.textContent, "");
});

test("PWA exposes the install action only after a browser install prompt is available", () => {
  const h = pwaHarness();
  assert.equal(h.button.hidden, true);
  h.listeners.get("beforeinstallprompt")?.({ preventDefault() {} });
  assert.equal(h.button.hidden, false);
});

test("PWA install action handles user choice and hides the consumed prompt", async () => {
  const h = pwaHarness();
  let prompted = false;
  h.listeners.get("beforeinstallprompt")?.({
    preventDefault() {},
    prompt() { prompted = true; },
    userChoice: Promise.resolve({ outcome: "accepted" })
  });
  assert.ok(h.button.clickHandler);
  await h.button.clickHandler!();
  assert.equal(prompted, true);
  assert.equal(h.button.hidden, true);
  assert.equal(h.button.disabled, false);
  assert.match(h.status.textContent, /being installed/i);
});

test("PWA announces a dismissed install prompt without reusing it", async () => {
  const h = pwaHarness();
  h.listeners.get("beforeinstallprompt")?.({ preventDefault() {}, prompt() {}, userChoice: Promise.resolve({ outcome: "dismissed" }) });
  await h.button.clickHandler!();
  assert.match(h.status.textContent, /installation was cancelled/i);
  assert.equal(h.button.hidden, true);
});

test("PWA reports install prompt failures and always restores button state", async () => {
  const h = pwaHarness();
  h.listeners.get("beforeinstallprompt")?.({ preventDefault() {}, prompt() { throw new Error("prompt unavailable"); }, userChoice: Promise.resolve({ outcome: "accepted" }) });
  await h.button.clickHandler!();
  assert.match(h.status.textContent, /could not be opened/i);
  assert.equal(h.button.hidden, true);
  assert.equal(h.button.disabled, false);
});

test("PWA announces successful installation and hides its install button", () => {
  const h = pwaHarness();
  h.button.hidden = false;
  h.listeners.get("appinstalled")?.();
  assert.equal(h.button.hidden, true);
  assert.match(h.status.textContent, /added to your device/i);
});

function serviceWorkerHarness() {
  const listeners = new Map<string, (event: any) => void>();
  const cacheWrites: string[] = [];
  let precachedAssets: string[] = [];
  let skipWaitingCalled = false;
  let clientsClaimed = false;
  const cacheDeletes: string[] = [];
  const cache = {
    addAll: async (assets: string[]) => { precachedAssets = assets; },
    put: async (request: any) => { cacheWrites.push(typeof request === "string" ? request : request.url); },
    match: async (request: any) => request === "/offline.html" ? { offline: true } : undefined
  };
  const caches: any = {
    open: async () => cache,
    keys: async () => ["sanora-shell-v1", "sanora-shell-v2", "unrelated-cache"],
    delete: async (key: string) => { cacheDeletes.push(key); return true; },
    match: async (request: any) => cache.match(request)
  };
  const fetchCalls: string[] = [];
  const fetcher = async (request: any) => {
    fetchCalls.push(request.url || String(request));
    if (request.fail) throw new Error("offline");
    return { ok: true, type: "basic", clone() { return this; } };
  };
  const self: any = {
    location: { origin: "https://sanora.test" },
    clients: { claim: async () => { clientsClaimed = true; } },
    skipWaiting: async () => { skipWaitingCalled = true; },
    addEventListener(name: string, handler: (event: any) => void) { listeners.set(name, handler); }
  };
  runInNewContext(source("service-worker.js"), { self, caches, fetch: fetcher, URL });
  return { listeners, cacheWrites, cacheDeletes, fetchCalls, caches, get precachedAssets() { return precachedAssets; }, get skipWaitingCalled() { return skipWaitingCalled; }, get clientsClaimed() { return clientsClaimed; } };
}

test("service worker install pre-caches the static shell and activates immediately", async () => {
  const h = serviceWorkerHarness();
  let completed: Promise<any> | undefined;
  h.listeners.get("install")?.({ waitUntil(promise: Promise<any>) { completed = promise; } });
  await completed;
  assert.ok(completed);
  assert.ok(h.precachedAssets.includes("/portal.html"));
  assert.ok(h.precachedAssets.includes("/portal.js"));
  assert.equal(h.skipWaitingCalled, true);
});

test("service worker activation removes old Sanora caches but leaves unrelated caches alone", async () => {
  const h = serviceWorkerHarness();
  let completed: Promise<any> | undefined;
  h.listeners.get("activate")?.({ waitUntil(promise: Promise<any>) { completed = promise; } });
  await completed;
  assert.deepEqual(h.cacheDeletes, ["sanora-shell-v1"]);
  assert.equal(h.clientsClaimed, true);
});

test("service worker never intercepts writes, API requests, signed documents or external origins", async () => {
  const h = serviceWorkerHarness();
  const cases = [
    { method: "POST", url: "https://sanora.test/api/projects" },
    { method: "GET", url: "https://sanora.test/api/projects" },
    { method: "GET", url: "https://sanora.test/documents/private/download" },
    { method: "GET", url: "https://sanora.test/file?X-Amz-Signature=secret" },
    { method: "GET", url: "https://storage.example/private/file" }
  ];
  for (const request of cases) {
    let intercepted = false;
    h.listeners.get("fetch")?.({ request, respondWith() { intercepted = true; } });
    assert.equal(intercepted, false, request.url);
  }
  assert.deepEqual(h.fetchCalls, []);
});

test("service worker uses cached static assets and stores successful same-origin responses", async () => {
  const h = serviceWorkerHarness();
  let response: Promise<any> | undefined;
  const request = { method: "GET", url: "https://sanora.test/portal.css", mode: "no-cors" };
  h.listeners.get("fetch")?.({ request, respondWith(promise: Promise<any>) { response = promise; } });
  await response;
  assert.deepEqual(h.fetchCalls, [request.url]);
  assert.deepEqual(h.cacheWrites, [request.url]);
});

test("service worker falls back to the offline page when navigation fails", async () => {
  const h = serviceWorkerHarness();
  let response: Promise<any> | undefined;
  const request = { method: "GET", url: "https://sanora.test/portal.html", mode: "navigate", fail: true };
  h.listeners.get("fetch")?.({ request, respondWith(promise: Promise<any>) { response = promise; } });
  const result = await response;
  assert.deepEqual(result, { offline: true });
});
