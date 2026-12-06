import { UnsupportedIntentError } from '../config/env.js';
import { IntentInterpreter } from './intent-interpreter.js';
import {
  ClarificationAction,
  ClarificationActionSchema,
} from './schemas/clarification.schema.js';
import {
  ALLOWED_TIME_PRESETS,
  CompareTopProductsActionSchema,
  ProductSortBy,
  SortDirection,
  TimePreset,
} from './schemas/compare-top-products.schema.js';
import {
  ControlledActionType,
  ProposeActionIntentSchema,
} from './schemas/controlled-action.schema.js';
import {
  buildPrioritizedFulfillmentPlanSteps,
  ExecuteWorkflowAction,
  ExecuteWorkflowActionSchema,
} from './schemas/execute-workflow.schema.js';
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
  /\b(orders?|fulfillments?|fulfilled|unfulfilled|shipments?|shipped|tracking|line[- ]items?|awaiting\s+shipment|waiting\s+to\s+be\s+shipped|waiting\s+for\s+shipment|have(?:n't|\s+not)\s+been\s+fulfilled|not\s+(?:yet\s+)?fulfilled|pending\s+processing|need(?:s)?\s+to\s+(?:be\s+)?process(?:ed)?|still\s+need\s+to\s+process(?:ed)?|not\s+(?:yet\s+)?processed|canceled|cancelled)\b/i;

const ORDER_ID_IN_PROMPT_PATTERN = /\b(R\d+|or_[A-Za-z0-9]+)\b/i;

const EXPLICIT_ORDER_DETAIL_PATTERN =
  /\b(show|get|view|fetch|find|lookup|look\s+up|details?|status|fulfillment|fulfillments|shipping|shipment|shipments|tracking|line[- ]items?|items?|where\s+is)\b/i;

const AMBIGUOUS_INVESTIGATION_VERB_PATTERN =
  /\b(investigate|check|inspect|analyze|analyse|review|examine|look\s+into)\b/i;

const PRODUCT_CRITERION_PATTERN =
  /\b(revenue|sales|units(?:\s+sold)?|quantity|quantities|price|priced|cheapest|priciest|expensive|best[- ]?selling|top[- ]?selling|selling|performing|performance|popular|top|first|best|worst|most|fewest|least|highest|lowest|bottom)\b/i;

const UNSUPPORTED_ORDER_REF_PATTERN = /\border\b\s*(?:#|:|\s)\s*([A-Za-z0-9_-]+)/i;

const UNSUPPORTED_TIME_PATTERNS: RegExp[] = [
  /\b(last|previous|past)\s+(week|quarter|year)\b/i,
  /\b(last|past)\s+\d+\s+(hours?|days?|weeks?|months?|years?)\b/i,
  /\b(next|upcoming)\s+(week|month|quarter|year|days?)\b/i,
  /\b(all\s+time|ever|recently|lately|since\s+\S+|between\s+\S+|from\s+\d|in\s+(?:january|february|march|april|may|june|july|august|september|october|november|december|q[1-4]|20\d{2}))\b/i,
  /\b20\d{2}-\d{2}(?:-\d{2})?\b/i,
];

const CONTROLLED_FULFILL_ACTION_PATTERN =
  /\b(?:fulfill|ship)\b(?:\s+(?:the\s+)?)?(?:order|fulfillment|shipment)?/i;
const CONTROLLED_CAPTURE_ACTION_PATTERN =
  /\bcapture\b(?:\s+(?:the\s+)?)?(?:payment|authorized\s+payment|funds)?/i;
const CONTROLLED_CANCEL_ACTION_PATTERN =
  /\bcancel\b(?:\s+(?:the\s+)?)?(?:order)?/i;
const CONTROLLED_REFUND_ACTION_PATTERN =
  /\b(?:create\s+(?:a\s+)?)?refund\b/i;
const TRACKING_NUMBER_PATTERN =
  /\btracking(?:\s+(?:number|code|#))?(?:\s+is|\s*:|\s+)?\s*([A-Za-z0-9_-]{4,64})\b/i;
const TRACKING_CARRIER_PATTERN =
  /\bcarrier(?:\s+is|\s*:|\s+)?\s*([A-Za-z0-9_-]{2,40})\b/i;
const ACTION_AMOUNT_PATTERN = /(?:₹|INR|USD|EUR|GBP|\$)\s*(\d+(?:\.\d{1,2})?)/i;

export class DeterministicIntentInterpreter implements IntentInterpreter {
  interpret(prompt: string): IntentAction {
    const normalized = prompt.trim().replace(/\s+/g, ' ');

    if (!normalized || DISALLOWED_DOMAIN_PATTERN.test(normalized)) {
      throw this.unsupportedError();
    }

    const controlledAction = this.tryInterpretControlledAction(normalized);
    if (controlledAction) {
      return controlledAction;
    }

    if (DISALLOWED_MUTATION_PATTERN.test(normalized)) {
      throw this.unsupportedError();
    }

    if (
      /\b(?:prioritized\s+fulfillment\s+plan|fulfillment\s+plan|prioritize\s+(?:unfulfilled\s+)?orders)\b/i.test(
        normalized
      )
    ) {
      return this.interpretWorkflow(normalized);
    }

    if (ORDER_ID_IN_PROMPT_PATTERN.test(normalized)) {
      if (PAYMENT_SIGNAL_PATTERN.test(normalized)) {
        return this.interpretPaymentInvestigation(normalized);
      }
      const orderId = normalized.match(ORDER_ID_IN_PROMPT_PATTERN)?.[1] ?? 'R1072';
      if (
        !EXPLICIT_ORDER_DETAIL_PATTERN.test(normalized) &&
        AMBIGUOUS_INVESTIGATION_VERB_PATTERN.test(normalized)
      ) {
        return this.buildOrderInvestigationClarification(orderId);
      }
      return this.interpretOrderInvestigation(normalized);
    }

    if (PAYMENT_SIGNAL_PATTERN.test(normalized)) {
      return this.interpretPaymentInvestigation(normalized);
    }

    if (ORDER_SIGNAL_PATTERN.test(normalized)) {
      return this.interpretOrderInvestigation(normalized);
    }

    if (PRODUCT_ENTITY_PATTERN.test(normalized)) {
      if (PRODUCT_SIGNAL_PATTERN.test(normalized)) {
        if (!PRODUCT_CRITERION_PATTERN.test(normalized)) {
          return this.buildProductComparisonClarification();
        }
      } else if (
        /\b(summary|summarize|overview|report)\b/i.test(normalized) &&
        !UNSUPPORTED_TIME_PATTERNS.some((p) => p.test(normalized))
      ) {
        return this.buildProductComparisonClarification();
      } else {
        throw this.unsupportedError();
      }
    } else {
      if (/\b(summary|summarize|overview|report)\b/i.test(normalized) && !UNSUPPORTED_TIME_PATTERNS.some((p) => p.test(normalized))) {
        return this.buildAmbiguousDomainClarification();
      }
      throw this.unsupportedError();
    }

    const timePreset = this.extractTimePreset(normalized);
    const { sortBy, sortDirection } = this.extractRanking(normalized);
    const limit = this.extractLimit(normalized);

    const parsed = CompareTopProductsActionSchema.safeParse({
      intent: 'compare_top_products',
      limit,
      timePreset,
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
        }
      : {
          intent: 'investigate_payments' as const,
          mode: 'failed_or_retried_orders' as const,
          timePreset,
          limit: this.extractPaymentLimit(text),
          includeVoidedCanceled: true,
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

  private interpretWorkflow(text: string): ExecuteWorkflowAction {
    const timePreset = this.extractTimePreset(text);
    const thresholdMatch = text.match(
      /\b(?:worth\s+more\s+than|more\s+than|over|above|at\s+least|>=?)\s*(?:inr|rs\.?|[^\da-zA-Z\s]{1,3})?\s*([\d,]+(?:\.\d+)?)/i
    );
    const minOrderTotal = thresholdMatch?.[1]
      ? Number.parseFloat(thresholdMatch[1].replace(/,/g, ''))
      : 0;

    const parsed = ExecuteWorkflowActionSchema.safeParse({
      intent: 'execute_workflow',
      workflowType: 'prioritized_fulfillment_plan',
      minOrderTotal: Number.isFinite(minOrderTotal) ? minOrderTotal : 0,
      timePreset,
      steps: buildPrioritizedFulfillmentPlanSteps(
        Number.isFinite(minOrderTotal) ? minOrderTotal : 0,
        timePreset
      ),
    });

    if (!parsed.success) {
      throw new UnsupportedIntentError('Parsed workflow action failed schema validation', {
        issues: parsed.error.issues,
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
    if (
      /\b(awaiting\s+shipment|ready\s+to\s+ship|pending\s+shipment|awaiting\s+fulfillment|waiting\s+to\s+be\s+shipped|waiting\s+for\s+shipment)\b/i.test(
        text
      )
    ) {
      return 'awaiting_shipment';
    }
    if (
      /\b(unfulfilled|not\s+(?:yet\s+)?fulfilled|have(?:n't|\s+not)\s+been\s+fulfilled(?:\s+yet)?|incomplete\s+fulfillment|pending\s+processing|need(?:s)?\s+to\s+(?:be\s+)?process(?:ed)?|still\s+need\s+to\s+process(?:ed)?|not\s+(?:yet\s+)?processed)\b/i.test(
        text
      )
    ) {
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

  private buildOrderInvestigationClarification(orderId: string): ClarificationAction {
    return ClarificationActionSchema.parse({
      intent: 'clarification_required',
      status: 'clarification_required',
      code: 'ambiguous_order_investigation',
      question: `Do you want to view order details and fulfillment status for ${orderId}, or investigate its payment attempts and failures?`,
      missing_fields: ['investigation_scope'],
      possible_interpretations: [
        {
          intent: 'investigate_orders',
          label: 'Order Details & Fulfillment',
          description: `Inspect order ${orderId} status, line items, and fulfillment/tracking details.`,
          example_prompt: `Show order ${orderId}.`,
        },
        {
          intent: 'investigate_payments',
          label: 'Payment Investigation',
          description: `Inspect payment attempts, retries, failures, and gateway diagnostics for order ${orderId}.`,
          example_prompt: `Investigate payment attempts for order ${orderId}.`,
        },
      ],
      suggested_prompts: [
        `Show order ${orderId}.`,
        `Investigate payment attempts for order ${orderId}.`,
      ],
    });
  }

  private buildProductComparisonClarification(): ClarificationAction {
    return ClarificationActionSchema.parse({
      intent: 'clarification_required',
      status: 'clarification_required',
      code: 'missing_product_comparison_criterion',
      question:
        'Which criterion should I use to compare products: revenue, units sold, price, or overall best-selling performance?',
      missing_fields: ['ranking_criterion'],
      possible_interpretations: [
        {
          intent: 'compare_top_products',
          label: 'Best-Selling Performance (Weighted)',
          description: 'Rank products by weighted net revenue and units sold.',
          example_prompt: 'Compare best-selling products this month.',
        },
        {
          intent: 'compare_top_products',
          label: 'By Revenue',
          description: 'Rank products by refund-aware net sales revenue.',
          example_prompt: 'Compare top products by revenue this month.',
        },
        {
          intent: 'compare_top_products',
          label: 'By Units Sold',
          description: 'Rank products by total units sold.',
          example_prompt: 'Compare products by units sold this month.',
        },
        {
          intent: 'compare_top_products',
          label: 'By Retail Price',
          description: 'Compare products by current retail price.',
          example_prompt: 'Compare the most expensive products.',
        },
      ],
      suggested_prompts: [
        'Compare best-selling products this month.',
        'Compare top 3 products by revenue this month.',
        'Which products sold the most units this month?',
      ],
    });
  }

  private buildAmbiguousDomainClarification(): ClarificationAction {
    return ClarificationActionSchema.parse({
      intent: 'clarification_required',
      status: 'clarification_required',
      code: 'ambiguous_intent',
      question:
        'Would you like an order activity summary, a payment outcomes summary, or a top products comparison?',
      missing_fields: ['domain'],
      possible_interpretations: [
        {
          intent: 'investigate_orders',
          label: 'Order Activity Summary',
          description: 'Summarize order counts, fulfillment status, and totals.',
          example_prompt: "Summarize this month's order activity.",
        },
        {
          intent: 'investigate_payments',
          label: 'Payment Outcomes Summary',
          description: 'Summarize payment attempts, recoveries, and failures.',
          example_prompt: 'Summarize payment outcomes this month.',
        },
        {
          intent: 'compare_top_products',
          label: 'Product Comparison',
          description: 'Compare best-selling products by revenue and units sold.',
          example_prompt: 'Compare best-selling products this month.',
        },
      ],
      suggested_prompts: [
        "Summarize this month's order activity.",
        'Summarize payment outcomes this month.',
        'Compare best-selling products this month.',
      ],
    });
  }

  private tryInterpretControlledAction(normalized: string): IntentAction | null {
    // Reject mixed destructive verbs (e.g. delete/drop/void/create/update) before matching controlled actions.
    if (/\b(delete|remove|drop|select\s+\*|insert|create\s+(?!refund)|update|edit|modify|void|charge|repay|retry\s+(?:the\s+)?payment)\b/i.test(normalized)) {
      return null;
    }

    let actionType: ControlledActionType | null = null;
    if (CONTROLLED_REFUND_ACTION_PATTERN.test(normalized) && !/\b(?:cancel|unpaid|failed)\b/i.test(normalized)) {
      actionType = 'create_refund';
    } else if (CONTROLLED_CANCEL_ACTION_PATTERN.test(normalized) && !/\b(?:canceled|cancelled)\b/i.test(normalized)) {
      actionType = 'cancel_order';
    } else if (CONTROLLED_CAPTURE_ACTION_PATTERN.test(normalized)) {
      actionType = 'capture_payment';
    } else if (
      CONTROLLED_FULFILL_ACTION_PATTERN.test(normalized) &&
      !/\b(?:unfulfilled|awaiting\s+shipment|prioritized\s+fulfillment\s+plan|fulfillment\s+plan)\b/i.test(normalized)
    ) {
      actionType = 'fulfill_order';
    }

    if (!actionType) {
      return null;
    }

    const orderMatch = normalized.match(ORDER_ID_IN_PROMPT_PATTERN);
    if (!orderMatch?.[1]) {
      if (/\b(all|every|bulk|multiple|yesterday|today|this\s+month|last\s+month)\b/i.test(normalized)) {
        return null;
      }
      return ClarificationActionSchema.parse({
        intent: 'clarification_required',
        status: 'clarification_required',
        code: 'missing_required_parameter',
        question: `Which order should I prepare a "${actionType}" preview for?`,
        missing_fields: ['orderIdentifier'],
        possible_interpretations: [],
        suggested_prompts: [
          actionType === 'fulfill_order'
            ? 'Fulfill order R1072'
            : actionType === 'capture_payment'
              ? 'Capture payment for order R1072'
              : actionType === 'cancel_order'
                ? 'Cancel order R1072'
                : 'Refund order R1072',
        ],
      });
    }

    const orderIdentifier = orderMatch[1].toUpperCase().startsWith('R')
      ? orderMatch[1].toUpperCase()
      : orderMatch[1];

    const trackingMatch = normalized.match(TRACKING_NUMBER_PATTERN);
    const carrierMatch = normalized.match(TRACKING_CARRIER_PATTERN);
    const amountMatch = normalized.match(ACTION_AMOUNT_PATTERN);

    return ProposeActionIntentSchema.parse({
      intent: 'propose_action',
      actionType,
      orderIdentifier,
      ...(actionType === 'fulfill_order' && trackingMatch?.[1] ? { tracking: trackingMatch[1] } : {}),
      ...(actionType === 'fulfill_order' && carrierMatch?.[1] ? { trackingCarrier: carrierMatch[1] } : {}),
      ...(amountMatch?.[1] && (actionType === 'capture_payment' || actionType === 'create_refund')
        ? { amount: Number(amountMatch[1]) }
        : {}),
    });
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
