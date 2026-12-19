import { z } from 'zod';

export const intervalSchema = z.enum(['month', 'year']);

export const cardSchema = z.object({
  number: z.string().trim().min(1, 'Card number is required'),
  expMonth: z.coerce.number().int().min(1).max(12),
  expYear: z.coerce
    .number()
    .int()
    .transform((y) => (y < 100 ? 2000 + y : y))
    .pipe(z.number().min(2000).max(2100)),
  cvc: z.string().trim().regex(/^\d{3,4}$/, 'CVC must be 3 or 4 digits'),
});

export const subscribeSchema = z.object({
  planId: z.string().min(1),
  interval: intervalSchema,
  card: cardSchema,
});

export const changePlanSchema = z.object({
  planId: z.string().min(1),
  interval: intervalSchema,
});

export const cancelSchema = z.object({
  mode: z.enum(['immediate', 'period_end']),
});

export const paymentMethodSchema = z.object({ card: cardSchema });

export const advanceClockSchema = z.object({
  days: z.coerce.number().positive().max(3660),
});
