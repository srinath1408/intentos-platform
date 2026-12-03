import { describe, expect, it, vi } from 'vitest';
import { SpreeClient } from '../src/clients/spree-client.js';
import { CompareTopProductsExecutor } from '../src/executors/compare-top-products.executor.js';
import { CompareTopProductsAction } from '../src/intents/schemas/compare-top-products.schema.js';
import { SpreeReportingResponse, SpreeStore } from '../src/types/spree.js';

const DEFAULT_ACTION: CompareTopProductsAction = {
  intent: 'compare_top_products',
  limit: 3,
  timePreset: 'month_to_date',
  currency: 'INR',
  metrics: ['revenue', 'units_sold', 'price'],
  rankingMethod: 'weighted_normalized_score',
  revenueWeight: 0.5,
  unitsWeight: 0.5,
};

describe('CompareTopProductsExecutor', () => {
  it('queries Spree Reporting API with store timezone, INR currency, and refund-aware net_sales', async () => {
    const store: SpreeStore = {
      id: 'store_UkLWZg9DAJ',
      name: 'Intent-OS',
      default_currency: 'INR',
      timezone: 'Asia/Kolkata',
    };

    const report: SpreeReportingResponse = {
      meta: {
        currency: 'INR',
        time_range: { since: '2026-12-01T00:00:00+05:30', until: '2026-12-03T23:59:59+05:30' },
        metrics: ['net_sales', 'gross_sales', 'units_sold'],
        dimensions: [{ name: 'product' }],
      },
      totals: {
        net_sales: { value: '100000.00', display: '₹100,000.00' },
        gross_sales: { value: '110000.00', display: '₹110,000.00' },
        units_sold: { value: 20 },
      },
      rows: [
        {
          dimensions: {
            product: {
              id: 'prod_1',
              label: 'Automatic Espresso Machine',
              meta: { slug: 'espresso', thumbnail_url: null, price: '₹74,799.00' },
            },
          },
          metrics: {
            net_sales: { value: '60000.00', display: '₹60,000.00' },
            gross_sales: { value: '70000.00', display: '₹70,000.00' },
            units_sold: { value: 4 },
          },
        },
        {
          dimensions: {
            product: {
              id: 'prod_2',
              label: 'Personal Blender',
              meta: { slug: 'blender', thumbnail_url: null, price: '₹4,249.00' },
            },
          },
          metrics: {
            net_sales: { value: '40000.00', display: '₹40,000.00' },
            gross_sales: { value: '40000.00', display: '₹40,000.00' },
            units_sold: { value: 16 },
          },
        },
      ],
    };

    const mockClient = {
      authMode: 'service_api_key',
      getStore: vi.fn().mockResolvedValue(store),
      queryReporting: vi.fn().mockResolvedValue(report),
    } as unknown as SpreeClient;

    const executor = new CompareTopProductsExecutor(mockClient);
    const result = await executor.execute(DEFAULT_ACTION);

    expect(mockClient.queryReporting).toHaveBeenCalledWith(
      {
        metrics: ['net_sales', 'gross_sales', 'units_sold'],
        dimensions: ['product'],
        time_range: { preset: 'month_to_date' },
        sort: '-net_sales',
        limit: 1000,
        currency: 'INR',
      },
      'store_UkLWZg9DAJ',
      { mode: 'service' }
    );

    expect(result.period).toEqual({
      preset: 'month_to_date',
      start: '2026-12-01T00:00:00+05:30',
      end: '2026-12-03T23:59:59+05:30',
      timezone: 'Asia/Kolkata',
    });
    expect(result.currency).toBe('INR');
    // prod_2 has 0.5*0.4 + 0.5*0.8 = 60%, prod_1 has 0.5*0.6 + 0.5*0.2 = 40%
    expect(result.products.map((p) => p.product_id)).toEqual(['prod_2', 'prod_1']);
    expect(result.products[0]?.retail_price).toEqual({
      display: '₹4,249.00',
      amount: 4249,
      currency: 'INR',
    });
    expect(result.products[1]?.net_revenue.amount).toBe(60000);
    expect(result.products[1]?.gross_revenue.amount).toBe(70000);
    expect(result.limitations.some((l) => l.includes('Spree::Return'))).toBe(true);
  });

  it('handles empty reporting results cleanly', async () => {
    const mockClient = {
      authMode: 'service_api_key',
      getStore: vi.fn().mockResolvedValue({
        id: 'store_1',
        name: 'Intent-OS',
        default_currency: 'INR',
        timezone: 'UTC',
      }),
      queryReporting: vi.fn().mockResolvedValue({
        meta: {
          currency: 'INR',
          time_range: { since: '2026-12-01T00:00:00Z', until: '2026-12-03T23:59:59Z' },
          metrics: ['net_sales', 'gross_sales', 'units_sold'],
          dimensions: [{ name: 'product' }],
        },
        totals: {
          net_sales: { value: '0.00', display: '₹0.00' },
          gross_sales: { value: '0.00', display: '₹0.00' },
          units_sold: { value: 0 },
        },
        rows: [],
      }),
    } as unknown as SpreeClient;

    const executor = new CompareTopProductsExecutor(mockClient);
    const result = await executor.execute(DEFAULT_ACTION);

    expect(result.products).toEqual([]);
    expect(result.totals).toEqual({
      net_revenue: 0,
      gross_revenue: 0,
      units_sold: 0,
      products_with_sales: 0,
    });
    expect(result.authorization_context).toEqual({
      spree_auth_mode: 'service_api_key',
      per_user_rbac_propagated: false,
    });
  });

  it('forwards user_jwt auth context and reports per_user_rbac_propagated: true', async () => {
    const store: SpreeStore = {
      id: 'store_UkLWZg9DAJ',
      name: 'Intent-OS',
      default_currency: 'INR',
      timezone: 'UTC',
    };
    const mockClient = {
      authMode: 'service_api_key',
      getStore: vi.fn().mockResolvedValue(store),
      queryReporting: vi.fn().mockResolvedValue({
        meta: {
          currency: 'INR',
          time_range: { since: '2026-12-01T00:00:00Z', until: '2026-12-03T23:59:59Z' },
          metrics: ['net_sales', 'gross_sales', 'units_sold'],
          dimensions: [{ name: 'product' }],
        },
        totals: {
          net_sales: { value: '0.00', display: '₹0.00' },
          gross_sales: { value: '0.00', display: '₹0.00' },
          units_sold: { value: 0 },
        },
        rows: [],
      }),
    } as unknown as SpreeClient;

    const executor = new CompareTopProductsExecutor(mockClient);
    const authContext = {
      mode: 'user_jwt' as const,
      userJwt: 'hdr.payload.sig',
      storeId: 'store_UkLWZg9DAJ',
      jwtVerified: false as const,
    };

    const verifiedStore = await executor.authenticateUser(authContext);
    const result = await executor.execute(DEFAULT_ACTION, authContext, verifiedStore);

    expect(mockClient.getStore).toHaveBeenCalledTimes(1);
    expect(mockClient.getStore).toHaveBeenCalledWith({
      mode: 'user_jwt',
      userJwt: 'hdr.payload.sig',
      storeId: 'store_UkLWZg9DAJ',
    });
    expect(mockClient.queryReporting).toHaveBeenCalledWith(
      expect.objectContaining({ currency: 'INR' }),
      'store_UkLWZg9DAJ',
      { mode: 'user_jwt', userJwt: 'hdr.payload.sig', storeId: 'store_UkLWZg9DAJ' }
    );
    expect(result.authorization_context).toEqual({
      spree_auth_mode: 'user_jwt',
      per_user_rbac_propagated: true,
    });
  });
});
