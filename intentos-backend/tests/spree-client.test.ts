import { describe, expect, it, vi } from 'vitest';
import { SpreeClient } from '../src/clients/spree-client.js';
import { SpreeApiError } from '../src/config/env.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('SpreeClient request-scoped auth', () => {
  it('sends only user JWT and store ID in user_jwt mode and never sends service credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        id: 'store_user_1',
        name: 'User Store',
        default_currency: 'INR',
        timezone: 'UTC',
      })
    );

    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_secret_service_key',
      adminToken: 'service-admin-token',
      storeId: 'store_default_service',
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await client.getStore({
      mode: 'user_jwt',
      userJwt: 'hdr.payload.sig',
      storeId: 'store_user_1',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer hdr.payload.sig');
    expect(headers['X-Spree-Store-Id']).toBe('store_user_1');
    expect(headers['X-Spree-Api-Key']).toBeUndefined();
  });

  it('uses service API key and configured store in service mode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        id: 'store_svc_1',
        name: 'Service Store',
        default_currency: 'INR',
        timezone: 'UTC',
      })
    );

    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_restricted_service',
      storeId: 'store_svc_1',
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await client.getStore({ mode: 'service' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Spree-Api-Key']).toBe('sk_restricted_service');
    expect(headers['X-Spree-Store-Id']).toBe('store_svc_1');
    expect(headers['Authorization']).toBeUndefined();
  });

  it('preserves 401 and 403 from Spree without retrying with service credentials', async () => {
    const fetch401 = vi.fn().mockResolvedValue(
      jsonResponse(401, { error: { code: 'authentication_required', message: 'Invalid JWT' } })
    );
    const client401 = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_restricted_service',
      fetchFn: fetch401 as unknown as typeof fetch,
    });

    await expect(
      client401.getStore({ mode: 'user_jwt', userJwt: 'bad.jwt.tok', storeId: 'store_1' })
    ).rejects.toMatchObject({ statusCode: 401, message: 'Spree authentication failed' });
    expect(fetch401).toHaveBeenCalledTimes(1);

    const fetch403 = vi.fn().mockResolvedValue(
      jsonResponse(403, { error: { code: 'access_denied', message: 'Missing permission: read_reports' } })
    );
    const client403 = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_restricted_service',
      fetchFn: fetch403 as unknown as typeof fetch,
    });

    await expect(
      client403.queryReporting(
        { metrics: ['net_sales'], dimensions: ['product'], time_range: { preset: 'month_to_date' } },
        'store_1',
        { mode: 'user_jwt', userJwt: 'ok.jwt.tok', storeId: 'store_1' }
      )
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SpreeApiError &&
        err.statusCode === 403 &&
        err.message === 'Insufficient Spree permissions'
    );
    expect(fetch403).toHaveBeenCalledTimes(1);
  });

  it('preserves 401 and 403 for non-JSON and empty responses without exposing bodies or credentials', async () => {
    const html401 = new Response('<html><body>Unauthorized Bearer eyJsecret</body></html>', {
      status: 401,
      headers: { 'Content-Type': 'text/html' },
    });
    const text403 = new Response('Forbidden: sk_live_secret_leak', {
      status: 403,
      headers: { 'Content-Type': 'text/plain' },
    });
    const empty401 = new Response(null, { status: 401 });
    const empty403 = new Response(null, { status: 403 });
    const upstream500 = new Response('PG::Error secret=sk_secret_123', { status: 500 });

    const makeClient = (resp: Response) =>
      new SpreeClient({
        baseUrl: 'http://localhost:3000',
        apiKey: 'sk_restricted_service',
        fetchFn: vi.fn().mockResolvedValue(resp) as unknown as typeof fetch,
      });

    await expect(
      makeClient(html401).getStore({ mode: 'user_jwt', userJwt: 'a.b.c', storeId: 'store_1' })
    ).rejects.toMatchObject({ statusCode: 401, message: 'Spree authentication failed' });

    await expect(
      makeClient(text403).getStore({ mode: 'user_jwt', userJwt: 'a.b.c', storeId: 'store_1' })
    ).rejects.toMatchObject({ statusCode: 403, message: 'Insufficient Spree permissions' });

    await expect(
      makeClient(empty401).getStore({ mode: 'user_jwt', userJwt: 'a.b.c', storeId: 'store_1' })
    ).rejects.toMatchObject({ statusCode: 401, message: 'Spree authentication failed' });

    await expect(
      makeClient(empty403).getStore({ mode: 'user_jwt', userJwt: 'a.b.c', storeId: 'store_1' })
    ).rejects.toMatchObject({ statusCode: 403, message: 'Insufficient Spree permissions' });

    await expect(
      makeClient(upstream500).getStore({ mode: 'user_jwt', userJwt: 'a.b.c', storeId: 'store_1' })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof SpreeApiError &&
        err.statusCode === 502 &&
        !err.message.includes('PG::Error') &&
        !err.message.includes('sk_secret_123')
    );
  });

  it('isolates concurrent user_jwt requests without leaking credentials or store IDs', async () => {
    const observedHeaders: Array<{ auth?: string; store?: string; apiKey?: string }> = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      observedHeaders.push({
        auth: h['Authorization'],
        store: h['X-Spree-Store-Id'],
        apiKey: h['X-Spree-Api-Key'],
      });
      await new Promise((r) => setTimeout(r, 5));
      return jsonResponse(200, {
        id: h['X-Spree-Store-Id'],
        name: 'Store',
        default_currency: 'INR',
        timezone: 'UTC',
      });
    });

    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_restricted_service',
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    const [s1, s2] = await Promise.all([
      client.getStore({ mode: 'user_jwt', userJwt: 'u1.jwt.a', storeId: 'store_A' }),
      client.getStore({ mode: 'user_jwt', userJwt: 'u2.jwt.b', storeId: 'store_B' }),
    ]);

    expect(s1.id).toBe('store_A');
    expect(s2.id).toBe('store_B');
    expect(observedHeaders).toEqual([
      { auth: 'Bearer u1.jwt.a', store: 'store_A', apiKey: undefined },
      { auth: 'Bearer u2.jwt.b', store: 'store_B', apiKey: undefined },
    ]);
  });
});
