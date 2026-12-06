import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { SpreeClient } from '../src/clients/spree-client.js';
import { AppConfig } from '../src/config/env.js';
import { SqliteConversationContextStore } from '../src/context/sqlite-context.store.js';
import { DeterministicIntentInterpreter } from '../src/intents/deterministic-intent-interpreter.js';
import { VerifiedUserPrincipal } from '../src/types/auth.js';

const TEST_CONFIG: AppConfig = {
  PORT: 4000,
  NODE_ENV: 'test',
  INTENTOS_API_TOKEN: 'test-intentos-token',
  SPREE_API_URL: 'http://localhost:3000',
  SPREE_API_KEY: 'sk_test_placeholder',
  SPREE_TIMEOUT_MS: 5000,
  LLM_MODEL: 'gemini-3.5-flash-lite',
  LLM_TIMEOUT_MS: 4000,
};

const JWT_A = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhIn0.siga';
const PRINCIPAL_A: VerifiedUserPrincipal = {
  storeId: 'store_1',
  verifiedUserId: 'adm_a',
  authMode: 'user_jwt',
};

function makeSpreeMock(options?: { permissionKeys?: string[] }) {
  return vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url.endsWith('/api/v3/admin/store')) {
      return new Response(
        JSON.stringify({
          id: headers['X-Spree-Store-Id'] ?? 'store_1',
          name: 'Store',
          default_currency: 'INR',
          timezone: 'UTC',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/api/v3/admin/me')) {
      return new Response(
        JSON.stringify({
          user: { id: 'adm_a' },
          permission_keys: options?.permissionKeys ?? ['read_orders', 'read_reports'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/admin/orders/R1072')) {
      return new Response(
        JSON.stringify({
          id: 'or_1072',
          number: 'R1072',
          status: 'placed',
          payment_status: 'paid',
          fulfillment_status: 'unfulfilled',
          currency: 'INR',
          total: '6000.0',
          item_count: 1,
          created_at: '2026-12-03T10:00:00Z',
          completed_at: '2026-12-03T10:00:00Z',
          canceled_at: null,
          items: [
            {
              id: 'li_1',
              variant_id: 'var_1',
              product_id: 'prod_1',
              name: 'Espresso Machine',
              quantity: 1,
              price: '6000.0',
              total: '6000.0',
            },
          ],
          fulfillments: [
            {
              id: 'ful_1',
              number: 'F1001',
              status: 'pending',
              fulfillment_type: 'shipping',
              fulfilled_at: null,
              delivered_at: null,
              tracking: null,
              tracking_url: null,
            },
          ],
          payments: [
            {
              id: 'pay_1',
              number: 'P1001',
              status: 'completed',
              amount: '6000.0',
              captured_amount: '6000.0',
              currency: 'INR',
              created_at: '2026-12-03T10:00:00Z',
              updated_at: '2026-12-03T10:00:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/admin/orders')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'or_1072',
              number: 'R1072',
              status: 'placed',
              payment_status: 'paid',
              fulfillment_status: 'unfulfilled',
              currency: 'INR',
              total: '6000.0',
              item_count: 1,
              created_at: '2026-12-03T10:00:00Z',
              completed_at: '2026-12-03T10:00:00Z',
              canceled_at: null,
              items: [],
              payments: [
                {
                  id: 'pay_1',
                  number: 'P1001',
                  status: 'completed',
                  amount: '6000.0',
                  captured_amount: '6000.0',
                  created_at: '2026-12-03T10:00:00Z',
                },
              ],
              fulfillments: [
                {
                  id: 'ful_1',
                  number: 'F1001',
                  status: 'pending',
                  fulfilled_at: null,
                  tracking: null,
                },
              ],
            },
          ],
          meta: { count: 1, page: 1, pages: 1 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/admin/products')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'prod_1',
              name: 'Espresso Machine',
              slug: 'espresso-machine',
              thumbnail_url: null,
              price: { amount: '6000.0', display_amount: '₹6,000.00', currency: 'INR' },
            },
          ],
          meta: { count: 1, page: 1, pages: 1 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/admin/reporting/query')) {
      return new Response(
        JSON.stringify({
          meta: {
            currency: 'INR',
            time_range: { since: '2026-12-01T00:00:00Z', until: '2026-12-03T23:59:59Z' },
            metrics: ['net_sales', 'gross_sales', 'units_sold'],
            dimensions: [{ name: 'product' }],
          },
          totals: {
            net_sales: { value: '6000.00', display: '₹6,000.00' },
            gross_sales: { value: '6000.00', display: '₹6,000.00' },
            units_sold: { value: 1 },
          },
          rows: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
  });
}

describe('Phase 11 Step 2: Investigation Track Selector', () => {
  it('supports all four tracks and automatic mode in DeterministicIntentInterpreter', () => {
    const interpreter = new DeterministicIntentInterpreter();

    // Automatic mode asks for domain clarification on generic summary
    const autoSummary = interpreter.interpret('summary');
    expect(autoSummary.intent).toBe('clarification_required');

    // Products track guides brief queries to product intelligence
    const prodAction = interpreter.interpret('top 5 by revenue this month', { track: 'products' });
    expect(prodAction.intent).toBe('compare_top_products');
    if (prodAction.intent === 'compare_top_products') {
      expect(prodAction.limit).toBe(5);
      expect(prodAction.sortBy).toBe('revenue');
    }

    // Orders track guides summary to order_summary
    const orderSummary = interpreter.interpret('summary this month', { track: 'orders' });
    expect(orderSummary.intent).toBe('investigate_orders');
    if (orderSummary.intent === 'investigate_orders') {
      expect(orderSummary.mode).toBe('order_summary');
    }

    // Payments track guides summary to payment summary & failed to failed_or_retried_orders
    const paymentSummary = interpreter.interpret('summary this month', { track: 'payments' });
    expect(paymentSummary.intent).toBe('investigate_payments');
    if (paymentSummary.intent === 'investigate_payments') {
      expect(paymentSummary.mode).toBe('summary');
    }

    const paymentFailed = interpreter.interpret('failed this month', { track: 'payments' });
    expect(paymentFailed.intent).toBe('investigate_payments');
    if (paymentFailed.intent === 'investigate_payments') {
      expect(paymentFailed.mode).toBe('failed_or_retried_orders');
    }

    // Fulfillment track guides status/pending to awaiting_shipment orders
    const fulfillmentStatus = interpreter.interpret('status this month', { track: 'fulfillment' });
    expect(fulfillmentStatus.intent).toBe('investigate_orders');
    if (fulfillmentStatus.intent === 'investigate_orders') {
      expect(fulfillmentStatus.mode).toBe('filter_orders');
      if (fulfillmentStatus.mode === 'filter_orders') {
        expect(fulfillmentStatus.filter).toBe('awaiting_shipment');
      }
    }
  });

  it('returns structured clarification on cross-track query conflicts', async () => {
    const interpreter = new DeterministicIntentInterpreter();

    const conflict1 = interpreter.interpret('Show failed payments this month', {
      track: 'products',
    });
    expect(conflict1.intent).toBe('clarification_required');
    if (conflict1.intent === 'clarification_required') {
      expect(conflict1.code).toBe('ambiguous_intent');
      expect(conflict1.missing_fields).toEqual(['investigation_track']);
      expect(conflict1.possible_interpretations.some((i) => i.intent === 'investigate_payments')).toBe(
        true
      );
      expect(conflict1.possible_interpretations.some((i) => i.intent === 'compare_top_products')).toBe(
        true
      );
    }

    const conflict2 = interpreter.interpret('Compare top 3 products this month by revenue', {
      track: 'payments',
    });
    expect(conflict2.intent).toBe('clarification_required');
    if (conflict2.intent === 'clarification_required') {
      expect(conflict2.missing_fields).toEqual(['investigation_track']);
    }

    // Cross-track delivery phrase under Products track must clarify instead of mutation/unsupported rejection
    const app = createApp({
      config: TEST_CONFIG,
      spreeClient: new SpreeClient({
        baseUrl: TEST_CONFIG.SPREE_API_URL,
        apiKey: TEST_CONFIG.SPREE_API_KEY,
        timeoutMs: TEST_CONFIG.SPREE_TIMEOUT_MS,
        fetchFn: makeSpreeMock() as typeof fetch,
      }),
    });
    const deliveryConflictRes = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Orders left to deliver.', investigation_track: 'products' });

    expect(deliveryConflictRes.status).toBe(200);
    expect(deliveryConflictRes.body.intent).toBe('clarification_required');
    expect(deliveryConflictRes.body.missing_fields).toEqual(['investigation_track']);

    // Exact workflow prompt in fulfillment track and Auto mode must resolve and execute
    const fulfillmentPlanRes = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Create a prioritized fulfillment plan', investigation_track: 'fulfillment' });

    expect(fulfillmentPlanRes.status).toBe(200);
    expect(fulfillmentPlanRes.body.intent).toBe('execute_workflow');
    expect(fulfillmentPlanRes.body.workflow_type).toBe('prioritized_fulfillment_plan');

    const autoPlanRes = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Create a prioritized fulfillment plan' });

    expect(autoPlanRes.status).toBe(200);
    expect(autoPlanRes.body.intent).toBe('execute_workflow');

    expect(() =>
      interpreter.interpret('Create a prioritized fulfillment plan and delete orders')
    ).toThrow();
  });

  it('keeps unsupported operations rejected regardless of active track', () => {
    const interpreter = new DeterministicIntentInterpreter();

    for (const track of ['products', 'orders', 'payments', 'fulfillment'] as const) {
      expect(() => interpreter.interpret('Show customer emails', { track })).toThrow();
      expect(() => interpreter.interpret('Delete all orders', { track })).toThrow();
      expect(() => interpreter.interpret('Show top products last week', { track })).toThrow();
    }
  });

  it('persists active_track in SQLite, retains it on follow-ups, supports explicit switching, and restores per conversation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'intentos-track-'));
    const dbPath = join(dir, 'context.sqlite');
    const contextStore = new SqliteConversationContextStore({ dbPath });
    const app = createApp({
      config: TEST_CONFIG,
      spreeClient: new SpreeClient({
        baseUrl: TEST_CONFIG.SPREE_API_URL,
        apiKey: TEST_CONFIG.SPREE_API_KEY,
        timeoutMs: TEST_CONFIG.SPREE_TIMEOUT_MS,
        fetchFn: makeSpreeMock() as typeof fetch,
      }),
      contextStore,
    });

    try {
      // Conversation 1 starts in Payments track
      const res1 = await request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1')
        .send({ prompt: 'summary this month', investigation_track: 'payments' });

      expect(res1.status).toBe(200);
      expect(res1.body.intent).toBe('investigate_payments');
      expect(res1.body.context.active_track).toBe('payments');
      const conv1Id = res1.body.context.context_id as string;

      // Follow-up in Conversation 1 without sending investigation_track retains 'payments'
      const res1Follow = await request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1')
        .send({ prompt: 'failed this month', context_id: conv1Id });

      expect(res1Follow.status).toBe(200);
      expect(res1Follow.body.intent).toBe('investigate_payments');
      expect(res1Follow.body.context.active_track).toBe('payments');

      // Conversation 2 starts in Products track
      const res2 = await request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1')
        .send({
          prompt: 'Compare top 3 products this month by revenue',
          investigation_track: 'products',
        });

      expect(res2.status).toBe(200);
      expect(res2.body.intent).toBe('compare_top_products');
      expect(res2.body.context.active_track).toBe('products');
      const conv2Id = res2.body.context.context_id as string;

      // Follow-up refinement in Conversation 2 retains 'products'
      const res2Follow = await request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1')
        .send({ prompt: 'By units sold', context_id: conv2Id });

      expect(res2Follow.status).toBe(200);
      expect(res2Follow.body.intent).toBe('compare_top_products');
      expect(res2Follow.body.context.active_track).toBe('products');

      // Switching between saved conversations restores each conversation's track
      const listRes = await request(app)
        .get('/api/intent-os/conversations')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1');

      expect(listRes.status).toBe(200);
      const conv1Summary = listRes.body.conversations.find(
        (c: { context_id: string }) => c.context_id === conv1Id
      );
      const conv2Summary = listRes.body.conversations.find(
        (c: { context_id: string }) => c.context_id === conv2Id
      );
      expect(conv1Summary.active_track).toBe('payments');
      expect(conv2Summary.active_track).toBe('products');

      const msgRes1 = await request(app)
        .get(`/api/intent-os/conversations/${conv1Id}/messages`)
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1');
      expect(msgRes1.status).toBe(200);
      expect(msgRes1.body.context.active_track).toBe('payments');

      // Explicit switch in Conversation 1 back to 'auto' clears active_track without altering earlier messages
      const res1Auto = await request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1')
        .send({
          prompt: "Summarize this month's order activity",
          context_id: conv1Id,
          investigation_track: 'auto',
        });

      expect(res1Auto.status).toBe(200);
      expect(res1Auto.body.intent).toBe('investigate_orders');
      expect(res1Auto.body.context.active_track).toBeNull();

      const msgResAfter = await request(app)
        .get(`/api/intent-os/conversations/${conv1Id}/messages`)
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1');
      expect(msgResAfter.status).toBe(200);
      expect(msgResAfter.body.messages[0].prompt).toBe('summary this month');
      expect(msgResAfter.body.messages[1].response.intent).toBe('investigate_payments');
      expect(msgResAfter.body.context.active_track).toBeNull();
    } finally {
      contextStore.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defaults existing SQLite conversations without activeTrack safely to automatic mode (null)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'intentos-legacy-track-'));
    const dbPath = join(dir, 'context.sqlite');
    const contextStore = new SqliteConversationContextStore({ dbPath });

    try {
      const created = await contextStore.create(PRINCIPAL_A);
      // Simulate a legacy row whose context_json has no activeTrack key
      const db = new DatabaseSync(dbPath);
      const row = db
        .prepare('SELECT context_json FROM contexts WHERE context_id = ?')
        .get(created.contextId) as { context_json: string };
      const parsed = JSON.parse(row.context_json) as Record<string, unknown>;
      delete parsed.activeTrack;
      db.prepare('UPDATE contexts SET context_json = ? WHERE context_id = ?').run(
        JSON.stringify(parsed),
        created.contextId
      );
      db.close();

      const loaded = await contextStore.get(created.contextId, PRINCIPAL_A);
      expect(loaded).not.toBeNull();
      expect(loaded?.activeTrack ?? null).toBeNull();

      const listed = await contextStore.listConversations(PRINCIPAL_A);
      expect(listed.conversations[0]?.active_track ?? null).toBeNull();
    } finally {
      contextStore.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never allows track selection to bypass controlled-action permissions or confirmation', async () => {
    const app = createApp({
      config: TEST_CONFIG,
      spreeClient: new SpreeClient({
        baseUrl: TEST_CONFIG.SPREE_API_URL,
        apiKey: TEST_CONFIG.SPREE_API_KEY,
        timeoutMs: TEST_CONFIG.SPREE_TIMEOUT_MS,
        fetchFn: makeSpreeMock({ permissionKeys: ['read_orders'] }) as typeof fetch,
      }),
    });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Fulfill order R1072', investigation_track: 'fulfillment' });

    expect(res.status).toBe(200);
    expect(res.body.intent).toBe('action_preview');
    expect(res.body.status).toBe('pending_confirmation');
    expect(res.body.preconditions.preliminary_permission_check.allowed).toBe(false);
    expect(res.body.preconditions.preliminary_permission_check.missing_permissions).toContain(
      'write_fulfillments'
    );
  });
});
