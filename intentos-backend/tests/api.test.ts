import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { SpreeClient } from '../src/clients/spree-client.js';
import { AppConfig, ConfigError, SpreeApiError, loadConfig } from '../src/config/env.js';

const TEST_CONFIG: AppConfig = {
  PORT: 4000,
  NODE_ENV: 'test',
  INTENTOS_API_TOKEN: 'test-intentos-token',
  SPREE_API_URL: 'http://localhost:3000',
  SPREE_API_KEY: 'sk_test_placeholder',
  SPREE_TIMEOUT_MS: 5000,
};

const SAMPLE_USER_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjoxfQ.sig1';
const SAMPLE_USER_JWT_2 = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjoyfQ.sig2';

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

function makeMockClient() {
  return {
    authMode: 'service_api_key',
    getStore: vi.fn().mockResolvedValue({
      id: 'store_UkLWZg9DAJ',
      name: 'Intent-OS',
      default_currency: 'INR',
      timezone: 'UTC',
    }),
    queryReporting: vi.fn().mockResolvedValue(makeReportingPayload()),
  } as unknown as SpreeClient;
}

describe('IntentOS API & Config', () => {
  it('throws ConfigError when required environment variables are missing', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() =>
      loadConfig({
        INTENTOS_API_TOKEN: 'tok',
        SPREE_API_URL: 'http://localhost:3000',
      })
    ).toThrow(ConfigError);
  });

  it('rejects missing/invalid auth mode or service credentials', async () => {
    const app = createApp({ config: TEST_CONFIG, spreeClient: makeMockClient() });

    const missingMode = await request(app).post('/api/intent-os/query').send({ prompt: 'top 3 products' });
    expect(missingMode.status).toBe(400);

    const missingAuth = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'service')
      .send({ prompt: 'top 3 products' });
    expect(missingAuth.status).toBe(401);

    const wrong = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'service')
      .set('Authorization', 'Bearer wrong-token')
      .send({ prompt: 'top 3 products' });
    expect(wrong.status).toBe(401);
  });

  it('returns 200 with per_user_rbac_propagated: false in service mode', async () => {
    const app = createApp({ config: TEST_CONFIG, spreeClient: makeMockClient() });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'service')
      .set('Authorization', 'Bearer test-intentos-token')
      .send({
        prompt: 'Compare the three best-selling products this month by revenue, units sold and price',
      });

    expect(res.status).toBe(200);
    expect(res.body.intent).toBe('compare_top_products');
    expect(res.body.currency).toBe('INR');
    expect(res.body.products).toHaveLength(1);
    expect(res.body.authorization_context).toEqual({
      spree_auth_mode: 'service_api_key',
      per_user_rbac_propagated: false,
    });
  });

  it('returns 400 on invalid request payload', async () => {
    const app = createApp({ config: TEST_CONFIG, spreeClient: makeMockClient() });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'service')
      .set('Authorization', 'Bearer test-intentos-token')
      .send({ prompt: '' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it('returns 422 on unsupported intent in service mode', async () => {
    const app = createApp({ config: TEST_CONFIG, spreeClient: makeMockClient() });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'service')
      .set('Authorization', 'Bearer test-intentos-token')
      .send({ prompt: 'Refund all orders from yesterday' });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('unsupported_intent');
  });

  it('maps Spree API failures cleanly without leaking credentials', async () => {
    const failingClient = {
      authMode: 'service_api_key',
      getStore: vi.fn().mockRejectedValue(new SpreeApiError(502, 'Unable to reach Spree Admin API')),
    } as unknown as SpreeClient;

    const app = createApp({ config: TEST_CONFIG, spreeClient: failingClient });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'service')
      .set('Authorization', 'Bearer test-intentos-token')
      .send({ prompt: 'Compare the three best-selling products this month by revenue, units sold and price' });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('spree_api_error');
    expect(JSON.stringify(res.body)).not.toContain('sk_test_placeholder');
  });

  it('authenticates user_jwt against /api/v3/admin/store and /api/v3/admin/me before intent parsing and forwards exact headers', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/api/v3/admin/store')) {
        return new Response(
          JSON.stringify({
            id: 'store_UkLWZg9DAJ',
            name: 'Intent-OS',
            default_currency: 'INR',
            timezone: 'UTC',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/v3/admin/me')) {
        return new Response(
          JSON.stringify({
            user: { id: 'adm_test_1' },
            permission_keys: ['read_reports'],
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
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const app = createApp({ config: TEST_CONFIG, spreeClient });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${SAMPLE_USER_JWT}`)
      .set('X-Spree-Store-Id', 'store_UkLWZg9DAJ')
      .send({ prompt: 'Compare the three best-selling products this month by revenue, units sold and price' });

    expect(res.status).toBe(200);
    expect(res.body.authorization_context).toEqual({
      spree_auth_mode: 'user_jwt',
      per_user_rbac_propagated: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls) {
      const headers = (call[1] as RequestInit).headers as Record<string, string>;
      expect(headers['Authorization']).toBe(`Bearer ${SAMPLE_USER_JWT}`);
      expect(headers['X-Spree-Store-Id']).toBe('store_UkLWZg9DAJ');
      expect(headers['X-Spree-Api-Key']).toBeUndefined();
    }
  });

  it('rejects unauthenticated user_jwt with Spree 401 before intent parsing (even for unsupported prompts)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'authentication_required', message: 'Authentication required' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const spreeClient = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_test_placeholder',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const app = createApp({ config: TEST_CONFIG, spreeClient });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${SAMPLE_USER_JWT}`)
      .set('X-Spree-Store-Id', 'store_UkLWZg9DAJ')
      .send({ prompt: 'Unsupported prompt that would otherwise 422' });

    // Must be 401 from Spree /store + /me concurrent pre-auth, not 422 from IntentParser, and no service fallback call.
    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      'http://localhost:3000/api/v3/admin/store',
      'http://localhost:3000/api/v3/admin/me',
    ]);
  });

  it('preserves Spree 403 from reporting endpoint without falling back to service key', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/api/v3/admin/store')) {
        return new Response(
          JSON.stringify({
            id: 'store_UkLWZg9DAJ',
            name: 'Intent-OS',
            default_currency: 'INR',
            timezone: 'UTC',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/v3/admin/me')) {
        return new Response(
          JSON.stringify({
            user: { id: 'adm_test_1' },
            permission_keys: ['read_orders'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ error: { code: 'access_denied', message: 'Missing permission: read_reports' } }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const spreeClient = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_test_placeholder',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const app = createApp({ config: TEST_CONFIG, spreeClient });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${SAMPLE_USER_JWT}`)
      .set('X-Spree-Store-Id', 'store_UkLWZg9DAJ')
      .send({ prompt: 'Compare the three best-selling products this month by revenue, units sold and price' });

    expect(res.status).toBe(403);
    expect(res.body.error.message).toBe('Insufficient Spree permissions');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('isolates concurrent user_jwt requests with different JWTs and store IDs', async () => {
    const seen: Array<{ url: string; auth?: string; store?: string; apiKey?: string }> = [];
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      seen.push({
        url,
        auth: h['Authorization'],
        store: h['X-Spree-Store-Id'],
        apiKey: h['X-Spree-Api-Key'],
      });
      await new Promise((r) => setTimeout(r, 5));
      if (url.endsWith('/api/v3/admin/store')) {
        return new Response(
          JSON.stringify({
            id: h['X-Spree-Store-Id'],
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
            user: { id: h['X-Spree-Store-Id'] === 'store_Alpha' ? 'adm_alpha' : 'adm_beta' },
            permission_keys: ['read_reports'],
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
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const app = createApp({ config: TEST_CONFIG, spreeClient });

    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${SAMPLE_USER_JWT}`)
        .set('X-Spree-Store-Id', 'store_Alpha')
        .send({ prompt: 'top 3 products' }),
      request(app)
        .post('/api/intent-os/query')
        .set('X-IntentOS-Auth-Mode', 'user_jwt')
        .set('Authorization', `Bearer ${SAMPLE_USER_JWT_2}`)
        .set('X-Spree-Store-Id', 'store_Beta')
        .send({ prompt: 'top 3 products' }),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(seen.every((entry) => entry.apiKey === undefined)).toBe(true);
    expect(
      seen.filter((e) => e.store === 'store_Alpha').every((e) => e.auth === `Bearer ${SAMPLE_USER_JWT}`)
    ).toBe(true);
    expect(
      seen.filter((e) => e.store === 'store_Beta').every((e) => e.auth === `Bearer ${SAMPLE_USER_JWT_2}`)
    ).toBe(true);
  });

  it('executes unfulfilled order-processing query end-to-end via POST /api/intent-os/query in user_jwt mode', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/api/v3/admin/store')) {
        return new Response(
          JSON.stringify({
            id: 'store_UkLWZg9DAJ',
            name: 'Intent-OS',
            default_currency: 'INR',
            timezone: 'UTC',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/v3/admin/me')) {
        return new Response(
          JSON.stringify({ user: { id: 'adm_test_1' }, permission_keys: ['read_orders'] }),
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
                total: '5534.0',
                item_count: 1,
                created_at: '2026-12-01T19:17:19Z',
                completed_at: '2026-12-01T19:17:19Z',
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
      throw new Error(`Unexpected URL: ${url}`);
    });

    const spreeClient = new SpreeClient({
      baseUrl: 'http://127.0.0.1:3000',
      apiKey: 'sk_test_placeholder',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const app = createApp({ config: TEST_CONFIG, spreeClient });

    const res = await request(app)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${SAMPLE_USER_JWT}`)
      .set('X-Spree-Store-Id', 'store_UkLWZg9DAJ')
      .send({ prompt: 'show me the products that are still need to processed' });

    expect(res.status).toBe(200);
    expect(res.body.intent).toBe('investigate_orders');
    expect(res.body.mode).toBe('filter_orders');
    expect(res.body.filter).toBe('unfulfilled');
    expect(res.body.orders).toHaveLength(1);
    expect(res.body.orders[0].order_number).toBe('R1072');
  });
});
