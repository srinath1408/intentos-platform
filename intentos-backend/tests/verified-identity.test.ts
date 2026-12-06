import { describe, expect, it, vi } from 'vitest';
import { SpreeClient } from '../src/clients/spree-client.js';
import { SpreeApiError } from '../src/config/env.js';
import { CompareTopProductsExecutor } from '../src/executors/compare-top-products.executor.js';
import { OrderInvestigationExecutor } from '../src/executors/order-investigation.executor.js';
import { PaymentInvestigationExecutor } from '../src/executors/payment-investigation.executor.js';
import { WorkflowExecutor } from '../src/executors/workflow.executor.js';
import { DeterministicIntentInterpreter } from '../src/intents/deterministic-intent-interpreter.js';
import { IntentOsService } from '../src/services/intent-os.service.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const STORE_FIXTURE = {
  id: 'store_verified_1',
  name: 'Verified Store',
  default_currency: 'INR',
  timezone: 'UTC',
};

describe('Phase 7 Step 4A: Verified Identity & Spree /me', () => {
  it('validates a valid /api/v3/admin/me response with user.id and permission_keys', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(200, {
        user: { id: 'adm_verified_123' },
        permission_keys: ['read_orders', 'read_reports'],
      })
    );

    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_should_not_be_sent',
      fetchFn: fetchMock,
    });

    const me = await client.getMe({
      mode: 'user_jwt',
      userJwt: 'hdr.payload.sig',
      storeId: 'store_verified_1',
    });

    expect(me.user.id).toBe('adm_verified_123');
    expect(me.permission_keys).toEqual(['read_orders', 'read_reports']);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/api/v3/admin/me');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer hdr.payload.sig');
    expect(headers['X-Spree-Store-Id']).toBe('store_verified_1');
    expect(headers['X-Spree-Api-Key']).toBeUndefined();
  });

  it('accepts /me when optional profile fields and permission_keys are omitted', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(200, {
        user: { id: 'adm_minimal_1' },
      })
    );
    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });

    const me = await client.getMe({
      mode: 'user_jwt',
      userJwt: 'hdr.payload.sig',
      storeId: 'store_1',
    });

    expect(me.user.id).toBe('adm_minimal_1');
    expect(me.permission_keys).toBeUndefined();
  });

  it('rejects missing, empty, whitespace, or malformed user.id with 502 SpreeApiError', async () => {
    const invalidPayloads = [
      {},
      { user: {} },
      { user: { id: '' } },
      { user: { id: '   ' } },
      { user: { id: 12345 } },
      { user: { id: null } },
    ];

    for (const payload of invalidPayloads) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(200, payload));
      const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });

      await expect(
        client.getMe({ mode: 'user_jwt', userJwt: 'hdr.payload.sig', storeId: 'store_1' })
      ).rejects.toMatchObject({ statusCode: 502 });
    }
  });

  it('rejects malformed permission_keys with 502 SpreeApiError', async () => {
    const invalidPermissionPayloads = [
      { user: { id: 'adm_1' }, permission_keys: 'read_orders' },
      { user: { id: 'adm_1' }, permission_keys: [123, 456] },
      { user: { id: 'adm_1' }, permission_keys: { read_orders: true } },
    ];

    for (const payload of invalidPermissionPayloads) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(200, payload));
      const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });

      await expect(
        client.getMe({ mode: 'user_jwt', userJwt: 'hdr.payload.sig', storeId: 'store_1' })
      ).rejects.toMatchObject({ statusCode: 502 });
    }
  });

  it('propagates 401 and 403 from /api/v3/admin/me without service fallback', async () => {
    const client401 = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_service_fallback_must_not_run',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(401, { error: 'Unauthorized' })),
    });
    await expect(
      client401.getMe({ mode: 'user_jwt', userJwt: 'bad.jwt.sig', storeId: 'store_1' })
    ).rejects.toMatchObject({ statusCode: 401 });

    const client403 = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_service_fallback_must_not_run',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(403, { error: 'Forbidden' })),
    });
    await expect(
      client403.getMe({ mode: 'user_jwt', userJwt: 'no_perm.jwt.sig', storeId: 'store_1' })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('maps timeout to 504 and upstream 500/network errors to 502 on /api/v3/admin/me', async () => {
    const timeoutErr = new Error('Timed out');
    timeoutErr.name = 'TimeoutError';
    const timeoutClient = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      timeoutMs: 250,
      fetchFn: vi.fn<typeof fetch>().mockRejectedValue(timeoutErr),
    });
    await expect(
      timeoutClient.getMe({ mode: 'user_jwt', userJwt: 'a.b.c', storeId: 'store_1' })
    ).rejects.toMatchObject({ statusCode: 504 });

    const upstream500Client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      fetchFn: vi.fn<typeof fetch>().mockResolvedValue(new Response('Internal Error', { status: 500 })),
    });
    await expect(
      upstream500Client.getMe({ mode: 'user_jwt', userJwt: 'a.b.c', storeId: 'store_1' })
    ).rejects.toMatchObject({ statusCode: 502 });

    const networkErrClient = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      fetchFn: vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')),
    });
    await expect(
      networkErrClient.getMe({ mode: 'user_jwt', userJwt: 'a.b.c', storeId: 'store_1' })
    ).rejects.toBeInstanceOf(SpreeApiError);
  });

  it('keeps storeId and verifiedUserId distinct, sources identity only from Spree, and omits secrets from principal', async () => {
    // JWT payload claims user_id: 999, which must be ignored in favor of Spree /me response.
    const jwtWithMisleadingClaim = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjo5OTl9.sig';
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          user: { id: 'adm_spree_server_42', email: 'admin@example.com' },
          permission_keys: ['read_orders'],
        })
      );

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const executor = new CompareTopProductsExecutor(client);

    const { store, principal } = await executor.resolveVerifiedPrincipal({
      mode: 'user_jwt',
      userJwt: jwtWithMisleadingClaim,
      storeId: 'store_client_header_ignored_if_different',
    });

    expect(store.id).toBe('store_verified_1');
    expect(principal).toEqual({
      storeId: 'store_verified_1',
      verifiedUserId: 'adm_spree_server_42',
      authMode: 'user_jwt',
    });
    expect(principal.storeId).not.toBe(principal.verifiedUserId);
    expect(Object.keys(principal).sort()).toEqual(['authMode', 'storeId', 'verifiedUserId']);
  });

  it('does not call /api/v3/admin/me in service mode and preserves service execution', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v3/admin/me')) {
        throw new Error('/me must not be called in service mode');
      }
      if (url.endsWith('/api/v3/admin/store')) {
        return jsonResponse(200, STORE_FIXTURE);
      }
      return jsonResponse(200, {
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
        rows: [],
      });
    });

    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_service_key',
      storeId: 'store_verified_1',
      fetchFn: fetchMock,
    });
    const service = new IntentOsService(
      new DeterministicIntentInterpreter(),
      new CompareTopProductsExecutor(client),
      new PaymentInvestigationExecutor(client),
      new OrderInvestigationExecutor(client),
      new WorkflowExecutor(client)
    );

    const res = await service.handlePrompt('Compare top products this month', { mode: 'service' });
    expect(res.intent).toBe('compare_top_products');
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/api/v3/admin/me'))).toBe(false);
  });

  it('propagates /me 401/403 before returning clarification_required in user_jwt mode', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
      .mockResolvedValueOnce(jsonResponse(401, { error: 'Expired JWT' }));

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const service = new IntentOsService(
      new DeterministicIntentInterpreter(),
      new CompareTopProductsExecutor(client),
      new PaymentInvestigationExecutor(client),
      new OrderInvestigationExecutor(client),
      new WorkflowExecutor(client)
    );

    await expect(
      service.handlePrompt('Give me a product overview', {
        mode: 'user_jwt',
        userJwt: 'expired.jwt.sig',
        storeId: 'store_verified_1',
      })
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('calls /store and /me concurrently in resolveVerifiedPrincipal while preserving 403 propagation', async () => {
    let storeStarted = false;
    let meStarted = false;
    let releaseBoth!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });

    const concurrentFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v3/admin/store')) {
        storeStarted = true;
        if (storeStarted && meStarted) releaseBoth();
        await gate;
        return jsonResponse(200, STORE_FIXTURE);
      }
      meStarted = true;
      if (storeStarted && meStarted) releaseBoth();
      await gate;
      return jsonResponse(200, { user: { id: 'adm_concurrent_1' }, permission_keys: ['read_orders'] });
    });

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: concurrentFetch });
    const executor = new CompareTopProductsExecutor(client);
    const { principal } = await executor.resolveVerifiedPrincipal({
      mode: 'user_jwt',
      userJwt: 'hdr.payload.sig',
      storeId: 'store_verified_1',
    });

    expect(storeStarted).toBe(true);
    expect(meStarted).toBe(true);
    expect(principal.verifiedUserId).toBe('adm_concurrent_1');

    const forbiddenFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
      .mockResolvedValueOnce(jsonResponse(403, { error: 'Forbidden' }));
    const forbiddenExecutor = new CompareTopProductsExecutor(
      new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: forbiddenFetch })
    );
    await expect(
      forbiddenExecutor.resolveVerifiedPrincipal({
        mode: 'user_jwt',
        userJwt: 'hdr.payload.sig',
        storeId: 'store_verified_1',
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
