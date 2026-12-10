import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";

const source = await readFile(new URL("../../calendar/network.js", import.meta.url), "utf8");
function client(fetchImpl) {
  // Deliberately omit AbortSignal: older browser engines lack .timeout().
  const context = vm.createContext({ window: {}, AbortController, DOMException, setTimeout, clearTimeout, fetch: fetchImpl });
  vm.runInContext(source, context);
  return context.window.KivaiNetwork.createApiClient({ bases: ["https://api.example.ru", "https://backup.example.ru"], fetchImpl });
}

test("point reads fall back after network failure and remember the reachable API host", async () => {
  const calls = [];
  const api = client(async url => {
    calls.push(url);
    if (url.startsWith("https://api.")) throw new TypeError("Failed to fetch");
    return new Response('{"points":[]}');
  });
  await api.request("/api/pickup-points?q=city");
  await api.request("/api/public-config");
  assert.deepEqual(calls, ["https://api.example.ru/api/pickup-points?q=city", "https://backup.example.ru/api/pickup-points?q=city", "https://backup.example.ru/api/public-config"]);
});

test("a stalled read is bounded and fails over without AbortSignal.timeout", async () => {
  const api = client((url, options) => url.startsWith("https://api.")
    ? new Promise((resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("timeout", "AbortError")), { once: true }))
    : Promise.resolve(new Response("ok")));
  assert.equal(await (await api.request("/api/pickup-points", { timeoutMs: 5 })).text(), "ok");
});

test("the deadline covers a stalled JSON body after successful headers", async () => {
  let calls = 0;
  const api = client(async (_url, options) => {
    calls++;
    if (calls > 1) return new Response('{"points":[{"id":"reachable"}]}');
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"points":['));
        options.signal.addEventListener("abort", () => {
          controller.error(new DOMException("body timed out", "AbortError"));
        }, { once: true });
      }
    }));
  });
  const response = await api.request("/api/pickup-points", { timeoutMs: 20 });
  assert.deepEqual(await response.json(), { points: [{ id: "reachable" }] });
  assert.equal(calls, 2);
});

test("a lost checkout response body does not retry the checkout", async () => {
  let calls = 0;
  const api = client(async (_url, options) => {
    calls++;
    return new Response(new ReadableStream({
      start(controller) {
        options.signal.addEventListener("abort", () => {
          controller.error(new DOMException("body timed out", "AbortError"));
        }, { once: true });
      }
    }), { status: 201 });
  });
  await assert.rejects(api.request("/api/orders", { method: "POST", timeoutMs: 20 }), { name: "AbortError" });
  assert.equal(calls, 1);
});

test("a checkout POST is sent exactly once after a lost response", async () => {
  let calls = 0;
  const api = client(async () => { calls++; throw new TypeError("response lost"); });
  await assert.rejects(api.request("/api/orders", { method: "POST", body: "{}" }));
  assert.equal(calls, 1);
});

test("typing a new search aborts the old request without trying another host", async () => {
  let calls = 0;
  const controller = new AbortController();
  const api = client((_url, options) => {
    calls++;
    return new Promise((resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true }));
  });
  const request = api.request("/api/pickup-points", { signal: controller.signal });
  controller.abort();
  await assert.rejects(request, { name: "AbortError" });
  assert.equal(calls, 1);
});

test("rate limiting is respected rather than retried through another hostname", async () => {
  let calls = 0;
  const api = client(async () => { calls++; return new Response("limited", { status: 429 }); });
  assert.equal((await api.request("/api/pickup-points")).status, 429);
  assert.equal(calls, 1);
});

test("a server failure on a safe read can use the other hostname", async () => {
  let calls = 0;
  const api = client(async () => ++calls === 1 ? new Response("unavailable", { status: 503 }) : new Response("ok"));
  assert.equal((await api.request("/api/public-config")).status, 200);
  assert.equal(calls, 2);
});

test("the calendar can mount when browser storage access is denied", async () => {
  let mountedData;
  const window = { location: { hostname: "kivaiprod.ru", search: "" } };
  Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } });
  const context = vm.createContext({ window, AbortController, DOMException, URLSearchParams, setTimeout, clearTimeout,
    document: { getElementById: () => ({ hidden: false }) },
    Vue: { nextTick: async () => {}, createApp: options => ({ mount: () => { mountedData = options.data(); } }) }
  });
  vm.runInContext(source, context);
  vm.runInContext(await readFile(new URL("../../calendar/app.js", import.meta.url), "utf8"), context);
  assert.equal(mountedData.orderNumber, "");
  assert.equal(mountedData.remaining, null, "do not advertise the full batch before reading real stock");
});
