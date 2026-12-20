import crypto from "node:crypto";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { config, isProduction } from "./config.js";
import { buildPaymentUrl, prodamusConfigured, prodamusWebhookConfigured, verifyProdamusPayload } from "./prodamus.js";
import { reconcileProdamusCsv } from "./reconcile.js";
import { previewFormImport } from "./form-import.js";
import { orderSchema } from "./validation.js";
import { getOzonConnectivity } from "./ozon-connectivity.js";
import { checkOzonClient, createOzonOrder, describeOzonError, fetchOzonPickupPoints, ozonConfigured, validateShipmentCutoff } from "./ozon.js";
import {
  SoldOutError,
  OrderStateError,
  cancelOrder,
  countReservedCalendars,
  createOrderRecord,
  findPickupPoint,
  getOrder,
  getPublicPickupCatalog,
  initializeStorage,
  importFormOrderRecord,
  listOrders,
  markOrderAwaitingReview,
  markOrderDeliveryCreated,
  markOrderPaid,
  recordOrderRefund,
  pickupPointsNeedRefresh,
  replacePickupPoints,
  searchPickupPoints,
  storageConfigured
} from "./storage.js";

const app = express();

app.set("trust proxy", 1);
app.use(helmet());
app.use(cors({ origin: [config.publicSiteUrl, "http://localhost:8080"], methods: ["GET", "POST"] }));
app.use(express.json({ limit: "3mb" }));
app.use(rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: "draft-8", legacyHeaders: false }));

function safeTokenEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ""));
  const rightBuffer = Buffer.from(String(right || ""));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function requireAdmin(request, response, next) {
  if (!config.adminToken) return response.status(503).json({ message: "Админ-доступ ещё не настроен." });
  const token = String(request.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!safeTokenEqual(token, config.adminToken)) return response.status(401).json({ message: "Неверный пароль." });
  next();
}

const validOrderNumber = value => /^KIVAI-[A-Z0-9-]{8,}$/i.test(String(value || ""));

app.get("/health", (_request, response) => {
  response.json({ ok: true, service: "kivai-calendar-api" });
});

app.get("/health/ozon-connectivity", async (_request, response, next) => {
  try { response.json(await getOzonConnectivity()); }
  catch (error) { next(error); }
});

app.get("/api/public-config", async (_request, response, next) => {
  try {
    const reserved = await countReservedCalendars();
    response.json({
      product_price: config.productPrice,
      delivery_price: config.deliveryPrice,
      sale_limit: config.saleLimit,
      remaining: Math.max(0, config.saleLimit - reserved)
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/delivery/check", rateLimit({ windowMs: 10 * 60_000, limit: 20 }), async (request, response, next) => {
  try {
    if (!ozonConfigured()) return response.status(503).json({ message: "Проверка Ozon ещё не подключена." });
    const phone = String(request.body?.phone || "").trim();
    if (phone.replace(/\D/g, "").length < 10) {
      return response.status(400).json({ message: "Укажите номер телефона, привязанный к Ozon." });
    }
    const canBeDelivered = await checkOzonClient(phone);
    response.json({ can_be_delivered: canBeDelivered });
  } catch (error) {
    next(error);
  }
});

app.get("/api/pickup-points", async (request, response, next) => {
  try {
    if (!storageConfigured()) return response.status(503).json({ message: "Справочник пунктов выдачи ещё не подключён." });
    const query = String(request.query.q || "").trim();
    if (query.length < 2) return response.json({ points: [] });
    response.json({
      points: searchPickupPoints(query).map(point => ({ ...point, distance: "ПВЗ Ozon" }))
    });
  } catch (error) {
    next(error);
  }
});

// Used to publish the same official locations as static files on the website.
// Buyers will not need to reach this API to search those files.
app.get("/api/pickup-catalog", (_request, response) => {
  const catalog = getPublicPickupCatalog();
  if (!catalog.updated_at || !catalog.points.length) {
    return response.status(503).json({ message: "Справочник Ozon ещё не загружен." });
  }
  response.set("Cache-Control", "public, max-age=300");
  response.json(catalog);
});

app.post("/api/orders", rateLimit({ windowMs: 10 * 60_000, limit: 12 }), async (request, response, next) => {
  try {
    if (!storageConfigured()) return response.status(503).json({ message: "База заказов ещё не подключена." });
    if (!prodamusConfigured()) return response.status(503).json({ message: "Оплата ещё не подключена." });

    const parsed = orderSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ message: "Проверьте данные заказа." });
    const input = parsed.data;
    if (!ozonConfigured()) return response.status(503).json({ message: "Доставка Ozon ещё не подключена." });
    const savedPoint = findPickupPoint(input.pickup_point.id);
    if (!savedPoint) {
      return response.status(400).json({ message: "Выбранный пункт выдачи больше недоступен. Выберите другой." });
    }

    const id = crypto.randomUUID();
    const number = `KIVAI-${Date.now().toString(36).toUpperCase()}-${crypto.randomInt(100, 999)}`;
    const productAmount = config.productPrice * input.quantity;
    const totalAmount = productAmount + config.deliveryPrice;

    const order = {
      id,
      number,
      customerName: input.customer.name,
      customerPhone: input.customer.phone,
      customerEmail: input.customer.email,
      quantity: input.quantity,
      productAmount,
      deliveryAmount: config.deliveryPrice,
      totalAmount,
      pickupPoint: {
        id: savedPoint.id,
        address: savedPoint.address,
        schedule: savedPoint.schedule || "",
        lat: savedPoint.lat,
        lng: savedPoint.lng,
        shipmentMethodIds: savedPoint.shipmentMethodIds || []
      },
      termsAcceptedAt: new Date().toISOString(),
      dataConsentAt: new Date().toISOString()
    };
    const paymentUrl = buildPaymentUrl(order);
    const saved = await createOrderRecord(order);
    response.status(201).json({
      order_number: number,
      payment_url: paymentUrl,
      remaining: saved.remaining
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/orders/:orderNumber/payment-returned", rateLimit({ windowMs: 10 * 60_000, limit: 20 }), async (request, response, next) => {
  try {
    const orderNumber = String(request.params.orderNumber || "").trim();
    if (!validOrderNumber(orderNumber)) return response.status(400).json({ message: "Неверный номер заказа." });
    const order = await markOrderAwaitingReview(orderNumber);
    if (!order) return response.status(404).json({ message: "Заказ не найден." });
    response.json({ order_number: order.number, status: order.status });
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/orders", requireAdmin, async (_request, response, next) => {
  try {
    const orders = await listOrders();
    response.json({ orders });
  } catch (error) {
    next(error);
  }
});

app.post("/api/admin/reconcile/preview", requireAdmin, async (request, response, next) => {
  try {
    const csvText = String(request.body?.csv || "");
    if (!csvText.trim()) return response.status(400).json({ message: "Выберите CSV из Prodamus." });
    const orders = await listOrders();
    response.json(reconcileProdamusCsv(csvText, orders));
  } catch (error) {
    next(error);
  }
});

for (const mode of ["preview", "apply"]) {
  app.post(`/api/admin/form-import/${mode}`, requireAdmin, async (request, response, next) => {
    try {
      const csv = String(request.body?.csv || "");
      if (!csv.trim() || Buffer.byteLength(csv) > 2 * 1024 * 1024) {
        return response.status(400).json({ message: "Выберите CSV ответов Яндекс Формы размером до 2 МБ." });
      }
      let result;
      try { result = previewFormImport(csv, await listOrders(), findPickupPoint); }
      catch (error) { return response.status(400).json({ message: error.message }); }
      const imported = [], failed = [];
      if (mode === "apply") {
        for (const item of result.ready) {
          try {
            const saved = await importFormOrderRecord(item.order);
            imported.push({ orderNumber: saved.order.number, existing: saved.existing });
          } catch (error) {
            failed.push({ rowNumber: item.rowNumber, orderNumber: item.order.number, reason: error instanceof OrderStateError ? error.message : "Сохранение прервалось. Повторите импорт этого файла." });
          }
        }
      }
      response.json({ ...result, imported, failed });
    } catch (error) { next(error); }
  });
}

app.post("/api/admin/reconcile/apply", requireAdmin, async (request, response, next) => {
  try {
    const csvText = String(request.body?.csv || "");
    if (!csvText.trim()) return response.status(400).json({ message: "Выберите CSV из Prodamus." });
    const orders = await listOrders();
    const reconciliation = reconcileProdamusCsv(csvText, orders);
    const confirmed = [];

    for (const match of reconciliation.matches) {
      const order = await markOrderPaid(match.orderNumber, match.paymentId);
      if (order) confirmed.push({ order_number: order.number, status: order.status });
    }

    response.json({ ...reconciliation, confirmed });
  } catch (error) {
    next(error);
  }
});

app.post("/api/admin/deliveries/create", requireAdmin, async (request, response, next) => {
  try {
    if (!ozonConfigured()) return response.status(503).json({ message: "Ozon API ещё не подключён." });
    let cutoffAt;
    try { cutoffAt = validateShipmentCutoff(request.body?.cutoff_at); }
    catch (error) { return response.status(400).json({ message: error.message }); }
    const orderNumbers = Array.from(new Set(Array.isArray(request.body?.order_numbers) ? request.body.order_numbers : []))
      .map(value => String(value || "").trim())
      .filter(validOrderNumber)
      .slice(0, 25);
    if (!orderNumbers.length) return response.status(400).json({ message: "Не выбраны оплаченные заказы." });

    const results = [];
    for (const orderNumber of orderNumbers) {
      try {
        const order = await getOrder(orderNumber);
        if (!order) throw new Error("Заказ не найден");
        if (order.ozonOrderNumber) {
          results.push({ order_number: orderNumber, ok: true, ozon_order_number: order.ozonOrderNumber, existing: true });
          continue;
        }
        if (order.status !== "paid") throw new Error("Оплата ещё не подтверждена");
        const delivery = await createOzonOrder(order, cutoffAt);
        await markOrderDeliveryCreated(orderNumber, delivery, cutoffAt);
        results.push({ order_number: orderNumber, ok: true, ozon_order_number: delivery.order_number });
      } catch (error) {
        results.push({ order_number: orderNumber, ok: false, message: describeOzonError(error) });
      }
    }
    response.json({ results });
  } catch (error) {
    next(error);
  }
});

app.post("/api/admin/orders/:orderNumber/cancel", requireAdmin, async (request, response, next) => {
  try {
    const orderNumber = String(request.params.orderNumber || "").trim();
    if (!validOrderNumber(orderNumber)) return response.status(400).json({ message: "Неверный номер заказа." });
    const order = await cancelOrder(orderNumber);
    if (!order) return response.status(404).json({ message: "Заказ не найден." });
    response.json({ order_number: order.number, status: order.status });
  } catch (error) {
    next(error);
  }
});

app.post("/api/admin/orders/:orderNumber/refund-record", requireAdmin, async (request, response, next) => {
  try {
    const orderNumber = String(request.params.orderNumber || "").trim();
    if (!validOrderNumber(orderNumber)) return response.status(400).json({ message: "Неверный номер заказа." });
    const order = await recordOrderRefund(orderNumber, request.body);
    if (!order) return response.status(404).json({ message: "Заказ не найден." });
    response.json({ order_number: order.number, status: order.status });
  } catch (error) {
    next(error);
  }
});

app.post("/api/webhooks/prodamus", express.urlencoded({ extended: true }), async (request, response, next) => {
  try {
    if (!storageConfigured() || !prodamusWebhookConfigured()) return response.status(503).send("not configured");
    const signature = request.get("Sign");
    if (!verifyProdamusPayload(request.body, signature)) return response.status(400).send("invalid signature");

    const orderNumber = String(request.body?.order_id || "").trim();
    if (!orderNumber) return response.status(400).send("order_id is required");

    const order = await getOrder(orderNumber);
    if (!order) return response.status(200).send("ignored");

    const rawAmount = request.body?.order_sum ?? request.body?.sum ?? request.body?.payment_sum;
    if (rawAmount !== undefined && Number(rawAmount) !== Number(order.totalAmount)) {
      return response.status(400).send("payment amount mismatch");
    }

    let paidOrder = order;
    if (order.status === "pending_payment") {
      const paymentId = request.body?.payment_id ?? request.body?.paymentId ?? null;
      paidOrder = await markOrderPaid(orderNumber, paymentId ? String(paymentId) : null);
    }

    if (paidOrder?.shippingPlannedAt && !paidOrder.ozonOrderNumber) {
      const delivery = await createOzonOrder(paidOrder, paidOrder.shippingPlannedAt);
      await markOrderDeliveryCreated(orderNumber, delivery);
    }

    response.status(200).send("success");
  } catch (error) {
    next(error);
  }
});

app.use((error, _request, response, _next) => {
  if (!isProduction) console.error(error);
  if (error instanceof OrderStateError) {
    return response.status(error.status).json({ message: error.message });
  }
  if (error instanceof SoldOutError) {
    return response.status(409).json({ sold_out: true, remaining: 0, message: error.message });
  }
  response.status(500).json({ message: "Внутренняя ошибка. Попробуйте ещё раз позже." });
});

async function syncPickupPoints() {
  if (!storageConfigured() || !ozonConfigured() || !pickupPointsNeedRefresh()) return;
  try {
    const points = await fetchOzonPickupPoints();
    const count = await replacePickupPoints(points);
    console.log(`Ozon pickup points synced: ${count}`);
  } catch (error) {
    console.error("Ozon pickup-point sync failed", error);
  }
}

initializeStorage()
  .then(() => {
    app.listen(config.port, () => console.log(`KIVAI calendar API listening on ${config.port}`));
    void syncPickupPoints();
    const syncTimer = setInterval(() => void syncPickupPoints(), 60 * 60_000);
    syncTimer.unref();
  })
  .catch(error => {
    console.error("Database initialization failed", error);
    process.exit(1);
  });

