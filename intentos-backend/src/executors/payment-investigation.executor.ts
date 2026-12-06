import { SpreeClient, SpreeRequestAuth } from '../clients/spree-client.js';
import {
  parseMoney,
  resolveStoreCurrency,
  summarizeOrderCurrencies,
} from '../domain/money.js';
import { scanOrders } from '../domain/order-scanner.js';
import { normalizeStoreTimezone, resolveDateRange } from '../domain/time-range.js';
import { InvestigatePaymentsAction } from '../intents/schemas/investigate-payments.schema.js';
import { IntentOsAuthContext } from '../middleware/auth.js';
import {
  InvestigatedOrderPayment,
  OrderPaymentOutcome,
  PaymentInvestigationCoverage,
  PaymentInvestigationResponse,
  SanitizedPaymentAttempt,
} from '../types/intent.js';
import { SpreeOrder, SpreePayment, SpreeStore } from '../types/spree.js';

function sanitizeCardSource(source: Record<string, unknown> | null | undefined): { brand: string; last4: string } | null {
  if (!source) return null;
  const brand = typeof source.brand === 'string' ? source.brand : null;
  const last4 = typeof source.last4 === 'string' ? source.last4 : null;
  if (!brand && !last4) return null;
  return {
    brand: brand ?? 'unknown',
    last4: last4 ?? '****',
  };
}

function sanitizeAttempt(payment: SpreePayment, currency: string): SanitizedPaymentAttempt {
  const responseCode = payment.response_code ?? null;
  const avsResponse = payment.avs_response ?? null;
  const cvvCode = payment.cvv_response_code ?? null;
  const cvvMessage = payment.cvv_response_message ?? null;
  const diagnosticsAvailable = Boolean(responseCode || avsResponse || cvvCode || cvvMessage);

  return {
    payment_number: payment.number,
    status: payment.status,
    amount: parseMoney(payment.amount),
    captured_amount: parseMoney(payment.captured_amount),
    currency,
    payment_method_name: payment.payment_method?.name ?? null,
    card: sanitizeCardSource(payment.source),
    diagnostics: {
      response_code: responseCode,
      avs_response: avsResponse,
      cvv_response_code: cvvCode,
      cvv_response_message: cvvMessage,
      diagnostics_available: diagnosticsAvailable,
      note: diagnosticsAvailable
        ? null
        : payment.status === 'failed'
          ? 'No gateway failure reason or diagnostic code was recorded by Spree.'
          : null,
    },
    created_at: payment.created_at,
    updated_at: payment.updated_at ?? null,
  };
}

function classifyOrderOutcome(order: SpreeOrder, attempts: SanitizedPaymentAttempt[]): OrderPaymentOutcome {
  let lastFailedIndex = -1;
  let lastCompletedIndex = -1;

  attempts.forEach((attempt, idx) => {
    if (attempt.status === 'failed') lastFailedIndex = idx;
    if (attempt.status === 'completed') lastCompletedIndex = idx;
  });

  if (order.status === 'canceled' && attempts.some((a) => a.status === 'void')) {
    return 'canceled_voided';
  }

  if (lastFailedIndex !== -1) {
    if (lastCompletedIndex > lastFailedIndex) {
      return 'recovered';
    }
    return 'unresolved_failed';
  }

  if (lastCompletedIndex !== -1 || order.payment_status === 'paid') {
    return 'paid';
  }

  return 'pending_or_unpaid';
}

function projectOrder(order: SpreeOrder, payments: SpreePayment[]): InvestigatedOrderPayment {
  const sortedPayments = [...payments].sort((a, b) => {
    const timeDiff = Date.parse(a.created_at) - Date.parse(b.created_at);
    if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
    return a.number.localeCompare(b.number);
  });

  const attempts = sortedPayments.map((p) => sanitizeAttempt(p, order.currency));
  const outcome = classifyOrderOutcome(order, attempts);

  return {
    order_number: order.number,
    order_status: order.status,
    payment_status: order.payment_status ?? null,
    outcome,
    currency: order.currency,
    total: parseMoney(order.total),
    payment_total: parseMoney(order.payment_total),
    attempts_count: attempts.length,
    failed_attempts_count: attempts.filter((a) => a.status === 'failed').length,
    voided_attempts_count: attempts.filter((a) => a.status === 'void').length,
    completed_attempts_count: attempts.filter((a) => a.status === 'completed').length,
    created_at: order.created_at,
    canceled_at: order.canceled_at ?? null,
    attempts,
  };
}

export class PaymentInvestigationExecutor {
  constructor(private readonly spreeClient: SpreeClient) {}

  async authenticateUser(authContext: IntentOsAuthContext): Promise<SpreeStore> {
    return this.spreeClient.getStore(this.toSpreeAuth(authContext));
  }

  async execute(
    action: InvestigatePaymentsAction,
    authContext: IntentOsAuthContext = { mode: 'service' },
    verifiedStore?: SpreeStore
  ): Promise<PaymentInvestigationResponse> {
    const spreeAuth = this.toSpreeAuth(authContext);
    const store = verifiedStore ?? (await this.spreeClient.getStore(spreeAuth));
    const timezone = normalizeStoreTimezone(store.timezone);
    const fallbackCurrency = resolveStoreCurrency(store);

    const authMeta = {
      spree_auth_mode: authContext.mode === 'user_jwt' ? ('user_jwt' as const) : this.spreeClient.authMode,
      per_user_rbac_propagated: authContext.mode === 'user_jwt',
    };

    if (action.mode === 'order_lookup') {
      const order = await this.spreeClient.getOrder(spreeAuth, action.orderIdentifier, [
        'payments',
        'payments.payment_method',
      ]);
      // Always query the nested payments endpoint so Spree's read_payments RBAC is enforced.
      const paymentList = await this.spreeClient.listOrderPayments(spreeAuth, order.id, {
        limit: 100,
        expand: ['payment_method'],
      });
      const projected = projectOrder(order, paymentList.data);
      const orderCurrency = projected.currency || fallbackCurrency;

      return {
        intent: 'investigate_payments',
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
        summary: this.computeSummary([projected]),
        orders: [projected],
        explanation: [
          `Inspected order ${projected.order_number} (${projected.order_status}, payment_status: ${projected.payment_status ?? 'unknown'}) with ${projected.attempts_count} payment attempt(s).`,
          this.describeOutcome(projected),
        ],
        limitations: [
          'Read-only Admin API v3 inspection. Cart-only failed checkout attempts without an order are not exposed via Admin API v3.',
        ],
        authorization_context: authMeta,
      };
    }

    const { since, until } = resolveDateRange(action.timePreset);
    const { orders: allOrders, coverage } = await this.fetchOrdersInRange(spreeAuth, since, until);

    const projectedOrders = allOrders.map((order) => projectOrder(order, order.payments ?? []));
    const summary = this.computeSummary(projectedOrders);
    const { currency, currenciesPresent, currencyLimitation } = this.resolveCurrencySummary(
      projectedOrders,
      fallbackCurrency
    );

    const limitations = [
      'Evaluates order-attached payments via Admin API v3. Cart-only failed checkout attempts without an order are excluded.',
      ...(coverage.coverage_warning ? [coverage.coverage_warning] : []),
      ...(currencyLimitation ? [currencyLimitation] : []),
    ];

    if (action.mode === 'summary') {
      const explanation = [
        coverage.truncated
          ? `Evaluated a truncated sample of ${summary.orders_evaluated} order(s) with ${summary.total_payment_attempts} payment attempt(s) for ${action.timePreset}.`
          : `Evaluated ${summary.orders_evaluated} order(s) with ${summary.total_payment_attempts} payment attempt(s) for ${action.timePreset}.`,
        `Unique affected orders: ${summary.unique_affected_orders} (recovered: ${summary.recovered_orders_count}, unresolved failed: ${summary.unresolved_failed_orders_count}, canceled/voided: ${summary.canceled_voided_orders_count}).`,
        ...(coverage.coverage_warning ? [coverage.coverage_warning] : []),
      ];

      return {
        intent: 'investigate_payments',
        mode: 'summary',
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
        explanation,
        limitations,
        authorization_context: authMeta,
      };
    }

    const affectedOrders = projectedOrders
      .filter((o) => {
        if (o.outcome === 'recovered' || o.outcome === 'unresolved_failed') return true;
        if (action.includeVoidedCanceled && o.outcome === 'canceled_voided') return true;
        return false;
      })
      .slice(0, action.limit);

    const explanation = [
      coverage.truncated
        ? `Found ${summary.unique_affected_orders} unique affected order(s) across ${summary.orders_evaluated} scanned order(s) (truncated at ${coverage.maximum_orders}-order cap) for ${action.timePreset}.`
        : `Found ${summary.unique_affected_orders} unique affected order(s) across ${summary.orders_evaluated} evaluated order(s) for ${action.timePreset}.`,
      `Recovered after retry: ${summary.recovered_orders_count}; unresolved failed: ${summary.unresolved_failed_orders_count}; canceled/voided: ${summary.canceled_voided_orders_count}.`,
      ...(coverage.coverage_warning ? [coverage.coverage_warning] : []),
    ];

    return {
      intent: 'investigate_payments',
      mode: 'failed_or_retried_orders',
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
      orders: affectedOrders,
      explanation,
      limitations,
      authorization_context: authMeta,
    };
  }

  private resolveCurrencySummary(
    orders: InvestigatedOrderPayment[],
    fallbackCurrency: string
  ): { currency: string; currenciesPresent: string[]; currencyLimitation: string | null } {
    return summarizeOrderCurrencies(
      orders.map((o) => o.currency),
      fallbackCurrency,
      (distinct) =>
        `Multiple currencies detected (${distinct.join(', ')}). Amounts are reported per order in each order's native currency and are not aggregated across currencies.`
    );
  }

  private async fetchOrdersInRange(
    auth: SpreeRequestAuth,
    since: string,
    until: string
  ): Promise<{ orders: SpreeOrder[]; coverage: PaymentInvestigationCoverage }> {
    return scanOrders(this.spreeClient, auth, {
      expand: ['payments', 'payments.payment_method'],
      sort: '-created_at',
      q: {
        created_at_gteq: since,
        created_at_lteq: until,
      },
    });
  }

  private computeSummary(orders: InvestigatedOrderPayment[]) {
    let uniqueAffected = 0;
    let recovered = 0;
    let unresolvedFailed = 0;
    let canceledVoided = 0;
    let totalAttempts = 0;
    let completedAttempts = 0;
    let failedAttempts = 0;
    let voidedAttempts = 0;

    for (const order of orders) {
      totalAttempts += order.attempts_count;
      completedAttempts += order.completed_attempts_count;
      failedAttempts += order.failed_attempts_count;
      voidedAttempts += order.voided_attempts_count;

      if (order.outcome === 'recovered') {
        uniqueAffected += 1;
        recovered += 1;
      } else if (order.outcome === 'unresolved_failed') {
        uniqueAffected += 1;
        unresolvedFailed += 1;
      } else if (order.outcome === 'canceled_voided') {
        uniqueAffected += 1;
        canceledVoided += 1;
      }
    }

    return {
      orders_evaluated: orders.length,
      unique_affected_orders: uniqueAffected,
      recovered_orders_count: recovered,
      unresolved_failed_orders_count: unresolvedFailed,
      canceled_voided_orders_count: canceledVoided,
      total_payment_attempts: totalAttempts,
      completed_attempts_count: completedAttempts,
      failed_attempts_count: failedAttempts,
      voided_attempts_count: voidedAttempts,
    };
  }

  private describeOutcome(order: InvestigatedOrderPayment): string {
    switch (order.outcome) {
      case 'recovered':
        return `Outcome: recovered payment (${order.failed_attempts_count} failed attempt(s) followed by completed payment).`;
      case 'unresolved_failed':
        return `Outcome: unresolved failed attempt (${order.failed_attempts_count} failed attempt(s) without a subsequent completed payment).`;
      case 'canceled_voided':
        return `Outcome: canceled/voided order (${order.voided_attempts_count} voided payment(s) on a canceled order; not a failed transaction).`;
      case 'paid':
        return 'Outcome: paid without failed attempts.';
      case 'pending_or_unpaid':
        return 'Outcome: pending or unpaid.';
    }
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
