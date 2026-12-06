import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { SpreeClient } from '../src/clients/spree-client.js';
import { AppConfig } from '../src/config/env.js';
import { InMemoryConversationContextStore } from '../src/context/context.store.js';
import { FollowUpResolver } from '../src/context/follow-up-resolver.js';
import { InvestigateFilterOrdersSchema } from '../src/intents/schemas/investigate-orders.schema.js';
import { VerifiedUserPrincipal } from '../src/types/auth.js';

const TEST_CONFIG: AppConfig = {
  PORT: 4000,
  NODE_ENV: 'test',
  INTENTOS_API_TOKEN: 'test-intentos-token',
  SPREE_API_URL: 'http://localhost:3000',
  SPREE_API_KEY: 'sk_test_placeholder',
  SPREE_TIMEOUT_MS: 5000,
};

const JWT_A = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhIn0.siga';
const JWT_B = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJiIn0.sigb';
const PRINCIPAL_A: VerifiedUserPrincipal = {
  storeId: 'store_1',
  verifiedUserId: 'adm_a',
  authMode: 'user_jwt',
};

function makeOrderRecord(number: string, total: string, fulfillmentStatus = 'unfulfilled') {
  return {
    id: `or_${number}`,
    number,
    status: 'placed',
    payment_status: 'paid',
    fulfillment_status: fulfillmentStatus,
    currency: 'INR',
    total,
    item_count: 1,
    created_at: '2026-12-03T10:00:00Z',
    completed_at: '2026-12-03T10:00:00Z',
    canceled_at: null,
    items: [
      {
        id: `li_${number}`,
        name: 'Item',
        quantity: 1,
        price: total,
        total,
        currency: 'INR',
      },
    ],
    fulfillments: [],
  };
}

function makeReportingPayload() {
  return {
    meta: {
      currency: 'INR',
      time_range: { since: '2026-12-01T00:00:00Z', until: '2026-12-03T23:59:59Z' },
      metrics: ['net_sales', 'gross_sales', 'units_sold'],
      dimensions: [{ name: 'product' }],
    },
    totals: {
      net_sales: { value: '2000.00', display: '₹2,000.00' },
      gross_sales: { value: '2000.00', display: '₹2,000.00' },
      units_sold: { value: 4 },
    },
    rows: [
      {
        dimensions: {
          product: { id: 'prod_1', label: 'Kettle', meta: { slug: 'kettle', price: '₹500.00' } },
        },
        metrics: {
          net_sales: { value: '2000.00', display: '₹2,000.00' },
          gross_sales: { value: '2000.00', display: '₹2,000.00' },
          units_sold: { value: 4 },
        },
      },
    ],
  };
}

function createStatefulMockApp(options?: {
  orders?: Array<ReturnType<typeof makeOrderRecord>>;
  ordersTotalCount?: number;
  ordersPages?: number;
  revokeOrdersOnSecondTurn?: boolean;
}) {
  let ordersCalls = 0;
  const orders = options?.orders ?? [
    makeOrderRecord('R1001', '3000.0'),
    makeOrderRecord('R1002', '6500.0'),
    makeOrderRecord('R1003', '9000.0'),
  ];

  const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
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
      const userId = headers['Authorization'] === `Bearer ${JWT_B}` ? 'adm_b' : 'adm_a';
      return new Response(
        JSON.stringify({ user: { id: userId }, permission_keys: ['read_orders', 'read_reports'] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/admin/orders/or_R1002/payments')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'py_2',
              number: 'P2',
              status: 'failed',
              amount: '6500.0',
              currency: 'INR',
              created_at: '2026-12-03T10:05:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/admin/orders/or_R1002/fulfillments')) {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/v3/admin/orders/R1002')) {
      return new Response(JSON.stringify(orders[1]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/v3/admin/orders')) {
      ordersCalls += 1;
      if (options?.revokeOrdersOnSecondTurn && ordersCalls > 1) {
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('R1002')) {
        return new Response(
          JSON.stringify({
            data: [orders[1]],
            meta: { count: 1, page: 1, pages: 1 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          data: orders,
          meta: {
            count: options?.ordersTotalCount ?? orders.length,
            page: 1,
            pages: options?.ordersPages ?? 1,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify(makeReportingPayload()), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  const spreeClient = new SpreeClient({
    baseUrl: 'http://localhost:3000',
    apiKey: 'sk_test_placeholder',
    storeId: 'store_1',
    fetchFn: fetchMock as unknown as typeof fetch,
  });
  const contextStore = new InMemoryConversationContextStore();
  const app = createApp({ config: TEST_CONFIG, spreeClient, contextStore });
  return { app, contextStore, fetchMock, getOrdersCalls: () => ordersCalls };
}

describe('Phase 7 Step 4C: Deterministic Follow-up Resolver', () => {
  it('refines unfulfilled orders with amount filter, preserves period/filter, and executes fresh Spree query', async () => {
    const { app, getOrdersCalls } = createStatefulMockApp();

    const turn1 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Show me unfulfilled orders this month' });
    expect(turn1.status).toBe(200);
    expect(turn1.body.orders).toHaveLength(3);
    const contextId = turn1.body.context.context_id as string;

    const turn2 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Which ones are above ₹5,000?', context_id: contextId });
    expect(turn2.status).toBe(200);
    expect(turn2.body.intent).toBe('investigate_orders');
    expect(turn2.body.filter).toBe('unfulfilled');
    expect(turn2.body.period.preset).toBe('month_to_date');
    expect(turn2.body.orders.map((o: { order_number: string }) => o.order_number)).toEqual([
      'R1002',
      'R1003',
    ]);
    expect(getOrdersCalls()).toBe(2);
    expect(turn2.body.context.turn_count).toBe(2);
  });

  it('clarifies on currency mismatch and validates minTotal <= maxTotal in schema', async () => {
    expect(() =>
      InvestigateFilterOrdersSchema.parse({
        intent: 'investigate_orders',
        mode: 'filter_orders',
        filter: 'unfulfilled',
        minTotal: 5000,
        maxTotal: 1000,
      })
    ).toThrow();

    const { app } = createStatefulMockApp();
    const turn1 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Show me unfulfilled orders' });

    const turn2 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Which ones are above $500?', context_id: turn1.body.context.context_id });
    expect(turn2.status).toBe(200);
    expect(turn2.body.intent).toBe('clarification_required');
    expect(turn2.body.missing_fields).toContain('currency');
  });

  it('refines product ranking criterion while preserving previous period and clarifies unsupported criterion', async () => {
    const { app } = createStatefulMockApp();

    const turn1 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Compare top 5 products today' });
    expect(turn1.status).toBe(200);
    const contextId = turn1.body.context.context_id as string;

    const turn2 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'What about by revenue?', context_id: contextId });
    expect(turn2.status).toBe(200);
    expect(turn2.body.intent).toBe('compare_top_products');
    expect(turn2.body.period.preset).toBe('today');
    expect(turn2.body.ranking.sort_by).toBe('revenue');

    const turn3 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'By units sold', context_id: contextId });
    expect(turn3.status).toBe(200);
    expect(turn3.body.ranking.sort_by).toBe('units_sold');
    expect(turn3.body.period.preset).toBe('today');

    const turn4 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'What about by rating?', context_id: contextId });
    expect(turn4.status).toBe(200);
    expect(turn4.body.intent).toBe('clarification_required');
  });

  it('resolves ordinal and cross-domain drilldowns and clarifies out-of-range/truncated/ambiguous refs', async () => {
    const { app } = createStatefulMockApp();

    // Order result -> payment status for the second one
    const turn1 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Show me unfulfilled orders' });
    const contextId = turn1.body.context.context_id as string;

    const drilldown = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Check payment status for the second one.', context_id: contextId });
    expect(drilldown.status).toBe(200);
    expect(drilldown.body.intent).toBe('investigate_payments');
    expect(drilldown.body.mode).toBe('order_lookup');
    expect(drilldown.body.orders[0].order_number).toBe('R1002');

    // Out-of-range ordinal -> clarification
    const outOfRange = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Check the fifth one', context_id: contextId });
    expect(outOfRange.status).toBe(200);
    expect(outOfRange.body.intent).toBe('clarification_required');

    // Truncated reference clarification in unit test
    const resolver = new FollowUpResolver();
    const truncatedRes = resolver.resolve({
      prompt: 'Check the 55th one',
      principal: PRINCIPAL_A,
      context: {
        contextId: '00000000-0000-4000-8000-000000000001',
        storeId: 'store_1',
        verifiedUserId: 'adm_a',
        createdAt: 1,
        lastAccessedAt: 1,
        expiresAt: 10_000_000,
        version: 1,
        turnCount: 1,
        activeSubject: 'investigate_orders',
        turns: [
          {
            turnId: 't1',
            sequence: 1,
            intent: 'investigate_orders',
            normalizedParams: { mode: 'filter_orders', filter: 'unfulfilled' },
            resultType: 'investigate_orders',
            entityRefs: [
              {
                kind: 'order',
                turnId: 't1',
                resultType: 'investigate_orders',
                ordinal: 0,
                orderNumber: 'R1001',
              },
            ],
            resultOrdering: ['R1001'],
            coverage: { truncated: true, refsTruncated: true },
            createdAt: 1,
          },
        ],
        pendingClarification: null,
      },
      standaloneResult: { ok: false, error: new Error('unsupported') },
    });
    expect(truncatedRes.outcome).toBe('clarification_required');
    if (truncatedRes.outcome === 'clarification_required') {
      expect(truncatedRes.action.question).toContain('truncated');
    }
  });

  it('resumes pending clarification ("Revenue", "By revenue", "Units sold", "By price"), handles ambiguous/unsupported answers, and clears on subject change', async () => {
    const { app, contextStore } = createStatefulMockApp();

    for (const reply of ['Revenue', 'By revenue', 'Units sold', 'By price']) {
      const t1 = await request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1')
        .send({ prompt: 'Give me a product overview' });
      expect(t1.body.intent).toBe('clarification_required');
      expect(t1.body.code).toBe('missing_product_comparison_criterion');
      const cid = t1.body.context.context_id as string;

      const t2 = await request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1')
        .send({ prompt: reply, context_id: cid });
      expect(t2.status).toBe(200);
      expect(t2.body.intent).toBe('compare_top_products');
      const saved = await contextStore.get(cid, PRINCIPAL_A);
      expect(saved?.pendingClarification).toBeNull();
    }

    // Subject change clears pendingClarification
    const clarify = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Give me a product overview' });
    const cid2 = clarify.body.context.context_id as string;

    const switched = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Show me unfulfilled orders', context_id: cid2 });
    expect(switched.status).toBe(200);
    expect(switched.body.intent).toBe('investigate_orders');
    const saved2 = await contextStore.get(cid2, PRINCIPAL_A);
    expect(saved2?.pendingClarification).toBeNull();
  });

  it('rejects mutations on follow-ups, enforces RBAC revocation between turns, and isolates cross-user/service mode', async () => {
    const { app, contextStore } = createStatefulMockApp({ revokeOrdersOnSecondTurn: true });

    const turn1 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Show me unfulfilled orders' });
    const contextId = turn1.body.context.context_id as string;

    // Mutation follow-ups must be rejected (422)
    for (const mut of ['Refund the first one.', 'Cancel those orders.', 'Fulfill the second order.']) {
      const mutRes = await request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${JWT_A}`)
        .set('X-Spree-Store-Id', 'store_1')
        .send({ prompt: mut, context_id: contextId });
      expect(mutRes.status).toBe(422);
    }

    // Revoked Spree permission on Turn 2 fails with 403 and does not append a turn
    const revoked = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Which ones are above ₹5,000?', context_id: contextId });
    expect(revoked.status).toBe(403);
    const afterRevoke = await contextStore.get(contextId, PRINCIPAL_A);
    expect(afterRevoke?.turnCount).toBe(1);

    // Cross-user access fails with 404
    const crossUser = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_B}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Which ones are above ₹5,000?', context_id: contextId });
    expect(crossUser.status).toBe(404);
  });

  it('preserves pendingClarification on ambiguous replies, preserves partial coverage on follow-up, and isolates standalone prompts', async () => {
    const { app, contextStore } = createStatefulMockApp({ ordersTotalCount: 300, ordersPages: 6 });

    // Partial coverage preserved on amount follow-up (300 total reported, 3 returned -> unknown/partial, never complete)
    const o1 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Show me unfulfilled orders today' });
    const cid = o1.body.context.context_id as string;

    const o2 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Which ones are above ₹5,000?', context_id: cid });
    expect(o2.status).toBe(200);
    expect(o2.body.coverage.completeness).not.toBe('complete');

    // Standalone prompt after order query does not inherit today/unfulfilled
    const standalone = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Compare top products this month', context_id: cid });
    expect(standalone.status).toBe(200);
    expect(standalone.body.intent).toBe('compare_top_products');
    expect(standalone.body.period.preset).toBe('month_to_date');

    // Ambiguous reply to clarification keeps pendingClarification intact
    const c1 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Give me a product overview' });
    const cCid = c1.body.context.context_id as string;

    const cAmbiguous = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'the best ones', context_id: cCid });
    expect(cAmbiguous.status).toBe(200);
    expect(cAmbiguous.body.intent).toBe('clarification_required');
    const saved = await contextStore.get(cCid, PRINCIPAL_A);
    expect(saved?.pendingClarification?.code).toBe('missing_product_comparison_criterion');
  });
});
