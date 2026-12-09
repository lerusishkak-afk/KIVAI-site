import { z } from "zod";

export const orderSchema = z.object({
  customer: z.object({
    name: z.string().trim().min(3).max(120),
    phone: z.string().trim().min(10).max(24),
    email: z.string().trim().email().max(254)
  }),
  quantity: z.literal(1),
  pickup_point: z.object({
    id: z.union([z.string(), z.number()]).transform(String),
    address: z.string().trim().min(5).max(500),
    schedule: z.string().trim().max(300).optional().default(""),
    lat: z.coerce.number().finite(),
    lng: z.coerce.number().finite()
  }),
  terms_accepted: z.literal(true),
  data_consent: z.literal(true)
});

