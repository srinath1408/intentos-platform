import { z } from 'zod';

export const ALLOWED_TIME_PRESETS = [
  'today',
  'yesterday',
  'last_7_days',
  'week_to_date',
  'month_to_date',
  'last_month',
  'last_30_days',
  'quarter_to_date',
  'year_to_date',
] as const;

export const CurrencyCodeSchema = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional();
export const ALLOWED_RANKING_METRICS = ['revenue', 'units_sold', 'price'] as const;
export const ALLOWED_SORT_BY = ['weighted_score', 'revenue', 'units_sold', 'price'] as const;
export const ALLOWED_SORT_DIRECTIONS = ['desc', 'asc'] as const;

export const CompareTopProductsActionSchema = z.object({
  intent: z.literal('compare_top_products'),
  limit: z.number().int().min(1).max(20).default(3),
  timePreset: z.enum(ALLOWED_TIME_PRESETS).default('month_to_date'),
  currency: CurrencyCodeSchema,
  metrics: z.array(z.enum(ALLOWED_RANKING_METRICS)).min(1).default(['revenue', 'units_sold', 'price']),
  sortBy: z.enum(ALLOWED_SORT_BY).default('weighted_score'),
  sortDirection: z.enum(ALLOWED_SORT_DIRECTIONS).default('desc'),
  rankingMethod: z.literal('weighted_normalized_score').default('weighted_normalized_score'),
  revenueWeight: z.literal(0.5).default(0.5),
  unitsWeight: z.literal(0.5).default(0.5),
});

export type CompareTopProductsAction = z.infer<typeof CompareTopProductsActionSchema>;
export type ProductSortBy = (typeof ALLOWED_SORT_BY)[number];
export type SortDirection = (typeof ALLOWED_SORT_DIRECTIONS)[number];
export type TimePreset = (typeof ALLOWED_TIME_PRESETS)[number];
