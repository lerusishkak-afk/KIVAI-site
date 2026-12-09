import assert from "node:assert/strict";
import test from "node:test";
import { normalizeOzonPhone } from "../src/ozon.js";

test("normalizes a Russian local mobile number for Ozon", () => {
  assert.equal(normalizeOzonPhone("999 000-00-00"), "+79990000000");
});

test("replaces the Russian domestic prefix with +7", () => {
  assert.equal(normalizeOzonPhone("8 (999) 000-00-00"), "+79990000000");
});

test("keeps an international country code", () => {
  assert.equal(normalizeOzonPhone("+372 5555 5555"), "+37255555555");
});

test("rejects an incomplete phone number", () => {
  assert.throws(() => normalizeOzonPhone("12345"), /Invalid customer phone number/);
});
