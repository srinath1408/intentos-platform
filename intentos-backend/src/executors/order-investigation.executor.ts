import { SpreeClient, SpreeRequestAuth } from '../clients/spree-client.js';
import { TimePreset } from '../intents/schemas/compare-top-products.schema.js';
import { InvestigateOrdersAction } from '../intents/schemas/investigate-orders.schema.js';
import { IntentOsAuthContext } from '../middleware/auth.js';
import {
  OrderCurrencyTotal,
  OrderIntelligenceResponse,
  PaymentInvestigationCoverage,
  SanitizedOrderDetail,
  SanitizedOrderFulfillment,
  SanitizedOrderLineItem,
} from '../types/intent.js';
import { SpreeFulfillment, SpreeLineItem, SpreeOrder, SpreeStore } from '../types/spree.js';

const MAX_ORDER_PAGES = 5;
const ORDERS_PAGE_LIMIT = 50;
const MAX_ORDERS_SCANNED = MAX_ORDER_PAGES * ORDERS_PAGE_LIMIT;

function parseMoney(value: string | number | undefined | null): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function resolveDateRange(preset: TimePreset, now: Date = new Date()): { since: string; until: string } {
  const end = new Date(now);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));

  switch (preset) {
    case 'today':
      break;
    case 'yesterday': {
      start.setUTCDate(start.getUTCDate() - 1);
      const yEnd = new Date(start);
      yEnd.setUTCHours(23, 59, 59, 999);
      return { since: start.toISOString(), until: yEnd.toISOString() };
    }
    case 'last_7_days':
      start.setUTCDate(start.getUTCDate() - 6);
      break;
    case 'week_to_date': {
      const day = start.getUTCDay();
      const diffToMonday = day === 0 ? 6 : day - 1;
      start.setUTCDate(start.getUTCDate() - diffToMonday);
      break;
    }
    case 'month_to_date':
      start.setUTCDate(1);
      break;
    case 'last_month': {
      const firstOfThisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
      const lastOfPrevMonth = new Date(firstOfThisMonth.getTime() - 1);
      const firstOfPrevMonth = new Date(
        Date.UTC(lastOfPrevMonth.getUTCFullYear(), lastOfPrevMonth.getUTCMonth(), 1, 0, 0, 0, 0)
      );
      return { since: firstOfPrevMonth.toISOString(), until: lastOfPrevMonth.toISOString() };
    }
    case 'last_30_days':
      start.setUTCDate(start.getUTCDate() - 29);
      break;
    case 'quarter_to_date': {
      const quarterStartMonth = Math.floor(now.getUTCMonth() / 3) * 3;
      start.setUTCMonth(quarterStartMonth, 1);
      break;
    }
    case 'year_to_date':
      start.setUTCMonth(0, 1);
      break;
  }

  return { since: start.toISOString(), until: end.toISOString() };
}

function sanitizeLineItem(item: SpreeLineItem): SanitizedOrderLineItem {
  return {
    name: item.name,
    quantity: item.quantity,
    unit_price: parseMoney(item.price),
    total: parseMoney(item.total),
    currency: item.currency,
  };
}

function sanitizeFulfillment(fulfillment: SpreeFulfillment): SanitizedOrderFulfillment {
  return {
    number: fulfillment.number,
    status: fulfillment.status,
    fulfillment_type: fulfillment.fulfillment_type ?? null,
    fulfilled_at: fulfillment.fulfilled_at ?? null,
    delivered_at: fulfillment.delivered_at ?? null,
    tracking: fulfillment.tracking ?? null,
    tracking_url: fulfillment.tracking_url ?? null,
  };
}

function sanitizeOrder(order: SpreeOrder, fulfillmentsOverride?: SpreeFulfillment[]): SanitizedOrderDetail {
  const items = (order.items ?? []).map(sanitizeLineItem);
  const fulfillments = (fulfillmentsOverride ?? order.fulfillments ?? []).map(sanitizeFulfillment);
  const derivedQty = items.reduce((sum, item) => sum + item.quantity, 0);

  return {
    order_number: order.number,
    order_status: order.status,
    payment_status: order.payment_status ?? null,
    fulfillment_status: order.fulfillment_status ?? null,
    currency: order.currency,
    total: parseMoney(order.total),
    total_quantity: order.total_quantity ?? derivedQty,
    created_at: order.created_at,
    completed_at: order.completed_at ?? null,
    canceled_at: order.canceled_at ?? null,
    cancel_reason_name: order.cancel_reason_name ?? null,
    items,
    fulfillments,
  };
}

export class OrderInvestigationExecutor {
  constructor(private readonly spreeClient: SpreeClient) {}

  async execute(
    action: InvestigateOrdersAction,
    authContext: IntentOsAuthContext = { mode: 'service' },
    verifiedStore?: SpreeStore
  ): Promise<OrderIntelligenceResponse> {
    const spreeAuth = this.toSpreeAuth(authContext);
    const store = verifiedStore ?? (await this.spreeClient.getStore(spreeAuth));
    const timezone = store.timezone ?? 'UTC';
    const fallbackCurrency = store.default_currency || action.currency;

    const authMeta = {
      spree_auth_mode: authContext.mode === 'user_jwt' ? ('user_jwt' as const) : this.spreeClient.authMode,
      per_user_rbac_propagated: authContext.mode === 'user_jwt',
    };

    if (action.mode === 'order_lookup') {
      const order = await this.spreeClient.getOrder(spreeAuth, action.orderIdentifier, [
        'items',
        'fulfillments',
      ]);
      // Always query the nested fulfillments endpoint so Spree's read_fulfillments RBAC is enforced.
      const fulfillmentList = await this.spreeClient.listOrderFulfillments(spreeAuth, order.id, {
        limit: 100,
      });
      const sanitized = sanitizeOrder(order, fulfillmentList.data);
      const orderCurrency = sanitized.currency || fallbackCurrency;

      return {
        intent: 'investigate_orders',
        mode: 'order_lookup',
        period: null,
        currency: orderCurrency,
        currencies_present: [orderCurrency],
        coverage: {
          truncated: false,
          orders_scanned: 1,
          maximum_orders: 1,
          total_matching_orders: 1,
          coverage_warning: null,
        },
        summary: this.computeSummary([sanitized]),
        orders: [sanitized],
        explanation: [
          `Inspected order ${sanitized.order_number}: status=${sanitized.order_status}, fulfillment_status=${sanitized.fulfillment_status ?? 'unknown'}, payment_status=${sanitized.payment_status ?? 'unknown'}.`,
          `Contains ${sanitized.items.length} line item(s) (${sanitized.total_quantity} unit(s)) and ${sanitized.fulfillments.length} fulfillment(s).`,
        ],
        limitations: [
          'Read-only Admin API v3 inspection. Customer PII (email, addresses, IP, internal notes) and payment-attempt details are excluded.',
        ],
        authorization_context: authMeta,
      };
    }

    const { since, until } = resolveDateRange(action.timePreset);

    if (action.mode === 'order_summary') {
      const { orders: allOrders, coverage } = await this.fetchOrdersInRange(spreeAuth, {
        created_at_gteq: since,
        created_at_lteq: until,
      });
      const sanitizedOrders = allOrders.map((o) => sanitizeOrder(o));
      const summary = this.computeSummary(sanitizedOrders);
      const { currency, currenciesPresent, currencyLimitation } = this.resolveCurrencySummary(
        sanitizedOrders,
        fallbackCurrency
      );

      const limitations = [
        'Uses Admin API v3 order records (including canceled orders, which Spree Reporting excludes). Customer PII and payment-attempt details are excluded.',
        ...(coverage.coverage_warning ? [coverage.coverage_warning] : []),
        ...(currencyLimitation ? [currencyLimitation] : []),
      ];

      return {
        intent: 'investigate_orders',
        mode: 'order_summary',
        period: {
          preset: action.timePreset,
          start: since,
          end: until,
          timezone,
        },
        currency,
        currencies_present: currenciesPresent,
        coverage,
        summary,
        orders: [],
        explanation: [
          coverage.truncated
            ? `Summarized a truncated sample of ${summary.orders_evaluated} order(s) for ${action.timePreset}.`
            : `Summarized ${summary.orders_evaluated} order(s) for ${action.timePreset}.`,
          `Unfulfilled: ${summary.unfulfilled_count}; Delivered: ${summary.delivered_count}; Canceled: ${summary.canceled_count}; Multi-shipment: ${summary.multi_shipment_count}.`,
          ...(coverage.coverage_warning ? [coverage.coverage_warning] : []),
        ],
        limitations,
        authorization_context: authMeta,
      };
    }

    // filter_orders
    const q = this.buildFilterRansack(action.filter, since, until);
    const { orders: scannedOrders, coverage } = await this.fetchOrdersInRange(spreeAuth, q);
    const sanitizedScanned = scannedOrders.map((o) => sanitizeOrder(o));
    const filteredOrders =
      action.filter === 'multi_shipment'
        ? sanitizedScanned.filter((o) => o.fulfillments.length > 1)
        : sanitizedScanned;

    const displayedOrders = filteredOrders.slice(0, action.limit);
    const summary = this.computeSummary(filteredOrders);
    const { currency, currenciesPresent, currencyLimitation } = this.resolveCurrencySummary(
      filteredOrders,
      fallbackCurrency
    );

    const limitations = [
      'Uses Admin API v3 order records. Customer PII and payment-attempt details are excluded.',
      ...(action.filter === 'multi_shipment'
        ? ['Multiple-shipment detection inspects expanded fulfillments across scanned orders.']
        : []),
      ...(coverage.coverage_warning ? [coverage.coverage_warning] : []),
      ...(currencyLimitation ? [currencyLimitation] : []),
    ];

    return {
      intent: 'investigate_orders',
      mode: 'filter_orders',
      filter: action.filter,
      period: {
        preset: action.timePreset,
        start: since,
        end: until,
        timezone,
      },
      currency,
      currencies_present: currenciesPresent,
      coverage,
      summary,
      orders: displayedOrders,
      explanation: [
        `Matched ${filteredOrders.length} order(s) for filter "${action.filter}" across ${coverage.orders_scanned} scanned order(s) (${action.timePreset}).`,
        ...(coverage.coverage_warning ? [coverage.coverage_warning] : []),
      ],
      limitations,
      authorization_context: authMeta,
    };
  }

  private buildFilterRansack(
    filter: 'unfulfilled' | 'awaiting_shipment' | 'canceled' | 'multi_shipment',
    since: string,
    until: string
  ): Record<string, string | string[]> {
    const base: Record<string, string | string[]> = {
      created_at_gteq: since,
      created_at_lteq: until,
    };

    switch (filter) {
      case 'unfulfilled':
        return { ...base, status_eq: 'placed', fulfillment_status_eq: 'unfulfilled' };
      case 'awaiting_shipment':
        return {
          ...base,
          status_eq: 'placed',
          fulfillment_status_in: ['unfulfilled', 'fulfilled', 'pending', 'ready', 'backorder', 'partial'],
        };
      case 'canceled':
        return { ...base, status_eq: 'canceled' };
      case 'multi_shipment':
        return base;
    }
  }

  private async fetchOrdersInRange(
    auth: SpreeRequestAuth,
    q: Record<string, string | number | boolean | Array<string | number>>
  ): Promise<{ orders: SpreeOrder[]; coverage: PaymentInvestigationCoverage }> {
    const collected: SpreeOrder[] = [];
    let truncated = false;
    let totalMatching: number | null = null;

    for (let page = 1; page <= MAX_ORDER_PAGES; page += 1) {
      const response = await this.spreeClient.listOrders(auth, {
        page,
        limit: ORDERS_PAGE_LIMIT,
        sort: '-created_at',
        expand: ['items', 'fulfillments'],
        q,
      });
      collected.push(...response.data);
      if (typeof response.meta?.count === 'number') {
        totalMatching = response.meta.count;
      }

      const totalPages = response.meta?.pages;
      const hasMore = totalPages !== undefined ? page < totalPages : response.data.length === ORDERS_PAGE_LIMIT;
      if (!hasMore || response.data.length === 0) {
        break;
      }
      if (page === MAX_ORDER_PAGES && hasMore) {
        truncated = true;
      }
    }

    const coverageWarning = truncated
      ? `Results truncated: scanned ${collected.length}${totalMatching !== null ? ` of ${totalMatching}` : ''} matching orders (maximum scan cap: ${MAX_ORDERS_SCANNED}).`
      : null;

    return {
      orders: collected,
      coverage: {
        truncated,
        orders_scanned: collected.length,
        maximum_orders: MAX_ORDERS_SCANNED,
        total_matching_orders: totalMatching,
        coverage_warning: coverageWarning,
      },
    };
  }

  private computeSummary(orders: SanitizedOrderDetail[]) {
    const countsByStatus: Record<string, number> = {};
    const countsByFulfillmentStatus: Record<string, number> = {};
    const currencyMap = new Map<string, { order_count: number; total_amount: number }>();

    let canceledCount = 0;
    let unfulfilledCount = 0;
    let deliveredCount = 0;
    let multiShipmentCount = 0;

    for (const order of orders) {
      countsByStatus[order.order_status] = (countsByStatus[order.order_status] ?? 0) + 1;
      const fStatus = order.fulfillment_status ?? 'unknown';
      countsByFulfillmentStatus[fStatus] = (countsByFulfillmentStatus[fStatus] ?? 0) + 1;

      if (order.order_status === 'canceled') canceledCount += 1;
      if (order.fulfillment_status === 'unfulfilled') unfulfilledCount += 1;
      if (order.fulfillment_status === 'delivered') deliveredCount += 1;
      if (order.fulfillments.length > 1) multiShipmentCount += 1;

      const existing = currencyMap.get(order.currency) ?? { order_count: 0, total_amount: 0 };
      existing.order_count += 1;
      existing.total_amount = Math.round((existing.total_amount + order.total + Number.EPSILON) * 100) / 100;
      currencyMap.set(order.currency, existing);
    }

    const totalsByCurrency: OrderCurrencyTotal[] = Array.from(currencyMap.entries()).map(
      ([currency, stats]) => ({
        currency,
        order_count: stats.order_count,
        total_amount: stats.total_amount,
      })
    );

    return {
      orders_evaluated: orders.length,
      counts_by_status: countsByStatus,
      counts_by_fulfillment_status: countsByFulfillmentStatus,
      canceled_count: canceledCount,
      unfulfilled_count: unfulfilledCount,
      delivered_count: deliveredCount,
      multi_shipment_count: multiShipmentCount,
      totals_by_currency: totalsByCurrency,
    };
  }

  private resolveCurrencySummary(
    orders: SanitizedOrderDetail[],
    fallbackCurrency: string
  ): { currency: string; currenciesPresent: string[]; currencyLimitation: string | null } {
    const distinct = Array.from(new Set(orders.map((o) => o.currency).filter(Boolean)));
    if (distinct.length === 0) {
      return {
        currency: fallbackCurrency,
        currenciesPresent: [fallbackCurrency],
        currencyLimitation: null,
      };
    }
    const firstCurrency = distinct[0];
    if (distinct.length === 1 && firstCurrency) {
      return {
        currency: firstCurrency,
        currenciesPresent: distinct,
        currencyLimitation: null,
      };
    }
    return {
      currency: 'MIXED',
      currenciesPresent: distinct,
      currencyLimitation: `Multiple currencies detected (${distinct.join(', ')}). Totals are reported separately per currency and never aggregated across currencies.`,
    };
  }

  private toSpreeAuth(authContext: IntentOsAuthContext): SpreeRequestAuth {
    if (authContext.mode === 'user_jwt') {
      return {
        mode: 'user_jwt',
        userJwt: authContext.userJwt,
        storeId: authContext.storeId,
      };
    }
    return { mode: 'service' };
  }
}
