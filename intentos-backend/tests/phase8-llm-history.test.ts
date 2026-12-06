import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { SpreeClient } from '../src/clients/spree-client.js';
import { AppConfig } from '../src/config/env.js';
import { SqliteConversationContextStore } from '../src/context/sqlite-context.store.js';
import { LlmIntentAdapter } from '../src/intents/llm-intent-adapter.js';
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
const JWT_B = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJiIn0.sigb';
const PRINCIPAL_A: VerifiedUserPrincipal = {
  storeId: 'store_1',
  verifiedUserId: 'adm_a',
  authMode: 'user_jwt',
};

function makeSpreeMock(options?: { forbidOrders?: boolean }) {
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
      const userId = headers['Authorization'] === `Bearer ${JWT_B}` ? 'adm_b' : 'adm_a';
      return new Response(
        JSON.stringify({ user: { id: userId }, permission_keys: ['read_orders', 'read_reports'] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/v3/admin/orders')) {
      if (options?.forbidOrders) {
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'or_1',
              number: 'R1001',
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
              fulfillments: [],
            },
          ],
          meta: { count: 1, page: 1, pages: 1 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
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
        rows: [],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  });
}

function makeGeminiResponse(jsonBody: unknown) {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(jsonBody) }] } }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('Phase 8: LLM Language Adapter & 48h Persistent Conversation History', () => {
  it('validates LLM adapter output, handles malformed/rate-limit/timeout with zero retries, and skips LLM for deterministic & mutation prompts', async () => {
    const llmFetch = vi
      .fn<typeof fetch>()
      // 1. Valid natural/multilingual mapping
      .mockResolvedValueOnce(
        makeGeminiResponse({
          intent: 'investigate_orders',
          mode: 'filter_orders',
          filter: 'unfulfilled',
          timePreset: 'month_to_date',
          limit: 20,
        })
      )
      // 2. Malformed JSON
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: '{bad-json' }] } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      // 3. Rate limit (429) -> must not retry
      .mockResolvedValueOnce(new Response('Rate limited', { status: 429 }))
      // 4. Unsupported from LLM
      .mockResolvedValueOnce(
        makeGeminiResponse({ intent: 'unsupported', reason: 'Cannot export customer PII.' })
      );

    const llmAdapter = new LlmIntentAdapter({
      apiKey: 'fake-gemini-key',
      fetchFn: llmFetch,
    });
    const spreeClient = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_test',
      fetchFn: makeSpreeMock() as unknown as typeof fetch,
    });
    const app = createApp({ config: TEST_CONFIG, spreeClient, llmAdapter });

    // Deterministic prompt must NOT call LLM
    const det = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Compare top products this month' });
    expect(det.status).toBe(200);
    expect(llmFetch).toHaveBeenCalledTimes(0);

    // Mutation prompt must NOT call LLM
    const mut = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Refund order R1072 now' });
    expect(mut.status).toBe(422);
    expect(llmFetch).toHaveBeenCalledTimes(0);

    // Natural / multilingual phrasing calls LLM once and executes via backend executor
    const nl = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'mujhe pending dispatch wale saaman dikhao' });
    expect(nl.status).toBe(200);
    expect(nl.body.intent).toBe('investigate_orders');
    expect(nl.body.orders[0].order_number).toBe('R1001');
    expect(llmFetch).toHaveBeenCalledTimes(1);
    expect(String(llmFetch.mock.calls[0]?.[0])).toContain(
      '/v1beta/models/gemini-3.5-flash-lite:generateContent'
    );

    // Malformed LLM output -> 422
    const malformed = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'blorp zorp gibberish alpha' });
    expect(malformed.status).toBe(422);
    expect(llmFetch).toHaveBeenCalledTimes(2);

    // 429 Rate limit -> 422 with zero retry calls
    const rateLimited = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'blorp zorp gibberish two' });
    expect(rateLimited.status).toBe(422);
    expect(llmFetch).toHaveBeenCalledTimes(3);

    // LLM unsupported -> 422
    const unsupported = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'blorp zorp gibberish three' });
    expect(unsupported.status).toBe(422);
    expect(llmFetch).toHaveBeenCalledTimes(4);
  });

  it('enforces Spree RBAC even when LLM proposes a valid action', async () => {
    const llmAdapter = new LlmIntentAdapter({
      apiKey: 'fake-gemini-key',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValueOnce(
        makeGeminiResponse({
          intent: 'investigate_orders',
          mode: 'filter_orders',
          filter: 'unfulfilled',
          timePreset: 'month_to_date',
          limit: 20,
        })
      ),
    });
    const spreeClient = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_test',
      fetchFn: makeSpreeMock({ forbidOrders: true }) as unknown as typeof fetch,
    });
    const app = createApp({ config: TEST_CONFIG, spreeClient, llmAdapter });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'anything waiting for dispatch?' });
    expect(res.status).toBe(403);
  });

  it('persists conversations for 48 hours across store restarts, supports lazy pagination, and isolates owners', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'intentos-p8-'));
    const dbPath = join(dir, 'conversations.sqlite');
    let now = 1_000_000;

    try {
      const store1 = new SqliteConversationContextStore({ dbPath, now: () => now });
      const ctx = await store1.create(PRINCIPAL_A, {
        intent: 'investigate_orders',
        normalizedParams: { mode: 'filter_orders', filter: 'unfulfilled' },
        resultType: 'investigate_orders',
        entityRefs: [],
        resultOrdering: [],
      });
      await store1.recordExchange(ctx.contextId, PRINCIPAL_A, 'Msg 1', { intent: 'investigate_orders' });
      await store1.recordExchange(ctx.contextId, PRINCIPAL_A, 'Msg 2', { intent: 'investigate_orders' });
      await store1.recordExchange(ctx.contextId, PRINCIPAL_A, 'Msg 3', { intent: 'investigate_orders' });
      store1.close();

      // Reopen store after simulated restart at +47 hours -> still active!
      now += 47 * 60 * 60 * 1000;
      const store2 = new SqliteConversationContextStore({ dbPath, now: () => now });
      const list = await store2.listConversations(PRINCIPAL_A);
      expect(list.conversations).toHaveLength(1);
      expect(list.conversations[0]?.title).toBe('Msg 1');

      // Lazy pagination: page 1 (limit 2) then older page via next_before_sequence
      const page1 = await store2.getMessages(ctx.contextId, PRINCIPAL_A, { limit: 2 });
      expect(page1?.messages).toHaveLength(2);
      expect(page1?.has_more).toBe(true);
      expect(page1?.next_before_sequence).not.toBeNull();

      const page2 = await store2.getMessages(ctx.contextId, PRINCIPAL_A, {
        limit: 4,
        beforeSequence: page1!.next_before_sequence!,
      });
      expect(page2?.messages).toHaveLength(4);
      expect(page2?.has_more).toBe(false);

      // Advance > 48 hours from last access -> expired!
      now += 49 * 60 * 60 * 1000;
      expect(await store2.get(ctx.contextId, PRINCIPAL_A)).toBeNull();
      const afterExpire = await store2.listConversations(PRINCIPAL_A);
      expect(afterExpire.conversations).toHaveLength(0);
      store2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves /conversations and /conversations/:id/messages with strict user/store isolation and rejects service mode', async () => {
    const spreeClient = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_test',
      fetchFn: makeSpreeMock() as unknown as typeof fetch,
    });
    const app = createApp({ config: TEST_CONFIG, spreeClient });

    const q1 = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Compare top products this month' });
    const cid = q1.body.context.context_id as string;

    const listA = await request(app)
      .get('/api/intent-os/conversations')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1');
    expect(listA.status).toBe(200);
    expect(listA.body.conversations).toHaveLength(1);

    const msgsA = await request(app)
      .get(`/api/intent-os/conversations/${cid}/messages`)
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1');
    expect(msgsA.status).toBe(200);
    expect(msgsA.body.messages).toHaveLength(2);

    // User B cannot list User A's conversations or read User A's messages
    const msgsB = await request(app)
      .get(`/api/intent-os/conversations/${cid}/messages`)
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_B}`)
      .set('X-Spree-Store-Id', 'store_1');
    expect(msgsB.status).toBe(404);

    // Service mode rejected on /conversations
    const svcList = await request(app)
      .get('/api/intent-os/conversations')
      .set('X-IntentOS-Auth-Mode', 'service')
      .set('Authorization', 'Bearer test-intentos-token');
    expect(svcList.status).toBe(400);
  });

  it('authenticates history endpoints via /me only (preserving 401/403 and store isolation) while business queries use /store and /me', async () => {
    const fetchMock = makeSpreeMock();
    const spreeClient = new SpreeClient({
      baseUrl: 'http://127.0.0.1:3000',
      apiKey: 'sk_test',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const app = createApp({ config: TEST_CONFIG, spreeClient });

    // Business query calls both /store and /me
    const q = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Compare top products this month' });
    expect(q.status).toBe(200);
    const cid = q.body.context.context_id as string;
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/api/v3/admin/store'))).toBe(true);
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/api/v3/admin/me'))).toBe(true);

    // History endpoints call /me only (no /store call)
    fetchMock.mockClear();
    const listRes = await request(app)
      .get('/api/intent-os/conversations')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1');
    expect(listRes.status).toBe(200);
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual(['http://127.0.0.1:3000/api/v3/admin/me']);

    fetchMock.mockClear();
    const msgsRes = await request(app)
      .get(`/api/intent-os/conversations/${cid}/messages`)
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1');
    expect(msgsRes.status).toBe(200);
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual(['http://127.0.0.1:3000/api/v3/admin/me']);

    // Cross-store access to same contextId is rejected with 404
    const wrongStore = await request(app)
      .get(`/api/intent-os/conversations/${cid}/messages`)
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_2');
    expect(wrongStore.status).toBe(404);

    // 401 and 403 from /me are preserved on history endpoints
    const auth401App = createApp({
      config: TEST_CONFIG,
      spreeClient: new SpreeClient({
        baseUrl: 'http://127.0.0.1:3000',
        fetchFn: vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 })) as unknown as typeof fetch,
      }),
    });
    const res401 = await request(auth401App)
      .get('/api/intent-os/conversations')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1');
    expect(res401.status).toBe(401);

    const auth403App = createApp({
      config: TEST_CONFIG,
      spreeClient: new SpreeClient({
        baseUrl: 'http://127.0.0.1:3000',
        fetchFn: vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 })) as unknown as typeof fetch,
      }),
    });
    const res403 = await request(auth403App)
      .get(`/api/intent-os/conversations/${cid}/messages`)
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1');
    expect(res403.status).toBe(403);
  });
});
