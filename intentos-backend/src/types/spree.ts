import { z } from 'zod';

export const SpreeStoreSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  code: z.string().optional(),
  default_currency: z.string().min(3),
  timezone: z.string().min(1).nullable().optional(),
});

export type SpreeStore = z.infer<typeof SpreeStoreSchema>;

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
