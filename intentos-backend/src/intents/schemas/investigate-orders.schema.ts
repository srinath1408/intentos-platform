import { z } from 'zod';
import { ALLOWED_TIME_PRESETS, CurrencyCodeSchema } from './compare-top-products.schema.js';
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
    currency: CurrencyCodeSchema,
  })
  .strict();

const InvestigateFilterOrdersObjectSchema = z
  .object({
    intent: z.literal('investigate_orders'),
    mode: z.literal('filter_orders'),
    filter: z.enum(ALLOWED_ORDER_FILTERS),
    timePreset: z.enum(ALLOWED_TIME_PRESETS).default('month_to_date'),
    limit: z.number().int().min(1).max(50).default(20),
    minTotal: z.number().finite().min(0).optional(),
    maxTotal: z.number().finite().min(0).optional(),
    currency: CurrencyCodeSchema,
  })
  .strict();

export const InvestigateFilterOrdersSchema = InvestigateFilterOrdersObjectSchema.refine(
  (data) => data.minTotal === undefined || data.maxTotal === undefined || data.minTotal <= data.maxTotal,
  { message: 'minTotal cannot exceed maxTotal', path: ['minTotal'] }
);

export const InvestigateOrderSummarySchema = z
  .object({
    intent: z.literal('investigate_orders'),
    mode: z.literal('order_summary'),
    timePreset: z.enum(ALLOWED_TIME_PRESETS).default('month_to_date'),
    currency: CurrencyCodeSchema,
  })
  .strict();

export const InvestigateOrdersActionSchema = z
  .discriminatedUnion('mode', [
    InvestigateOrderDetailSchema,
    InvestigateFilterOrdersObjectSchema,
    InvestigateOrderSummarySchema,
  ])
  .superRefine((data, ctx) => {
    if (
      data.mode === 'filter_orders' &&
      data.minTotal !== undefined &&
      data.maxTotal !== undefined &&
      data.minTotal > data.maxTotal
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'minTotal cannot exceed maxTotal',
        path: ['minTotal'],
      });
    }
  });

export type InvestigateOrdersAction = z.infer<typeof InvestigateOrdersActionSchema>;
export type InvestigateOrdersMode = InvestigateOrdersAction['mode'];
