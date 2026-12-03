import { UnsupportedIntentError } from '../config/env.js';
import { IntentInterpreter } from './intent-interpreter.js';
import {
  ALLOWED_TIME_PRESETS,
  CompareTopProductsAction,
  CompareTopProductsActionSchema,
  ProductSortBy,
  SortDirection,
  TimePreset,
} from './schemas/compare-top-products.schema.js';

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const DISALLOWED_MUTATION_OR_DOMAIN_PATTERN =
  /\b(delete|remove|cancel|refund|create|update|edit|modify|drop|select\s+\*|insert|customers?|emails?|orders?|payments?|transactions?|invoices?|refunds?|returns?|margin|profit|cost|inventory|stock|categories?|brands?)\b/i;

const PRODUCT_ENTITY_PATTERN = /\b(products?|items?|best[- ]sellers?)\b/i;

const PRODUCT_SIGNAL_PATTERN =
  /\b(compare|rank|ranking|top|bottom|first|best|worst|most|fewest|least|highest|lowest|cheapest|priciest|expensive|sold|selling|performing|performance|revenue|sales|units|price)\b/i;

const UNSUPPORTED_TIME_PATTERNS: RegExp[] = [
  /\b(last|previous|past)\s+(week|quarter|year)\b/i,
  /\b(last|past)\s+\d+\s+(hours?|days?|weeks?|months?|years?)\b/i,
  /\b(next|upcoming)\s+(week|month|quarter|year|days?)\b/i,
  /\b(all\s+time|ever|recently|lately|since\s+\S+|between\s+\S+|from\s+\d|in\s+(?:january|february|march|april|may|june|july|august|september|october|november|december|q[1-4]|20\d{2}))\b/i,
  /\b20\d{2}-\d{2}(?:-\d{2})?\b/i,
];

export class DeterministicIntentInterpreter implements IntentInterpreter {
  interpret(prompt: string): CompareTopProductsAction {
    const normalized = prompt.trim().replace(/\s+/g, ' ');

    if (
      !normalized ||
      DISALLOWED_MUTATION_OR_DOMAIN_PATTERN.test(normalized) ||
      !PRODUCT_ENTITY_PATTERN.test(normalized) ||
      !PRODUCT_SIGNAL_PATTERN.test(normalized)
    ) {
      throw new UnsupportedIntentError(
        'Unsupported request. Supported: ranking or comparing products by revenue, units sold, price, or weighted performance.',
        {
          supported_examples: [
            'Compare the three best-selling products this month by revenue, units sold and price',
            'Which products sold the most units?',
            'What are our highest revenue products?',
            'Show the worst-performing products.',
            'Rank the best-performing product.',
          ],
        }
      );
    }

    const timePreset = this.extractTimePreset(normalized);
    const { sortBy, sortDirection } = this.extractRanking(normalized);
    const limit = this.extractLimit(normalized);

    const parsed = CompareTopProductsActionSchema.safeParse({
      intent: 'compare_top_products',
      limit,
      timePreset,
      currency: 'INR',
      metrics: ['revenue', 'units_sold', 'price'],
      sortBy,
      sortDirection,
      rankingMethod: 'weighted_normalized_score',
      revenueWeight: 0.5,
      unitsWeight: 0.5,
    });

    if (!parsed.success) {
      throw new UnsupportedIntentError('Parsed action failed schema validation', {
        issues: parsed.error.issues,
        allowed_presets: ALLOWED_TIME_PRESETS,
      });
    }

    return parsed.data;
  }

  private extractLimit(text: string): number {
    const wordKeys = Object.keys(NUMBER_WORDS).join('|');

    const leadingDigit = text.match(
      /\b(?:top|bottom|first|last|compare(?:\s+the)?|rank(?:\s+the)?|show(?:\s+the)?|find(?:\s+the)?|best|worst)\s+(\d+)(?!\s*(?:days?|weeks?|months?|years?|hours?)\b)\b/i
    );
    if (leadingDigit?.[1]) {
      return Number.parseInt(leadingDigit[1], 10);
    }

    const beforeProductDigit = text.match(
      /\b(\d+)\s+(?:best|worst|top|bottom|highest|lowest|most|fewest)?[-\s]*(?:selling|performing|revenue|priced)?\s*(?:products?|items?|best[- ]sellers?)\b/i
    );
    if (beforeProductDigit?.[1]) {
      return Number.parseInt(beforeProductDigit[1], 10);
    }

    const leadingWord = text.match(
      new RegExp(
        `\\b(?:top|bottom|first|last|compare(?:\\s+the)?|rank(?:\\s+the)?|show(?:\\s+the)?|find(?:\\s+the)?|the)\\s+(${wordKeys})\\b`,
        'i'
      )
    );
    if (leadingWord?.[1]) {
      return NUMBER_WORDS[leadingWord[1].toLowerCase()] ?? 3;
    }

    const beforeProductWord = text.match(
      new RegExp(
        `\\b(${wordKeys})\\s+(?:best|worst|top|bottom|highest|lowest)?[-\\s]*(?:selling|performing)?\\s*(?:products?|items?|best[- ]sellers?)\\b`,
        'i'
      )
    );
    if (beforeProductWord?.[1]) {
      return NUMBER_WORDS[beforeProductWord[1].toLowerCase()] ?? 3;
    }

    const hasPlural = /\b(products|items|best[- ]sellers)\b/i.test(text);
    const hasSingular = /\b(product|item|best[- ]seller)\b/i.test(text);
    if (hasSingular && !hasPlural) {
      return 1;
    }

    return 3;
  }

  private extractRanking(text: string): { sortBy: ProductSortBy; sortDirection: SortDirection } {
    const isAscending = /\b(lowest|least|fewest|worst|bottom|cheapest|smallest)\b/i.test(text);
    const sortDirection: SortDirection = isAscending ? 'asc' : 'desc';

    const mentionsRevenue = /\b(revenue|sales)\b/i.test(text);
    const mentionsUnits = /\b(units(?:\s+sold)?|quantity|quantities)\b/i.test(text);
    const mentionsPrice = /\b(price|priced|cheapest|priciest|most\s+expensive)\b/i.test(text);

    // Weighted performance when multiple ranking metrics are requested together (e.g. "by revenue, units sold and price")
    if (mentionsRevenue && mentionsUnits) {
      return { sortBy: 'weighted_score', sortDirection };
    }

    if (mentionsUnits && !mentionsRevenue && !mentionsPrice) {
      return { sortBy: 'units_sold', sortDirection };
    }

    if (mentionsRevenue && !mentionsUnits) {
      return { sortBy: 'revenue', sortDirection };
    }

    if (mentionsPrice && !mentionsRevenue && !mentionsUnits) {
      return { sortBy: 'price', sortDirection };
    }

    return { sortBy: 'weighted_score', sortDirection };
  }

  private extractTimePreset(text: string): TimePreset {
    if (/\btoday\b/i.test(text)) return 'today';
    if (/\byesterday\b/i.test(text)) return 'yesterday';
    if (/\b(?:last|past)\s+7\s+days\b/i.test(text)) return 'last_7_days';
    if (/\b(?:this\s+week|week\s+to\s+date)\b/i.test(text)) return 'week_to_date';
    if (/\b(?:last|previous)\s+month\b/i.test(text)) return 'last_month';
    if (/\b(?:last|past)\s+30\s+days\b/i.test(text)) return 'last_30_days';
    if (/\b(?:this\s+quarter|quarter\s+to\s+date)\b/i.test(text)) return 'quarter_to_date';
    if (/\b(?:this\s+year|year\s+to\s+date)\b/i.test(text)) return 'year_to_date';
    if (/\b(?:this\s+month|month\s+to\s+date|current\s+month)\b/i.test(text)) return 'month_to_date';

    if (UNSUPPORTED_TIME_PATTERNS.some((pattern) => pattern.test(text))) {
      throw new UnsupportedIntentError(
        'Unsupported or ambiguous time range. Supported: today, yesterday, last 7 days, this week, this month, last month, last 30 days, this quarter, this year.',
        { allowed_presets: ALLOWED_TIME_PRESETS }
      );
    }

    return 'month_to_date';
  }
}
