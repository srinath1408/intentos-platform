import { describe, expect, it, vi } from 'vitest';
import { SpreeClient } from '../src/clients/spree-client.js';
import { SpreeApiError, UnsupportedIntentError } from '../src/config/env.js';
import { CompareTopProductsExecutor } from '../src/executors/compare-top-products.executor.js';
import { PaymentInvestigationExecutor } from '../src/executors/payment-investigation.executor.js';
import { DeterministicIntentInterpreter } from '../src/intents/deterministic-intent-interpreter.js';
import { InvestigatePaymentsActionSchema } from '../src/intents/schemas/investigate-payments.schema.js';
import { IntentOsService } from '../src/services/intent-os.service.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const STORE_FIXTURE = {
  id: 'store_1',
  name: 'IntentOS Store',
  default_currency: 'INR',
  timezone: 'UTC',
};

function makeSpreeOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'or_1072',
    number: 'R1072',
    status: 'placed',
    payment_status: 'paid',
    currency: 'INR',
    total: '5534.0',
    payment_total: '5534.0',
    last_ip_address: '203.0.113.42',
    internal_note: 'VIP secret staff note',
    email: 'buyer@example.com',
    created_at: '2026-12-01T19:17:18Z',
    canceled_at: null,
    cancel_note: 'Private cancel note',
    ...overrides,
  };
}

function makeSpreePayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'py_1',
    number: 'R1072-P1',
    status: 'failed',
    amount: '5534.0',
    captured_amount: '0.0',
    response_code: null,
    avs_response: null,
    cvv_response_code: null,
    cvv_response_message: null,
    gateway_dashboard_payment_url: 'https://dashboard.stripe.com/payments/ch_secret',
    metadata: { secret_gateway_trace: 'tok_secret' },
    payment_method: {
      id: 'pm_1',
      name: 'Credit Card',
      type: 'stripe',
      preferences: { secret_key: 'sk_live_never_expose' },
    },
    source: {
      id: 'cc_1',
      brand: 'visa',
      last4: '4242',
      month: 12,
      year: 2029,
      name: 'Cardholder Name',
      gateway_payment_profile_id: 'pm_card_secret_profile_123',
      customer_id: 'cu_1',
    },
    created_at: '2026-12-01T19:17:19Z',
    updated_at: '2026-12-01T19:17:19Z',
    ...overrides,
  };
}

describe('Phase 4A Payment Investigation', () => {
  const interpreter = new DeterministicIntentInterpreter();

  describe('Schema & DeterministicIntentInterpreter routing', () => {
    it('routes order lookup prompts to InvestigatePaymentsAction(order_lookup)', () => {
      const action = interpreter.interpret('Investigate payments for order R1072');
      expect(action).toEqual({
        intent: 'investigate_payments',
        mode: 'order_lookup',
        orderIdentifier: 'R1072',
      });
    });

    it('routes failed/retried list prompts and summary prompts correctly', () => {
      expect(interpreter.interpret('Show orders with failed or retried payments this month')).toMatchObject({
        intent: 'investigate_payments',
        mode: 'failed_or_retried_orders',
        timePreset: 'month_to_date',
      });

      expect(interpreter.interpret('Summarize payment outcomes last month')).toMatchObject({
        intent: 'investigate_payments',
        mode: 'summary',
        timePreset: 'last_month',
      });
    });

    it('rejects unsupported payment mutations (refund, capture, void, cancel, create, delete)', () => {
      const mutations = [
        'Refund payment on order R1072',
        'Capture payment py_123 on order R1072',
        'Void payment on order R1067',
        'Cancel order R1072',
        'Create a new payment for order R1072',
        'Delete payment R1072-P1',
      ];

      for (const prompt of mutations) {
        expect(() => interpreter.interpret(prompt)).toThrow(UnsupportedIntentError);
      }
    });

    it('rejects invalid order identifiers, unsupported filters, and unsupported date expressions', () => {
      expect(() => interpreter.interpret('Check payments for order INVALID_ID')).toThrow(UnsupportedIntentError);
      expect(() => interpreter.interpret('Show failed payments in January 2026')).toThrow(UnsupportedIntentError);

      const badSchema = InvestigatePaymentsActionSchema.safeParse({
        intent: 'investigate_payments',
        mode: 'order_lookup',
        orderIdentifier: 'not-valid!',
        extraFilter: 'bad',
      });
      expect(badSchema.success).toBe(false);
    });
  });

  describe('SpreeClient read-only order and payment methods', () => {
    it('calls Admin API v3 endpoints with user_jwt headers and maps 403 cleanly', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse(200, {
            data: [makeSpreeOrder()],
            meta: { page: 1, limit: 1, count: 1, pages: 1 },
          })
        )
        .mockResolvedValueOnce(
          jsonResponse(200, {
            data: [makeSpreePayment()],
            meta: { page: 1, limit: 100, count: 1, pages: 1 },
          })
        )
        .mockResolvedValueOnce(jsonResponse(403, { error: 'Forbidden' }));

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        apiKey: 'sk_should_not_be_sent',
        fetchFn: fetchMock as unknown as typeof fetch,
      });

      const auth = { mode: 'user_jwt' as const, userJwt: 'jwt-123', storeId: 'store_1' };
      const order = await client.getOrder(auth, 'R1072', ['payments']);
      expect(order.number).toBe('R1072');

      const payments = await client.listOrderPayments(auth, order.id, { expand: ['payment_method'] });
      expect(payments.data).toHaveLength(1);

      await expect(client.listOrders(auth, { limit: 10 })).rejects.toMatchObject({
        statusCode: 403,
        message: 'Insufficient Spree permissions',
      });

      const [firstUrl, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(firstUrl).toContain('/api/v3/admin/orders?');
      expect(firstUrl).toContain('q%5Bnumber_eq%5D=R1072');
      expect((firstInit.headers as Record<string, string>)['Authorization']).toBe('Bearer jwt-123');
      expect((firstInit.headers as Record<string, string>)['X-Spree-Api-Key']).toBeUndefined();
    });
  });

  describe('PaymentInvestigationExecutor business rules & sanitization', () => {
    it('handles order lookup with failed attempt followed by successful retry and preserves multiple attempts', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
        .mockResolvedValueOnce(jsonResponse(200, { data: [makeSpreeOrder()] }))
        .mockResolvedValueOnce(
          jsonResponse(200, {
            data: [
              makeSpreePayment({
                id: 'py_2',
                number: 'R1072-P2',
                status: 'completed',
                captured_amount: '5534.0',
                response_code: 'BGS-ba39641c373a',
                created_at: '2026-12-01T19:17:21Z',
              }),
              makeSpreePayment({
                id: 'py_1',
                number: 'R1072-P1',
                status: 'failed',
                response_code: null,
                created_at: '2026-12-01T19:17:19Z',
              }),
            ],
          })
        );

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        fetchFn: fetchMock as unknown as typeof fetch,
      });
      const executor = new PaymentInvestigationExecutor(client);
      const result = await executor.execute(
        {
          intent: 'investigate_payments',
          mode: 'order_lookup',
          orderIdentifier: 'R1072',
          currency: 'INR',
        },
        { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
      );

      expect(result.orders).toHaveLength(1);
      const order = result.orders[0];
      expect(order.outcome).toBe('recovered');
      expect(order.attempts_count).toBe(2);
      expect(order.attempts.map((a) => a.payment_number)).toEqual(['R1072-P1', 'R1072-P2']);
      expect(result.summary.unique_affected_orders).toBe(1);
      expect(result.summary.recovered_orders_count).toBe(1);

      // Missing diagnostics must not be inferred
      expect(order.attempts[0].diagnostics.diagnostics_available).toBe(false);
      expect(order.attempts[0].diagnostics.note).toContain('No gateway failure reason');

      // Sanitization checks: sensitive fields must never appear anywhere in JSON output
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('203.0.113.42');
      expect(serialized).not.toContain('VIP secret staff note');
      expect(serialized).not.toContain('buyer@example.com');
      expect(serialized).not.toContain('sk_live_never_expose');
      expect(serialized).not.toContain('pm_card_secret_profile_123');
      expect(serialized).not.toContain('ch_secret');
      expect(serialized).not.toContain('tok_secret');
      expect(order.attempts[0].card).toEqual({ brand: 'visa', last4: '4242' });
    });

    it('classifies unresolved failed attempts and canceled/voided orders accurately without double-counting', async () => {
      const ordersPayload = {
        data: [
          makeSpreeOrder({
            id: 'or_1072',
            number: 'R1072',
            status: 'placed',
            payment_status: 'paid',
            payments: [
              makeSpreePayment({ number: 'R1072-P1', status: 'failed', created_at: '2026-12-01T10:00:00Z' }),
              makeSpreePayment({
                id: 'py_2',
                number: 'R1072-P2',
                status: 'completed',
                response_code: 'BGS-123',
                created_at: '2026-12-01T10:01:00Z',
              }),
            ],
          }),
          makeSpreeOrder({
            id: 'or_1080',
            number: 'R1080',
            status: 'placed',
            payment_status: 'failed',
            payment_total: '0.0',
            payments: [
              makeSpreePayment({ id: 'py_3', number: 'R1080-P1', status: 'failed', created_at: '2026-12-01T11:00:00Z' }),
              makeSpreePayment({ id: 'py_4', number: 'R1080-P2', status: 'failed', created_at: '2026-12-01T11:02:00Z' }),
            ],
          }),
          makeSpreeOrder({
            id: 'or_1067',
            number: 'R1067',
            status: 'canceled',
            payment_status: 'none',
            payment_total: '0.0',
            canceled_at: '2026-12-01T12:05:00Z',
            payments: [
              makeSpreePayment({
                id: 'py_5',
                number: 'R1067-P1',
                status: 'void',
                response_code: 'BGS-void-1',
                created_at: '2026-12-01T12:00:00Z',
              }),
            ],
          }),
        ],
        meta: { page: 1, limit: 50, count: 3, pages: 1 },
      };

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
        .mockResolvedValueOnce(jsonResponse(200, ordersPayload));

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        fetchFn: fetchMock as unknown as typeof fetch,
      });
      const executor = new PaymentInvestigationExecutor(client);
      const result = await executor.execute(
        {
          intent: 'investigate_payments',
          mode: 'failed_or_retried_orders',
          timePreset: 'month_to_date',
          limit: 20,
          includeVoidedCanceled: true,
          currency: 'INR',
        },
        { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
      );

      expect(result.summary).toMatchObject({
        orders_evaluated: 3,
        unique_affected_orders: 3,
        recovered_orders_count: 1,
        unresolved_failed_orders_count: 1,
        canceled_voided_orders_count: 1,
        total_payment_attempts: 5,
        completed_attempts_count: 1,
        failed_attempts_count: 3,
        voided_attempts_count: 1,
      });

      expect(result.orders.find((o) => o.order_number === 'R1080')?.outcome).toBe('unresolved_failed');
      expect(result.orders.find((o) => o.order_number === 'R1067')?.outcome).toBe('canceled_voided');
    });

    it('propagates 403 when user lacks read_orders or read_payments and authenticates before parsing', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
        .mockResolvedValueOnce(jsonResponse(200, { data: [makeSpreeOrder()] }))
        .mockResolvedValueOnce(jsonResponse(403, { error: 'Forbidden' }));

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        fetchFn: fetchMock as unknown as typeof fetch,
      });
      const service = new IntentOsService(
        interpreter,
        new CompareTopProductsExecutor(client),
        new PaymentInvestigationExecutor(client)
      );

      await expect(
        service.handlePrompt('Investigate payments for order R1072', {
          mode: 'user_jwt',
          userJwt: 'user-jwt',
          storeId: 'store_1',
        })
      ).rejects.toBeInstanceOf(SpreeApiError);
    });

    it('exposes explicit truncation metadata when pagination reaches the 250-order cap', async () => {
      const makePage = (pageNum: number) => ({
        data: Array.from({ length: 50 }, (_, idx) =>
          makeSpreeOrder({
            id: `or_${pageNum}_${idx}`,
            number: `R${2000 + pageNum * 50 + idx}`,
            payments: [makeSpreePayment({ id: `py_${pageNum}_${idx}`, number: `P-${pageNum}-${idx}`, status: 'completed' })],
          })
        ),
        meta: { page: pageNum, limit: 50, count: 310, pages: 7 },
      });

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
        .mockResolvedValueOnce(jsonResponse(200, makePage(1)))
        .mockResolvedValueOnce(jsonResponse(200, makePage(2)))
        .mockResolvedValueOnce(jsonResponse(200, makePage(3)))
        .mockResolvedValueOnce(jsonResponse(200, makePage(4)))
        .mockResolvedValueOnce(jsonResponse(200, makePage(5)));

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        fetchFn: fetchMock as unknown as typeof fetch,
      });
      const executor = new PaymentInvestigationExecutor(client);
      const result = await executor.execute(
        {
          intent: 'investigate_payments',
          mode: 'summary',
          timePreset: 'month_to_date',
          currency: 'INR',
        },
        { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
      );

      expect(result.coverage).toEqual({
        truncated: true,
        orders_scanned: 250,
        raw_scanned: 250,
        pages_scanned: 5,
        maximum_orders: 250,
        total_matching_orders: 310,
        completeness: 'partial',
        coverage_warning: 'Results truncated: scanned 250 of 310 matching orders (maximum scan cap: 250).',
      });
      expect(result.limitations.some((l) => l.includes('Results truncated'))).toBe(true);
      expect(result.explanation.some((e) => e.includes('truncated sample'))).toBe(true);
    });

    it('handles mixed currencies without aggregating across currencies and preserves single-currency INR', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
        .mockResolvedValueOnce(
          jsonResponse(200, {
            data: [
              makeSpreeOrder({
                id: 'or_inr',
                number: 'R1072',
                currency: 'INR',
                payments: [makeSpreePayment({ id: 'py_inr', number: 'R1072-P1', status: 'failed' })],
              }),
              makeSpreeOrder({
                id: 'or_usd',
                number: 'R1099',
                currency: 'USD',
                payments: [makeSpreePayment({ id: 'py_usd', number: 'R1099-P1', status: 'failed' })],
              }),
            ],
            meta: { page: 1, limit: 50, count: 2, pages: 1 },
          })
        );

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        fetchFn: fetchMock as unknown as typeof fetch,
      });
      const executor = new PaymentInvestigationExecutor(client);
      const result = await executor.execute(
        {
          intent: 'investigate_payments',
          mode: 'failed_or_retried_orders',
          timePreset: 'month_to_date',
          limit: 20,
          includeVoidedCanceled: true,
          currency: 'INR',
        },
        { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
      );

      expect(result.currency).toBe('MIXED');
      expect(result.currencies_present).toEqual(['INR', 'USD']);
      expect(result.orders.map((o) => o.currency)).toEqual(['INR', 'USD']);
      expect(result.limitations.some((l) => l.includes('Multiple currencies detected (INR, USD)'))).toBe(true);
    });
  });
});
