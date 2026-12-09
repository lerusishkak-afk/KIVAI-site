import assert from "node:assert/strict";
import test from "node:test";
import { S3Client } from "@aws-sdk/client-s3";

process.env.S3_BUCKET = "test-orders";
process.env.S3_ACCESS_KEY_ID = "test-key";
process.env.S3_SECRET_ACCESS_KEY = "test-secret";
const storage = await import("../src/storage.js");
const number = "KIVAI-REFUND-101";
const orderKey = `orders/${number}.json`;

function fixture(t, status = "delivery_created") {
  const order = {
    number, status, quantity: 1, totalAmount: 2300, paymentId: "PD-REFUND-1",
    createdAt: new Date().toISOString(),
    ...(status !== "paid" ? { ozonOrderNumber: "OZON-TEST-1", ozonPostings: [{ posting_number: "POST-1" }] } : {})
  };
  const objects = new Map([
    [orderKey, order],
    ["state/stock.json", { version: 1, orders: { [number]: { status, quantity: 1, createdAt: order.createdAt, orderKey } } }]
  ]);
  const state = { failNextStockWrite: false };
  t.mock.method(S3Client.prototype, "send", async command => {
    const { Key, Body, IfNoneMatch } = command.input;
    switch (command.constructor.name) {
      case "GetObjectCommand": {
        if (!objects.has(Key)) throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
        return { Body: { transformToString: async () => JSON.stringify(objects.get(Key)) } };
      }
      case "PutObjectCommand": {
        if (IfNoneMatch === "*" && objects.has(Key)) throw Object.assign(new Error("exists"), { name: "PreconditionFailed" });
        if (Key === "state/stock.json" && state.failNextStockWrite) {
          state.failNextStockWrite = false;
          throw new Error("temporary S3 write failure");
        }
        objects.set(Key, JSON.parse(Body));
        return {};
      }
      case "DeleteObjectCommand": objects.delete(Key); return {};
      default: throw new Error(`Unexpected S3 command ${command.constructor.name}`);
    }
  });
  return { objects, state };
}

const confirmed = { payment_refunded: true, delivery_cancelled: true };

test("records an external refund once, releases stock and keeps payment and shipment history", async t => {
  fixture(t);
  assert.equal(await storage.countReservedCalendars(), 1);
  const order = await storage.recordOrderRefund(number, confirmed);
  assert.equal(order.status, "refunded");
  assert.equal(order.statusBeforeRefund, "delivery_created");
  assert.equal(order.paymentId, "PD-REFUND-1");
  assert.equal(order.ozonOrderNumber, "OZON-TEST-1");
  assert.equal(order.refundConfirmation.source, "admin_manual");
  assert.equal(await storage.countReservedCalendars(), 0);
  const repeated = await storage.recordOrderRefund(number, confirmed);
  assert.equal(repeated.refundRecordedAt, order.refundRecordedAt);
  assert.equal(await storage.countReservedCalendars(), 0);
});

test("requires actual booleans confirming external refund and Ozon cancellation", async t => {
  fixture(t);
  for (const confirmation of [{}, { payment_refunded: "true", delivery_cancelled: true }, { payment_refunded: true }]) {
    await assert.rejects(storage.recordOrderRefund(number, confirmation), error => error.status === 400);
  }
  assert.equal((await storage.getOrder(number)).status, "delivery_created");
  assert.equal(await storage.countReservedCalendars(), 1);
});

test("records a paid order refund without requiring a nonexistent Ozon cancellation", async t => {
  fixture(t, "paid");
  await storage.recordOrderRefund(number, { payment_refunded: true });
  assert.equal(await storage.countReservedCalendars(), 0);
});

test("does not put a shipped calendar back on sale through the pre-shipment refund action", async t => {
  fixture(t, "shipped");
  await assert.rejects(storage.recordOrderRefund(number, confirmed), error => error.status === 409);
  assert.equal(await storage.countReservedCalendars(), 1);
});

test("late payment returns, confirmations and shipment responses cannot reopen a refunded order", async t => {
  fixture(t);
  await storage.recordOrderRefund(number, confirmed);
  await storage.markOrderAwaitingReview(number);
  await storage.markOrderPaid(number, "PD-REFUND-1");
  await assert.rejects(storage.markOrderDeliveryCreated(number, { order_number: "LATE-1" }), error => error.status === 409);
  assert.equal((await storage.getOrder(number)).status, "refunded");
  assert.equal(await storage.countReservedCalendars(), 0);
});

test("a retry heals a stock-index failure without duplicating the refund", async t => {
  const { state } = fixture(t);
  state.failNextStockWrite = true;
  await assert.rejects(storage.recordOrderRefund(number, confirmed), /temporary S3/);
  const first = await storage.getOrder(number);
  assert.equal(first.status, "refunded");
  assert.equal(await storage.countReservedCalendars(), 1);
  const retry = await storage.recordOrderRefund(number, confirmed);
  assert.equal(retry.refundRecordedAt, first.refundRecordedAt);
  assert.equal(await storage.countReservedCalendars(), 0);
});

test("ordinary cancellation cannot release a paid calendar without a recorded refund", async t => {
  fixture(t, "paid");
  await assert.rejects(storage.cancelOrder(number), error => error.status === 409);
  assert.equal(await storage.countReservedCalendars(), 1);
});
