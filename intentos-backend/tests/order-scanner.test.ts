import { describe, expect, it, vi } from 'vitest';
import { SpreeClient } from '../src/clients/spree-client.js';
import { SpreeApiError } from '../src/config/env.js';
import { parseMoney } from '../src/domain/money.js';
import { scanOrders } from '../src/domain/order-scanner.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeOrders(count: number, startIdx: number = 1, totalValue: string = '1000.0') {
  return Array.from({ length: count }, (_, idx) => {
    const num = startIdx + idx;
    return {
      id: `or_${num}`,
      number: `R${num}`,
      status: 'placed',
      currency: 'INR',
      total: totalValue,
      created_at: '2026-04-01T00:00:00Z',
    };
  });
}

describe('Phase 7 Step 2.2: Order Scanner Coverage & Edge Cases', () => {
  it('1. marks exactly 250 records with 5 pages metadata as complete and not truncated (never requests page 6)', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page'));
      return jsonResponse(200, {
        data: makeOrders(50, (page - 1) * 50 + 1),
        meta: { page, limit: 50, count: 250, pages: 5 },
      });
    });

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' });

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(res.orders).toHaveLength(250);
    expect(res.coverage).toEqual({
      truncated: false,
      orders_scanned: 250,
      raw_scanned: 250,
      pages_scanned: 5,
      maximum_orders: 250,
      total_matching_orders: 250,
      completeness: 'complete',
      coverage_warning: null,
    });
  });

  it('2. marks exactly 250 records without page metadata but count=250 as complete', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page'));
      return jsonResponse(200, {
        data: makeOrders(50, (page - 1) * 50 + 1),
        meta: { page, limit: 50, count: 250 },
      });
    });

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' });

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(res.coverage).toMatchObject({
      truncated: false,
      orders_scanned: 250,
      raw_scanned: 250,
      pages_scanned: 5,
      total_matching_orders: 250,
      completeness: 'complete',
      coverage_warning: null,
    });
  });

  it('3. marks >250 matching records as partial and truncated', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page'));
      return jsonResponse(200, {
        data: makeOrders(50, (page - 1) * 50 + 1),
        meta: { page, limit: 50, count: 310, pages: 7 },
      });
    });

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' });

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(res.coverage).toMatchObject({
      truncated: true,
      orders_scanned: 250,
      raw_scanned: 250,
      pages_scanned: 5,
      total_matching_orders: 310,
      completeness: 'partial',
    });
    expect(res.coverage.coverage_warning).toContain('scanned 250 of 310');
  });

  it('4. marks empty page while metadata claims more records as unknown', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: makeOrders(50, 1),
          meta: { page: 1, limit: 50, count: 120, pages: 3 },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: [],
          meta: { page: 2, limit: 50, count: 120, pages: 3 },
        })
      );

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.coverage).toMatchObject({
      truncated: false,
      orders_scanned: 50,
      raw_scanned: 50,
      pages_scanned: 2,
      total_matching_orders: 120,
      completeness: 'unknown',
    });
    expect(res.coverage.coverage_warning).toContain('completeness is unknown');
  });

  it('5. marks stale total count smaller than raw_scanned as unknown', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(200, {
        data: makeOrders(30, 1),
        meta: { page: 1, limit: 50, count: 10, pages: 1 },
      })
    );

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' });

    expect(res.coverage).toMatchObject({
      truncated: false,
      orders_scanned: 30,
      raw_scanned: 30,
      total_matching_orders: 10,
      completeness: 'unknown',
    });
  });

  it('6. tracks raw_scanned=250 separately from orders_scanned=20 when filterItem retains 20', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get('page'));
      const batch = makeOrders(50, (page - 1) * 50 + 1).map((o, idx) => ({
        ...o,
        total: idx < 4 ? '6000.0' : '500.0',
      }));
      return jsonResponse(200, {
        data: batch,
        meta: { page, limit: 50, count: 310, pages: 7 },
      });
    });

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' }, {
      filterItem: (order) => parseMoney(order.total) >= 5000,
    });

    expect(res.orders).toHaveLength(20);
    expect(res.coverage).toEqual({
      truncated: true,
      orders_scanned: 20,
      raw_scanned: 250,
      pages_scanned: 5,
      maximum_orders: 250,
      total_matching_orders: 310,
      completeness: 'partial',
      coverage_warning: 'Results truncated: scanned 250 of 310 matching orders (maximum scan cap: 250).',
    });
  });

  it('7. deduplicates retained orders across pages while preserving raw_scanned', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: makeOrders(2, 1),
          meta: { page: 1, limit: 2, count: 3, pages: 2 },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: [makeOrders(1, 2)[0]!, makeOrders(1, 3)[0]!],
          meta: { page: 2, limit: 2, count: 3, pages: 2 },
        })
      );

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' }, { maxPages: 2, pageLimit: 2 });

    expect(res.orders.map((o) => o.id)).toEqual(['or_1', 'or_2', 'or_3']);
    expect(res.coverage.orders_scanned).toBe(3);
    expect(res.coverage.raw_scanned).toBe(4);
  });

  it('8. clamps invalid maxPages and pageLimit values to safe defaults', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(200, {
        data: makeOrders(2, 1),
        meta: { page: 1, limit: 50, count: 2, pages: 1 },
      })
    );

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' }, { maxPages: 0, pageLimit: -10 });

    const calledUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(calledUrl.searchParams.get('limit')).toBe('50');
    expect(res.coverage.maximum_orders).toBe(250);
  });

  it('9. propagates original 401/403/502/504 error when page 2 fails after page 1 succeeds', async () => {
    for (const status of [401, 403, 502, 504] as const) {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          jsonResponse(200, {
            data: makeOrders(50, 1),
            meta: { page: 1, limit: 50, count: 100, pages: 2 },
          })
        );

      if (status === 504) {
        const timeoutErr = new Error('Timed out');
        timeoutErr.name = 'TimeoutError';
        fetchMock.mockRejectedValueOnce(timeoutErr);
      } else {
        fetchMock.mockResolvedValueOnce(jsonResponse(status, { error: `HTTP ${status}` }));
      }

      const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
      await expect(scanOrders(client, { mode: 'service' })).rejects.toMatchObject({
        statusCode: status,
      });
    }
  });

  it('10. forwards API-side q filters and applies local filterItem consistently', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(200, {
        data: [
          ...makeOrders(1, 1, '6000.0'),
          ...makeOrders(1, 2, '4000.0'),
        ],
        meta: { page: 1, limit: 50, count: 2, pages: 1 },
      })
    );

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' }, {
      q: { status_eq: 'placed', total_gteq: 5000 },
      filterItem: (o) => parseMoney(o.total) >= 5000,
    });

    const calledUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(calledUrl).toContain('q%5Bstatus_eq%5D=placed');
    expect(calledUrl).toContain('q%5Btotal_gteq%5D=5000');
    expect(res.orders.map((o) => o.id)).toEqual(['or_1']);
    expect(res.coverage).toMatchObject({
      raw_scanned: 2,
      orders_scanned: 1,
      completeness: 'complete',
      truncated: false,
    });
  });
});
