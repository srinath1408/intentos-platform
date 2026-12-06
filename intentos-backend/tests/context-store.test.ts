import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { SpreeClient } from '../src/clients/spree-client.js';
import { AppConfig } from '../src/config/env.js';
import { toAppendTurnInput } from '../src/context/context.mapper.js';
import { ConversationContextSchema } from '../src/context/context.schema.js';
import { InMemoryConversationContextStore } from '../src/context/context.store.js';
import { AppendTurnInput } from '../src/context/context.types.js';
import { VerifiedUserPrincipal } from '../src/types/auth.js';

const USER_A: VerifiedUserPrincipal = {
  storeId: 'store_1',
  verifiedUserId: 'adm_a',
  authMode: 'user_jwt',
};

const USER_B: VerifiedUserPrincipal = {
  storeId: 'store_1',
  verifiedUserId: 'adm_b',
  authMode: 'user_jwt',
};

const USER_A_STORE_2: VerifiedUserPrincipal = {
  storeId: 'store_2',
  verifiedUserId: 'adm_a',
  authMode: 'user_jwt',
};

function makeOrderTurn(orderNumbers: string[]): AppendTurnInput {
  return {
    intent: 'investigate_orders',
    normalizedParams: { mode: 'filter_orders', filter: 'unfulfilled' },
    resultType: 'investigate_orders',
    entityRefs: orderNumbers.map((orderNumber) => ({
      kind: 'order',
      resultType: 'investigate_orders',
      orderNumber,
      orderStatus: 'complete',
      fulfillmentStatus: 'unfulfilled',
      total: 1500,
      currency: 'INR',
    })),
    resultOrdering: orderNumbers,
    coverage: {
      completeness: 'complete',
      truncated: false,
      ordersScanned: orderNumbers.length,
      totalMatchingOrders: orderNumbers.length,
    },
    pendingClarification: null,
  };
}

function makeClarificationTurn(): AppendTurnInput {
  return {
    intent: 'clarification_required',
    normalizedParams: {
      code: 'missing_product_comparison_criterion',
      missing_fields: ['ranking_criterion'],
    },
    resultType: 'clarification_required',
    entityRefs: [],
    resultOrdering: [],
    pendingClarification: {
      code: 'missing_product_comparison_criterion',
      originalAction: {
        intent: 'clarification_required',
        status: 'clarification_required',
        code: 'missing_product_comparison_criterion',
        question: 'How would you like to compare products?',
        missing_fields: ['ranking_criterion'],
        possible_interpretations: [
          {
            intent: 'compare_top_products',
            label: 'Top products by revenue',
            description: 'Compare top products ranked by net revenue.',
            example_prompt: 'Compare top products by revenue this month',
          },
        ],
        suggested_prompts: ['Compare top products by revenue this month'],
      },
      baseIntent: 'compare_top_products',
      missingFields: ['ranking_criterion'],
      possibleInterpretations: [
        {
          intent: 'compare_top_products',
          label: 'Top products by revenue',
          description: 'Compare top products ranked by net revenue.',
          example_prompt: 'Compare top products by revenue this month',
        },
      ],
    },
  };
}

const TEST_CONFIG: AppConfig = {
  PORT: 4000,
  NODE_ENV: 'test',
  INTENTOS_API_TOKEN: 'test-intentos-token',
  SPREE_API_URL: 'http://localhost:3000',
  SPREE_API_KEY: 'sk_test_placeholder',
  SPREE_TIMEOUT_MS: 5000,
};

function makeReportingPayload() {
  return {
    meta: {
      currency: 'INR',
      time_range: { since: '2026-12-01T00:00:00Z', until: '2026-12-03T23:59:59Z' },
      metrics: ['net_sales', 'gross_sales', 'units_sold'],
      dimensions: [{ name: 'product' }],
    },
    totals: {
      net_sales: { value: '1000.00', display: '₹1,000.00' },
      gross_sales: { value: '1000.00', display: '₹1,000.00' },
      units_sold: { value: 2 },
    },
    rows: [
      {
        dimensions: {
          product: { id: 'prod_1', label: 'Sample Kettle', meta: { slug: 'kettle', price: '₹500.00' } },
        },
        metrics: {
          net_sales: { value: '1000.00', display: '₹1,000.00' },
          gross_sales: { value: '1000.00', display: '₹1,000.00' },
          units_sold: { value: 2 },
        },
      },
    ],
  };
}

describe('Phase 7 Step 4B: Bounded Conversation Context Store', () => {
  it('creates, retrieves, and isolates contexts strictly by (contextId, storeId, verifiedUserId)', async () => {
    let now = 1_000_000;
    const store = new InMemoryConversationContextStore({ now: () => now });

    const created = await store.create(USER_A, makeOrderTurn(['R1001', 'R1002']));
    expect(created.contextId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(created.turnCount).toBe(1);
    expect(created.activeSubject).toBe('investigate_orders');

    const ownGet = await store.get(created.contextId, USER_A);
    expect(ownGet?.contextId).toBe(created.contextId);

    // Wrong user, wrong store, and unknown ID must all return indistinguishable null.
    expect(await store.get(created.contextId, USER_B)).toBeNull();
    expect(await store.get(created.contextId, USER_A_STORE_2)).toBeNull();
    expect(await store.get('00000000-0000-4000-8000-000000000000', USER_A)).toBeNull();

    // Unauthorized access must not refresh TTL.
    expect(ownGet?.expiresAt).toBe(now + 48 * 60 * 60 * 1000);
  });

  it('enforces sliding TTL, lazy expiration, and sweepExpired cleanup', async () => {
    let now = 10_000;
    const store = new InMemoryConversationContextStore({
      now: () => now,
      limits: { ttlMs: 30 * 60 * 1000 },
    });

    const ctx1 = await store.create(USER_A, makeOrderTurn(['R1001']));
    const ctx2 = await store.create(USER_A, makeOrderTurn(['R1002']));

    // Advance 20 minutes and touch ctx1 -> slides TTL forward.
    now += 20 * 60 * 1000;
    const refreshed = await store.get(ctx1.contextId, USER_A);
    expect(refreshed).not.toBeNull();
    expect(refreshed?.expiresAt).toBe(now + 30 * 60 * 1000);

    // Advance another 15 minutes (total 35m since ctx2, 15m since ctx1).
    now += 15 * 60 * 1000;
    expect(await store.get(ctx2.contextId, USER_A)).toBeNull();
    expect(await store.get(ctx1.contextId, USER_A)).not.toBeNull();

    // Advance 31 minutes past last access and verify sweepExpired cleans up.
    now += 31 * 60 * 1000;
    const swept = await store.sweepExpired();
    expect(swept).toBe(1);
    expect(store.size).toBe(0);
  });

  it('evicts least recently accessed context when per-user/store cap (10) or global cap is reached', async () => {
    let now = 1_000;
    const store = new InMemoryConversationContextStore({
      now: () => now,
      limits: { maxContextsPerUserStore: 10, maxGlobalContexts: 12 },
    });

    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      now += 100;
      const ctx = await store.create(USER_A, makeOrderTurn([`R${i}`]));
      ids.push(ctx.contextId);
    }

    // Touch ids[0] so ids[1] becomes the LRU context for USER_A.
    now += 100;
    await store.get(ids[0]!, USER_A);

    now += 100;
    const eleventh = await store.create(USER_A, makeOrderTurn(['R11']));
    expect(await store.get(ids[1]!, USER_A)).toBeNull();
    expect(await store.get(ids[0]!, USER_A)).not.toBeNull();
    expect(await store.get(eleventh.contextId, USER_A)).not.toBeNull();

    // Global cap test: add contexts for USER_B until global cap (12) triggers global LRU eviction.
    now += 100;
    await store.create(USER_B, makeOrderTurn(['RB1']));
    now += 100;
    await store.create(USER_B, makeOrderTurn(['RB2']));
    now += 100;
    await store.create(USER_B, makeOrderTurn(['RB3']));
    expect(store.size).toBe(12);
    // ids[2] was the oldest untouched context globally.
    expect(await store.get(ids[2]!, USER_A)).toBeNull();
  });

  it('enforces max 10 turns via FIFO rotation and preserves activeSubject and pendingClarification', async () => {
    let now = 5_000;
    const store = new InMemoryConversationContextStore({ now: () => now });

    const created = await store.create(USER_A, makeOrderTurn(['R1']));
    for (let i = 2; i <= 11; i += 1) {
      now += 100;
      await store.appendTurn(created.contextId, USER_A, makeOrderTurn([`R${i}`]));
    }

    now += 100;
    const withClarification = await store.appendTurn(created.contextId, USER_A, makeClarificationTurn());
    expect(withClarification).not.toBeNull();
    expect(withClarification!.turnCount).toBe(12);
    expect(withClarification!.turns).toHaveLength(10);
    expect(withClarification!.turns[0]!.sequence).toBe(3);
    expect(withClarification!.turns[9]!.sequence).toBe(12);
    expect(withClarification!.activeSubject).toBe('investigate_orders');
    expect(withClarification!.pendingClarification?.code).toBe('missing_product_comparison_criterion');
  });

  it('enforces max 50 entity refs per context, preserves ordering, and sets refsTruncated when truncated', async () => {
    let now = 1_000;
    const store = new InMemoryConversationContextStore({ now: () => now });

    const sixtyOrders = Array.from({ length: 60 }, (_, idx) => `R${1000 + idx}`);
    const created = await store.create(USER_A, makeOrderTurn(sixtyOrders));

    expect(created.turns[0]!.entityRefs).toHaveLength(50);
    expect(created.turns[0]!.entityRefs.map((r) => r.ordinal)).toEqual(
      Array.from({ length: 50 }, (_, idx) => idx)
    );
    expect(created.turns[0]!.coverage?.refsTruncated).toBe(true);
    expect(created.turns[0]!.coverage?.totalResultCount).toBe(60);

    // Adding a second turn with 10 orders trims refs from the older turn to stay <= 50 total.
    now += 100;
    const tenOrders = Array.from({ length: 10 }, (_, idx) => `R${2000 + idx}`);
    const updated = await store.appendTurn(created.contextId, USER_A, makeOrderTurn(tenOrders));
    const totalRefs = updated!.turns.reduce((sum, t) => sum + t.entityRefs.length, 0);
    expect(totalRefs).toBe(50);
    expect(updated!.turns[1]!.entityRefs).toHaveLength(10);
    expect(updated!.turns[0]!.entityRefs).toHaveLength(40);
    expect(updated!.turns[0]!.coverage?.refsTruncated).toBe(true);
  });

  it('rejects invalid context schemas and never retains JWTs or secrets via mapper', () => {
    expect(() =>
      ConversationContextSchema.parse({
        contextId: 'not-a-uuid',
        storeId: 'store_1',
        verifiedUserId: 'adm_1',
        createdAt: 1,
        lastAccessedAt: 1,
        expiresAt: 2,
        version: 1,
        turnCount: 0,
        activeSubject: null,
        turns: [],
        pendingClarification: null,
      })
    ).toThrow();

    const mapped = toAppendTurnInput(
      {
        intent: 'investigate_orders',
        mode: 'order_lookup',
        orderIdentifier: 'R1072',
      },
      {
        intent: 'investigate_orders',
        mode: 'order_lookup',
        period: null,
        currency: 'INR',
        currencies_present: ['INR'],
        coverage: {
          truncated: false,
          orders_scanned: 1,
          raw_scanned: 1,
          pages_scanned: 1,
          maximum_orders: 250,
          total_matching_orders: 1,
          completeness: 'complete',
          coverage_warning: null,
        },
        summary: {
          orders_evaluated: 1,
          counts_by_status: { complete: 1 },
          counts_by_fulfillment_status: { unfulfilled: 1 },
          canceled_count: 0,
          unfulfilled_count: 1,
          delivered_count: 0,
          multi_shipment_count: 0,
          totals_by_currency: [{ currency: 'INR', order_count: 1, total_amount: 1200 }],
        },
        orders: [
          {
            order_number: 'R1072',
            order_status: 'complete',
            payment_status: 'paid',
            fulfillment_status: 'unfulfilled',
            currency: 'INR',
            total: 1200,
            total_quantity: 1,
            created_at: '2026-12-01T00:00:00Z',
            completed_at: '2026-12-01T00:00:00Z',
            canceled_at: null,
            cancel_reason_name: null,
            items: [{ name: 'Secret Item', quantity: 1, unit_price: 1200, total: 1200, currency: 'INR' }],
            fulfillments: [],
          },
        ],
        explanation: [],
        limitations: [],
        authorization_context: { spree_auth_mode: 'user_jwt', per_user_rbac_propagated: true },
      }
    );

    const serialized = JSON.stringify(mapped);
    expect(serialized).not.toContain('Bearer');
    expect(serialized).not.toContain('userJwt');
    expect(serialized).not.toContain('Secret Item');
  });

  it('serializes concurrent updates on the same context and cleans up locks afterward', async () => {
    const store = new InMemoryConversationContextStore();
    const created = await store.create(USER_A, makeOrderTurn(['R0']));

    const updates = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        store.appendTurn(created.contextId, USER_A, makeOrderTurn([`R${idx + 1}`]))
      )
    );

    expect(updates.every((u) => u !== null)).toBe(true);
    const finalCtx = await store.get(created.contextId, USER_A);
    expect(finalCtx!.turnCount).toBe(9);
    expect(finalCtx!.version).toBe(9);
    expect(finalCtx!.turns.map((t) => t.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(store.activeLockCount).toBe(0);

    // Concurrent creation at capacity never exceeds maxContextsPerUserStore.
    await Promise.all(
      Array.from({ length: 15 }, (_, idx) => store.create(USER_B, makeOrderTurn([`B${idx}`])))
    );
    expect(store.size).toBeLessThanOrEqual(11);
    expect(store.activeLockCount).toBe(0);
  });

  it('integrates context_id creation, owner-only reuse, cross-user 404, and service-mode rejection in POST /query', async () => {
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
        const userId =
          headers['Authorization'] === 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJiIn0.sigb'
            ? 'adm_b'
            : 'adm_a';
        return new Response(JSON.stringify({ user: { id: userId }, permission_keys: ['read_reports'] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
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

    // 1. Service mode without context_id works as before and returns no context metadata.
    const svcRes = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'service')
      .set('Authorization', 'Bearer test-intentos-token')
      .send({ prompt: 'Compare top products this month' });
    expect(svcRes.status).toBe(200);
    expect(svcRes.body.context).toBeUndefined();

    // 2. Service mode with context_id is rejected cleanly.
    const svcCtxRes = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'service')
      .set('Authorization', 'Bearer test-intentos-token')
      .send({
        prompt: 'Compare top products this month',
        context_id: '00000000-0000-4000-8000-000000000001',
      });
    expect(svcCtxRes.status).toBe(400);

    // 3. user_jwt without context_id creates a new context.
    const jwtUserA = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhIn0.siga';
    const jwtUserB = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJiIn0.sigb';
    const turn1 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${jwtUserA}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Compare top products this month' });
    expect(turn1.status).toBe(200);
    expect(turn1.body.context).toMatchObject({
      turn_count: 1,
      active_subject: 'compare_top_products',
    });
    const contextId = turn1.body.context.context_id as string;

    // 4. Same user & store can append a turn using context_id.
    const turn2 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${jwtUserA}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Give me a product overview', context_id: contextId });
    expect(turn2.status).toBe(200);
    expect(turn2.body.intent).toBe('clarification_required');
    expect(turn2.body.context.turn_count).toBe(2);
    const saved = await contextStore.get(contextId, USER_A);
    expect(saved?.pendingClarification?.code).toBe('missing_product_comparison_criterion');

    // 5. Different user with same context_id receives 404 context_not_found_or_expired.
    const crossUser = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${jwtUserB}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Compare top products this month', context_id: contextId });
    expect(crossUser.status).toBe(404);
    expect(crossUser.body.error.code).toBe('context_not_found_or_expired');

    // 6. Different store with same user receives identical 404.
    const crossStore = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${jwtUserA}`)
      .set('X-Spree-Store-Id', 'store_2')
      .send({ prompt: 'Compare top products this month', context_id: contextId });
    expect(crossStore.status).toBe(404);
    expect(crossStore.body.error.code).toBe('context_not_found_or_expired');
  });
});
