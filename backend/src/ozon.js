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
    expiresAt: Number(data.expires_in) || now + 3500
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

