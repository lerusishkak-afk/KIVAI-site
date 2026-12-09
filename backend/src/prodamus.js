import crypto from "node:crypto";
import { config } from "./config.js";

export function prodamusConfigured() {
  return Boolean(config.prodamus.paymentUrl && config.prodamus.secretKey);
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

export function signProdamusPayload(payload) {
  const canonical = new URLSearchParams(flatten(payload)).toString();
  return crypto.createHmac("sha256", config.prodamus.secretKey).update(canonical).digest("hex");
}

export function buildPaymentUrl(order) {
  if (!prodamusConfigured()) return null;
  const payload = {
    order_id: order.number,
    customer_name: order.customerName,
    customer_phone: order.customerPhone,
    customer_email: order.customerEmail,
    sum: order.totalAmount,
    currency: "rub",
    urlSuccess: `${config.prodamus.successUrl}&order=${encodeURIComponent(order.number)}`,
    urlNotification: config.prodamus.webhookUrl,
    products: [
      {
        name: "Авторский календарь KIVAI, A5",
        price: order.productAmount / order.quantity,
        quantity: order.quantity,
        sum: order.productAmount
      },
      {
        name: "Доставка в пункт выдачи Ozon",
        price: order.deliveryAmount,
        quantity: 1,
        sum: order.deliveryAmount
      }
    ]
  };
  const params = new URLSearchParams(flatten(payload));
  params.set("signature", signProdamusPayload(payload));
  return `${config.prodamus.paymentUrl.replace(/\/$/, "")}/?${params.toString()}`;
}

