import assert from "node:assert/strict";
import test from "node:test";
import { previewFormImport } from "../src/form-import.js";

const number = "KIVAI-TEST-11111111-2222-4333-8444-555555555555";
const point = { id: "6910", address: "Россия, Санкт-Петербург, Московский проспект, 173", lat: 59.86, lng: 30.32, shipmentMethodIds: [9] };
const headers = ["Имя и фамилия", "Телефон, привязанный к Ozon", "E-mail", "Пункт выдачи Ozon — адрес", "ID пункта Ozon", "Номер заявки", "Дата обновления справочника ПВЗ", "Я принимаю публичную оферту и пользовательское соглашение KIVAI", "Я даю согласие на обработку персональных данных для оформления и доставки заказа согласно политике конфиденциальности KIVAI", "ID ответа", "Время отправки ответа"];
const values = ["Анна Тестовая", "+79990000001", "ANNA@example.com", point.address, point.id, number, "2026-12-09T19:40:23.000Z", "Да", "Да", "12345", "10.12.2026 19:20:35"];
const csv = (changes = {}, extra = []) => [headers, values.map((value, i) => Object.hasOwn(changes, i) ? changes[i] : value), ...extra].map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(";")).join("\n");
const preview = (text, existing = [], lookup = id => id === point.id ? point : null) => previewFormImport(text, existing, lookup, Date.parse("2026-12-10T18:00:00Z"));

test("imports actual form question titles, explicit Moscow time, canonical Ozon methods and no payment", () => {
  const result = preview(csv());
  assert.equal(result.ready.length, 1);
  const order = result.ready[0].order;
  assert.equal(order.status, "unpaid_request");
  assert.equal(order.customerEmail, "anna@example.com");
  assert.equal(order.createdAt, "2026-12-10T16:20:35.000Z");
  assert.equal(order.termsAcceptedAt, order.createdAt);
  assert.deepEqual(order.pickupPoint.shipmentMethodIds, [9]);
  assert.equal(order.paidAt, undefined);
  assert.equal(order.paymentId, undefined);
});

test("rejects missing consents, forged point/address, invalid contacts and unsafe order keys", () => {
  for (const changes of [{7:"Нет"}, {8:""}, {4:"999999999"}, {3:"Другой адрес"}, {1:"abc"}, {2:"bad"}, {5:"../../old-order"}, {10:"10.12.2026"}]) {
    const result = preview(csv(changes));
    assert.equal(result.ready.length, 0);
    assert.equal(result.rejected.length, 1);
  }
});

test("repeat CSV preserves an already paid or refunded order; changed details cannot overwrite it", () => {
  const order = preview(csv()).ready[0].order;
  for (const status of ["paid", "refunded"]) {
    const existing = [{...order, status, paymentId:"PD-1"}];
    assert.equal(preview(csv(), existing).duplicates.length, 1);
    assert.equal(preview(csv({0:"Другое имя"}), existing).rejected.length, 1);
    assert.equal(existing[0].status, status);
  }
});

test("duplicate rows import once and a source answer cannot receive a second order number", () => {
  const result = preview(csv({}, [values]));
  assert.equal(result.ready.length, 1);
  assert.equal(result.duplicates.length, 1);
  const existing = result.ready.map(item => item.order);
  assert.equal(preview(csv({5:number.replace("11111111", "99999999")}), existing).rejected.length, 1);
});

test("a Prodamus CSV cannot be imported as customer requests", () => {
  assert.throws(() => preview("Номер заказа;Сумма\nPD-1;2300"), /CSV ответов формы/);
});
