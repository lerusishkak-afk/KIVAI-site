import crypto from "node:crypto";
import { config } from "./config.js";

export function prodamusConfigured() {
  return Boolean((config.prodamus.paymentUrl && config.prodamus.secretKey) || config.prodamus.fixedPaymentUrl);
}

export function prodamusWebhookConfigured() {
  return Boolean(config.prodamus.secretKey);
}

function stringifyAndSort(value) {
  if (Array.isArray(value)) return value.map(stringifyAndSort);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = stringifyAndSort(value[key]);
      return result;
    }, {});
  }
  return String(value ?? "");
}

function flatten(value, prefix = "", output = {}) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => flatten(item, `${prefix}[${index}]`, output));
    return output;
  }
  if (value && typeof value === "object") {
    Object.keys(value).sort().forEach(key => {
      const next = prefix ? `${prefix}[${key}]` : key;
      flatten(value[key], next, output);
    });
    return output;
  }
  output[prefix] = String(value ?? "");
  return output;
}

export function signProdamusPayload(payload, secretKey = config.prodamus.secretKey) {
  const canonical = JSON.stringify(stringifyAndSort(payload)).replaceAll("/", "\\/");
  return crypto.createHmac("sha256", secretKey).update(canonical).digest("hex");
}

export function verifyProdamusPayload(payload, signature) {
  if (!signature || !config.prodamus.secretKey) return false;
  const expected = signProdamusPayload(payload);
  const actual = String(signature).toLowerCase();
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

export function buildPaymentUrl(order) {
  if (!prodamusConfigured()) return null;
  if (!config.prodamus.paymentUrl || !config.prodamus.secretKey) return config.prodamus.fixedPaymentUrl;
  const payload = {
    do: "pay",
    sys: config.prodamus.sys,
    order_id: order.number,
    customer_phone: order.customerPhone,
    customer_email: order.customerEmail,
    customer_extra: `Заказ ${order.number}. ПВЗ Ozon: ${order.pickupPoint.address}`,
    order_sum: order.totalAmount,
    currency: "rub",
    npd_income_type: "FROM_INDIVIDUAL",
    callbackType: "json",
    urlReturn: config.prodamus.returnUrl,
    urlSuccess: `${config.prodamus.successUrl}&order=${encodeURIComponent(order.number)}`,
    urlNotification: config.prodamus.webhookUrl,
    products: [
      {
        sku: "STORMBORN-CALENDAR-2027",
        name: "Календарь с доставкой",
        price: order.totalAmount,
        quantity: 1,
        type: "goods",
        paymentMethod: 1,
        paymentObject: 1
      }
    ]
  };
  const params = new URLSearchParams(flatten(payload));
  params.set("signature", signProdamusPayload(payload));
  return `${config.prodamus.paymentUrl.replace(/\/$/, "")}/?${params.toString()}`;
}

