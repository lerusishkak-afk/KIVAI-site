import assert from "node:assert/strict";
import test from "node:test";
import { describeOzonError, extractOzonPickupPoints, normalizeOzonPhone } from "../src/ozon.js";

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

test("normalizes pickup points returned by Ozon", () => {
  const points = extractOzonPickupPoints({
    result: {
      points: [{
        map_point_id: 1292537,
        address: { full_address: "Санкт-Петербург, Невский проспект, 1", city: "Санкт-Петербург" },
        coordinates: { latitude: 59.936, longitude: 30.315 },
        working_hours: "Ежедневно, 09:00–21:00"
      }]
    }
  });

  assert.equal(points.length, 1);
  assert.equal(points[0].id, "1292537");
  assert.equal(points[0].city, "Санкт-Петербург");
  assert.equal(points[0].lng, 30.315);
});

test("drops unusable pickup points without coordinates", () => {
  const points = extractOzonPickupPoints({ points: [{ id: 1, address: "Москва" }] });
  assert.deepEqual(points, []);
});

test("keeps Ozon validation reasons visible to the administrator", () => {
  const error = Object.assign(new Error("Ozon checkout failed"), {
    providerCode: "DeliveryPointNotFound", providerMessage: "Пункт выдачи недоступен"
  });
  assert.match(describeOzonError(error), /DeliveryPointNotFound/);
  assert.match(describeOzonError(error), /Пункт выдачи недоступен/);
});

test("distinguishes a network timeout from an Ozon rejection", () => {
  const error = Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
  assert.match(describeOzonError(error), /Проверьте кабинет Ozon перед повторной попыткой/);
});
