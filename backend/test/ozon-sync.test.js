import assert from "node:assert/strict";
import test from "node:test";

process.env.OZON_CLIENT_ID = "test-client";
process.env.OZON_CLIENT_SECRET = "test-secret";
const { fetchOzonPickupPoints, fetchOzonPointDetails } = await import("../src/ozon.js");

test("syncs every point while respecting the live API batch limit", async t => {
  const batches = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(options.body);
    let data;
    if (path === "/oauth/token") data = { access_token: "test", expires_in: 3600 };
    else if (path === "/v1/delivery-point/list") data = {
      delivery_points: Array.from({ length: 201 }, (_, i) => ({ delivery_point_id: i + 1, shipment_method_ids: [123] })),
      next_cursor: null
    };
    else {
      assert.equal(path, "/v1/delivery-point/info");
      assert.ok(body.delivery_point_ids.length <= 100);
      batches.push(body.delivery_point_ids.length);
      data = { delivery_points: body.delivery_point_ids.map(id => ({
        delivery_point_id: id, is_active: true, full_address: `Адрес ${id}`,
        coordinates: { latitude: 59.9, longitude: 30.3 }, schedule: [],
        unused_provider_data: "must not be retained"
      })) };
    }
    return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  });
  const points = await fetchOzonPickupPoints();
  assert.deepEqual(batches, [100, 100, 1]);
  assert.equal(points.length, 201);
  assert.deepEqual(points[200].shipmentMethodIds, [123]);
  assert.equal(points[0].unused_provider_data, undefined);
});

test("skips only points explicitly reported deleted by Ozon", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body.delivery_point_ids);
    return calls.length === 1
      ? new Response(JSON.stringify({ message: "Не найдены пункты выдачи: 2." }), { status: 404 })
      : new Response(JSON.stringify({ delivery_points: [{ delivery_point_id: 1 }] }), { status: 200 });
  });
  const result = await fetchOzonPointDetails([1, 2]);
  assert.deepEqual(calls, [[1, 2], [1]]);
  assert.equal(result.delivery_points.length, 1);
});
