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
      if (url.pathname === '/api/v3/admin/orders/or_1075/refunds' && method === 'GET') {
        return jsonRes({
          data: refunded
            ? [
                {
                  id: 'ref_1',
                  payment_id: 'pay_1075',
                  amount: '1200.00',
                  status: 'succeeded',
                  created_at: new Date().toISOString(),
                },
              ]
            : [],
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

  it('enforces mandatory 64-hex payload_hash, rejects mismatches with 409, protects concurrent confirm, and sanitizes history DTO', async () => {
    let writeCalls = 0;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      if (method === 'PATCH' || method === 'POST') {
        writeCalls += 1;
      }
      if (url.pathname === '/api/v3/admin/store') {
        return jsonRes({ id: 'store_test', name: 'Test Store', default_currency: 'INR', timezone: 'UTC' });
      }
      if (url.pathname === '/api/v3/admin/me') {
        return jsonRes({ user: { id: 'usr_admin_1' }, permission_keys: ['write_orders'] });
      }
      if (url.pathname === '/api/v3/admin/orders' && method === 'GET') {
        return jsonRes({
          data: [
            {
              id: 'or_1076',
              number: 'R1076',
              status: writeCalls > 0 ? 'canceled' : 'placed',
              payment_status: 'paid',
              fulfillment_status: 'unfulfilled',
              currency: 'INR',
              total: '800.00',
              canceled_at: writeCalls > 0 ? '2026-12-06T12:00:00Z' : null,
              created_at: '2026-12-01T10:00:00Z',
            },
          ],
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1076' && method === 'GET') {
        return jsonRes({
          id: 'or_1076',
          number: 'R1076',
          status: writeCalls > 0 ? 'canceled' : 'placed',
          payment_status: 'paid',
          fulfillment_status: 'unfulfilled',
          currency: 'INR',
          total: '800.00',
          canceled_at: writeCalls > 0 ? '2026-12-06T12:00:00Z' : null,
          created_at: '2026-12-01T10:00:00Z',
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1076/cancel' && method === 'PATCH') {
        return jsonRes({
          id: 'or_1076',
          number: 'R1076',
          status: 'canceled',
          payment_status: 'paid',
          currency: 'INR',
          total: '800.00',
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
      .send({ prompt: 'Cancel order R1076' });

    expect(preview.status).toBe(200);
    const { action_id, payload_hash } = preview.body;
    expect(payload_hash).toMatch(/^[a-f0-9]{64}$/);

    // Missing hash -> 400, zero writes
    const missingRes = await request(app)
      .post(`/api/intent-os/actions/${action_id}/confirm`)
      .set(USER_JWT_HEADERS)
      .send({});
    expect(missingRes.status).toBe(400);
    expect(missingRes.body.error.code).toBe('validation_error');
    expect(writeCalls).toBe(0);

    // Malformed hash -> 400, zero writes
    const malformedRes = await request(app)
      .post(`/api/intent-os/actions/${action_id}/confirm`)
      .set(USER_JWT_HEADERS)
      .send({ payload_hash: 'not-a-valid-hash' });
    expect(malformedRes.status).toBe(400);
    expect(malformedRes.body.error.code).toBe('validation_error');
    expect(writeCalls).toBe(0);

    // Mismatched 64-hex hash -> 409 action_payload_mismatch, zero writes
    const wrongHash = payload_hash === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
    const mismatchRes = await request(app)
      .post(`/api/intent-os/actions/${action_id}/confirm`)
      .set(USER_JWT_HEADERS)
      .send({ payload_hash: wrongHash });
    expect(mismatchRes.status).toBe(409);
    expect(mismatchRes.body.error.code).toBe('action_payload_mismatch');
    expect(writeCalls).toBe(0);

    // Concurrent duplicate confirmations with valid hash -> 1 succeeds (200), 1 rejected (409), only 1 write
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/intent-os/actions/${action_id}/confirm`)
        .set(USER_JWT_HEADERS)
        .send({ payload_hash }),
      request(app)
        .post(`/api/intent-os/actions/${action_id}/confirm`)
        .set(USER_JWT_HEADERS)
        .send({ payload_hash }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(writeCalls).toBe(1);

    // History response excludes internal fields and preserves safe dashboard fields
    const historyRes = await request(app)
      .get('/api/intent-os/actions')
      .set(USER_JWT_HEADERS);

    expect(historyRes.status).toBe(200);
    expect(historyRes.body.actions).toHaveLength(1);
    const item = historyRes.body.actions[0];
    expect(item).toMatchObject({
      action_id,
      action_type: 'cancel_order',
      status: 'completed',
    });
    expect(typeof item.created_at).toBe('string');
    expect(typeof item.expires_at).toBe('string');
    expect(typeof item.confirmed_at).toBe('string');
    expect(typeof item.completed_at).toBe('string');
    expect(item.preview).toBeDefined();
    expect(item.before_state).toBeDefined();
    expect(item.after_state).toBeDefined();
    expect(Array.isArray(item.steps)).toBe(true);

    expect(item.executionPlan).toBeUndefined();
    expect(item.execution_plan).toBeUndefined();
    expect(item.payloadHash).toBeUndefined();
    expect(item.payload_hash).toBeUndefined();
    expect(item.storeId).toBeUndefined();
    expect(item.store_id).toBeUndefined();
    expect(item.verifiedUserId).toBeUndefined();
    expect(item.verified_user_id).toBeUndefined();
  });

  it('avoids /store on cancel and listHistory, and fetches order directly by ID during confirm revalidation', async () => {
    const requestLog: Array<{ method: string; pathWithQuery: string }> = [];
    let orderCanceledRemotely = false;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      requestLog.push({ method, pathWithQuery: `${url.pathname}${url.search}` });

      if (url.pathname === '/api/v3/admin/store') {
        return jsonRes({ id: 'store_test', name: 'Test Store', default_currency: 'INR', timezone: 'UTC' });
      }
      if (url.pathname === '/api/v3/admin/me') {
        return jsonRes({ user: { id: 'usr_admin_1' }, permission_keys: ['write_orders'] });
      }
      if (url.pathname === '/api/v3/admin/orders' && method === 'GET') {
        return jsonRes({
          data: [
            {
              id: 'or_1077',
              number: 'R1077',
              status: orderCanceledRemotely ? 'canceled' : 'placed',
              payment_status: 'paid',
              fulfillment_status: 'unfulfilled',
              currency: 'INR',
              total: '700.00',
              canceled_at: orderCanceledRemotely ? '2026-12-06T12:00:00Z' : null,
              created_at: '2026-12-01T10:00:00Z',
            },
          ],
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1077' && method === 'GET') {
        return jsonRes({
          id: 'or_1077',
          number: 'R1077',
          status: orderCanceledRemotely ? 'canceled' : 'placed',
          payment_status: 'paid',
          fulfillment_status: 'unfulfilled',
          currency: 'INR',
          total: '700.00',
          canceled_at: orderCanceledRemotely ? '2026-12-06T12:00:00Z' : null,
          created_at: '2026-12-01T10:00:00Z',
        });
      }
      if (url.pathname === '/api/v3/admin/orders/or_1077/cancel' && method === 'PATCH') {
        return jsonRes({
          id: 'or_1077',
          number: 'R1077',
          status: 'canceled',
          payment_status: 'paid',
          currency: 'INR',
          total: '700.00',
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

    // 1. Preview + Cancel: cancel calls /me without /store
    const preview1 = await request(app)
      .post('/api/intent-os/query')
      .set(USER_JWT_HEADERS)
      .send({ prompt: 'Cancel order R1077' });
    expect(preview1.status).toBe(200);

    requestLog.length = 0;
    const cancelRes = await request(app)
      .post(`/api/intent-os/actions/${preview1.body.action_id}/cancel`)
      .set(USER_JWT_HEADERS);
    expect(cancelRes.status).toBe(200);
    expect(requestLog.some((r) => r.pathWithQuery === '/api/v3/admin/me')).toBe(true);
    expect(requestLog.some((r) => r.pathWithQuery === '/api/v3/admin/store')).toBe(false);

    // 2. listHistory calls /me without /store
    requestLog.length = 0;
    const histRes = await request(app)
      .get('/api/intent-os/actions')
      .set(USER_JWT_HEADERS);
    expect(histRes.status).toBe(200);
    expect(requestLog.some((r) => r.pathWithQuery === '/api/v3/admin/me')).toBe(true);
    expect(requestLog.some((r) => r.pathWithQuery === '/api/v3/admin/store')).toBe(false);

    // 3. Confirm fetches order directly by ID (not ?q[number_eq]=R1077) and revalidates live state
    const preview2 = await request(app)
      .post('/api/intent-os/query')
      .set(USER_JWT_HEADERS)
      .send({ prompt: 'Cancel order R1077' });
    expect(preview2.status).toBe(200);

    // Simulate remote cancellation before user confirms -> confirm must fetch /orders/or_1077 and reject with 422
    orderCanceledRemotely = true;
    requestLog.length = 0;
    const staleConfirm = await request(app)
      .post(`/api/intent-os/actions/${preview2.body.action_id}/confirm`)
      .set(USER_JWT_HEADERS)
      .send({ payload_hash: preview2.body.payload_hash });

    expect(staleConfirm.status).toBe(422);
    expect(requestLog.some((r) => r.pathWithQuery === '/api/v3/admin/store')).toBe(true);
    expect(requestLog.some((r) => r.pathWithQuery === '/api/v3/admin/me')).toBe(true);
    expect(requestLog.some((r) => r.pathWithQuery.startsWith('/api/v3/admin/orders/or_1077'))).toBe(true);
    expect(requestLog.some((r) => r.pathWithQuery.includes('number_eq'))).toBe(false);
    expect(requestLog.some((r) => r.method === 'PATCH')).toBe(false);
  });
});
