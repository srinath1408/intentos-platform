import { describe, expect, it, vi } from 'vitest';
import { SpreeClient } from '../src/clients/spree-client.js';
import {
  parseFormattedPriceAmount,
  parseMoney,
  resolveStoreCurrency,
  roundCurrency,
  summarizeOrderCurrencies,
} from '../src/domain/money.js';
import { scanOrders } from '../src/domain/order-scanner.js';
import { normalizeStoreTimezone, resolveDateRange } from '../src/domain/time-range.js';
import { CompareTopProductsExecutor } from '../src/executors/compare-top-products.executor.js';
import { OrderInvestigationExecutor } from '../src/executors/order-investigation.executor.js';
import { PaymentInvestigationExecutor } from '../src/executors/payment-investigation.executor.js';
import { WorkflowExecutor } from '../src/executors/workflow.executor.js';
import { DeterministicIntentInterpreter } from '../src/intents/deterministic-intent-interpreter.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 7 Step 2: Shared Domain & Business Rules', () => {
  it('computes deterministic UTC date-range boundaries for all supported presets', () => {
    const now = new Date('2026-04-15T14:30:00.000Z');
    expect(resolveDateRange('today', now)).toEqual({
      since: '2026-04-15T00:00:00.000Z',
      until: '2026-04-15T14:30:00.000Z',
    });
    expect(resolveDateRange('yesterday', now)).toEqual({
      since: '2026-04-14T00:00:00.000Z',
      until: '2026-04-14T23:59:59.999Z',
    });
    expect(resolveDateRange('last_7_days', now).since).toBe('2026-04-09T00:00:00.000Z');
    expect(resolveDateRange('week_to_date', now).since).toBe('2026-04-13T00:00:00.000Z');
    expect(resolveDateRange('month_to_date', now).since).toBe('2026-04-01T00:00:00.000Z');
    expect(resolveDateRange('last_month', now)).toEqual({
      since: '2026-03-01T00:00:00.000Z',
      until: '2026-03-31T23:59:59.999Z',
    });
    expect(resolveDateRange('quarter_to_date', now).since).toBe('2026-04-01T00:00:00.000Z');
    expect(resolveDateRange('year_to_date', now).since).toBe('2026-01-01T00:00:00.000Z');
    expect(normalizeStoreTimezone('  Asia/Kolkata  ')).toBe('Asia/Kolkata');
    expect(normalizeStoreTimezone(null)).toBe('UTC');
  });

  it('parses formatted currency symbols, commas, decimals, and summarizes multi-currency sets', () => {
    expect(parseMoney('₹5,534.50')).toBe(5534.5);
    expect(parseMoney('$1,299.99')).toBe(1299.99);
    expect(parseMoney('€99.95')).toBe(99.95);
    expect(parseMoney('invalid')).toBe(0);
    expect(parseMoney(null)).toBe(0);

    expect(parseFormattedPriceAmount('€49.90')).toBe(49.9);
    expect(parseFormattedPriceAmount(null)).toBeNull();
    expect(roundCurrency(10.005, 2)).toBe(10.01);

    expect(resolveStoreCurrency({ default_currency: 'usd' })).toBe('USD');
    expect(
      summarizeOrderCurrencies(['USD', 'EUR'], 'USD', (d) => `Mixed: ${d.join(',')}`)
    ).toEqual({
      currency: 'MIXED',
      currenciesPresent: ['USD', 'EUR'],
      currencyLimitation: 'Mixed: USD,EUR',
    });
  });

  it('paginates orders with scanOrders, applies filterItem, and reports truncation accurately', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: [
            { id: 'or_1', number: 'R1', status: 'placed', currency: 'USD', total: '100', created_at: '2026-04-01T00:00:00Z' },
            { id: 'or_2', number: 'R2', status: 'placed', currency: 'USD', total: '20', created_at: '2026-04-01T00:00:00Z' },
          ],
          meta: { page: 1, limit: 2, count: 5, pages: 3 },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: [
            { id: 'or_3', number: 'R3', status: 'placed', currency: 'USD', total: '150', created_at: '2026-04-01T00:00:00Z' },
          ],
          meta: { page: 2, limit: 2, count: 5, pages: 3 },
        })
      );

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock });
    const res = await scanOrders(client, { mode: 'service' }, {
      maxPages: 2,
      pageLimit: 2,
      filterItem: (o) => parseMoney(o.total) >= 50,
    });

    expect(res.orders.map((o) => o.number)).toEqual(['R1', 'R3']);
    expect(res.coverage).toEqual({
      truncated: true,
      orders_scanned: 2,
      raw_scanned: 3,
      pages_scanned: 2,
      maximum_orders: 4,
      total_matching_orders: 5,
      completeness: 'partial',
      coverage_warning: 'Results truncated: scanned 3 of 5 matching orders (maximum scan cap: 4).',
    });
  });

  it('resolves USD and EUR store currencies authoritatively without trusting client/interpreter defaults', async () => {
    const interpreter = new DeterministicIntentInterpreter();

    // USD Product Intelligence (even if client action passes currency: 'INR', store USD wins)
    const usdStore = { id: 'store_usd', name: 'US Store', default_currency: 'USD', timezone: 'America/New_York' };
    const fetchUsd = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(200, usdStore))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          meta: {
            currency: 'USD',
            time_range: { since: '2026-04-01T00:00:00Z', until: '2026-04-15T00:00:00Z' },
            metrics: ['net_sales', 'gross_sales', 'units_sold'],
            dimensions: [{ name: 'product' }],
          },
          totals: { net_sales: { value: '1200.00' }, gross_sales: { value: '1300.00' }, units_sold: { value: 12 } },
          rows: [
            {
              dimensions: { product: { id: 'pr_1', label: 'US Mug', meta: { slug: 'us-mug', thumbnail_url: null, price: '$25.00' } } },
              metrics: { net_sales: { value: '1200.00', display: '$1,200.00' }, units_sold: { value: 12 } },
            },
          ],
        })
      );
    const productExec = new CompareTopProductsExecutor(new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchUsd }));
    const parsedProduct = interpreter.interpret('Compare the three best-selling products this month.');
    if (parsedProduct.intent !== 'compare_top_products') throw new Error('Expected compare_top_products');
    const usdProductRes = await productExec.execute({ ...parsedProduct, currency: 'INR' }, { mode: 'service' });
    expect(usdProductRes.currency).toBe('USD');
    expect(usdProductRes.products[0]?.retail_price.amount).toBe(25);

    // EUR Order Intelligence & Payment Investigation & Workflow
    const eurStore = { id: 'store_eur', name: 'EU Store', default_currency: 'EUR', timezone: 'Europe/Berlin' };
    const fetchEur = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('/api/v3/admin/store')) return jsonResponse(200, eurStore);
      if (url.includes('/api/v3/admin/orders')) return jsonResponse(200, { data: [], meta: { count: 0, pages: 1 } });
      throw new Error(`Unexpected URL: ${url}`);
    });
    const eurClient = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchEur });
    const authCtx = { mode: 'user_jwt' as const, userJwt: 'jwt', storeId: 'store_eur' };

    const orderRes = await new OrderInvestigationExecutor(eurClient).execute(
      { intent: 'investigate_orders', mode: 'order_summary', timePreset: 'month_to_date' },
      authCtx
    );
    expect(orderRes.currency).toBe('EUR');
    expect(orderRes.period?.timezone).toBe('Europe/Berlin');

    const payRes = await new PaymentInvestigationExecutor(eurClient).execute(
      { intent: 'investigate_payments', mode: 'summary', timePreset: 'month_to_date' },
      authCtx
    );
    expect(payRes.currency).toBe('EUR');

    const parsedWf = interpreter.interpret('Find unfulfilled orders worth more than €100 and prepare a prioritized fulfillment plan.');
    if (parsedWf.intent !== 'execute_workflow') throw new Error('Expected execute_workflow');
    const wfRes = await new WorkflowExecutor(eurClient).execute(parsedWf, authCtx);
    expect(wfRes.currency).toBe('EUR');
    expect(wfRes.period.timezone).toBe('Europe/Berlin');
  });
});
