import { z } from 'zod';
import {
  ALLOWED_CURRENCIES,
  ALLOWED_TIME_PRESETS,
  CompareTopProductsActionSchema,
} from './compare-top-products.schema.js';

export const ORDER_IDENTIFIER_PATTERN = /^(?:R\d+|or_[A-Za-z0-9]+)$/i;

export const InvestigateOrderLookupSchema = z
  .object({
    intent: z.literal('investigate_payments'),
    mode: z.literal('order_lookup'),
    orderIdentifier: z
      .string()
      .trim()
      .regex(ORDER_IDENTIFIER_PATTERN, 'Invalid order identifier. Expected order number (e.g. R1072) or prefixed ID (e.g. or_...)'),
    currency: z.enum(ALLOWED_CURRENCIES).default('INR'),
  })
  .strict();

export const InvestigateFailedOrRetriedOrdersSchema = z
  .object({
    intent: z.literal('investigate_payments'),
    mode: z.literal('failed_or_retried_orders'),
    timePreset: z.enum(ALLOWED_TIME_PRESETS).default('month_to_date'),
    limit: z.number().int().min(1).max(50).default(20),
    includeVoidedCanceled: z.boolean().default(true),
    currency: z.enum(ALLOWED_CURRENCIES).default('INR'),
  })
  .strict();

export const InvestigatePaymentSummarySchema = z
  .object({
    intent: z.literal('investigate_payments'),
    mode: z.literal('summary'),
    timePreset: z.enum(ALLOWED_TIME_PRESETS).default('month_to_date'),
    currency: z.enum(ALLOWED_CURRENCIES).default('INR'),
  })
  .strict();

export const InvestigatePaymentsActionSchema = z.discriminatedUnion('mode', [
  InvestigateOrderLookupSchema,
  InvestigateFailedOrRetriedOrdersSchema,
  InvestigatePaymentSummarySchema,
]);

export type InvestigatePaymentsAction = z.infer<typeof InvestigatePaymentsActionSchema>;
export type InvestigatePaymentsMode = InvestigatePaymentsAction['mode'];

export const IntentActionSchema = z.union([
  CompareTopProductsActionSchema,
  InvestigatePaymentsActionSchema,
]);

export type IntentAction = z.infer<typeof IntentActionSchema>;
