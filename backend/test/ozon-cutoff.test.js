import assert from "node:assert/strict";
import test from "node:test";

process.env.OZON_CLIENT_ID = "test-client";
process.env.OZON_CLIENT_SECRET = "test-secret";
const { validateShipmentCutoff, createOzonOrder } = await import("../src/ozon.js");

test("rejects past, missing and timezone-less shipment times", () => {
  const now = Date.parse("2026-12-09T19:00:00Z");
  for (const value of [undefined, "2026-12-09T18:00:00Z", "2026-12-10T12:00", "invalid"]) {
    assert.throws(() => validateShipmentCutoff(value, now));
  }
});

test("converts an explicit Moscow shipment time to UTC", () => {
  const now = Date.parse("2026-12-09T19:00:00Z");
  assert.equal(validateShipmentCutoff("2026-12-20T12:00:00+03:00", now), "2026-12-20T09:00:00.000Z");
});

test("uses the chosen future shipment time even if checkout returns a past cutoff", async t => {
  const planned = new Date(Date.now() + 4 * 24 * 60 * 60_000).toISOString();
  const paths = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(options.body);
    paths.push(path);
    let response;
    if (path === "/oauth/token") response = { access_token: "test", expires_in: 3600 };
    else {
      assert.equal(body.postings[0].cutoff_at, planned);
      if (path === "/v1/order/checkout") response = {
        results: [{ request_id: 1, posting: { cutoff_at: "2000-01-01T00:00:00Z" } }]
      };
      else {
        assert.equal(path, "/v1/order/create");
        assert.equal(options.headers["Idempotency-Key"], "b165219f-243a-4b79-8f6c-b64eb56e2d88");
        response = { order_number: "OZON-TEST", postings: [{ posting_number: "TEST-1" }] };
      }
    }
    return new Response(JSON.stringify(response), { status: 200 });
  });
  const result = await createOzonOrder({
    id: "b165219f-243a-4b79-8f6c-b64eb56e2d88", number: "KIVAI-TEST-1", productAmount: 2000,
    customerName: "Тест", customerPhone: "+79990000000", pickupPoint: { id: "100", shipmentMethodIds: [123] }
  }, planned);
  assert.equal(result.order_number, "OZON-TEST");
  assert.deepEqual(paths, ["/oauth/token", "/v1/order/checkout", "/v1/order/create"]);
});
