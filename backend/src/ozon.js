import { config } from "./config.js";

const scopes = [
  "delivery-api.delivery",
  "delivery-api.delivery-point",
  "delivery-api.order",
  "delivery-api.posting"
];

let tokenCache = null;
const apiCookies = new Map();
const NETWORK_ERRORS = new Set(["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ENETUNREACH"]);

function isNetworkError(error) {
  return ["TimeoutError", "AbortError"].includes(error?.name)
    || NETWORK_ERRORS.has(error?.cause?.code)
    || error?.cause?.errors?.some(item => NETWORK_ERRORS.has(item.code));
}

export async function fetchOzonWithRetry(url, options, { stage, retrySafe, timeoutMs = 12_000 } = {}) {
  const attempts = retrySafe ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      error.ozonStage = stage;
      error.networkAttempts = attempt + 1;
      if (!isNetworkError(error) || attempt + 1 === attempts) throw error;
      await new Promise(resolve => setTimeout(resolve, 350));
    }
  }
}

export function ozonConfigured() {
  return Boolean(config.ozon.clientId && config.ozon.clientSecret);
}

export function describeOzonError(error) {
  if (isNetworkError(error)) {
    const stage = ({ token: "авторизация", "/v1/order/checkout": "расчёт доставки", "/v1/order/create": "создание заказа" })[error.ozonStage] || "запрос к Ozon";
    const advice = error.ozonStage && error.ozonStage !== "/v1/order/create"
      ? "Запрос создания заказа ещё не отправлялся."
      : "Проверьте кабинет Ozon перед повторной попыткой.";
    return `Нет ответа Ozon: ${stage}. Попыток соединения: ${error.networkAttempts || 1}. ${advice}`;
  }
  const message = error?.message || "Не удалось создать доставку";
  const details = [error?.providerCode, error?.providerMessage].filter(Boolean).join(": ");
  return details ? `${message}. Ответ Ozon: ${details}` : message;
}

export async function getOzonToken() {
  if (!ozonConfigured()) throw new Error("Ozon API credentials are not configured");
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache && tokenCache.expiresAt > now + 90) return tokenCache.value;

  const response = await fetchOzonWithRetry(config.ozon.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: config.ozon.clientId,
      client_secret: config.ozon.clientSecret,
      grant_type: "client_credentials",
      scope: scopes
    })
  }, { stage: "token", retrySafe: true });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    throw new Error(`Ozon authorization failed (${response.status})`);
  }

  tokenCache = {
    value: data.access_token,
    expiresAt: Number(data.expires_in) > now
      ? Number(data.expires_in)
      : now + (Number(data.expires_in) || 3500)
  };
  return tokenCache.value;
}

function collectApiCookies(headers, origin) {
  const values = headers.getSetCookie?.() || [headers.get("set-cookie")];
  const jar = apiCookies.get(origin) || new Map();
  for (const value of values) {
    const pair = String(value || "").split(";")[0].trim();
    const separator = pair.indexOf("=");
    if (separator > 0) jar.set(pair.slice(0, separator), pair);
  }
  apiCookies.set(origin, jar);
  return [...jar.values()].join("; ");
}

export async function callOzon(path, body, extraHeaders = {}) {
  const token = await getOzonToken();
  const originalUrl = new URL(path, config.ozon.apiUrl);
  const payload = JSON.stringify(body);
  let url = originalUrl;
  let cookie = [...(apiCookies.get(originalUrl.origin)?.values() || [])].join("; ");
  let response;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    response = await fetchOzonWithRetry(url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
        ...extraHeaders
      },
      body: payload,
      redirect: "manual"
    }, { stage: path, retrySafe: ["/v1/order/checkout", "/v1/delivery-point/info", "/v1/delivery-point/list", "/v1/delivery/check-client"].includes(path)
      || (path === "/v1/order/create" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(extraHeaders["Idempotency-Key"] || "")) });

    if (![302, 307, 308].includes(response.status)) break;
    const location = response.headers.get("location");
    if (!location) break;
    const nextUrl = new URL(location, url);
    if (nextUrl.origin !== originalUrl.origin) throw new Error("Ozon returned an unsafe redirect");
    cookie = collectApiCookies(response.headers, originalUrl.origin) || cookie;
    url = nextUrl;
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`Ozon API ${path} failed (${response.status})`);
    error.status = response.status;
    // Keep credentials and request data out of logs; expose only provider diagnostics.
    error.providerCode = data.code ?? data.error?.code;
    error.providerMessage = String(data.message ?? data.error?.message ?? "").slice(0, 1000);
    throw error;
  }
  return data;
}

export function normalizeOzonPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length === 10) return `+7${digits}`;
  if (digits.length === 11 && digits.startsWith("8")) return `+7${digits.slice(1)}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  throw new Error("Invalid customer phone number");
}

export async function checkOzonClient(phone) {
  const data = await callOzon("/v1/delivery/check-client", {
    phone_number: normalizeOzonPhone(phone)
  });
  const canBeDelivered = data.can_be_delivered
    ?? data.is_possible
    ?? data.result?.can_be_delivered
    ?? data.result?.is_possible;

  if (typeof canBeDelivered !== "boolean") {
    throw new Error("Ozon client check returned an unexpected response");
  }
  return canBeDelivered;
}

const firstValue = (...values) => values.find(value => value !== undefined && value !== null && value !== "");

function readCoordinates(point) {
  const coordinates = point.coordinates || point.coordinate || point.location || point.geo || {};
  return {
    lat: Number(firstValue(point.latitude, point.lat, coordinates.latitude, coordinates.lat)),
    lng: Number(firstValue(point.longitude, point.lng, point.lon, coordinates.longitude, coordinates.lng, coordinates.lon))
  };
}

function readAddress(point) {
  const address = point.address;
  if (typeof address === "string") return address.trim();
  return String(firstValue(
    point.full_address,
    point.address_full,
    address?.full_address,
    address?.address,
    address?.formatted,
    address?.text
  ) || "").trim();
}

function readSchedule(point) {
  const schedule = firstValue(point.schedule, point.working_hours, point.work_time, point.work_schedule);
  if (typeof schedule === "string") return schedule.trim();
  if (Array.isArray(schedule)) {
    return schedule.map(item => typeof item === "string"
      ? item
      : [item?.day, item?.time || item?.hours].filter(Boolean).join(": "))
      .filter(Boolean)
      .join("; ");
  }
  return "";
}

export function extractOzonPickupPoints(payload) {
  const candidates = [
    payload?.points,
    payload?.items,
    payload?.result?.points,
    payload?.result?.items,
    payload?.result,
    payload?.data?.points,
    payload?.data?.items,
    payload?.data,
    payload
  ];
  const source = candidates.find(Array.isArray) || [];

  return source.map(point => {
    const id = firstValue(point.id, point.point_id, point.map_point_id, point.pickup_point_id, point.object_id);
    const address = readAddress(point);
    const { lat, lng } = readCoordinates(point);
    if (id === undefined || !address || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    const nestedAddress = point.address && typeof point.address === "object" ? point.address : {};
    const city = String(firstValue(point.city, point.city_name, nestedAddress.city, nestedAddress.city_name) || address.split(",")[0] || "").trim();
    return {
      id: String(id),
      address,
      city,
      schedule: readSchedule(point),
      lat,
      lng,
      raw: point
    };
  }).filter(Boolean);
}

function chunk(items, size) {
  const chunks = [];
  for (let offset = 0; offset < items.length; offset += size) chunks.push(items.slice(offset, offset + size));
  return chunks;
}

function formatSchedule(schedule) {
  if (!Array.isArray(schedule) || !schedule.length) return "";
  const today = new Date().toISOString().slice(0, 10);
  const day = schedule.find(item => item?.date === today) || schedule.find(item => item?.periods?.length);
  if (!day?.periods?.length) return "Сегодня выходной";
  const periods = day.periods
    .map(period => `${String(period.from_local || "").slice(0, 5)}–${String(period.to_local || "").slice(0, 5)}`)
    .filter(period => !period.startsWith("–"));
  return periods.length ? `Сегодня ${periods.join(", ")}` : "";
}

export async function fetchOzonPointDetails(ids) {
  try {
    return await callOzon("/v1/delivery-point/info", { delivery_point_ids: ids });
  } catch (error) {
    // Ozon's list can temporarily include deleted points. Exclude only the IDs
    // explicitly reported missing, and retry the remaining requested points.
    if (error.status !== 404 || !error.providerMessage?.includes("Не найдены пункты выдачи")) throw error;
    const missing = new Set((error.providerMessage.match(/\d+/g) || []).map(String));
    const remaining = ids.filter(id => !missing.has(String(id)));
    if (remaining.length === ids.length) throw error;
    return remaining.length ? fetchOzonPointDetails(remaining) : { delivery_points: [] };
  }
}

export async function fetchOzonPickupPoints() {
  const listed = [];
  let cursor = null;

  do {
    const payload = await callOzon("/v1/delivery-point/list", {
      pagination: { cursor, limit: 1000 }
    });
    listed.push(...(Array.isArray(payload.delivery_points) ? payload.delivery_points : []));
    cursor = payload.next_cursor || null;
  } while (cursor);

  if (!listed.length) throw new Error("Ozon pickup-point list returned no points");
  const shipmentMethods = new Map(listed.map(item => [
    String(item.delivery_point_id),
    Array.isArray(item.shipment_method_ids) ? item.shipment_method_ids.map(Number).filter(Number.isFinite) : []
  ]));
  // The live API enforces 100 IDs, despite the published schema allowing 1000.
  const batches = chunk(listed.map(item => Number(item.delivery_point_id)).filter(Number.isFinite), 100);
  const points = [];

  function compactPoint(point) {
    const id = String(point.delivery_point_id ?? "");
    const lat = Number(point.coordinates?.latitude);
    const lng = Number(point.coordinates?.longitude);
    const address = String(point.full_address || "").trim();
    if (!id || !point.is_active || !address || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const shipmentMethodIds = shipmentMethods.get(id) || [];
    if (!shipmentMethodIds.length) return null;
    return { id, address, city: "", schedule: formatSchedule(point.schedule), lat, lng,
      type: point.type || "pvz", shipmentMethodIds, restrictions: point.restrictions || null };
  }

  for (let offset = 0; offset < batches.length; offset += 4) {
    const group = batches.slice(offset, offset + 4);
    const payloads = await Promise.all(group.map(fetchOzonPointDetails));
    for (const payload of payloads) {
      for (const point of payload.delivery_points || []) {
        const compact = compactPoint(point);
        if (compact) points.push(compact);
      }
    }
  }

  if (!points.length) throw new Error("Ozon pickup-point info returned no usable points");
  return points;
}

export function validateShipmentCutoff(value, now = Date.now()) {
  if (typeof value !== "string" || !/(Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new Error("Укажите плановую дату и время передачи посылки в Ozon.");
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || timestamp <= now + 60_000) {
    throw new Error("Плановое время передачи в Ozon должно быть в будущем. Выберите более позднюю дату и время.");
  }
  return new Date(timestamp).toISOString();
}

function orderPosting(order, cutoffAt) {
  const parcel = order.reissue?.parcel ?? config.parcel;
  const shipmentMethodId = Number(order.pickupPoint?.shipmentMethodIds?.[0]);
  if (!Number.isFinite(shipmentMethodId)) throw new Error("Ozon shipment method is missing for pickup point");
  return {
    request_id: 1,
    ...(cutoffAt ? { cutoff_at: cutoffAt } : {}),
    shipment_method_id: shipmentMethodId,
    dimensions: {
      length_mm: parcel.lengthMm,
      width_mm: parcel.widthMm,
      height_mm: parcel.heightMm,
      weight_g: parcel.weightG
    },
    declared_value: {
      amount: String(order.productAmount),
      currency_code: "RUB"
    }
  };
}

export async function checkoutOzonOrder(order, cutoffAt) {
  const posting = orderPosting(order, cutoffAt);
  const payload = await callOzon("/v1/order/checkout", {
    delivery: { delivery_point: { delivery_point_id: Number(order.pickupPoint.id) } },
    postings: [posting],
    recipient: { phone_number: normalizeOzonPhone(order.customerPhone) }
  });
  const result = Array.isArray(payload.results) ? payload.results.find(item => Number(item.request_id) === 1) : null;
  if (!result?.posting || result.error) {
    const error = new Error("Ozon не подтвердил расчёт доставки для заказа");
    error.providerCode = result?.error?.code;
    error.providerMessage = result?.error?.message;
    throw error;
  }
  return { posting, checkout: result.posting };
}

export async function createOzonOrder(order, plannedCutoff) {
  const cutoffAt = validateShipmentCutoff(plannedCutoff);
  const { posting } = await checkoutOzonOrder(order, cutoffAt);
  validateShipmentCutoff(cutoffAt);
  const payload = await callOzon("/v1/order/create", {
    delivery: { delivery_point: { delivery_point_id: Number(order.pickupPoint.id) } },
    order_external_id: order.reissue?.externalId ?? order.number,
    postings: [{
      ...posting,
      cutoff_at: cutoffAt,
      posting_external_id: order.reissue?.externalId ?? order.number,
      description: "Настольный календарь StormBorn 2027"
    }],
    recipient: {
      full_name: order.customerName,
      phone_number: normalizeOzonPhone(order.customerPhone)
    }
  }, { "Idempotency-Key": order.reissue?.key ?? order.id });

  if (!payload.order_number || !Array.isArray(payload.postings) || !payload.postings.length) {
    throw new Error("Ozon order creation returned an unexpected response");
  }
  return payload;
}

