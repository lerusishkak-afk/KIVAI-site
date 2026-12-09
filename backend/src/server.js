import crypto from "node:crypto";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { config, isProduction } from "./config.js";
import { buildPaymentUrl, prodamusConfigured, prodamusWebhookConfigured, verifyProdamusPayload } from "./prodamus.js";
import { orderSchema } from "./validation.js";
import { checkOzonClient, createOzonOrder, fetchOzonPickupPoints, ozonConfigured } from "./ozon.js";
import {
  SoldOutError,
  countReservedCalendars,
  createOrderRecord,
  findPickupPoint,
  getOrder,
  initializeStorage,
  markOrderDeliveryCreated,
  markOrderPaid,
  replacePickupPoints,
  searchPickupPoints,
  storageConfigured
} from "./storage.js";

const app = express();

app.set("trust proxy", 1);
app.use(helmet());
app.use(cors({ origin: [config.publicSiteUrl, "http://localhost:8080"], methods: ["GET", "POST"] }));
app.use(express.json({ limit: "64kb" }));
app.use(rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: "draft-8", legacyHeaders: false }));

app.get("/health", (_request, response) => {
  response.json({ ok: true, service: "kivai-calendar-api" });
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

app.post("/api/orders", rateLimit({ windowMs: 10 * 60_000, limit: 12 }), async (request, response, next) => {
  try {
    if (!storageConfigured()) return response.status(503).json({ message: "База заказов ещё не подключена." });
    if (!prodamusConfigured()) return response.status(503).json({ message: "Оплата ещё не подключена." });

    const parsed = orderSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ message: "Проверьте данные заказа." });
    const input = parsed.data;
    if (!ozonConfigured()) return response.status(503).json({ message: "Доставка Ozon ещё не подключена." });
    const canBeDelivered = await checkOzonClient(input.customer.phone);
    if (!canBeDelivered) {
      return response.status(400).json({ message: "Укажите номер телефона, привязанный к аккаунту Ozon." });
    }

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

app.post("/api/webhooks/prodamus", express.urlencoded({ extended: true }), async (request, response, next) => {
  try {
    if (!storageConfigured() || !prodamusWebhookConfigured()) return response.status(503).send("not configured");
    const signature = request.get("Sign");
    if (!verifyProdamusPayload(request.body, signature)) return response.status(400).send("invalid signature");

    const orderNumber = String(request.body?.order_id || "").trim();
    if (!orderNumber) return response.status(400).send("order_id is required");

    const order = await getOrder(orderNumber);
    if (!order) return response.status(404).send("order not found");

    const rawAmount = request.body?.order_sum ?? request.body?.sum ?? request.body?.payment_sum;
    if (rawAmount !== undefined && Number(rawAmount) !== Number(order.totalAmount)) {
      return response.status(400).send("payment amount mismatch");
    }

    let paidOrder = order;
    if (order.status === "pending_payment") {
      const paymentId = request.body?.payment_id ?? request.body?.paymentId ?? null;
      paidOrder = await markOrderPaid(orderNumber, paymentId ? String(paymentId) : null);
    }

    if (paidOrder && !paidOrder.ozonOrderNumber) {
      const delivery = await createOzonOrder(paidOrder);
      await markOrderDeliveryCreated(orderNumber, delivery);
    }

    response.status(200).send("success");
  } catch (error) {
    next(error);
  }
});

app.use((error, _request, response, _next) => {
  if (!isProduction) console.error(error);
  if (error instanceof SoldOutError) {
    return response.status(409).json({ sold_out: true, remaining: 0, message: error.message });
  }
  response.status(500).json({ message: "Внутренняя ошибка. Попробуйте ещё раз позже." });
});

async function syncPickupPoints() {
  if (!storageConfigured() || !ozonConfigured()) return;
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
    const syncTimer = setInterval(() => void syncPickupPoints(), 24 * 60 * 60_000);
    syncTimer.unref();
  })
  .catch(error => {
    console.error("Database initialization failed", error);
    process.exit(1);
  });

