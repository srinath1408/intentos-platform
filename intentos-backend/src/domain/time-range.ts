import { TimePreset } from '../intents/schemas/compare-top-products.schema.js';

export interface DateRangeBounds {
  since: string;
  until: string;
}

/**
 * Resolve a supported time preset into deterministic UTC ISO-8601 bounds.
 * Throws or rejects unsupported presets at schema validation time.
 */
export function resolveDateRange(preset: TimePreset, now: Date = new Date()): DateRangeBounds {
  const end = new Date(now);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));

  switch (preset) {
    case 'today':
      break;
    case 'yesterday': {
      start.setUTCDate(start.getUTCDate() - 1);
      const yEnd = new Date(start);
      yEnd.setUTCHours(23, 59, 59, 999);
      return { since: start.toISOString(), until: yEnd.toISOString() };
    }
    case 'last_7_days':
      start.setUTCDate(start.getUTCDate() - 6);
      break;
    case 'week_to_date': {
      const day = start.getUTCDay();
      const diffToMonday = day === 0 ? 6 : day - 1;
      start.setUTCDate(start.getUTCDate() - diffToMonday);
      break;
    }
    case 'month_to_date':
      start.setUTCDate(1);
      break;
    case 'last_month': {
      const firstOfThisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
      const lastOfPrevMonth = new Date(firstOfThisMonth.getTime() - 1);
      const firstOfPrevMonth = new Date(
        Date.UTC(lastOfPrevMonth.getUTCFullYear(), lastOfPrevMonth.getUTCMonth(), 1, 0, 0, 0, 0)
      );
      return { since: firstOfPrevMonth.toISOString(), until: lastOfPrevMonth.toISOString() };
    }
    case 'last_30_days':
      start.setUTCDate(start.getUTCDate() - 29);
      break;
    case 'quarter_to_date': {
      const quarterStartMonth = Math.floor(now.getUTCMonth() / 3) * 3;
      start.setUTCMonth(quarterStartMonth, 1);
      break;
    }
    case 'year_to_date':
      start.setUTCMonth(0, 1);
      break;
  }

  return { since: start.toISOString(), until: end.toISOString() };
}

export function normalizeStoreTimezone(timezone: string | null | undefined): string {
  const trimmed = timezone?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : 'UTC';
}
