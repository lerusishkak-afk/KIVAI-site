import pg from "pg";
import { config, isProduction } from "./config.js";

const { Pool } = pg;

export const pool = config.databaseUrl
  ? new Pool({
      connectionString: config.databaseUrl,
      ssl: isProduction ? { rejectUnauthorized: false } : false,
      max: 8,
      idleTimeoutMillis: 30_000
    })
  : null;

export async function initializeDatabase() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pickup_points (
      id TEXT PRIMARY KEY,
      address TEXT NOT NULL,
      city TEXT,
      schedule TEXT,
      latitude DOUBLE PRECISION NOT NULL,
      longitude DOUBLE PRECISION NOT NULL,
      raw JSONB NOT NULL DEFAULT '{}'::jsonb,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS pickup_points_search_idx
      ON pickup_points USING GIN (to_tsvector('russian', coalesce(city, '') || ' ' || address));

    CREATE TABLE IF NOT EXISTS orders (
      id UUID PRIMARY KEY,
      number TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_payment',
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity = 1),
      product_amount INTEGER NOT NULL,
      delivery_amount INTEGER NOT NULL,
      total_amount INTEGER NOT NULL,
      pickup_point_id TEXT NOT NULL,
      pickup_point_snapshot JSONB NOT NULL,
      prodamus_payment_id TEXT,
      ozon_order_id TEXT,
      ozon_posting_number TEXT,
      legal_revision TEXT NOT NULL DEFAULT '2026-12-09',
      terms_accepted_at TIMESTAMPTZ,
      data_consent_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      paid_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS orders_status_idx ON orders(status);
    CREATE INDEX IF NOT EXISTS orders_email_idx ON orders(customer_email);

    ALTER TABLE orders ADD COLUMN IF NOT EXISTS legal_revision TEXT NOT NULL DEFAULT '2026-12-09';
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS data_consent_at TIMESTAMPTZ;
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_quantity_check;
    ALTER TABLE orders ADD CONSTRAINT orders_quantity_check CHECK (quantity = 1);
  `);
}

export async function countReservedCalendars(client = pool) {
  if (!client) return 0;
  const result = await client.query(`
    SELECT COALESCE(SUM(quantity), 0)::int AS count
    FROM orders
    WHERE (status = 'pending_payment' AND created_at > NOW() - INTERVAL '30 minutes')
       OR status IN ('paid', 'delivery_created', 'shipped')
  `);
  return result.rows[0]?.count || 0;
}

export async function lockCalendarStock(client) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('kivai_calendar_stock_2027'))");
}

export async function replacePickupPoints(points) {
  if (!pool || !Array.isArray(points) || !points.length) return 0;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE pickup_points SET active = FALSE");

    const chunkSize = 1000;
    for (let offset = 0; offset < points.length; offset += chunkSize) {
      const chunk = points.slice(offset, offset + chunkSize);
      await client.query(`
        WITH incoming AS (
          SELECT *
          FROM jsonb_to_recordset($1::jsonb) AS point(
            id TEXT,
            address TEXT,
            city TEXT,
            schedule TEXT,
            lat DOUBLE PRECISION,
            lng DOUBLE PRECISION,
            raw JSONB
          )
        )
        INSERT INTO pickup_points (
          id, address, city, schedule, latitude, longitude, raw, active, synced_at
        )
        SELECT id, address, city, schedule, lat, lng, raw, TRUE, NOW()
        FROM incoming
        ON CONFLICT (id) DO UPDATE SET
          address = EXCLUDED.address,
          city = EXCLUDED.city,
          schedule = EXCLUDED.schedule,
          latitude = EXCLUDED.latitude,
          longitude = EXCLUDED.longitude,
          raw = EXCLUDED.raw,
          active = TRUE,
          synced_at = NOW()
      `, [JSON.stringify(chunk)]);
    }

    await client.query("COMMIT");
    return points.length;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

