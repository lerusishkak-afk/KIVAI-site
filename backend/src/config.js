import "dotenv/config";

const numberFromEnv = (name, fallback) => {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const config = Object.freeze({
  env: process.env.NODE_ENV || "development",
  port: numberFromEnv("PORT", 3000),
  publicSiteUrl: process.env.PUBLIC_SITE_URL || "https://kivaiprod.ru",
  productPrice: numberFromEnv("PRODUCT_PRICE", 2000),
  deliveryPrice: numberFromEnv("DELIVERY_PRICE", 300),
  saleLimit: numberFromEnv("SALE_LIMIT", 145),
  reservationMinutes: numberFromEnv("RESERVATION_MINUTES", 1440),
  adminToken: process.env.ADMIN_TOKEN || "",
  parcel: {
    lengthMm: numberFromEnv("PARCEL_LENGTH_MM", 250),
    widthMm: numberFromEnv("PARCEL_WIDTH_MM", 200),
    heightMm: numberFromEnv("PARCEL_HEIGHT_MM", 50),
    weightG: numberFromEnv("PARCEL_WEIGHT_G", 700)
  },
  storage: {
    endpoint: process.env.S3_ENDPOINT || "https://s3.twcstorage.ru",
    region: process.env.S3_REGION || "ru-1",
    bucket: process.env.S3_BUCKET || "",
    accessKeyId: process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || ""
  },
  ozon: {
    clientId: process.env.OZON_CLIENT_ID || "",
    clientSecret: process.env.OZON_CLIENT_SECRET || "",
    apiUrl: process.env.OZON_API_URL || "https://api-delivery.ozon.ru",
    tokenUrl: process.env.OZON_TOKEN_URL || "https://xapi.ozon.ru/oauth/token"
  },
  prodamus: {
    paymentUrl: process.env.PRODAMUS_PAYMENT_URL || "",
    fixedPaymentUrl: process.env.PRODAMUS_FIXED_PAYMENT_URL || "https://link.payform.ru/?paymentLinkId=432cf1ce-ac0c-474f-aa58-3b1f947ebdfb",
    secretKey: process.env.PRODAMUS_SECRET_KEY || "",
    sys: process.env.PRODAMUS_SYS || "",
    returnUrl: process.env.PRODAMUS_RETURN_URL || "https://kivaiprod.ru/calendar/",
    successUrl: process.env.PRODAMUS_SUCCESS_URL || "https://kivaiprod.ru/calendar/?payment=success",
    webhookUrl: process.env.PRODAMUS_WEBHOOK_URL || "https://api.kivaiprod.ru/api/webhooks/prodamus"
  }
});

export const isProduction = config.env === "production";

