import assert from "node:assert/strict";
import test from "node:test";
import { S3Client } from "@aws-sdk/client-s3";

process.env.S3_BUCKET = "test-orders";
process.env.S3_ACCESS_KEY_ID = "test-key";
process.env.S3_SECRET_ACCESS_KEY = "test-secret";
const storage = await import("../src/storage.js");

test("the public catalog contains Ozon locations only, without the private storage or order data", async t => {
  t.mock.method(S3Client.prototype, "send", async command => {
    if (command.constructor.name === "HeadBucketCommand") return {};
    if (command.constructor.name === "PutObjectCommand") throw Object.assign(new Error("exists"), { name: "PreconditionFailed" });
    assert.equal(command.input.Key, "catalog/pickup-points.json");
    return {
      LastModified: new Date("2026-12-10T12:00:00Z"),
      Body: { transformToString: async () => JSON.stringify([{
        id: "123", address: "Адрес из Ozon", lat: 59.9, lng: 30.3,
        shipmentMethodIds: [321], raw: { private: "must not leave the API" }
      }]) }
    };
  });
  await storage.initializeStorage();
  const catalog = storage.getPublicPickupCatalog();
  assert.equal(catalog.source, "ozon-delivery-api");
  assert.equal(catalog.updated_at, "2026-12-10T12:00:00.000Z");
  assert.equal(catalog.points[0].id, "123");
  assert.equal(catalog.points[0].address, "Адрес из Ozon");
  const serialized = JSON.stringify(catalog);
  for (const privateValue of ["test-orders", "test-key", "test-secret", "shipmentMethodIds", "must not leave the API"]) {
    assert.ok(!serialized.includes(privateValue));
  }
});
