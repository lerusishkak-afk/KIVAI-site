import assert from "node:assert/strict";
import test from "node:test";
import { orderSchema } from "../src/validation.js";

const validOrder = {
  customer: {
    name: "Анна Смирнова",
    phone: "+7 999 000-00-00",
    email: "anna@example.ru"
  },
  quantity: 1,
  pickup_point: {
    id: "12345",
    address: "Санкт-Петербург, Московский проспект, 73к4",
    schedule: "Ежедневно, 09:00–21:00",
    lat: 59.8973,
    lng: 30.3202
  },
  terms_accepted: true,
  data_consent: true
};

test("accepts a complete calendar order", () => {
  const parsed = orderSchema.safeParse(validOrder);
  assert.equal(parsed.success, true);
});

test("rejects an order without accepted sale terms", () => {
  const parsed = orderSchema.safeParse({ ...validOrder, terms_accepted: false });
  assert.equal(parsed.success, false);
});

test("rejects an order without personal-data consent", () => {
  const parsed = orderSchema.safeParse({ ...validOrder, data_consent: false });
  assert.equal(parsed.success, false);
});

test("limits one checkout to one calendar", () => {
  const parsed = orderSchema.safeParse({ ...validOrder, quantity: 2 });
  assert.equal(parsed.success, false);
});
