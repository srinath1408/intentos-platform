import { z } from 'zod';
import { ALLOWED_CURRENCIES, ALLOWED_TIME_PRESETS } from './compare-top-products.schema.js';
import { ORDER_IDENTIFIER_PATTERN } from './investigate-payments.schema.js';

export const ALLOWED_ORDER_FILTERS = [
  'unfulfilled',
  'awaiting_shipment',
  'canceled',
  'multi_shipment',
] as const;

export type OrderFilterType = (typeof ALLOWED_ORDER_FILTERS)[number];

export const InvestigateOrderDetailSchema = z
  .object({
    intent: z.literal('investigate_orders'),
    mode: z.literal('order_lookup'),
    orderIdentifier: z
      .string()
      .trim()
      .regex(
        ORDER_IDENTIFIER_PATTERN,
        'Invalid order identifier. Expected order number (e.g. R1072) or prefixed ID (e.g. or_...)'
      ),
    currency: z.enum(ALLOWED_CURRENCIES).default('INR'),
  })
  .strict();

export const InvestigateFilterOrdersSchema = z
  .object({
    intent: z.literal('investigate_orders'),
    mode: z.literal('filter_orders'),
    filter: z.enum(ALLOWED_ORDER_FILTERS),
    timePreset: z.enum(ALLOWED_TIME_PRESETS).default('month_to_date'),
    limit: z.number().int().min(1).max(50).default(20),
    currency: z.enum(ALLOWED_CURRENCIES).default('INR'),
  })
  .strict();

export const InvestigateOrderSummarySchema = z
  .object({
    intent: z.literal('investigate_orders'),
    mode: z.literal('order_summary'),
    timePreset: z.enum(ALLOWED_TIME_PRESETS).default('month_to_date'),
    currency: z.enum(ALLOWED_CURRENCIES).default('INR'),
  })
  .strict();

export const InvestigateOrdersActionSchema = z.discriminatedUnion('mode', [
  InvestigateOrderDetailSchema,
  InvestigateFilterOrdersSchema,
  InvestigateOrderSummarySchema,
]);

export type InvestigateOrdersAction = z.infer<typeof InvestigateOrdersActionSchema>;
export type InvestigateOrdersMode = InvestigateOrdersAction['mode'];
