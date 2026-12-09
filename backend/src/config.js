import "dotenv/config";

const numberFromEnv = (name, fallback) => {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const config = Object.freeze({
  env: process.env.NODE_ENV || "development",
  port: numberFromEnv("PORT", 3000),
  publicSiteUrl: process.env.PUBLIC_SITE_URL || "https://kivaiprod.ru",
  databaseUrl: process.env.DATABASE_URL || "",
  productPrice: numberFromEnv("PRODUCT_PRICE", 2000),
  deliveryPrice: numberFromEnv("DELIVERY_PRICE", 300),
  saleLimit: numberFromEnv("SALE_LIMIT", 145),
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

