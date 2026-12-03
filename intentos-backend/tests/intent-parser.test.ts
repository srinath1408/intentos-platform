import { describe, expect, it } from 'vitest';
import { UnsupportedIntentError } from '../src/config/env.js';
import { DeterministicIntentInterpreter } from '../src/intents/deterministic-intent-interpreter.js';
import { IntentParser } from '../src/intents/intent-parser.js';

describe('DeterministicIntentInterpreter & IntentParser', () => {
  const interpreter = new DeterministicIntentInterpreter();
  const parser = new IntentParser();

  it('recognizes the canonical product comparison prompt', () => {
    const action = parser.parse(
      'Compare the three best-selling products this month by revenue, units sold and price.'
    );

    expect(action).toEqual({
      intent: 'compare_top_products',
      limit: 3,
      timePreset: 'month_to_date',
      currency: 'INR',
      metrics: ['revenue', 'units_sold', 'price'],
      sortBy: 'weighted_score',
      sortDirection: 'desc',
      rankingMethod: 'weighted_normalized_score',
      revenueWeight: 0.5,
      unitsWeight: 0.5,
    });
  });

  it('fixes both previously reported NLU defects', () => {
    expect(interpreter.interpret('Which products sold the most units this month?')).toMatchObject({
      intent: 'compare_top_products',
      sortBy: 'units_sold',
      sortDirection: 'desc',
      limit: 3,
      timePreset: 'month_to_date',
    });

    expect(interpreter.interpret('Rank the best-performing product this month.')).toMatchObject({
      intent: 'compare_top_products',
      sortBy: 'weighted_score',
      sortDirection: 'desc',
      limit: 1,
      timePreset: 'month_to_date',
    });
  });

  it('applies singular/plural defaults and lets explicit quantities override', () => {
    expect(interpreter.interpret('Find the product with the highest revenue.')).toMatchObject({
      sortBy: 'revenue',
      sortDirection: 'desc',
      limit: 1,
    });
    expect(interpreter.interpret('What are our highest revenue products?')).toMatchObject({
      sortBy: 'revenue',
      sortDirection: 'desc',
      limit: 3,
    });
    expect(interpreter.interpret('Show top 1 products this month')).toMatchObject({ limit: 1 });
    expect(interpreter.interpret('Show first 3 products this month')).toMatchObject({ limit: 3 });
    expect(interpreter.interpret('Show top 5 products last month')).toMatchObject({
      limit: 5,
      timePreset: 'last_month',
    });
    expect(interpreter.interpret('Compare 4 best-selling products')).toMatchObject({ limit: 4 });
    expect(interpreter.interpret('Rank top two products over the last 30 days')).toMatchObject({
      limit: 2,
      timePreset: 'last_30_days',
    });
  });

  it('supports revenue, units_sold, price, and weighted_score in asc and desc directions', () => {
    expect(interpreter.interpret('Show the worst-performing products.')).toMatchObject({
      sortBy: 'weighted_score',
      sortDirection: 'asc',
      limit: 3,
    });
    expect(interpreter.interpret('Which products sold the fewest units?')).toMatchObject({
      sortBy: 'units_sold',
      sortDirection: 'asc',
      limit: 3,
    });
    expect(interpreter.interpret('Which products have the lowest revenue?')).toMatchObject({
      sortBy: 'revenue',
      sortDirection: 'asc',
      limit: 3,
    });
    expect(interpreter.interpret('Show the top 3 cheapest products')).toMatchObject({
      sortBy: 'price',
      sortDirection: 'asc',
      limit: 3,
    });
    expect(interpreter.interpret('Show the most expensive product')).toMatchObject({
      sortBy: 'price',
      sortDirection: 'desc',
      limit: 1,
    });
    expect(interpreter.interpret('Compare the best selling items this week')).toMatchObject({
      sortBy: 'weighted_score',
      sortDirection: 'desc',
      limit: 3,
      timePreset: 'week_to_date',
    });
  });

  it('resolves all supported Spree reporting time presets', () => {
    expect(interpreter.interpret('Top 3 products today').timePreset).toBe('today');
    expect(interpreter.interpret('Top 3 products yesterday').timePreset).toBe('yesterday');
    expect(interpreter.interpret('Top 3 products in the last 7 days').timePreset).toBe('last_7_days');
    expect(interpreter.interpret('Top 3 products this week').timePreset).toBe('week_to_date');
    expect(interpreter.interpret('Top 3 products this month').timePreset).toBe('month_to_date');
    expect(interpreter.interpret('Top 3 products last month').timePreset).toBe('last_month');
    expect(interpreter.interpret('Top 3 products over the last 30 days').timePreset).toBe('last_30_days');
    expect(interpreter.interpret('Top 3 products this quarter').timePreset).toBe('quarter_to_date');
    expect(interpreter.interpret('Top 3 products this year').timePreset).toBe('year_to_date');
  });

  it('rejects unsupported or ambiguous time expressions without silent fallback', () => {
    expect(() => interpreter.interpret('Top 3 products last year')).toThrow(UnsupportedIntentError);
    expect(() => interpreter.interpret('Top 3 products last week')).toThrow(UnsupportedIntentError);
    expect(() => interpreter.interpret('Top 3 products in January')).toThrow(UnsupportedIntentError);
    expect(() => interpreter.interpret('Top 3 products over the last 14 days')).toThrow(UnsupportedIntentError);
    expect(() => interpreter.interpret('Top 3 products recently')).toThrow(UnsupportedIntentError);
  });

  it('rejects unsupported business intents, metrics, and domains', () => {
    expect(() => interpreter.interpret('Delete all cancelled orders')).toThrow(UnsupportedIntentError);
    expect(() => interpreter.interpret('List all customer email addresses')).toThrow(UnsupportedIntentError);
    expect(() => interpreter.interpret('SELECT * FROM spree_orders')).toThrow(UnsupportedIntentError);
    expect(() => interpreter.interpret('Which products have the highest profit margin?')).toThrow(
      UnsupportedIntentError
    );
    expect(() => interpreter.interpret('Which products are low on inventory stock?')).toThrow(
      UnsupportedIntentError
    );
  });
});
