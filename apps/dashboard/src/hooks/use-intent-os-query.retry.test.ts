import { createAdminClient, type RequestCompleteEvent, SpreeError } from '@spree/admin-sdk'
import {
  clearDeveloperInspector,
  type DeveloperInspectorEntry,
  getDeveloperInspectorEntries,
  recordRequest,
} from '@spree/dashboard-core/lib/developer-inspector'
import { beforeEach, describe, expect, it, vi } from 'vitest'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function wouldTriggerServerErrorToast(entries: DeveloperInspectorEntry[]): boolean {
  return entries.some((entry) => entry.status !== null && entry.status >= 500 && entry.willRetry !== true)
}

function countServerErrorToasts(entries: DeveloperInspectorEntry[]): number {
  return entries.filter((entry) => entry.status !== null && entry.status >= 500 && entry.willRetry !== true).length
}

describe('BUG-02 Step 2: retry-aware RequestCompleteEvent & DeveloperInspector toast suppression', () => {
  beforeEach(() => {
    clearDeveloperInspector()
  })

  it('emits willRetry=true on intermediate 502 and suppresses error toast when second attempt succeeds', async () => {
    const events: RequestCompleteEvent[] = []
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(502, { error: { code: 'spree_api_error', message: 'Bad Gateway' } }))
      .mockResolvedValueOnce(jsonResponse(200, { intent: 'investigate_orders', orders: [] }))

    const client = createAdminClient({
      baseUrl: 'http://localhost:5173',
      fetch: fetchFn,
      retry: { maxRetries: 2, baseDelay: 1, maxDelay: 5 },
      onRequestComplete: (event) => {
        events.push(event)
        recordRequest(event)
      },
    })

    const res = await client.request('POST', '/intent-os/query', { body: { prompt: 'Show orders' } })
    expect(res).toEqual({ intent: 'investigate_orders', orders: [] })
    expect(fetchFn).toHaveBeenCalledTimes(2)

    expect(events).toHaveLength(2)
    expect(events[0]?.status).toBe(502)
    expect(events[0]?.willRetry).toBe(true)
    expect(events[1]?.status).toBe(200)
    expect(events[1]?.willRetry).toBeUndefined()

    const recorded = getDeveloperInspectorEntries()
    expect(recorded).toHaveLength(2)
    expect(wouldTriggerServerErrorToast(recorded)).toBe(false)
  })

  it('emits willRetry=true on first two failures and suppresses toast when third attempt succeeds', async () => {
    const events: RequestCompleteEvent[] = []
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(502, { error: { code: 'spree_api_error', message: 'Bad Gateway' } }))
      .mockResolvedValueOnce(jsonResponse(504, { error: { code: 'spree_api_error', message: 'Gateway Timeout' } }))
      .mockResolvedValueOnce(jsonResponse(200, { intent: 'investigate_payments', orders: [] }))

    const client = createAdminClient({
      baseUrl: 'http://localhost:5173',
      fetch: fetchFn,
      retry: { maxRetries: 2, baseDelay: 1, maxDelay: 5 },
      onRequestComplete: (event) => {
        events.push(event)
        recordRequest(event)
      },
    })

    const res = await client.request('POST', '/intent-os/query', { body: { prompt: 'Find failed payments' } })
    expect(res).toEqual({ intent: 'investigate_payments', orders: [] })
    expect(fetchFn).toHaveBeenCalledTimes(3)

    expect(events.map((e) => [e.status, e.willRetry])).toEqual([
      [502, true],
      [504, true],
      [200, undefined],
    ])
    expect(wouldTriggerServerErrorToast(getDeveloperInspectorEntries())).toBe(false)
  })

  it('emits willRetry=false on final failure when all retries are exhausted and triggers exactly one toast', async () => {
    const events: RequestCompleteEvent[] = []
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(502, { error: { code: 'spree_api_error', message: 'Bad Gateway' } }))
      .mockResolvedValueOnce(jsonResponse(504, { error: { code: 'spree_api_error', message: 'Gateway Timeout' } }))
      .mockResolvedValueOnce(jsonResponse(504, { error: { code: 'spree_api_error', message: 'Gateway Timeout' } }))

    const client = createAdminClient({
      baseUrl: 'http://localhost:5173',
      fetch: fetchFn,
      retry: { maxRetries: 2, baseDelay: 1, maxDelay: 5 },
      onRequestComplete: (event) => {
        events.push(event)
        recordRequest(event)
      },
    })

    await expect(
      client.request('POST', '/intent-os/query', { body: { prompt: 'Find unfulfilled orders' } })
    ).rejects.toBeInstanceOf(SpreeError)

    expect(fetchFn).toHaveBeenCalledTimes(3)
    expect(events.map((e) => [e.status, e.willRetry])).toEqual([
      [502, true],
      [504, true],
      [504, false],
    ])
    expect(countServerErrorToasts(getDeveloperInspectorEntries())).toBe(1)
  })

  it('does not retry 401/403 and emits willRetry=false without server error toast', async () => {
    for (const status of [401, 403] as const) {
      clearDeveloperInspector()
      const events: RequestCompleteEvent[] = []
      const fetchFn = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(jsonResponse(status, { error: { code: 'auth_error', message: `HTTP ${status}` } }))

      const client = createAdminClient({
        baseUrl: 'http://localhost:5173',
        fetch: fetchFn,
        retry: { maxRetries: 2, baseDelay: 1, maxDelay: 5 },
        onRequestComplete: (event) => {
          events.push(event)
          recordRequest(event)
        },
      })

      await expect(
        client.request('POST', '/intent-os/query', { body: { prompt: 'Show order R1072' } })
      ).rejects.toMatchObject({ status })

      expect(fetchFn).toHaveBeenCalledTimes(1)
      expect(events).toHaveLength(1)
      expect(events[0]?.status).toBe(status)
      expect(events[0]?.willRetry).toBe(false)
      expect(countServerErrorToasts(getDeveloperInspectorEntries())).toBe(0)
    }
  })

  it('preserves retry and toast behavior for unrelated dashboard GET requests', async () => {
    const events: RequestCompleteEvent[] = []
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(500, { error: { code: 'internal_server_error', message: 'Boom' } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: [] }))

    const client = createAdminClient({
      baseUrl: 'http://localhost:5173',
      fetch: fetchFn,
      retry: { maxRetries: 2, baseDelay: 1, maxDelay: 5 },
      onRequestComplete: (event) => {
        events.push(event)
        recordRequest(event)
      },
    })

    const res = await client.request('GET', '/orders')
    expect(res).toEqual({ data: [] })
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(events.map((e) => [e.status, e.willRetry])).toEqual([
      [500, true],
      [200, undefined],
    ])
    expect(countServerErrorToasts(getDeveloperInspectorEntries())).toBe(0)
  })

  it('reports willRetry=true then false on network error exhaustion', async () => {
    const events: RequestCompleteEvent[] = []
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'))

    const client = createAdminClient({
      baseUrl: 'http://localhost:5173',
      fetch: fetchFn,
      retry: { maxRetries: 2, baseDelay: 1, maxDelay: 5 },
      onRequestComplete: (event) => {
        events.push(event)
        recordRequest(event)
      },
    })

    await expect(client.request('POST', '/intent-os/query', { body: { prompt: 'Test' } })).rejects.toBeInstanceOf(
      TypeError
    )
    expect(fetchFn).toHaveBeenCalledTimes(3)
    expect(events.map((e) => [e.status, e.willRetry])).toEqual([
      [null, true],
      [null, true],
      [null, false],
    ])
  })

  it('suppresses global server-error toast for background GET /intent-os/conversations while preserving it for POST /intent-os/query', () => {
    const isBackgroundHistoryFailure = (entry: DeveloperInspectorEntry) =>
      entry.method === 'GET' &&
      (entry.path.endsWith('/intent-os/conversations') || entry.path.includes('/intent-os/conversations?'))

    const shouldToast = (entry: DeveloperInspectorEntry) =>
      entry.status !== null &&
      entry.status >= 500 &&
      entry.willRetry !== true &&
      !isBackgroundHistoryFailure(entry)

    recordRequest({
      method: 'GET',
      path: '/api/v3/admin/intent-os/conversations?limit=20&offset=0',
      url: 'http://localhost:5173/api/v3/admin/intent-os/conversations?limit=20&offset=0',
      status: 504,
      durationMs: 10000,
      requestHeaders: {},
      willRetry: false,
    })
    recordRequest({
      method: 'POST',
      path: '/api/v3/admin/intent-os/query',
      url: 'http://localhost:5173/api/v3/admin/intent-os/query',
      status: 504,
      durationMs: 10000,
      requestHeaders: {},
      willRetry: false,
    })

    const entries = getDeveloperInspectorEntries()
    expect(entries.filter(shouldToast).map((e) => e.path)).toEqual(['/api/v3/admin/intent-os/query'])
  })
})
