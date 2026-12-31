import crypto from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { config } from "./config.js";
import { sameImportedRequest } from "./form-import.js";

const STOCK_KEY = "state/stock.json";
const LOCK_KEY = "locks/stock.json";
const POINTS_KEY = "catalog/pickup-points.json";
const ORDER_PREFIX = "orders/";
const LOCK_TTL_MS = 20_000;
const LOCK_WAIT_MS = 8_000;

let pickupPoints = [];
let pickupPointsUpdatedAt = 0;

export class SoldOutError extends Error {
  constructor() {
    super("Тираж закончился. Новые заказы закрыты.");
    this.name = "SoldOutError";
  }
}

export class OrderStateError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.name = "OrderStateError";
    this.status = status;
  }
}

export function storageConfigured() {
  return Boolean(
    config.storage.bucket
      && config.storage.accessKeyId
      && config.storage.secretAccessKey
  );
}

const client = storageConfigured()
  ? new S3Client({
      endpoint: config.storage.endpoint,
      region: config.storage.region,
      credentials: {
        accessKeyId: config.storage.accessKeyId,
        secretAccessKey: config.storage.secretAccessKey
      }
    })
  : null;

const bucketInput = key => ({ Bucket: config.storage.bucket, Key: key });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isMissing(error) {
  return error?.name === "NoSuchKey"
    || error?.name === "NotFound"
    || error?.$metadata?.httpStatusCode === 404;
}

function isPreconditionFailed(error) {
  return error?.name === "PreconditionFailed"
    || error?.$metadata?.httpStatusCode === 412;
}

async function bodyToString(body) {
  if (!body) return "";
  if (typeof body.transformToString === "function") return body.transformToString();
  const chunks = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function getJson(key, fallback = null) {
  if (!client) return fallback;
  try {
    const result = await client.send(new GetObjectCommand(bucketInput(key)));
    if (key === POINTS_KEY && result.LastModified) {
      pickupPointsUpdatedAt = Date.parse(result.LastModified) || 0;
    }
    const text = await bodyToString(result.Body);
    return text ? JSON.parse(text) : fallback;
  } catch (error) {
    if (isMissing(error)) return fallback;
    throw error;
  }
}

async function putJson(key, value, options = {}) {
  if (!client) throw new Error("S3 storage is not configured");
  return client.send(new PutObjectCommand({
    ...bucketInput(key),
    Body: JSON.stringify(value),
    ContentType: "application/json; charset=utf-8",
    ...options
  }));
}

async function deleteObject(key) {
  if (!client) return;
  await client.send(new DeleteObjectCommand(bucketInput(key)));
}

function freshState() {
  return { version: 1, updatedAt: new Date().toISOString(), orders: {} };
}

function isReserved(summary, now = Date.now()) {
  if (!summary) return false;
  if (["awaiting_review", "paid", "delivery_created", "ready_for_shipping", "shipped"].includes(summary.status)) return true;
  if (summary.status !== "pending_payment") return false;
  const createdAt = Date.parse(summary.createdAt || "");
  return Number.isFinite(createdAt)
    && createdAt > now - config.reservationMinutes * 60_000;
}

function stateSummary(order, orderKey) {
  return {
    status: order.status,
    createdAt: order.createdAt,
    quantity: Number(order.quantity) || 1,
    orderKey
  };
}

function normalizeState(value) {
  if (!value || typeof value !== "object") return freshState();
  return {
    version: 1,
    updatedAt: value.updatedAt || new Date().toISOString(),
    orders: value.orders && typeof value.orders === "object" ? value.orders : {}
  };
}

async function readState() {
  return normalizeState(await getJson(STOCK_KEY, freshState()));
}

async function writeState(state) {
  state.updatedAt = new Date().toISOString();
  await putJson(STOCK_KEY, state);
}

async function acquireStockLock() {
  const token = crypto.randomUUID();
  const deadline = Date.now() + LOCK_WAIT_MS;

  while (Date.now() < deadline) {
    const lock = {
      token,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + LOCK_TTL_MS).toISOString()
    };
    try {
      await putJson(LOCK_KEY, lock, { IfNoneMatch: "*" });
      return token;
    } catch (error) {
      if (!isPreconditionFailed(error)) throw error;
      const current = await getJson(LOCK_KEY, null);
      if (current && Date.parse(current.expiresAt || "") < Date.now()) {
        await deleteObject(LOCK_KEY).catch(() => {});
      }
      await sleep(70 + crypto.randomInt(0, 80));
    }
  }
  throw new Error("Не удалось заблокировать остаток. Повторите ещё раз.");
}

async function releaseStockLock(token) {
  const current = await getJson(LOCK_KEY, null).catch(() => null);
  if (current?.token === token) await deleteObject(LOCK_KEY).catch(() => {});
}

async function withStockLock(callback) {
  const token = await acquireStockLock();
  try {
    return await callback();
  } finally {
    await releaseStockLock(token);
  }
}


// One-off recovery of the 2026-12-31 shipment batch cancelled by the merchant.
// Only pair digests are kept in source. No customer information or raw order IDs.
const cancelledPairDigests = new Set([
  "05a15e94a868b5a2fe30223419aa26977c2f2386df5b003116b432fa7ce89d87",
  "2115e3e452e881bce8a9e2e42f5d1ba58a76feeee9131baff9ca092d9b9a14de",
  "21dae84d42bbe81092a5d5e01db28ac4781fa800c11890305f742b071480193b",
  "24be1ce64ff22fa3720a909bc4c993299dca371dbfade54acc088d6edb0510f7",
  "3dc090f47daab5a37b5ec07602529281ef9d346a93306608c507a860d75a94a5",
  "3e385c0d39143eea5e1f929ea94e3dded079a09860858ffbedf849b5e4c30af8",
  "45b15b3b7d05b6bea96579dd5610d608f5e8c5be08cc4044ba3cc2c3e75bd64a",
  "4b8a3046cd49c6c34903f3b7386a0c85c2bfabca3291fce1fd26cbdd77ae7606",
  "4ca8114d5c1c42c97a73615eba419d39e8eae1467ba945ae3722f86d18d8c15c",
  "50571af8d8bfc3d89b36aecf007afc05ec8dcfbfe6b62d732d363f288a395fa0",
  "516c3b6ce8f0140d6b355fc2ba23e5f4d42a20948c9c405192bacc492d7f2ced",
  "54b3cc90cc7dea785c18763a3f70456d523af659a3efb9f609fe968ff2afe742",
  "5e233ad31eccd8c0e427b14d4559544e9fe0d445a723672906133d4cad43ad48",
  "695cd604e0f03f043e700a30ee57b84f18f3d1c3e9499bdc6af97f95109a6ad9",
  "756f3e755ef97a2f0d481fa910b256cb4578ee9d75b1eeb77cae7c13dcb8bda6",
  "7b05a905ebeb23f40fc185d64a6c7480e805754c9c135a057b0993bba7425a50",
  "7fd28c5f75cf63cfe9e6af86a6164432508019f717943cc07f8f715266ae1b30",
  "8d10fb88dd79da8e8065db32b1c0a226fa68c83cace764561b88060b5974eb58",
  "8eff2dd0fb016c299936eae8e71c6281c53f5c5d928b25edc6424e115163c34c",
  "9899ac2df501deaa434ba31f47c8f759b43e493bf462ebb7d60a0ba68a7d2030",
  "a44d548b43fec956069e80f640f174effda1d009712106b97b6f8171ac384026",
  "af620b448e7c694ae05e47f4b9b0ca7d137c3e210778aacc2fef4abc7c9d8bd2",
  "b30f273426d40deba5b2c66bc571d36ebd9f1b25d6845690ea0dbd5bf3421804",
  "bc73e317231f2c9e6a75697b446d6a05419da0738d8df929fbb10e92dba84b53",
  "d9b6a5d28cb5a98ebc169bea8d6daa91f229fa060a1c37fd14dd1d0f68ad8d22",
  "ed2908297019c756236d8f743f6024cc0a033b003c833558b5c7bd2e268aa235",
  "f7b5903a59c482cfe9ed6f5392f0fff44064ba0b8b5661b6180916fb15ffa212"
]);
function stageCancelledCalendar(order, now) {
  if (!order || order.status !== "delivery_created" || !order.paidAt ||
      order.quantity !== 1 || !order.ozonOrderNumber || order.reissue ||
      now >= Date.parse("2026-12-31T17:00:00+03:00")) return null;
  const digest = crypto.createHash("sha256")
    .update(order.number + "|" + order.ozonOrderNumber).digest("hex");
  if (!cancelledPairDigests.has(digest)) return null;
  const at = new Date(now).toISOString();
  return {
    ...order,
    cancelledDeliveries: [...(order.cancelledDeliveries || []), {
      orderNumber: order.ozonOrderNumber, postings: order.ozonPostings,
      plannedAt: order.shippingPlannedAt, recordedAt: at,
      reason: "Merchant cancelled in Ozon before parcel size correction"
    }],
    ozonOrderNumber: null, ozonPostings: [], shippingPlannedAt: null,
    status: "paid", updatedAt: at,
    reissue: {
      key: crypto.randomUUID(), externalId: order.number + "-R1",
      parcel: {lengthMm:280, widthMm:170, heightMm:20, weightG:272}
    }
  };
}

async function restoreCancelledCalendars() {
  if (Date.now() >= Date.parse("2026-12-31T17:00:00+03:00")) return;
  const orders = await listOrders();
  for (const item of orders) {
    if (!stageCancelledCalendar(item, Date.now())) continue;
    await withStockLock(async () => {
      const key = ORDER_PREFIX + item.number + ".json";
      const current = await getJson(key, null);
      const next = stageCancelledCalendar(current, Date.now());
      if (!next) return;
      const state = await readState();
      if (state.orders[item.number]?.status !== "delivery_created") return;
      await putJson(key, next);
      state.orders[item.number] = stateSummary(next, key);
      await writeState(state);
    });
  }
}

export async function initializeStorage() {
  if (!client) return;
  await client.send(new HeadBucketCommand({ Bucket: config.storage.bucket }));
  try {
    await putJson(STOCK_KEY, freshState(), { IfNoneMatch: "*" });
  } catch (error) {
    if (!isPreconditionFailed(error)) throw error;
  }
  await restoreCancelledCalendars();
  pickupPoints = await getJson(POINTS_KEY, []);
  if (!Array.isArray(pickupPoints)) pickupPoints = [];
}

export async function countReservedCalendars() {
  if (!client) return 0;
  const state = await readState();
  return Object.values(state.orders)
    .filter(order => isReserved(order))
    .reduce((total, order) => total + (Number(order.quantity) || 1), 0);
}

export async function createOrderRecord(order) {
  if (!client) throw new Error("S3 storage is not configured");
  return withStockLock(async () => {
    const state = await readState();
    const now = Date.now();

    for (const summary of Object.values(state.orders)) {
      if (summary.status === "pending_payment" && !isReserved(summary, now)) {
        summary.status = "expired";
      }
    }

    const reserved = Object.values(state.orders)
      .filter(summary => isReserved(summary, now))
      .reduce((total, summary) => total + (Number(summary.quantity) || 1), 0);
    if (reserved + order.quantity > config.saleLimit) throw new SoldOutError();

    const storedOrder = {
      ...order,
      status: "pending_payment",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      legalRevision: "2026-12-09"
    };
    const orderKey = `${ORDER_PREFIX}${order.number}.json`;
    await putJson(orderKey, storedOrder, { IfNoneMatch: "*" });

    state.orders[order.number] = stateSummary(storedOrder, orderKey);

    try {
      await writeState(state);
    } catch (error) {
      await deleteObject(orderKey).catch(() => {});
      throw error;
    }

    return {
      order: storedOrder,
      remaining: Math.max(0, config.saleLimit - reserved - order.quantity)
    };
  });
}

export async function getOrder(orderNumber) {
  return getJson(`${ORDER_PREFIX}${orderNumber}.json`, null);
}

// Form submissions are durable requests, not evidence of payment or a stock hold.
export async function importFormOrderRecord(order) {
  if (!client) throw new Error("S3 storage is not configured");
  return withStockLock(async () => {
    const key = `${ORDER_PREFIX}${order.number}.json`;
    const existing = await getJson(key, null);
    if (existing && !sameImportedRequest(existing, order)) {
      throw new OrderStateError("Заявка уже существует с другими данными. Заказ не изменён.");
    }
    if (!existing && (await listOrders()).some(item => item.source === "yandex_forms" && item.sourceAnswerId === order.sourceAnswerId)) {
      throw new OrderStateError("ID ответа уже связан с другой заявкой.");
    }
    const stored = existing || { ...order, status: "unpaid_request", updatedAt: new Date().toISOString() };
    if (!existing) await putJson(key, stored, { IfNoneMatch: "*" });
    const state = await readState();
    // Also repairs an interrupted index write, without resetting paid/refunded status.
    state.orders[stored.number] = stateSummary(stored, key);
    await writeState(state);
    return { order: stored, existing: Boolean(existing) };
  });
}

export async function listOrders() {
  const keys = await listOrderKeys();
  const orders = (await Promise.all(keys.map(key => getJson(key, null)))).filter(Boolean);
  return orders.sort((left, right) => Date.parse(right.createdAt || 0) - Date.parse(left.createdAt || 0));
}

export async function markOrderAwaitingReview(orderNumber) {
  return withStockLock(async () => {
    const orderKey = `${ORDER_PREFIX}${orderNumber}.json`;
    const order = await getJson(orderKey, null);
    if (!order) return null;

    if (["pending_payment", "expired"].includes(order.status)) {
      order.status = "awaiting_review";
      order.paymentReturnedAt = order.paymentReturnedAt || new Date().toISOString();
      order.updatedAt = new Date().toISOString();
      await putJson(orderKey, order);
    }

    const state = await readState();
    state.orders[orderNumber] = stateSummary(order, orderKey);
    await writeState(state);
    return order;
  });
}

export async function markOrderPaid(orderNumber, paymentId = null) {
  return withStockLock(async () => {
    const orderKey = `${ORDER_PREFIX}${orderNumber}.json`;
    const order = await getJson(orderKey, null);
    if (!order) return null;

    if (!["paid", "delivery_created", "ready_for_shipping", "shipped", "cancelled", "refunded"].includes(order.status)) {
      if (order.source === "yandex_forms") {
        if (!paymentId) throw new OrderStateError("Для подтверждения нужен номер платежа из Prodamus.", 400);
        const other = (await listOrders()).find(item => item.number !== orderNumber && String(item.paymentId || "") === String(paymentId));
        if (other) throw new OrderStateError("Этот платёж уже связан с другим заказом. Проверьте сверку.");
      }
      order.status = "paid";
      order.paymentId = paymentId || order.paymentId || null;
      order.paidAt = order.paidAt || new Date().toISOString();
      order.updatedAt = new Date().toISOString();
      await putJson(orderKey, order);
    }

    const state = await readState();
    state.orders[orderNumber] = stateSummary(order, orderKey);
    await writeState(state);
    return order;
  });
}

export async function cancelOrder(orderNumber) {
  return withStockLock(async () => {
    const orderKey = `${ORDER_PREFIX}${orderNumber}.json`;
    const order = await getJson(orderKey, null);
    if (!order) return null;
    if (["paid", "delivery_created", "ready_for_shipping", "shipped", "refunded"].includes(order.status)) {
      throw new OrderStateError("Для оплаченного заказа сначала оформите возврат денег и зафиксируйте его отдельной кнопкой.");
    }

    order.status = "cancelled";
    order.cancelledAt = order.cancelledAt || new Date().toISOString();
    order.updatedAt = new Date().toISOString();
    await putJson(orderKey, order);

    const state = await readState();
    state.orders[orderNumber] = stateSummary(order, orderKey);
    await writeState(state);
    return order;
  });
}

export async function recordOrderRefund(orderNumber, confirmations = {}) {
  return withStockLock(async () => {
    const orderKey = `${ORDER_PREFIX}${orderNumber}.json`;
    const order = await getJson(orderKey, null);
    if (!order) return null;
    if (confirmations.payment_refunded !== true) {
      throw new OrderStateError("Подтвердите, что деньги уже возвращены через Prodamus.", 400);
    }
    if (order.ozonOrderNumber && confirmations.delivery_cancelled !== true) {
      throw new OrderStateError("Сначала отмените отправление в Ozon и подтвердите отмену.", 400);
    }
    if (!["paid", "delivery_created", "ready_for_shipping", "refunded"].includes(order.status)) {
      throw new OrderStateError("Здесь можно закрыть только оплаченный заказ, ещё не отправленный покупателю.");
    }
    if (order.status !== "refunded") {
      const now = new Date().toISOString();
      order.statusBeforeRefund = order.status;
      order.status = "refunded";
      order.refundRecordedAt = now;
      order.refundConfirmation = {
        paymentRefunded: true,
        deliveryCancelled: Boolean(order.ozonOrderNumber),
        source: "admin_manual",
        recordedAt: now
      };
      order.updatedAt = now;
      await putJson(orderKey, order);
    }

    // Rebuild this summary even on a retry after a failed state write.
    // Stock is derived from statuses, never incremented separately.
    const state = await readState();
    state.orders[orderNumber] = stateSummary(order, orderKey);
    await writeState(state);
    return order;
  });
}

export async function markOrderDeliveryCreated(orderNumber, delivery, plannedCutoff = null) {
  return withStockLock(async () => {
    const orderKey = `${ORDER_PREFIX}${orderNumber}.json`;
    const order = await getJson(orderKey, null);
    if (!order) return null;
    if (["cancelled", "refunded"].includes(order.status)) {
      throw new OrderStateError("Заказ закрыт. Проверьте и при необходимости отмените отправление в Ozon.");
    }

    order.status = "delivery_created";
    order.ozonOrderNumber = delivery.order_number;
    order.ozonPostings = delivery.postings;
    if (plannedCutoff) order.shippingPlannedAt = plannedCutoff;
    order.updatedAt = new Date().toISOString();
    await putJson(orderKey, order);

    const state = await readState();
    state.orders[orderNumber] = stateSummary(order, orderKey);
    await writeState(state);
    return order;
  });
}

export async function replacePickupPoints(points) {
  if (!client || !Array.isArray(points) || !points.length) return 0;
  pickupPoints = points;
  await putJson(POINTS_KEY, points);
  pickupPointsUpdatedAt = Date.now();
  return points.length;
}

export function pickupPointsNeedRefresh(now = Date.now()) {
  return !pickupPoints.length || now - pickupPointsUpdatedAt >= 24 * 60 * 60_000;
}

export function findPickupPoint(id) {
  const pointId = String(id);
  return pickupPoints.find(point => String(point.id) === pointId) || null;
}

// Only public Ozon locations leave the service through this export. The S3
// bucket, credentials, orders and stock ledger are never exposed here.
export function getPublicPickupCatalog() {
  return {
    version: 1,
    source: "ozon-delivery-api",
    updated_at: pickupPointsUpdatedAt ? new Date(pickupPointsUpdatedAt).toISOString() : null,
    points: pickupPoints.map(point => ({
      id: String(point.id),
      address: point.address,
      city: point.city || "",
      lat: point.lat,
      lng: point.lng,
      type: point.type || "pvz"
    }))
  };
}

export function searchPickupPoints(query, limit = 10) {
  const normalized = String(query || "").trim().toLocaleLowerCase("ru-RU").replace(/ё/g, "е").replace(/[,.;]/g, " ");
  if (normalized.length < 2) return [];
  const tokens = normalized.split(/\s+/).filter(Boolean);
  return pickupPoints
    .filter(point => {
      const haystack = `${point.city || ""} ${point.address || ""}`.toLocaleLowerCase("ru-RU").replace(/ё/g, "е");
      return tokens.every(token => haystack.includes(token));
    })
    .slice(0, limit);
}

export async function listOrderKeys() {
  if (!client) return [];
  const keys = [];
  let continuationToken;
  do {
    const page = await client.send(new ListObjectsV2Command({
      Bucket: config.storage.bucket,
      Prefix: ORDER_PREFIX,
      ContinuationToken: continuationToken
    }));
    keys.push(...(page.Contents || []).map(item => item.Key).filter(Boolean));
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);
  return keys;
}
