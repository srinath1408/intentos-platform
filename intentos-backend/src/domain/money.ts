import { SpreeStore } from '../types/spree.js';

/**
 * Safely parse numeric or formatted currency strings (e.g. "5534.0", "₹5,534.00", "$120.50", "€99.95").
 * Returns 0 when the input is nullish or non-numeric.
 */
export function parseMoney(value: string | number | undefined | null): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[^0-9.-]/g, '');
    if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === '-.') {
      return 0;
    }
    const parsed = Number.parseFloat(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/**
 * Parse a formatted display price into a number, returning null when unavailable.
 */
export function parseFormattedPriceAmount(display: string | null | undefined): number | null {
  if (!display) return null;
  const cleaned = display.replace(/[^0-9.-]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '.' || cleaned === '-.') {
    return null;
  }
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export function roundCurrency(value: number, decimals: number = 2): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Authoritatively resolve store currency from verified Spree store metadata.
 * Never trusts user-supplied or client-supplied currency overrides.
 */
export function resolveStoreCurrency(store: Pick<SpreeStore, 'default_currency'>): string {
  const normalized = store.default_currency?.trim().toUpperCase();
  return normalized && normalized.length > 0 ? normalized : 'USD';
}

export function summarizeOrderCurrencies(
  currencies: Array<string | null | undefined>,
  fallbackCurrency: string,
  multiCurrencyMessage: (distinct: string[]) => string
): { currency: string; currenciesPresent: string[]; currencyLimitation: string | null } {
  const distinct = Array.from(
    new Set(currencies.filter((c): c is string => typeof c === 'string' && c.trim().length > 0))
  );

  if (distinct.length === 0) {
    return {
      currency: fallbackCurrency,
      currenciesPresent: [fallbackCurrency],
      currencyLimitation: null,
    };
  }

  const firstCurrency = distinct[0];
  if (distinct.length === 1 && firstCurrency) {
    return {
      currency: firstCurrency,
      currenciesPresent: distinct,
      currencyLimitation: null,
    };
  }

  return {
    currency: 'MIXED',
    currenciesPresent: distinct,
    currencyLimitation: multiCurrencyMessage(distinct),
  };
}
