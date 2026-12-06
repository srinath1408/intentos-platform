import { z } from 'zod';

export const SpreeStoreSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  code: z.string().optional(),
  default_currency: z.string().min(3),
  timezone: z.string().min(1).nullable().optional(),
});

export type SpreeStore = z.infer<typeof SpreeStoreSchema>;

export const SpreeMeUserSchema = z
  .object({
    id: z.string().trim().min(1),
  })
  .passthrough();

export const SpreeMeSchema = z
  .object({
    user: SpreeMeUserSchema,
    permission_keys: z.array(z.string()).optional(),
  })
  .passthrough();

export type SpreeMe = z.infer<typeof SpreeMeSchema>;

export const SpreeMoneyMetricSchema = z.object({
  value: z.union([z.string(), z.number()]),
  display: z.string().optional(),
});

export const SpreeIntegerMetricSchema = z.object({
  value: z.number(),
});

export const SpreeProductDimensionSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  meta: z
    .object({
      slug: z.string().optional(),
      thumbnail_url: z.string().nullable().optional(),
      price: z.string().nullable().optional(),
    })
    .optional(),
});

export const SpreeReportingRowSchema = z.object({
  dimensions: z.object({
    product: SpreeProductDimensionSchema,
  }),
  metrics: z.object({
    net_sales: SpreeMoneyMetricSchema,
    gross_sales: SpreeMoneyMetricSchema.optional(),
    units_sold: SpreeIntegerMetricSchema,
  }),
});

export const SpreeReportingResponseSchema = z.object({
  meta: z.object({
    currency: z.string().min(3),
    time_range: z.object({
      since: z.string(),
      until: z.string(),
    }),
    metrics: z.array(z.string()),
    dimensions: z.array(z.object({ name: z.string() })),
  }),
  totals: z.object({
    net_sales: SpreeMoneyMetricSchema,
    gross_sales: SpreeMoneyMetricSchema.optional(),
    units_sold: SpreeIntegerMetricSchema,
  }),
  rows: z.array(SpreeReportingRowSchema),
});

export type SpreeReportingResponse = z.infer<typeof SpreeReportingResponseSchema>;
export type SpreeReportingRow = z.infer<typeof SpreeReportingRowSchema>;

export interface SpreeReportingQueryRequest {
  metrics: string[];
  dimensions: string[];
  time_range: { preset: string } | { since: string; until: string };
  sort?: string;
  limit?: number;
  currency?: string;
}

export const SpreeCreditCardSchema = z
  .object({
    id: z.string().min(1).optional(),
    brand: z.string(),
    last4: z.string(),
    month: z.number(),
    year: z.number(),
    name: z.string().nullable().optional(),
    default: z.boolean().optional(),
    gateway_payment_profile_id: z.string().nullable().optional(),
    payment_method_id: z.string().nullable().optional(),
    customer_id: z.string().nullable().optional(),
  })
  .passthrough();

export type SpreeCreditCard = z.infer<typeof SpreeCreditCardSchema>;

export const SpreePaymentMethodSummarySchema = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    description: z.string().nullable().optional(),
    type: z.string().optional(),
    session_required: z.boolean().optional(),
    source_required: z.boolean().optional(),
  })
  .passthrough();

export type SpreePaymentMethodSummary = z.infer<typeof SpreePaymentMethodSummarySchema>;

export const SpreePaymentCaptureEventSchema = z
  .object({
    id: z.string().min(1),
    status: z.string(),
    transaction_id: z.string().nullable().optional(),
    amount: z.union([z.string(), z.number()]),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
  })
  .passthrough();

export const SpreePaymentSchema = z
  .object({
    id: z.string().min(1),
    number: z.string().min(1),
    status: z.string().min(1),
    amount: z.union([z.string(), z.number()]),
    captured_amount: z.union([z.string(), z.number()]).optional(),
    payment_method_id: z.string().nullable().optional(),
    order_id: z.string().nullable().optional(),
    response_code: z.string().nullable().optional(),
    avs_response: z.string().nullable().optional(),
    cvv_response_code: z.string().nullable().optional(),
    cvv_response_message: z.string().nullable().optional(),
    avs_risky: z.boolean().optional(),
    cvv_risky: z.boolean().optional(),
    can_void: z.boolean().optional(),
    can_capture: z.boolean().optional(),
    requested_action: z.string().nullable().optional(),
    gateway_dashboard_payment_url: z.string().nullable().optional(),
    source_type: z.string().nullable().optional(),
    source_id: z.string().nullable().optional(),
    source: z.record(z.unknown()).nullable().optional(),
    payment_method: SpreePaymentMethodSummarySchema.nullable().optional(),
    capture_events: z.array(SpreePaymentCaptureEventSchema).optional(),
    created_at: z.string(),
    updated_at: z.string().optional(),
  })
  .passthrough();

export type SpreePayment = z.infer<typeof SpreePaymentSchema>;

export const SpreeLineItemSchema = z
  .object({
    id: z.string().min(1),
    variant_id: z.string().min(1).optional(),
    quantity: z.number(),
    currency: z.string().min(3),
    name: z.string(),
    slug: z.string().optional(),
    options_text: z.string().optional(),
    price: z.union([z.string(), z.number()]),
    total: z.union([z.string(), z.number()]),
  })
  .passthrough();

export type SpreeLineItem = z.infer<typeof SpreeLineItemSchema>;

export const SpreeFulfillmentSchema = z
  .object({
    id: z.string().min(1),
    number: z.string().min(1),
    status: z.string().min(1),
    fulfillment_type: z.string().optional(),
    tracking: z.string().nullable().optional(),
    tracking_url: z.string().nullable().optional(),
    fulfilled_at: z.string().nullable().optional(),
    delivered_at: z.string().nullable().optional(),
    total: z.union([z.string(), z.number()]).optional(),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
  })
  .passthrough();

export type SpreeFulfillment = z.infer<typeof SpreeFulfillmentSchema>;

export const SpreeOrderSchema = z
  .object({
    id: z.string().min(1),
    number: z.string().min(1),
    status: z.string().min(1),
    payment_status: z.string().nullable().optional(),
    fulfillment_status: z.string().nullable().optional(),
    currency: z.string().min(3),
    total: z.union([z.string(), z.number()]),
    total_quantity: z.number().optional(),
    payment_total: z.union([z.string(), z.number()]).optional(),
    amount_due: z.union([z.string(), z.number()]).optional(),
    amount_left_to_pay: z.union([z.string(), z.number()]).optional(),
    completed_at: z.string().nullable().optional(),
    canceled_at: z.string().nullable().optional(),
    cancel_reason_name: z.string().nullable().optional(),
    created_at: z.string(),
    updated_at: z.string().optional(),
    payments: z.array(SpreePaymentSchema).optional(),
    items: z.array(SpreeLineItemSchema).optional(),
    fulfillments: z.array(SpreeFulfillmentSchema).optional(),
  })
  .passthrough();

export type SpreeOrder = z.infer<typeof SpreeOrderSchema>;

export const SpreeCollectionMetaSchema = z
  .object({
    page: z.number().optional(),
    limit: z.number().optional(),
    count: z.number().optional(),
    pages: z.number().optional(),
    from: z.number().nullable().optional(),
    to: z.number().nullable().optional(),
    in: z.number().optional(),
    previous: z.number().nullable().optional(),
    next: z.number().nullable().optional(),
  })
  .passthrough();

export type SpreeCollectionMeta = z.infer<typeof SpreeCollectionMetaSchema>;

export const SpreeOrderListResponseSchema = z.object({
  data: z.array(SpreeOrderSchema),
  meta: SpreeCollectionMetaSchema.optional(),
});

export type SpreeOrderListResponse = z.infer<typeof SpreeOrderListResponseSchema>;

export const SpreePaymentListResponseSchema = z.object({
  data: z.array(SpreePaymentSchema),
  meta: SpreeCollectionMetaSchema.optional(),
});

export type SpreePaymentListResponse = z.infer<typeof SpreePaymentListResponseSchema>;

export const SpreeFulfillmentListResponseSchema = z.object({
  data: z.array(SpreeFulfillmentSchema),
  meta: SpreeCollectionMetaSchema.optional(),
});

export type SpreeFulfillmentListResponse = z.infer<typeof SpreeFulfillmentListResponseSchema>;

export const SpreeStockLevelSchema = z
  .object({
    id: z.string().min(1),
    variant_id: z.string().nullable().optional(),
    stock_location_id: z.string().nullable().optional(),
    stock_location_name: z.string().nullable().optional(),
    variant_name: z.string().nullable().optional(),
    variant_sku: z.string().nullable().optional(),
    count_on_hand: z.number(),
    allocated_count: z.number().optional(),
    available_count: z.number().optional(),
    reserved_count: z.number().optional(),
    incoming_count: z.number().optional(),
    purchasable_count: z.number().optional(),
    backorderable: z.boolean().optional(),
  })
  .passthrough();

export type SpreeStockLevel = z.infer<typeof SpreeStockLevelSchema>;

export const SpreeStockLevelListResponseSchema = z.object({
  data: z.array(SpreeStockLevelSchema),
  meta: SpreeCollectionMetaSchema.optional(),
});

export type SpreeStockLevelListResponse = z.infer<typeof SpreeStockLevelListResponseSchema>;

export const SpreeRefundSchema = z
  .object({
    id: z.string().min(1),
    amount: z.union([z.string(), z.number()]).nullable(),
    payment_id: z.string().nullable().optional(),
    transaction_id: z.string().nullable().optional(),
    status: z.string().optional(),
    failure_reason: z.string().nullable().optional(),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
  })
  .passthrough();

export type SpreeRefund = z.infer<typeof SpreeRefundSchema>;

export const SpreeRefundListResponseSchema = z.object({
  data: z.array(SpreeRefundSchema),
  meta: SpreeCollectionMetaSchema.optional(),
});

export type SpreeRefundListResponse = z.infer<typeof SpreeRefundListResponseSchema>;
