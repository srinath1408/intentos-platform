import { describe, expect, it, vi } from 'vitest';
import { SpreeClient } from '../src/clients/spree-client.js';
import { SpreeApiError, UnsupportedIntentError } from '../src/config/env.js';
import { CompareTopProductsExecutor } from '../src/executors/compare-top-products.executor.js';
import { OrderInvestigationExecutor } from '../src/executors/order-investigation.executor.js';
import { PaymentInvestigationExecutor } from '../src/executors/payment-investigation.executor.js';
import { DeterministicIntentInterpreter } from '../src/intents/deterministic-intent-interpreter.js';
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

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 'or_1072',
    number: 'R1072',
    status: 'placed',
    payment_status: 'paid',
    fulfillment_status: 'delivered',
    currency: 'INR',
    total: '5534.0',
    total_quantity: 2,
    email: 'buyer@example.com',
    last_ip_address: '203.0.113.55',
    internal_note: 'Internal staff note',
    cancel_note: 'Private cancel note',
    billing_address: { address1: '123 Secret St' },
    shipping_address: { address1: '456 Private Ave' },
    customer: { id: 'cu_1', email: 'buyer@example.com' },
    metadata: { secret_flag: true },
    created_at: '2026-12-01T10:00:00Z',
    completed_at: '2026-12-01T10:01:00Z',
    canceled_at: null,
    cancel_reason_name: null,
    items: [
      {
        id: 'li_1',
        variant_id: 'var_1',
        quantity: 1,
        currency: 'INR',
        name: 'Espresso Machine',
        price: '5000.0',
        total: '5000.0',
      },
      {
        id: 'li_2',
        variant_id: 'var_2',
        quantity: 1,
        currency: 'INR',
        name: 'Coffee Grinder',
        price: '534.0',
        total: '534.0',
      },
    ],
    fulfillments: [
      {
        id: 'ful_1',
        number: 'F1001',
        status: 'delivered',
        fulfillment_type: 'shipping',
        tracking: 'TRK-001',
        tracking_url: 'https://track.example.com/TRK-001',
        fulfilled_at: '2026-12-01T12:00:00Z',
        delivered_at: '2026-12-02T15:00:00Z',
      },
    ],
    ...overrides,
  };
}

describe('Phase 5B Order Intelligence', () => {
  const interpreter = new DeterministicIntentInterpreter();

  describe('Interpreter routing & precedence', () => {
    it('routes order IDs without payment terms to investigate_orders and with payment terms to investigate_payments', () => {
      expect(interpreter.interpret('Show me order R1072.')).toEqual({
        intent: 'investigate_orders',
        mode: 'order_lookup',
        orderIdentifier: 'R1072',
      });

      expect(interpreter.interpret('Where is order R1066 in the fulfillment process?')).toEqual({
        intent: 'investigate_orders',
        mode: 'order_lookup',
        orderIdentifier: 'R1066',
      });

      expect(interpreter.interpret('Investigate failed payment on order R1072')).toEqual({
        intent: 'investigate_payments',
        mode: 'order_lookup',
        orderIdentifier: 'R1072',
      });
    });

    it('routes filter_orders and order_summary prompts accurately', () => {
      expect(interpreter.interpret('Find orders placed this month that are still unfulfilled.')).toMatchObject({
        intent: 'investigate_orders',
        mode: 'filter_orders',
        filter: 'unfulfilled',
        timePreset: 'month_to_date',
      });

      expect(interpreter.interpret('How many orders are awaiting shipment?')).toMatchObject({
        intent: 'investigate_orders',
        mode: 'filter_orders',
        filter: 'awaiting_shipment',
      });

      expect(interpreter.interpret('Find canceled orders this month.')).toMatchObject({
        intent: 'investigate_orders',
        mode: 'filter_orders',
        filter: 'canceled',
      });

      expect(interpreter.interpret('Show orders with multiple shipments.')).toMatchObject({
        intent: 'investigate_orders',
        mode: 'filter_orders',
        filter: 'multi_shipment',
      });

      expect(interpreter.interpret("Summarize this month's order activity.")).toMatchObject({
        intent: 'investigate_orders',
        mode: 'order_summary',
        timePreset: 'month_to_date',
      });
    });

    it('routes natural-language order-processing and fulfillment variations accurately without product false positives', () => {
      const unfulfilledPrompts = [
        'show me the products that are still need to processed',
        'Show me orders that still need to be processed.',
        'Which orders are pending processing?',
        'Show all unfulfilled orders.',
        "Find orders that haven't been fulfilled yet.",
      ];
      for (const p of unfulfilledPrompts) {
        expect(interpreter.interpret(p)).toMatchObject({
          intent: 'investigate_orders',
          mode: 'filter_orders',
          filter: 'unfulfilled',
        });
      }

      const awaitingShipmentPrompts = [
        'Which orders are awaiting shipment?',
        'Show me the orders waiting to be shipped.',
      ];
      for (const p of awaitingShipmentPrompts) {
        expect(interpreter.interpret(p)).toMatchObject({
          intent: 'investigate_orders',
          mode: 'filter_orders',
          filter: 'awaiting_shipment',
        });
      }
    });

    it('rejects order mutations (ship, fulfill, deliver, cancel, refund, delete, update) and ambiguous prompts', () => {
      const rejected = [
        'Ship order R1072',
        'Fulfill order R1066 now',
        'Deliver fulfillment F1001',
        'Cancel order R1072',
        'Refund order R1072',
        'Delete order R1072',
        'Update order R1072',
        'Show me orders',
      ];
      for (const prompt of rejected) {
        expect(() => interpreter.interpret(prompt)).toThrow(UnsupportedIntentError);
      }

      try {
        interpreter.interpret('Show me orders');
      } catch (err) {
        expect(err).toBeInstanceOf(UnsupportedIntentError);
        expect((err as Error).message).toContain('Product Intelligence');
        expect((err as Error).message).toContain('Payment Investigation');
        expect((err as Error).message).toContain('Order Intelligence');
      }
    });
  });

  describe('OrderInvestigationExecutor modes, sanitization, and RBAC', () => {
    it('supports order_lookup with multiple line items, tracking, and strict PII sanitization', async () => {
      const order = makeOrder();
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
        .mockResolvedValueOnce(jsonResponse(200, { data: [order], meta: { count: 1 } }))
        .mockResolvedValueOnce(jsonResponse(200, { data: order.fulfillments, meta: { count: 1 } }));

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        fetchFn: fetchMock as unknown as typeof fetch,
      });
      const executor = new OrderInvestigationExecutor(client);
      const res = await executor.execute(
        { intent: 'investigate_orders', mode: 'order_lookup', orderIdentifier: 'R1072', currency: 'INR' },
        { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
      );

      expect(res.intent).toBe('investigate_orders');
      expect(res.mode).toBe('order_lookup');
      expect(res.orders).toHaveLength(1);
      expect(res.orders[0]?.items).toHaveLength(2);
      expect(res.orders[0]?.fulfillments[0]?.tracking).toBe('TRK-001');

      const serialized = JSON.stringify(res);
      expect(serialized).not.toContain('buyer@example.com');
      expect(serialized).not.toContain('203.0.113.55');
      expect(serialized).not.toContain('Internal staff note');
      expect(serialized).not.toContain('123 Secret St');
      expect(serialized).not.toContain('456 Private Ave');
      expect(serialized).not.toContain('secret_flag');
      expect(serialized).not.toContain('Private cancel note');
    });

    it('detects multiple shipments and respects 250-order pagination truncation', async () => {
      const makePage = (pageNum: number) => ({
        data: Array.from({ length: 50 }, (_, idx) =>
          makeOrder({
            id: `or_${pageNum}_${idx}`,
            number: `R${3000 + pageNum * 50 + idx}`,
            fulfillments:
              pageNum === 1 && idx === 0
                ? [
                    { id: 'f1', number: 'F1', status: 'delivered' },
                    { id: 'f2', number: 'F2', status: 'unfulfilled' },
                  ]
                : [{ id: `f_${pageNum}_${idx}`, number: `F-${pageNum}-${idx}`, status: 'unfulfilled' }],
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
      const executor = new OrderInvestigationExecutor(client);
      const res = await executor.execute(
        {
          intent: 'investigate_orders',
          mode: 'filter_orders',
          filter: 'multi_shipment',
          timePreset: 'month_to_date',
          limit: 20,
          currency: 'INR',
        },
        { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
      );

      expect(res.orders).toHaveLength(1);
      expect(res.orders[0]?.fulfillments).toHaveLength(2);
      expect(res.coverage.truncated).toBe(true);
      expect(res.coverage.orders_scanned).toBe(250);
      expect(res.coverage.coverage_warning).toContain('scanned 250 of 310');
    });

    it('summarizes order activity including canceled orders and separates totals by currency', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
        .mockResolvedValueOnce(
          jsonResponse(200, {
            data: [
              makeOrder({ id: 'or_1', number: 'R1', status: 'placed', fulfillment_status: 'unfulfilled', currency: 'INR', total: '1000.0' }),
              makeOrder({ id: 'or_2', number: 'R2', status: 'canceled', fulfillment_status: 'canceled', currency: 'INR', total: '500.0', canceled_at: '2026-12-01T11:00:00Z' }),
              makeOrder({ id: 'or_3', number: 'R3', status: 'placed', fulfillment_status: 'delivered', currency: 'USD', total: '200.0' }),
            ],
            meta: { page: 1, limit: 50, count: 3, pages: 1 },
          })
        );

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        fetchFn: fetchMock as unknown as typeof fetch,
      });
      const executor = new OrderInvestigationExecutor(client);
      const res = await executor.execute(
        { intent: 'investigate_orders', mode: 'order_summary', timePreset: 'month_to_date', currency: 'INR' },
        { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
      );

      expect(res.currency).toBe('MIXED');
      expect(res.currencies_present).toEqual(['INR', 'USD']);
      expect(res.summary.orders_evaluated).toBe(3);
      expect(res.summary.canceled_count).toBe(1);
      expect(res.summary.unfulfilled_count).toBe(1);
      expect(res.summary.delivered_count).toBe(1);
      expect(res.summary.totals_by_currency).toEqual([
        { currency: 'INR', order_count: 2, total_amount: 1500 },
        { currency: 'USD', order_count: 1, total_amount: 200 },
      ]);
    });

    it('propagates 401/403 for missing read_orders or read_fulfillments without service fallback', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
        .mockResolvedValueOnce(jsonResponse(200, { user: { id: 'adm_test_1' }, permission_keys: ['read_orders'] }))
        .mockResolvedValueOnce(jsonResponse(200, { data: [makeOrder()] }))
        .mockResolvedValueOnce(jsonResponse(403, { error: 'Forbidden' }))
        .mockResolvedValueOnce(jsonResponse(401, { error: 'Unauthorized' }));

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        apiKey: 'sk_should_never_be_used',
        fetchFn: fetchMock as unknown as typeof fetch,
      });
      const service = new IntentOsService(
        interpreter,
        new CompareTopProductsExecutor(client),
        new PaymentInvestigationExecutor(client),
        new OrderInvestigationExecutor(client)
      );

      await expect(
        service.handlePrompt('Show me order R1072.', {
          mode: 'user_jwt',
          userJwt: 'user-jwt',
          storeId: 'store_1',
        })
      ).rejects.toMatchObject({ statusCode: 403 });

      await expect(
        service.handlePrompt('Show me order R1072.', {
          mode: 'user_jwt',
          userJwt: 'bad-jwt',
          storeId: 'store_1',
        })
      ).rejects.toMatchObject({ statusCode: 401 });
    });
  });
});
