import assert from "node:assert/strict";
import test from "node:test";
import { parseCsv, reconcileProdamusCsv } from "../src/reconcile.js";

const orders = [{
  number: "KIVAI-TEST-101",
  status: "awaiting_review",
  customerName: "Анна Смирнова",
  customerPhone: "+7 (999) 000-00-00",
  customerEmail: "anna@example.ru",
  totalAmount: 2300,
  createdAt: "2026-12-09T15:00:00.000Z"
}];

test("parses a semicolon-delimited Prodamus export", () => {
  const rows = parseCsv("Номер заказа;Продукт;Сумма;Почта;Телефон;Статус\nPD-1;Календарь с доставкой;2 300,00 ₽;anna@example.ru;+7 999 000-00-00;Оплачен");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].values["Номер заказа"], "PD-1");
});

test("matches a paid calendar row to the site order", () => {
  const csv = "Номер заказа;Продукт;Сумма;Почта;Телефон;Статус;Дата создания\nPD-1;Календарь с доставкой;2 300,00 ₽;ANNA@example.ru;+7 999 000-00-00;Оплачен;09.12.2026 18:05";
  const result = reconcileProdamusCsv(csv, orders);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].orderNumber, "KIVAI-TEST-101");
  assert.equal(result.matches[0].paymentId, "PD-1");
});

test("ignores rows for the KIVAI subscription product", () => {
  const csv = "Номер заказа;Продукт;Сумма;Почта;Статус\nPD-2;Подписка на 1 месяц;550,00 ₽;anna@example.ru;Оплачен";
  const result = reconcileProdamusCsv(csv, orders);
  assert.equal(result.matches.length, 0);
  assert.equal(result.ignored.length, 1);
});

test("does not treat an unpaid calendar order as a payment", () => {
  const csv = "Номер заказа;Продукт;Сумма;Почта;Телефон;Статус\nPD-3;Календарь с доставкой;2300;anna@example.ru;+79990000000;Ожидает оплаты";
  const result = reconcileProdamusCsv(csv, orders);
  assert.equal(result.matches.length, 0);
  assert.equal(result.ignored.length, 1);
});

test("rejects negative and missing payment statuses", () => {
  for (const status of ["Не оплачен", "unpaid", "Оплачен, возвращён", ""]) {
    const csv = `Номер заказа;Продукт;Сумма;Почта;Статус\nPD-4;Календарь с доставкой;2300;anna@example.ru;${status}`;
    assert.equal(reconcileProdamusCsv(csv, orders).matches.length, 0);
  }
});

test("does not confirm payment without an amount", () => {
  const csv = "Номер заказа;Продукт;Почта;Статус\nPD-5;Календарь с доставкой;anna@example.ru;Оплачен";
  assert.equal(reconcileProdamusCsv(csv, orders).matches.length, 0);
});

test("an old refunded payment cannot be matched to a later order from the same buyer", () => {
  const csv = "Номер заказа;Продукт;Сумма;Почта;Статус\nPD-REFUNDED;Календарь с доставкой;2300;anna@example.ru;Оплачен";
  const result = reconcileProdamusCsv(csv, [
    { ...orders[0], status: "refunded", paymentId: "PD-REFUNDED" },
    { ...orders[0], number: "KIVAI-NEW-102" }
  ]);
  assert.equal(result.matches.length, 0);
  assert.equal(result.ignored.length, 1);
});

test("a previously assigned payment stays with its original order, even after a new form submission", () => {
  const csv = "Номер заказа;Продукт;Сумма;Почта;Статус\nPD-OLD;Календарь с доставкой;2300;anna@example.ru;Оплачен";
  const result = reconcileProdamusCsv(csv, [
    {...orders[0], status:"paid",paymentId:"PD-OLD"},
    {...orders[0], number:"KIVAI-NEW-102",status:"unpaid_request",source:"yandex_forms"}
  ]);
  assert.equal(result.matches.length,1);
  assert.equal(result.matches[0].orderNumber,orders[0].number);
  assert.equal(result.matches[0].alreadyConfirmed,true);
});

test("duplicate payment rows do not confirm two different customer requests", () => {
  const row = "PD-1;Календарь с доставкой;2300;anna@example.ru;Оплачен";
  const result = reconcileProdamusCsv(`Номер заказа;Продукт;Сумма;Почта;Статус\n${row}\n${row}`,orders);
  assert.equal(result.matches.length,1);
  assert.equal(result.ignored.length,1);
});

