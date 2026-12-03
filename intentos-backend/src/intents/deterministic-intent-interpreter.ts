import { UnsupportedIntentError } from '../config/env.js';
import { IntentInterpreter } from './intent-interpreter.js';
import {
  ALLOWED_TIME_PRESETS,
  CompareTopProductsActionSchema,
  ProductSortBy,
  SortDirection,
  TimePreset,
} from './schemas/compare-top-products.schema.js';
import {
  IntentAction,
} from './schemas/intent-action.js';
import {
  InvestigateOrdersAction,
  InvestigateOrdersActionSchema,
  OrderFilterType,
} from './schemas/investigate-orders.schema.js';
import {
  InvestigatePaymentsAction,
  InvestigatePaymentsActionSchema,
} from './schemas/investigate-payments.schema.js';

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

const DISALLOWED_MUTATION_PATTERN =
  /\b(delete|remove|cancel|refund|capture|void|create|update|edit|modify|drop|select\s+\*|insert|retry\s+(?:the\s+)?payment|charge|repay|ship|fulfill|deliver)\b/i;

const DISALLOWED_DOMAIN_PATTERN =
  /\b(customers?|emails?|invoices?|returns?|margin|profit|cost|inventory|stock|categories?|brands?)\b/i;

const PRODUCT_ENTITY_PATTERN = /\b(products?|items?|best[- ]sellers?)\b/i;

const PRODUCT_SIGNAL_PATTERN =
  /\b(compare|rank|ranking|top|bottom|first|best|worst|most|fewest|least|highest|lowest|cheapest|priciest|expensive|sold|selling|performing|performance|revenue|sales|units|price)\b/i;

const PAYMENT_SIGNAL_PATTERN =
  /\b(payments?|payment\s+attempts?|payment\s+failures?|failed\s+payments?|retried|retries|voided|gateway|response\s+codes?|avs|cvv|unpaid)\b/i;

const ORDER_SIGNAL_PATTERN =
  /\b(orders?|fulfillments?|fulfilled|unfulfilled|shipments?|shipped|tracking|line[- ]items?|awaiting\s+shipment|canceled|cancelled)\b/i;

const ORDER_ID_IN_PROMPT_PATTERN = /\b(R\d+|or_[A-Za-z0-9]+)\b/i;

const UNSUPPORTED_ORDER_REF_PATTERN = /\border\b\s*(?:#|:|\s)\s*([A-Za-z0-9_-]+)/i;

const UNSUPPORTED_TIME_PATTERNS: RegExp[] = [
  /\b(last|previous|past)\s+(week|quarter|year)\b/i,
  /\b(last|past)\s+\d+\s+(hours?|days?|weeks?|months?|years?)\b/i,
  /\b(next|upcoming)\s+(week|month|quarter|year|days?)\b/i,
  /\b(all\s+time|ever|recently|lately|since\s+\S+|between\s+\S+|from\s+\d|in\s+(?:january|february|march|april|may|june|july|august|september|october|november|december|q[1-4]|20\d{2}))\b/i,
  /\b20\d{2}-\d{2}(?:-\d{2})?\b/i,
];

export class DeterministicIntentInterpreter implements IntentInterpreter {
  interpret(prompt: string): IntentAction {
    const normalized = prompt.trim().replace(/\s+/g, ' ');

    if (
      !normalized ||
      DISALLOWED_MUTATION_PATTERN.test(normalized) ||
      DISALLOWED_DOMAIN_PATTERN.test(normalized)
    ) {
      throw this.unsupportedError();
    }

    if (ORDER_ID_IN_PROMPT_PATTERN.test(normalized)) {
      if (PAYMENT_SIGNAL_PATTERN.test(normalized)) {
        return this.interpretPaymentInvestigation(normalized);
      }
      return this.interpretOrderInvestigation(normalized);
    }

    if (PAYMENT_SIGNAL_PATTERN.test(normalized)) {
      return this.interpretPaymentInvestigation(normalized);
    }

    if (ORDER_SIGNAL_PATTERN.test(normalized)) {
      return this.interpretOrderInvestigation(normalized);
    }

    if (!PRODUCT_ENTITY_PATTERN.test(normalized) || !PRODUCT_SIGNAL_PATTERN.test(normalized)) {
      throw this.unsupportedError();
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

  private interpretPaymentInvestigation(text: string): InvestigatePaymentsAction {
    const explicitOrderMatch = text.match(ORDER_ID_IN_PROMPT_PATTERN);
    if (explicitOrderMatch?.[1]) {
      const parsed = InvestigatePaymentsActionSchema.safeParse({
        intent: 'investigate_payments',
        mode: 'order_lookup',
        orderIdentifier: explicitOrderMatch[1],
        currency: 'INR',
      });
      if (!parsed.success) {
        throw new UnsupportedIntentError('Invalid order identifier for payment investigation', {
          issues: parsed.error.issues,
        });
      }
      return parsed.data;
    }

    const rawOrderMatch = text.match(UNSUPPORTED_ORDER_REF_PATTERN);
    if (
      rawOrderMatch?.[1] &&
      !/^(?:payments?|history|details?|status|failures?|attempts?|retries|summary|with|for|that|in|on|from|this|last|today|yesterday)$/i.test(
        rawOrderMatch[1]
      )
    ) {
      throw new UnsupportedIntentError(
        `Invalid order identifier "${rawOrderMatch[1]}". Expected an order number like R1072 or prefixed ID like or_...`
      );
    }

    const timePreset = this.extractTimePreset(text);
    const isSummary =
      /\b(summary|summarize|overview|aggregate|totals?|how\s+many|count|rate|breakdown|statistics|stats)\b/i.test(
        text
      ) && !/\b(which\s+orders|list\s+orders|show\s+orders|orders\s+with)\b/i.test(text);

    const candidate = isSummary
      ? {
          intent: 'investigate_payments' as const,
          mode: 'summary' as const,
          timePreset,
          currency: 'INR' as const,
        }
      : {
          intent: 'investigate_payments' as const,
          mode: 'failed_or_retried_orders' as const,
          timePreset,
          limit: this.extractPaymentLimit(text),
          includeVoidedCanceled: true,
          currency: 'INR' as const,
        };

    const parsed = InvestigatePaymentsActionSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new UnsupportedIntentError('Parsed payment investigation action failed schema validation', {
        issues: parsed.error.issues,
        allowed_presets: ALLOWED_TIME_PRESETS,
      });
    }

    return parsed.data;
  }

  private interpretOrderInvestigation(text: string): InvestigateOrdersAction {
    const explicitOrderMatch = text.match(ORDER_ID_IN_PROMPT_PATTERN);
    if (explicitOrderMatch?.[1]) {
      const parsed = InvestigateOrdersActionSchema.safeParse({
        intent: 'investigate_orders',
        mode: 'order_lookup',
        orderIdentifier: explicitOrderMatch[1],
        currency: 'INR',
      });
      if (!parsed.success) {
        throw new UnsupportedIntentError('Invalid order identifier for order investigation', {
          issues: parsed.error.issues,
        });
      }
      return parsed.data;
    }

    const rawOrderMatch = text.match(UNSUPPORTED_ORDER_REF_PATTERN);
    if (
      rawOrderMatch?.[1] &&
      !/^(?:placed|with|this|last|today|yesterday|activity|summary|status|history|details?|awaiting|that|for|in|on|from|by|number)$/i.test(
        rawOrderMatch[1]
      )
    ) {
      throw new UnsupportedIntentError(
        `Invalid order identifier "${rawOrderMatch[1]}". Expected an order number like R1072 or prefixed ID like or_...`
      );
    }

    const timePreset = this.extractTimePreset(text);
    const filter = this.extractOrderFilter(text);

    if (filter) {
      const parsed = InvestigateOrdersActionSchema.safeParse({
        intent: 'investigate_orders',
        mode: 'filter_orders',
        filter,
        timePreset,
        limit: this.extractPaymentLimit(text),
        currency: 'INR',
      });
      if (!parsed.success) {
        throw new UnsupportedIntentError('Parsed order filter action failed schema validation', {
          issues: parsed.error.issues,
          allowed_presets: ALLOWED_TIME_PRESETS,
        });
      }
      return parsed.data;
    }

    const isSummary =
      /\b(summary|summarize|overview|activity|aggregate|totals?|how\s+many|count|breakdown|statistics|stats)\b/i.test(
        text
      );

    if (isSummary) {
      const parsed = InvestigateOrdersActionSchema.safeParse({
        intent: 'investigate_orders',
        mode: 'order_summary',
        timePreset,
        currency: 'INR',
      });
      if (!parsed.success) {
        throw new UnsupportedIntentError('Parsed order summary action failed schema validation', {
          issues: parsed.error.issues,
          allowed_presets: ALLOWED_TIME_PRESETS,
        });
      }
      return parsed.data;
    }

    throw this.unsupportedError();
  }

  private extractOrderFilter(text: string): OrderFilterType | null {
    if (/\b(multiple\s+shipments?|multi[- ]shipment|more\s+than\s+one\s+shipment|multiple\s+fulfillments?)\b/i.test(text)) {
      return 'multi_shipment';
    }
    if (/\b(canceled|cancelled)\b/i.test(text)) {
      return 'canceled';
    }
    if (/\b(awaiting\s+shipment|ready\s+to\s+ship|pending\s+shipment|awaiting\s+fulfillment)\b/i.test(text)) {
      return 'awaiting_shipment';
    }
    if (/\b(unfulfilled|not\s+(?:yet\s+)?fulfilled|incomplete\s+fulfillment)\b/i.test(text)) {
      return 'unfulfilled';
    }
    return null;
  }

  private extractPaymentLimit(text: string): number {
    const match = text.match(/\b(?:top|first|last|show|limit)\s+(\d+)\b/i);
    if (match?.[1]) {
      const value = Number.parseInt(match[1], 10);
      if (value >= 1 && value <= 50) return value;
    }
    return 20;
  }

  private unsupportedError(): UnsupportedIntentError {
    return new UnsupportedIntentError(
      'Unsupported request. Supported: Product Intelligence (ranking or comparing products), Payment Investigation (order payments, failed attempts, retries, and payment summaries), and Order Intelligence (order lookups, unfulfilled/awaiting-shipment/canceled/multi-shipment filters, and order activity summaries).',
      {
        supported_examples: [
          'Compare the three best-selling products this month by revenue, units sold and price',
          'Which products sold the most units?',
          'Investigate failed payments for order R1072',
          'Show orders with failed or retried payments this month',
          'Show me order R1072.',
          'Find orders placed this month that are still unfulfilled.',
          "Summarize this month's order activity.",
        ],
      }
    );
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
