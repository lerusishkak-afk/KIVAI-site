import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { buildPaymentUrl, signProdamusPayload } from "../src/prodamus.js";

test("signs recursively sorted string values using the Prodamus algorithm", () => {
  const secret = "test-secret";
  const payload = {
    urlSuccess: "https://kivaiprod.ru/calendar/",
    products: [{ quantity: 1, name: "Календарь", price: 2300 }],
    do: "pay"
  };
  const canonical = "{\"do\":\"pay\",\"products\":[{\"name\":\"Календарь\",\"price\":\"2300\",\"quantity\":\"1\"}],\"urlSuccess\":\"https:\\/\\/kivaiprod.ru\\/calendar\\/\"}";
  const expected = crypto.createHmac("sha256", secret).update(canonical).digest("hex");
  assert.equal(signProdamusPayload(payload, secret), expected);
});

test("signature does not depend on object key order", () => {
  const secret = "test-secret";
  const left = { b: { d: 2, c: 1 }, a: "x" };
  const right = { a: "x", b: { c: 1, d: 2 } };
  assert.equal(signProdamusPayload(left, secret), signProdamusPayload(right, secret));
});

test("uses the configured fixed Prodamus link until signed checkout is enabled", () => {
  const url = buildPaymentUrl({});
  assert.equal(url, "https://link.payform.ru/?paymentLinkId=432cf1ce-ac0c-474f-aa58-3b1f947ebdfb");
});
