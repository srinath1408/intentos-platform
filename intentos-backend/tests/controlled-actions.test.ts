import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { SpreeClient } from '../src/clients/spree-client.js';
import { AppConfig } from '../src/config/env.js';
import { SqliteConversationContextStore } from '../src/context/sqlite-context.store.js';

const BASE_CONFIG: AppConfig = {
  PORT: 4000,
  NODE_ENV: 'test',
  INTENTOS_API_TOKEN: 'test-service-token',
  SPREE_API_URL: 'http://127.0.0.1:3000',
  SPREE_API_KEY: 'spree-test-key',
  SPREE_STORE_ID: 'store_test',
  SPREE_TIMEOUT_MS: 5000,
  LLM_MODEL: 'gemini-3.5-flash-lite',
  LLM_TIMEOUT_MS: 4000,
};

const USER_JWT_HEADERS = {
  Authorization: 'Bearer header.payload.sig',
  'X-IntentOS-Auth-Mode': 'user_jwt',
  'X-Spree-Store-Id': 'store_test',
};

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 9: Controlled Actions (preview -> confirm -> execute -> verify)', () => {
  it('previews fulfill_order without mutating, then confirms, executes, verifies post-action state, and blocks duplicate confirm', async () => {
    let fulfilled = false;
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];

    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path: url.pathname, body });

      if (url.pathname === '/api/v3/admin/store') {
        return jsonRes({ id: 'store_test', name: 'Test Store', default_currency: 'INR', timezone: 'UTC' });
      }
      if (url.pathname === '/api/v3/admin/me') {
        return jsonRes({
          user: { id: 'usr_admin_1' },
          permission_keys: ['write_fulfillments', 'write_orders', 'write_payments', 'write_refunds'],
        });
      }
      if (url.pathname === '/api/v3/admin/orders' && method === 'GET') {
        return jsonRes({
          data: [
            {
              id: 'or_1072',
              number: 'R1072',
              status: 'placed',
              payment_status: 'paid',
              fulfillment_status: fulfilled ? 'fulfilled' : 'unfulfilled',
              currency: 'INR',
              total: '1500.00',
              created_at: '2026-12-01T10:00:00Z',
              payments: [
                {
                  id: 'pay_1',
                  number: 'P1',
                  status: 'completed',
                  amount: '1500.00',
                  captured_amount: '1500.00',
                  created_at: '2026-12-01T10:00:00Z',
                },
              ],
              fulfillments: [
                {
                  id: 'ful_1',
                  number: 'F1',
                  status: fulfilled ? 'shipped' : 'pending',
                  fulfilled_at: fulfilled ? '2026-12-06T12:00:00Z' : null,
                  tracking: fulfilled ? 'TRK999' : null,
                },
              ],
            },
          ],
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1072' && method === 'GET') {
        return jsonRes({
          id: 'or_1072',
          number: 'R1072',
          status: 'placed',
          payment_status: 'paid',
          fulfillment_status: fulfilled ? 'fulfilled' : 'unfulfilled',
          currency: 'INR',
          total: '1500.00',
          created_at: '2026-12-01T10:00:00Z',
          payments: [
            {
              id: 'pay_1',
              number: 'P1',
              status: 'completed',
              amount: '1500.00',
              captured_amount: '1500.00',
              created_at: '2026-12-01T10:00:00Z',
            },
          ],
          fulfillments: [
            {
              id: 'ful_1',
              number: 'F1',
              status: fulfilled ? 'shipped' : 'pending',
              fulfilled_at: fulfilled ? '2026-12-06T12:00:00Z' : null,
              tracking: fulfilled ? 'TRK999' : null,
            },
          ],
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1072/fulfillments/ful_1/fulfill' && method === 'PATCH') {
        fulfilled = true;
        return jsonRes({
          id: 'ful_1',
          number: 'F1',
          status: 'shipped',
          fulfilled_at: '2026-12-06T12:00:00Z',
          tracking: 'TRK999',
        });
      }
      return jsonRes({ error: 'unexpected' }, 404);
    };

    const app = createApp({
      config: BASE_CONFIG,
      spreeClient: new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
      contextStore: new SqliteConversationContextStore({ dbPath: ':memory:' }),
    });

    // 1. Preview
    const previewRes = await request(app)
      .post('/api/intent-os/query')
      .set(USER_JWT_HEADERS)
      .send({ prompt: 'Fulfill order R1072 with tracking TRK999' });

    expect(previewRes.status).toBe(200);
    expect(previewRes.body.intent).toBe('action_preview');
    expect(previewRes.body.action_type).toBe('fulfill_order');
    expect(previewRes.body.status).toBe('pending_confirmation');
    expect(calls.some((c) => c.method === 'PATCH' || c.method === 'POST')).toBe(false);

    const { action_id, payload_hash } = previewRes.body;

    // 2. Confirm & Execute
    const confirmRes = await request(app)
      .post(`/api/intent-os/actions/${action_id}/confirm`)
      .set(USER_JWT_HEADERS)
      .send({ payload_hash });

    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.intent).toBe('action_execution');
    expect(confirmRes.body.status).toBe('completed');
    expect(confirmRes.body.verification.verified).toBe(true);
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);

    // 3. Duplicate confirm must be rejected (409) without calling PATCH again
    const dupRes = await request(app)
      .post(`/api/intent-os/actions/${action_id}/confirm`)
      .set(USER_JWT_HEADERS)
      .send({ payload_hash });

    expect(dupRes.status).toBe(409);
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);

    // 4. Audit history lists the completed action
    const historyRes = await request(app)
      .get('/api/intent-os/actions')
      .set(USER_JWT_HEADERS);

    expect(historyRes.status).toBe(200);
    expect(historyRes.body.actions).toHaveLength(1);
    expect(historyRes.body.actions[0].status).toBe('completed');
  });

  it('rejects service mode for controlled actions', async () => {
    const app = createApp({
      config: BASE_CONFIG,
      spreeClient: new SpreeClient({
        baseUrl: 'http://127.0.0.1:3000',
        apiKey: 'k',
        fetchFn: async () => jsonRes({}),
      }),
      contextStore: new SqliteConversationContextStore({ dbPath: ':memory:' }),
    });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set({
        Authorization: 'Bearer test-service-token',
        'X-IntentOS-Auth-Mode': 'service',
      })
      .send({ prompt: 'Cancel order R1072' });

    expect(res.status).toBe(401);
  });

  it('keeps cancel_order separate from refunds and never passes refund_payments', async () => {
    let canceled = false;
    let cancelBody: Record<string, unknown> | undefined;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      if (url.pathname === '/api/v3/admin/store') {
        return jsonRes({ id: 'store_test', name: 'Test Store', default_currency: 'INR', timezone: 'UTC' });
      }
      if (url.pathname === '/api/v3/admin/me') {
        return jsonRes({
          user: { id: 'usr_admin_1' },
          permission_keys: ['write_fulfillments', 'write_orders', 'write_payments', 'write_refunds'],
        });
      }
      if (url.pathname === '/api/v3/admin/orders' && method === 'GET') {
        return jsonRes({
          data: [
            {
              id: 'or_1073',
              number: 'R1073',
              status: canceled ? 'canceled' : 'placed',
              payment_status: 'paid',
              fulfillment_status: 'unfulfilled',
              currency: 'INR',
              total: '900.00',
              canceled_at: canceled ? '2026-12-06T12:00:00Z' : null,
              created_at: '2026-12-01T10:00:00Z',
            },
          ],
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1073' && method === 'GET') {
        return jsonRes({
          id: 'or_1073',
          number: 'R1073',
          status: canceled ? 'canceled' : 'placed',
          payment_status: 'paid',
          fulfillment_status: 'unfulfilled',
          currency: 'INR',
          total: '900.00',
          canceled_at: canceled ? '2026-12-06T12:00:00Z' : null,
          created_at: '2026-12-01T10:00:00Z',
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1073/cancel' && method === 'PATCH') {
        canceled = true;
        cancelBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonRes({
          id: 'or_1073',
          number: 'R1073',
          status: 'canceled',
          payment_status: 'paid',
          currency: 'INR',
          total: '900.00',
          canceled_at: '2026-12-06T12:00:00Z',
          created_at: '2026-12-01T10:00:00Z',
        });
      }
      return jsonRes({}, 404);
    };

    const app = createApp({
      config: BASE_CONFIG,
      spreeClient: new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
      contextStore: new SqliteConversationContextStore({ dbPath: ':memory:' }),
    });

    const preview = await request(app)
      .post('/api/intent-os/query')
      .set(USER_JWT_HEADERS)
      .send({ prompt: 'Cancel order R1073' });

    expect(preview.status).toBe(200);
    expect(preview.body.proposed_changes.financial_impact_warning).toContain('separate from refunds');

    const exec = await request(app)
      .post(`/api/intent-os/actions/${preview.body.action_id}/confirm`)
      .set(USER_JWT_HEADERS)
      .send({ payload_hash: preview.body.payload_hash });

    expect(exec.status).toBe(200);
    expect(exec.body.status).toBe('completed');
    expect(cancelBody?.refund_payments).toBeUndefined();
    expect(cancelBody?.refund_amount).toBeUndefined();
  });

  it('never retries a mutation after 504 timeout and reconciles uncertain outcome via read-only Spree check', async () => {
    let captureAttempts = 0;
    let capturedOnSpree = false;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      if (url.pathname === '/api/v3/admin/store') {
        return jsonRes({ id: 'store_test', name: 'Test Store', default_currency: 'INR', timezone: 'UTC' });
      }
      if (url.pathname === '/api/v3/admin/me') {
        return jsonRes({ user: { id: 'usr_admin_1' }, permission_keys: ['write_payments'] });
      }
      if (url.pathname === '/api/v3/admin/orders' && method === 'GET') {
        return jsonRes({
          data: [
            {
              id: 'or_1074',
              number: 'R1074',
              status: 'placed',
              payment_status: capturedOnSpree ? 'paid' : 'balance_due',
              currency: 'INR',
              total: '500.00',
              created_at: '2026-12-01T10:00:00Z',
              payments: [
                {
                  id: 'pay_1074',
                  number: 'P1074',
                  status: capturedOnSpree ? 'completed' : 'pending',
                  amount: '500.00',
                  captured_amount: capturedOnSpree ? '500.00' : '0.00',
                  can_capture: !capturedOnSpree,
                  created_at: '2026-12-01T10:00:00Z',
                },
              ],
            },
          ],
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1074' && method === 'GET') {
        return jsonRes({
          id: 'or_1074',
          number: 'R1074',
          status: 'placed',
          payment_status: capturedOnSpree ? 'paid' : 'balance_due',
          currency: 'INR',
          total: '500.00',
          created_at: '2026-12-01T10:00:00Z',
          payments: [
            {
              id: 'pay_1074',
              number: 'P1074',
              status: capturedOnSpree ? 'completed' : 'pending',
              amount: '500.00',
              captured_amount: capturedOnSpree ? '500.00' : '0.00',
              can_capture: !capturedOnSpree,
              created_at: '2026-12-01T10:00:00Z',
            },
          ],
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1074/payments/pay_1074/capture' && method === 'PATCH') {
        captureAttempts += 1;
        // Simulate Spree committing the capture right before the response timed out (504).
        capturedOnSpree = true;
        return jsonRes({ error: 'gateway_timeout' }, 504);
      }
      return jsonRes({}, 404);
    };

    const app = createApp({
      config: BASE_CONFIG,
      spreeClient: new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
      contextStore: new SqliteConversationContextStore({ dbPath: ':memory:' }),
    });

    const preview = await request(app)
      .post('/api/intent-os/query')
      .set(USER_JWT_HEADERS)
      .send({ prompt: 'Capture payment for order R1074' });

    expect(preview.status).toBe(200);

    const exec = await request(app)
      .post(`/api/intent-os/actions/${preview.body.action_id}/confirm`)
      .set(USER_JWT_HEADERS)
      .send({ payload_hash: preview.body.payload_hash });

    expect(captureAttempts).toBe(1);
    expect(exec.status).toBe(200);
    expect(exec.body.status).toBe('completed');
    expect(exec.body.verification.verified).toBe(true);
    expect(exec.body.verification.reconciled_uncertain).toBe(true);
  });

  it('supports create_refund preview and execution with post-action verification', async () => {
    let refunded = false;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      if (url.pathname === '/api/v3/admin/store') {
        return jsonRes({ id: 'store_test', name: 'Test Store', default_currency: 'INR', timezone: 'UTC' });
      }
      if (url.pathname === '/api/v3/admin/me') {
        return jsonRes({ user: { id: 'usr_admin_1' }, permission_keys: ['write_refunds'] });
      }
      if (url.pathname === '/api/v3/admin/orders' && method === 'GET') {
        return jsonRes({
          data: [
            {
              id: 'or_1075',
              number: 'R1075',
              status: 'placed',
              payment_status: refunded ? 'refunded' : 'paid',
              currency: 'INR',
              total: '1200.00',
              payment_total: refunded ? '0.00' : '1200.00',
              created_at: '2026-12-01T10:00:00Z',
              payments: [
                {
                  id: 'pay_1075',
                  number: 'P1075',
                  status: 'completed',
                  amount: '1200.00',
                  captured_amount: '1200.00',
                  created_at: '2026-12-01T10:00:00Z',
                },
              ],
            },
          ],
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1075' && method === 'GET') {
        return jsonRes({
          id: 'or_1075',
          number: 'R1075',
          status: 'placed',
          payment_status: refunded ? 'refunded' : 'paid',
          currency: 'INR',
          total: '1200.00',
          payment_total: refunded ? '0.00' : '1200.00',
          created_at: '2026-12-01T10:00:00Z',
          payments: [
            {
              id: 'pay_1075',
              number: 'P1075',
              status: 'completed',
              amount: '1200.00',
              captured_amount: '1200.00',
              created_at: '2026-12-01T10:00:00Z',
            },
          ],
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1075/refunds' && method === 'POST') {
        refunded = true;
        return jsonRes({
          id: 'ref_1',
          payment_id: 'pay_1075',
          amount: '1200.00',
          created_at: '2026-12-06T12:00:00Z',
        });
      }
      return jsonRes({}, 404);
    };

    const app = createApp({
      config: BASE_CONFIG,
      spreeClient: new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
      contextStore: new SqliteConversationContextStore({ dbPath: ':memory:' }),
    });

    const preview = await request(app)
      .post('/api/intent-os/query')
      .set(USER_JWT_HEADERS)
      .send({ prompt: 'Refund order R1075' });

    expect(preview.status).toBe(200);
    expect(preview.body.action_type).toBe('create_refund');

    const exec = await request(app)
      .post(`/api/intent-os/actions/${preview.body.action_id}/confirm`)
      .set(USER_JWT_HEADERS)
      .send({ payload_hash: preview.body.payload_hash });

    expect(exec.status).toBe(200);
    expect(exec.body.status).toBe('completed');
    expect(exec.body.verification.verified).toBe(true);
  });

  it('maps all four controlled actions to verified Spree 6.0.7 permission keys and accepts real admin permission_keys', async () => {
    const { createControlledActionOperationRegistry } = await import(
      '../src/workflows/operations/controlled-action.operations.js'
    );
    const registry = createControlledActionOperationRegistry();
    expect(registry.get('orders.fulfill_shipment')?.requiredPermissions).toEqual(['write_fulfillments']);
    expect(registry.get('payments.capture_payment')?.requiredPermissions).toEqual(['write_payments']);
    expect(registry.get('orders.cancel_order')?.requiredPermissions).toEqual(['write_orders']);
    expect(registry.get('refunds.create_refund')?.requiredPermissions).toEqual(['write_refunds']);

    const fullAdminKeys = [
      'read_orders',
      'write_orders',
      'read_payments',
      'write_payments',
      'read_fulfillments',
      'write_fulfillments',
      'read_refunds',
      'write_refunds',
    ];

    const fetchFn: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v3/admin/store') {
        return jsonRes({ id: 'store_test', name: 'Test Store', default_currency: 'INR', timezone: 'UTC' });
      }
      if (url.pathname === '/api/v3/admin/me') {
        return jsonRes({ user: { id: 'usr_admin_1' }, permission_keys: fullAdminKeys });
      }
      if (url.pathname === '/api/v3/admin/orders') {
        return jsonRes({
          data: [
            {
              id: 'or_1072',
              number: 'R1072',
              status: 'placed',
              payment_status: 'paid',
              fulfillment_status: 'unfulfilled',
              currency: 'INR',
              total: '1500.00',
              created_at: '2026-12-01T10:00:00Z',
              payments: [
                {
                  id: 'pay_1',
                  number: 'P1',
                  status: 'completed',
                  amount: '1500.00',
                  captured_amount: '1500.00',
                  created_at: '2026-12-01T10:00:00Z',
                },
              ],
              fulfillments: [
                {
                  id: 'ful_1',
                  number: 'F1',
                  status: 'unfulfilled',
                },
              ],
            },
          ],
        });
      }
      return jsonRes({}, 404);
    };

    const app = createApp({
      config: BASE_CONFIG,
      spreeClient: new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
      contextStore: new SqliteConversationContextStore({ dbPath: ':memory:' }),
    });

    const fulfillPreview = await request(app)
      .post('/api/intent-os/query')
      .set(USER_JWT_HEADERS)
      .send({ prompt: 'Fulfill order R1072' });

    expect(fulfillPreview.status).toBe(200);
    expect(fulfillPreview.body.preconditions.preliminary_permission_check).toMatchObject({
      checked: true,
      allowed: true,
      required_permissions: ['write_fulfillments'],
      missing_permissions: [],
    });

    const cancelPreview = await request(app)
      .post('/api/intent-os/query')
      .set(USER_JWT_HEADERS)
      .send({ prompt: 'Cancel order R1072' });

    expect(cancelPreview.status).toBe(200);
    expect(cancelPreview.body.preconditions.preliminary_permission_check).toMatchObject({
      checked: true,
      allowed: true,
      required_permissions: ['write_orders'],
      missing_permissions: [],
    });
  });
});
