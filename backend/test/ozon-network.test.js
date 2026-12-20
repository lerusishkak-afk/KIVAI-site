import assert from "node:assert/strict";
import test from "node:test";

process.env.OZON_CLIENT_ID = "test-client";
process.env.OZON_CLIENT_SECRET = "test-secret";
const { callOzon, describeOzonError } = await import("../src/ozon.js");
const timeout = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("retries a read after a connect timeout and reports its stage if both attempts fail", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (new URL(url).pathname === "/oauth/token") return json({ access_token: "test", expires_in: 3600 });
    calls++;
    throw timeout();
  });
  await assert.rejects(callOzon("/v1/order/checkout", {}), error => {
    assert.equal(error.networkAttempts, 2);
    assert.match(describeOzonError(error), /расчёт доставки/);
    assert.match(describeOzonError(error), /ещё не отправлялся/);
    return true;
  });
  assert.equal(calls, 2);
});

test("retries creation with exactly the same body and idempotency key", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls.push({ body: options.body, key: options.headers["Idempotency-Key"] });
    if (calls.length === 1) throw timeout();
    return json({ order_number: "TEST" });
  });
  const key = "b165219f-243a-4b79-8f6c-b64eb56e2d88";
  await callOzon("/v1/order/create", { order_external_id: "TEST" }, { "Idempotency-Key": key });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[1].key, key);
});

test("never retries a creation request without a valid idempotency key", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; throw timeout(); });
  await assert.rejects(callOzon("/v1/order/create", {}));
  assert.equal(calls, 1);
});

test("does not retry a provider validation rejection", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return json({ message: "Invalid cutoff" }, 400);
  });
  await assert.rejects(callOzon("/v1/order/checkout", {}), error => error.status === 400);
  assert.equal(calls, 1);
});
