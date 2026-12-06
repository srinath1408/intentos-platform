import { z } from 'zod';
import { SpreeApiError } from '../../config/env.js';
import { parseMoney } from '../../domain/money.js';
import { scanOrders } from '../../domain/order-scanner.js';
import { resolveDateRange } from '../../domain/time-range.js';
import { OperationRegistry } from '../operation-registry.js';

const DEFAULT_PAYMENT_CHECK_CONCURRENCY = 4;
const MAX_PAYMENT_CANDIDATE_ORDERS = 25;

export interface DefaultOperationRegistryOptions {
  paymentConcurrency?: number;
}

const CandidateOrderSchema = z.object({
  order_id: z.string(),
  order_number: z.string(),
  order_status: z.string(),
  payment_status: z.string().nullable(),
  fulfillment_status: z.string().nullable(),
  total: z.number(),
  currency: z.string(),
  created_at: z.string(),
  items: z.array(
    z.object({
      variant_id: z.string().nullable(),
      name: z.string(),
      quantity: z.number(),
    })
  ),
});

const FilterHighValueOutputSchema = z.object({
  orders: z.array(CandidateOrderSchema),
  coverage: z.object({
    truncated: z.boolean(),
    orders_scanned: z.number(),
    raw_scanned: z.number().optional(),
    pages_scanned: z.number().optional(),
    maximum_orders: z.number(),
    total_matching_orders: z.number().nullable(),
    completeness: z.enum(['complete', 'partial', 'unknown']).optional(),
    coverage_warning: z.string().nullable(),
  }),
});

const PaymentReadinessOutputSchema = z.object({
  available: z.boolean(),
  by_order_number: z
    .record(
      z.object({
        payment_ready: z.boolean(),
        payment_readiness: z.enum(['paid', 'unpaid_or_failed', 'unknown_unverified']),
        completed_payments: z.number(),
        failed_payments: z.number(),
      })
    )
    .optional(),
});

const StockCheckOutputSchema = z.object({
  available: z.boolean(),
  by_variant_id: z
    .record(
      z.object({
        total_available: z.number(),
        backorderable: z.boolean(),
      })
    )
    .optional(),
});

const PrioritizedOrderPlanItemSchema = z.object({
  priority_rank: z.number(),
  order_number: z.string(),
  total: z.number(),
  currency: z.string(),
  created_at: z.string(),
  fulfillment_status: z.string().nullable(),
  payment_status: z.string().nullable(),
  payment_ready: z.boolean().nullable(),
  payment_readiness: z.enum(['paid', 'unpaid_or_failed', 'unknown_unverified']),
  stock_status: z.enum(['in_stock', 'insufficient_stock', 'unknown']),
  items: z.array(
    z.object({
      name: z.string(),
      quantity: z.number(),
      variant_id: z.string().nullable(),
      available_units: z.number().nullable(),
    })
  ),
});

export const PrioritizedFulfillmentPlanResultSchema = z.object({
  plan_items: z.array(PrioritizedOrderPlanItemSchema),
  total_orders_in_plan: z.number(),
  currencies_present: z.array(z.string()),
  coverage: FilterHighValueOutputSchema.shape.coverage,
  warnings: z.array(z.string()),
});

export function createDefaultOperationRegistry(
  options: DefaultOperationRegistryOptions = {}
): OperationRegistry {
  const paymentConcurrency =
    typeof options.paymentConcurrency === 'number' &&
    Number.isFinite(options.paymentConcurrency) &&
    options.paymentConcurrency >= 1
      ? Math.floor(options.paymentConcurrency)
      : DEFAULT_PAYMENT_CHECK_CONCURRENCY;

  const registry = new OperationRegistry();

  registry.register({
    id: 'orders.filter_high_value_unfulfilled',
    kind: 'read',
    description: 'Fetch placed, unfulfilled orders meeting a minimum order total within a date preset.',
    requiredPermissions: ['read_orders'],
    inputSchema: z.object({
      minTotal: z.number().min(0),
      timePreset: z.enum([
        'today',
        'yesterday',
        'last_7_days',
        'week_to_date',
        'month_to_date',
        'last_month',
        'last_30_days',
        'quarter_to_date',
        'year_to_date',
      ]),
    }),
    outputSchema: FilterHighValueOutputSchema,
    execute: async (input, ctx) => {
      const { since, until } = resolveDateRange(input.timePreset);
      const { orders, coverage } = await scanOrders(ctx.spreeClient, ctx.auth, {
        sort: '-total',
        expand: ['items'],
        signal: ctx.signal,
        q: {
          status_eq: 'placed',
          fulfillment_status_eq: 'unfulfilled',
          total_gteq: input.minTotal,
          created_at_gteq: since,
          created_at_lteq: until,
        },
        filterItem: (order) => parseMoney(order.total) >= input.minTotal,
      });

      const collected = orders.map((order) => ({
        order_id: order.id,
        order_number: order.number,
        order_status: order.status,
        payment_status: order.payment_status ?? null,
        fulfillment_status: order.fulfillment_status ?? null,
        total: parseMoney(order.total),
        currency: order.currency,
        created_at: order.created_at,
        items: (order.items ?? []).map((item) => ({
          variant_id: item.variant_id ?? null,
          name: item.name,
          quantity: item.quantity,
        })),
      }));

      return {
        orders: collected,
        coverage,
      };
    },
  });

  registry.register({
    id: 'payments.verify_order_readiness',
    kind: 'read',
    description: 'Verify payment readiness for candidate orders via Admin API payments endpoint.',
    requiredPermissions: ['read_orders', 'read_payments'],
    inputSchema: z.object({
      orders: z.array(CandidateOrderSchema).default([]),
    }),
    outputSchema: PaymentReadinessOutputSchema,
    execute: async (input, ctx) => {
      const candidates = (input.orders ?? []).slice(0, MAX_PAYMENT_CANDIDATE_ORDERS);
      const byOrder: Record<
        string,
        {
          payment_ready: boolean;
          payment_readiness: 'paid' | 'unpaid_or_failed' | 'unknown_unverified';
          completed_payments: number;
          failed_payments: number;
        }
      > = {};

      if (candidates.length === 0) {
        return { available: true, by_order_number: byOrder };
      }

      const results = new Array<{
        order_number: string;
        value: {
          payment_ready: boolean;
          payment_readiness: 'paid' | 'unpaid_or_failed' | 'unknown_unverified';
          completed_payments: number;
          failed_payments: number;
        };
      }>(candidates.length);

      let nextIdx = 0;
      let successCount = 0;
      let authError: SpreeApiError | null = null;
      let firstError: unknown = null;
      let abortError: unknown = null;

      const authAbortController = new AbortController();
      const paymentSignal = ctx.signal
        ? AbortSignal.any([ctx.signal, authAbortController.signal])
        : authAbortController.signal;

      const workerCount = Math.min(paymentConcurrency, candidates.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
          if (paymentSignal.aborted) {
            return;
          }
          const idx = nextIdx;
          nextIdx += 1;
          if (idx >= candidates.length) {
            return;
          }
          const order = candidates[idx]!;
          try {
            const paymentRes = await ctx.spreeClient.listOrderPayments(ctx.auth, order.order_id, {
              limit: 50,
              signal: paymentSignal,
            });
            const completed = paymentRes.data.filter((p) => p.status === 'completed').length;
            const failed = paymentRes.data.filter((p) => p.status === 'failed').length;
            const isPaid = order.payment_status === 'paid' && completed > 0;
            successCount += 1;
            results[idx] = {
              order_number: order.order_number,
              value: {
                payment_ready: isPaid,
                payment_readiness: isPaid ? 'paid' : 'unpaid_or_failed',
                completed_payments: completed,
                failed_payments: failed,
              },
            };
          } catch (error) {
            if (error instanceof SpreeApiError && (error.statusCode === 401 || error.statusCode === 403)) {
              if (authError === null) {
                authError = error;
              }
              authAbortController.abort();
              return;
            }
            if (authAbortController.signal.aborted) {
              return;
            }
            if (ctx.signal?.aborted) {
              if (abortError === null) abortError = error;
              return;
            }
            if (firstError === null) firstError = error;
            results[idx] = {
              order_number: order.order_number,
              value: {
                payment_ready: false,
                payment_readiness: 'unknown_unverified',
                completed_payments: 0,
                failed_payments: 0,
              },
            };
          }
        }
      });

      await Promise.all(workers);

      if (authError !== null) {
        throw authError;
      }
      if (abortError !== null) {
        throw abortError;
      }
      if (successCount === 0 && firstError !== null) {
        throw firstError;
      }

      for (const entry of results) {
        if (entry) {
          byOrder[entry.order_number] = entry.value;
        }
      }

      return {
        available: true,
        by_order_number: byOrder,
      };
    },
  });

  registry.register({
    id: 'stock.check_levels',
    kind: 'read',
    description: 'Check stock availability for variant IDs across store stock locations.',
    requiredPermissions: ['read_stock'],
    inputSchema: z.object({
      orders: z.array(CandidateOrderSchema).default([]),
    }),
    outputSchema: StockCheckOutputSchema,
    execute: async (input, ctx) => {
      const variantIds = Array.from(
        new Set(
          (input.orders ?? [])
            .flatMap((o) => o.items.map((i) => i.variant_id))
            .filter((v): v is string => typeof v === 'string' && v.length > 0)
        )
      );

      if (variantIds.length === 0) {
        return { available: true, by_variant_id: {} };
      }

      const res = await ctx.spreeClient.listStockLevels(ctx.auth, {
        limit: 100,
        signal: ctx.signal,
        q: { variant_id_in: variantIds },
      });

      const byVariant: Record<string, { total_available: number; backorderable: boolean }> = {};
      for (const sl of res.data) {
        if (!sl.variant_id) continue;
        const available = sl.available_count ?? sl.count_on_hand;
        const prev = byVariant[sl.variant_id] ?? { total_available: 0, backorderable: false };
        byVariant[sl.variant_id] = {
          total_available: prev.total_available + available,
          backorderable: prev.backorderable || Boolean(sl.backorderable),
        };
      }

      return {
        available: true,
        by_variant_id: byVariant,
      };
    },
  });

  registry.register({
    id: 'fulfillment.prioritize_plan',
    kind: 'transform',
    description: 'Build a deterministic prioritized fulfillment plan from validated order, payment, and stock data.',
    requiredPermissions: [],
    inputSchema: z.object({
      ordersData: FilterHighValueOutputSchema,
      paymentReadiness: PaymentReadinessOutputSchema,
      stockData: StockCheckOutputSchema,
    }),
    outputSchema: PrioritizedFulfillmentPlanResultSchema,
    execute: async (input) => {
      const warnings: string[] = [];
      if (input.ordersData.coverage.coverage_warning) {
        warnings.push(input.ordersData.coverage.coverage_warning);
      }
      if (!input.paymentReadiness.available) {
        warnings.push(
          'Detailed payment-attempt verification was unavailable (missing read_payments or API error); payment readiness is marked unknown_unverified.'
        );
      }
      if (!input.stockData.available) {
        warnings.push(
          'Stock availability enrichment was unavailable (missing read_stock or API error); stock status is marked unknown and not assumed available or zero.'
        );
      }

      const sorted = [...input.ordersData.orders].sort((a, b) => {
        if (b.total !== a.total) return b.total - a.total;
        const timeDiff = Date.parse(a.created_at) - Date.parse(b.created_at);
        if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
        return a.order_number.localeCompare(b.order_number);
      });

      const planItems = sorted.map((order, idx) => {
        const payInfo = input.paymentReadiness.available
          ? input.paymentReadiness.by_order_number?.[order.order_number]
          : undefined;

        const paymentReady = payInfo ? payInfo.payment_ready : null;
        const paymentReadiness = payInfo ? payInfo.payment_readiness : ('unknown_unverified' as const);

        let stockStatus: 'in_stock' | 'insufficient_stock' | 'unknown' = 'unknown';
        const itemsWithStock = order.items.map((item) => {
          const stockInfo =
            input.stockData.available && item.variant_id
              ? input.stockData.by_variant_id?.[item.variant_id]
              : undefined;
          return {
            name: item.name,
            quantity: item.quantity,
            variant_id: item.variant_id,
            available_units: stockInfo ? stockInfo.total_available : null,
          };
        });

        if (input.stockData.available && itemsWithStock.length > 0) {
          const allKnown = itemsWithStock.every((i) => i.available_units !== null);
          if (allKnown) {
            const allSufficient = itemsWithStock.every((i) => (i.available_units ?? 0) >= i.quantity);
            stockStatus = allSufficient ? 'in_stock' : 'insufficient_stock';
          }
        }

        return {
          priority_rank: idx + 1,
          order_number: order.order_number,
          total: order.total,
          currency: order.currency,
          created_at: order.created_at,
          fulfillment_status: order.fulfillment_status,
          payment_status: order.payment_status,
          payment_ready: paymentReady,
          payment_readiness: paymentReadiness,
          stock_status: stockStatus,
          items: itemsWithStock,
        };
      });

      const currenciesPresent = Array.from(new Set(planItems.map((p) => p.currency).filter(Boolean)));
      if (currenciesPresent.length > 1) {
        warnings.push(
          `Multiple currencies detected (${currenciesPresent.join(', ')}). Order values are displayed per order in native currency.`
        );
      }

      return {
        plan_items: planItems,
        total_orders_in_plan: planItems.length,
        currencies_present: currenciesPresent,
        coverage: input.ordersData.coverage,
        warnings,
      };
    },
  });

  return registry;
}
