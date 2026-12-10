import crypto from "node:crypto";
import { parseCsv } from "./reconcile.js";
import { orderSchema } from "./validation.js";
import { config } from "./config.js";

const normalize = value => String(value || "").toLocaleLowerCase("ru-RU").replaceAll("ё", "е").replace(/[^a-zа-я0-9]/g, "");
const columns = {
  name: ["customer_name", "Имя и фамилия"],
  phone: ["customer_phone", "Телефон, привязанный к Ozon"],
  email: ["customer_email", "E-mail"],
  address: ["pickup_address", "Пункт выдачи Ozon — адрес"],
  pointId: ["pickup_id", "ID пункта Ozon"],
  number: ["order_number", "Номер заявки"],
  catalogAt: ["catalog_updated_at", "Дата обновления справочника ПВЗ"],
  terms: ["terms_accepted", "Я принимаю публичную оферту и пользовательское соглашение KIVAI"],
  consent: ["data_consent", "Я даю согласие на обработку персональных данных для оформления и доставки заказа согласно политике конфиденциальности KIVAI"],
  answerId: ["ID ответа"],
  submittedAt: ["Время отправки ответа", "Отправка ответа"]
};
const accepted = value => /^(да|true|1)$/i.test(String(value || "").trim());

function submissionTime(value) {
  const text = String(value || "").trim();
  const ru = text.match(/^(\d{2})\.(\d{2})\.(\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  const iso = ru ? `${ru[3]}-${ru[2]}-${ru[1]}T${ru[4]}:${ru[5]}:${ru[6] || "00"}+03:00` : text;
  // Never interpret a timestamp using the server's local timezone.
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(iso)) return null;
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export function sameImportedRequest(left, right) {
  return left.source === "yandex_forms" && left.sourceAnswerId === right.sourceAnswerId
    && left.customerName === right.customerName && left.customerPhone === right.customerPhone
    && left.customerEmail === right.customerEmail && String(left.pickupPoint?.id) === String(right.pickupPoint?.id)
    && left.pickupPoint?.address === right.pickupPoint?.address;
}

export function previewFormImport(csv, existingOrders, findPoint, now = Date.now()) {
  const rows = parseCsv(csv);
  if (!rows.length || rows.length > 1000) throw new Error("Выгрузите от 1 до 1000 ответов в CSV.");
  const headers = Object.keys(rows[0].values);
  const mapping = Object.fromEntries(Object.entries(columns).map(([field, aliases]) => [field,
    headers.find(header => aliases.some(alias => {
      const actual = normalize(header), expected = normalize(alias);
      return actual === expected || (actual.startsWith(expected) && /^\d+$/.test(actual.slice(expected.length)));
    }))
  ]));
  if (Object.values(mapping).some(header => !header)) {
    throw new Error("Нужен CSV ответов формы предзаказа со всеми вопросами, ID ответа и временем отправки ответа.");
  }
  const existing = new Map(existingOrders.map(order => [order.number, order]));
  const answerIds = new Set(existingOrders.filter(order => order.source === "yandex_forms").map(order => order.sourceAnswerId));
  const ready = [], duplicates = [], rejected = [];
  for (const row of rows) {
    const read = field => String(row.values[mapping[field]] || "").trim();
    const number = read("number");
    try {
      if (!/^KIVAI-(?:TEST-)?[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.test(number)) throw new Error("Неверный номер заявки");
      if (!/^\d{1,20}$/.test(read("answerId"))) throw new Error("Нет ID ответа Яндекс Формы");
      const createdAt = submissionTime(read("submittedAt"));
      if (!createdAt || Date.parse(createdAt) > now + 5 * 60_000) throw new Error("Не удалось определить время отправки (МСК)");
      if (!accepted(read("terms")) || !accepted(read("consent"))) throw new Error("Нет обеих отметок согласия");
      const phone = read("phone").replace(/\D/g, "").replace(/^8(?=\d{10}$)/, "7");
      if (!/^7\d{10}$/.test(phone)) throw new Error("Неверный российский номер телефона");
      const point = findPoint(read("pointId"));
      if (!point) throw new Error("ПВЗ больше недоступен. Свяжитесь с покупателем для выбора другого пункта");
      if (normalize(point.address) !== normalize(read("address"))) throw new Error("Адрес ПВЗ изменился. Проверьте его с покупателем");
      const parsed = orderSchema.safeParse({
        customer: { name: read("name"), phone: `+${phone}`, email: read("email").toLowerCase() },
        quantity: 1, pickup_point: point, terms_accepted: true, data_consent: true
      });
      if (!parsed.success) throw new Error("Проверьте имя, e-mail и сведения ПВЗ");
      const order = {
        id: crypto.randomUUID(), number: number.toUpperCase(), source: "yandex_forms",
        sourceFormId: "6b1acdb990290280bc7604ec", sourceAnswerId: read("answerId"),
        customerName: parsed.data.customer.name, customerPhone: parsed.data.customer.phone,
        customerEmail: parsed.data.customer.email, quantity: 1,
        productAmount: config.productPrice, deliveryAmount: config.deliveryPrice,
        totalAmount: config.productPrice + config.deliveryPrice,
        pickupPoint: { id: String(point.id), address: point.address, schedule: point.schedule || "",
          lat: point.lat, lng: point.lng, shipmentMethodIds: point.shipmentMethodIds || [] },
        createdAt, termsAcceptedAt: createdAt, dataConsentAt: createdAt,
        catalogSnapshotAt: read("catalogAt"), status: "unpaid_request", legalRevision: "2026-12-09"
      };
      const prior = existing.get(order.number);
      if (prior) {
        if (!sameImportedRequest(prior, order)) throw new Error("Номер уже существует с другими данными. Заказ не изменён");
        duplicates.push({ rowNumber: row.rowNumber, orderNumber: order.number });
        continue;
      }
      if (answerIds.has(order.sourceAnswerId)) throw new Error("ID ответа уже связан с другой заявкой");
      ready.push({ rowNumber: row.rowNumber, order });
      existing.set(order.number, order);
      answerIds.add(order.sourceAnswerId);
    } catch (error) {
      rejected.push({ rowNumber: row.rowNumber, orderNumber: number, reason: error.message });
    }
  }
  return { totalRows: rows.length, ready, duplicates, rejected };
}
