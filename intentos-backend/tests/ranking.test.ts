import { describe, expect, it } from 'vitest';
import { rankReportingRows } from '../src/executors/compare-top-products.executor.js';
import { SpreeReportingRow } from '../src/types/spree.js';

function makeRow(
  id: string,
  name: string,
  netSales: string,
  unitsSold: number,
  price = '₹1,000.00',
  grossSales = netSales
): SpreeReportingRow {
  return {
    dimensions: {
      product: {
        id,
        label: name,
        meta: {
          slug: name.toLowerCase().replace(/\s+/g, '-'),
          thumbnail_url: `https://example.com/${id}.webp`,
          price,
        },
      },
    },
    metrics: {
      net_sales: { value: netSales, display: `₹${netSales}` },
      gross_sales: { value: grossSales, display: `₹${grossSales}` },
      units_sold: { value: unitsSold },
    },
  };
}

describe('rankReportingRows', () => {
  it('computes weighted normalized score, sorts descending, and limits to top 3', () => {
    const rows: SpreeReportingRow[] = [
      makeRow('prod_a', 'Product A', '500.00', 10, '₹50.00'), // rev 0.5, units 0.2 -> score 35.0
      makeRow('prod_b', 'Product B', '300.00', 25, '₹12.00'), // rev 0.3, units 0.5 -> score 40.0
      makeRow('prod_c', 'Product C', '150.00', 10, '₹15.00'), // rev 0.15, units 0.2 -> score 17.5
      makeRow('prod_d', 'Product D', '50.00', 5, '₹10.00'),   // rev 0.05, units 0.1 -> score 7.5
    ];

    const ranked = rankReportingRows(rows, 1000, 50, 'INR', 3, 0.5, 0.5);

    expect(ranked).toHaveLength(3);
    expect(ranked.map((r) => r.product_id)).toEqual(['prod_b', 'prod_a', 'prod_c']);
    expect(ranked[0]).toMatchObject({
      rank: 1,
      product_id: 'prod_b',
      score: 40,
      shares: { revenue_share_pct: 30, units_share_pct: 50 },
    });
    expect(ranked[1]).toMatchObject({
      rank: 2,
      product_id: 'prod_a',
      score: 35,
      shares: { revenue_share_pct: 50, units_share_pct: 20 },
    });
  });

  it('applies stable tie-breakers: net_revenue desc, units_sold desc, product_id asc', () => {
    // Both have equal score (0.5 * 0.4 + 0.5 * 0.2 = 30.0 vs 0.5 * 0.2 + 0.5 * 0.4 = 30.0)
    const revHigher = makeRow('prod_z', 'Higher Revenue', '400.00', 2);
    const unitsHigher = makeRow('prod_a', 'Higher Units', '200.00', 4);
    // Exact tie on score, net_revenue, and units_sold -> product_id asc wins
    const tieB = makeRow('prod_m', 'Tie M', '200.00', 2);
    const tieA = makeRow('prod_b', 'Tie B', '200.00', 2);

    const ranked = rankReportingRows([unitsHigher, revHigher, tieB, tieA], 1000, 10, 'INR', 4, 0.5, 0.5);

    expect(ranked.map((r) => r.product_id)).toEqual(['prod_z', 'prod_a', 'prod_b', 'prod_m']);
  });

  it('handles zero denominators without NaN or Infinity', () => {
    const rows = [makeRow('prod_0', 'Refunded Product', '0.00', 0, '₹999.00')];
    const ranked = rankReportingRows(rows, 0, 0, 'INR', 3, 0.5, 0.5);

    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.score).toBe(0);
    expect(ranked[0]?.shares).toEqual({ revenue_share_pct: 0, units_share_pct: 0 });
  });

  it('ranks by revenue, units_sold, and price in both desc and asc directions', () => {
    const rows: SpreeReportingRow[] = [
      makeRow('prod_high_rev', 'High Rev', '900.00', 2, '₹450.00'),
      makeRow('prod_high_units', 'High Units', '400.00', 10, '₹40.00'),
      makeRow('prod_high_price', 'High Price', '500.00', 1, '₹500.00'),
    ];

    expect(
      rankReportingRows(rows, 1800, 13, 'INR', 3, 0.5, 0.5, 'revenue', 'desc').map((r) => r.product_id)
    ).toEqual(['prod_high_rev', 'prod_high_price', 'prod_high_units']);

    expect(
      rankReportingRows(rows, 1800, 13, 'INR', 3, 0.5, 0.5, 'revenue', 'asc').map((r) => r.product_id)
    ).toEqual(['prod_high_units', 'prod_high_price', 'prod_high_rev']);

    expect(
      rankReportingRows(rows, 1800, 13, 'INR', 3, 0.5, 0.5, 'units_sold', 'desc').map((r) => r.product_id)
    ).toEqual(['prod_high_units', 'prod_high_rev', 'prod_high_price']);

    expect(
      rankReportingRows(rows, 1800, 13, 'INR', 3, 0.5, 0.5, 'units_sold', 'asc').map((r) => r.product_id)
    ).toEqual(['prod_high_price', 'prod_high_rev', 'prod_high_units']);

    expect(
      rankReportingRows(rows, 1800, 13, 'INR', 3, 0.5, 0.5, 'price', 'desc').map((r) => r.product_id)
    ).toEqual(['prod_high_price', 'prod_high_rev', 'prod_high_units']);

    expect(
      rankReportingRows(rows, 1800, 13, 'INR', 3, 0.5, 0.5, 'price', 'asc').map((r) => r.product_id)
    ).toEqual(['prod_high_units', 'prod_high_rev', 'prod_high_price']);
  });
});
