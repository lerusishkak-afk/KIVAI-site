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

export async function initializeStorage() {
  if (!client) return;
  await client.send(new HeadBucketCommand({ Bucket: config.storage.bucket }));
  try {
    await putJson(STOCK_KEY, freshState(), { IfNoneMatch: "*" });
  } catch (error) {
    if (!isPreconditionFailed(error)) throw error;
  }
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
