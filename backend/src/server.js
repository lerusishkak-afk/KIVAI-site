import crypto from "node:crypto";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { config, isProduction } from "./config.js";
import { countReservedCalendars, initializeDatabase, lockCalendarStock, pool, replacePickupPoints } from "./db.js";
import { buildPaymentUrl, prodamusConfigured, prodamusWebhookConfigured, verifyProdamusPayload } from "./prodamus.js";
import { orderSchema } from "./validation.js";
import { checkOzonClient, fetchOzonPickupPoints, ozonConfigured } from "./ozon.js";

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
    if (!pool) return response.status(503).json({ message: "Справочник пунктов выдачи ещё не подключён." });
    const query = String(request.query.q || "").trim();
    if (query.length < 2) return response.json({ points: [] });

    const result = await pool.query(`
      SELECT id, address, schedule, latitude AS lat, longitude AS lng,
             ts_rank(to_tsvector('russian', coalesce(city, '') || ' ' || address),
                     plainto_tsquery('russian', $1)) AS rank
      FROM pickup_points
      WHERE active = TRUE
        AND (to_tsvector('russian', coalesce(city, '') || ' ' || address) @@ plainto_tsquery('russian', $1)
             OR address ILIKE '%' || $1 || '%')
      ORDER BY rank DESC, address
      LIMIT 60
    `, [query]);

    response.json({
      points: result.rows.map(point => ({ ...point, distance: "ПВЗ Ozon" }))
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/orders", rateLimit({ windowMs: 10 * 60_000, limit: 12 }), async (request, response, next) => {
  let client;
  try {
    if (!pool) return response.status(503).json({ message: "База заказов ещё не подключена." });
    if (!prodamusConfigured()) return response.status(503).json({ message: "Оплата ещё не подключена." });

    const parsed = orderSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ message: "Проверьте данные заказа." });
    const input = parsed.data;
    if (!ozonConfigured()) return response.status(503).json({ message: "Доставка Ozon ещё не подключена." });
    const canBeDelivered = await checkOzonClient(input.customer.phone);
    if (!canBeDelivered) {
      return response.status(400).json({ message: "Укажите номер телефона, привязанный к аккаунту Ozon." });
    }
    const id = crypto.randomUUID();
    const number = `KIVAI-${Date.now().toString(36).toUpperCase()}-${crypto.randomInt(100, 999)}`;
    const productAmount = config.productPrice * input.quantity;
    const totalAmount = productAmount + config.deliveryPrice;

    client = await pool.connect();
    await client.query("BEGIN");
    await lockCalendarStock(client);
    const reserved = await countReservedCalendars(client);
    if (reserved + input.quantity > config.saleLimit) {
      await client.query("ROLLBACK");
      return response.status(409).json({ sold_out: true, remaining: 0, message: "Тираж закончился. Новые заказы закрыты." });
    }

    const point = await client.query("SELECT id FROM pickup_points WHERE id = $1 AND active = TRUE", [input.pickup_point.id]);
    if (!point.rowCount) {
      await client.query("ROLLBACK");
      return response.status(400).json({ message: "Выбранный пункт выдачи больше недоступен. Выберите другой." });
    }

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
      pickupPoint: input.pickup_point
    };
    const paymentUrl = buildPaymentUrl(order);

    await client.query(`
      INSERT INTO orders (
        id, number, customer_name, customer_phone, customer_email, quantity,
        product_amount, delivery_amount, total_amount, pickup_point_id, pickup_point_snapshot,
        legal_revision, terms_accepted_at, data_consent_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW(),NOW())
    `, [id, number, order.customerName, order.customerPhone, order.customerEmail, order.quantity,
      productAmount, config.deliveryPrice, totalAmount, input.pickup_point.id,
      JSON.stringify(input.pickup_point), "2026-12-09"]);
    await client.query("COMMIT");

    response.status(201).json({ order_number: number, payment_url: paymentUrl });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    next(error);
  } finally {
    client?.release();
  }
});

app.post("/api/webhooks/prodamus", express.urlencoded({ extended: true }), async (request, response, next) => {
  try {
    if (!pool || !prodamusWebhookConfigured()) return response.status(503).send("not configured");
    const signature = request.get("Sign");
    if (!verifyProdamusPayload(request.body, signature)) return response.status(400).send("invalid signature");

    const orderNumber = String(request.body?.order_id || "").trim();
    if (!orderNumber) return response.status(400).send("order_id is required");

    const result = await pool.query(
      "SELECT id, status, total_amount FROM orders WHERE number = $1 FOR UPDATE",
      [orderNumber]
    );
    if (!result.rowCount) return response.status(404).send("order not found");
    const order = result.rows[0];

    const rawAmount = request.body?.order_sum ?? request.body?.sum ?? request.body?.payment_sum;
    if (rawAmount !== undefined && Number(rawAmount) !== Number(order.total_amount)) {
      return response.status(400).send("payment amount mismatch");
    }

    if (order.status === "pending_payment") {
      const paymentId = request.body?.payment_id ?? request.body?.paymentId ?? null;
      await pool.query(`
        UPDATE orders
        SET status = 'paid', prodamus_payment_id = COALESCE($2, prodamus_payment_id),
            paid_at = COALESCE(paid_at, NOW()), updated_at = NOW()
        WHERE id = $1
      `, [order.id, paymentId ? String(paymentId) : null]);
    }

    response.status(200).send("success");
  } catch (error) {
    next(error);
  }
});

app.use((error, _request, response, _next) => {
  if (!isProduction) console.error(error);
  response.status(500).json({ message: "Внутренняя ошибка. Попробуйте ещё раз позже." });
});

async function syncPickupPoints() {
  if (!pool || !ozonConfigured()) return;
  try {
    const points = await fetchOzonPickupPoints();
    const count = await replacePickupPoints(points);
    console.log(`Ozon pickup points synced: ${count}`);
  } catch (error) {
    console.error("Ozon pickup-point sync failed", error);
  }
}

initializeDatabase()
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

