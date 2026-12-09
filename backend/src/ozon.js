import { config } from "./config.js";

const scopes = [
  "delivery-api.delivery",
  "delivery-api.delivery-point",
  "delivery-api.order",
  "delivery-api.posting"
];

let tokenCache = null;

export function ozonConfigured() {
  return Boolean(config.ozon.clientId && config.ozon.clientSecret);
}

export async function getOzonToken() {
  if (!ozonConfigured()) throw new Error("Ozon API credentials are not configured");
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache && tokenCache.expiresAt > now + 90) return tokenCache.value;

  const response = await fetch(config.ozon.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: config.ozon.clientId,
      client_secret: config.ozon.clientSecret,
      grant_type: "client_credentials",
      scope: scopes
    }),
    signal: AbortSignal.timeout(12_000)
  });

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

export async function callOzon(path, body) {
  const token = await getOzonToken();
  const response = await fetch(`${config.ozon.apiUrl}${path}`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Ozon API ${path} failed (${response.status})`);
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

export async function fetchOzonPickupPoints() {
  const payload = await callOzon("/v1/delivery/point/list", {});
  const points = extractOzonPickupPoints(payload);
  if (!points.length) throw new Error("Ozon pickup-point list returned no usable points");
  return points;
}

