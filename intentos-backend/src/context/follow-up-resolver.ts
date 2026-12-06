import {
  ClarificationAction,
  ClarificationActionSchema,
} from '../intents/schemas/clarification.schema.js';
import {
  CompareTopProductsActionSchema,
  ProductSortBy,
  SortDirection,
  TimePreset,
} from '../intents/schemas/compare-top-products.schema.js';
import { IntentAction } from '../intents/schemas/intent-action.js';
import {
  InvestigateFilterOrdersSchema,
  InvestigateOrdersActionSchema,
  OrderFilterType,
} from '../intents/schemas/investigate-orders.schema.js';
import { InvestigatePaymentsActionSchema } from '../intents/schemas/investigate-payments.schema.js';
import { VerifiedUserPrincipal } from '../types/auth.js';
import {
  ConversationContext,
  ConversationTurn,
  ExplicitInvestigationTrack,
} from './context.types.js';

const DISALLOWED_MUTATION_PATTERN =
  /\b(delete|remove|cancel|refund|capture|void|create|update|edit|modify|drop|select\s+\*|insert|retry\s+(?:the\s+)?payment|charge|repay|ship|fulfill|deliver)\b/i;

const DISALLOWED_DOMAIN_PATTERN =
  /\b(customers?|emails?|invoices?|returns?|margin|profit|cost|inventory|stock|categories?|brands?)\b/i;

const REFERENTIAL_SIGNAL_PATTERN =
  /\b(ones?|them|those|these|it|that\s+order|this\s+order|(?:the\s+)?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))\s+(?:one|order|item|product|result))\b/i;

const PAYMENT_SIGNAL_PATTERN =
  /\b(payments?|payment\s+attempts?|payment\s+failures?|failed\s+payments?|retried|retries|voided|gateway|response\s+codes?|avs|cvv|unpaid)\b/i;

const ORDINAL_WORDS: Record<string, number> = {
  first: 0,
  '1st': 0,
  second: 1,
  '2nd': 1,
  third: 2,
  '3rd': 2,
  fourth: 3,
  '4th': 3,
  fifth: 4,
  '5th': 4,
  sixth: 5,
  '6th': 5,
  seventh: 6,
  '7th': 6,
  eighth: 7,
  '8th': 7,
  ninth: 8,
  '9th': 8,
  tenth: 9,
  '10th': 9,
};

export type FollowUpResolutionResult =
  | {
      outcome: 'standalone_intent';
      action: IntentAction;
      clearPendingClarification: boolean;
    }
  | {
      outcome: 'resolved_followup';
      action: IntentAction;
      clearPendingClarification: boolean;
    }
  | {
      outcome: 'clarification_required';
      action: ClarificationAction;
    }
  | {
      outcome: 'unsupported_intent';
      reason: string;
    };

export interface FollowUpResolveInput {
  prompt: string;
  principal: VerifiedUserPrincipal;
  context: ConversationContext | null;
  standaloneResult: { ok: true; action: IntentAction } | { ok: false; error: unknown };
  storeCurrency?: string;
  activeTrack?: ExplicitInvestigationTrack | null;
}

export class FollowUpResolver {
  resolve(input: FollowUpResolveInput): FollowUpResolutionResult {
    const normalized = input.prompt.trim().replace(/\s+/g, ' ');

    // 1. Always reject unsupported mutations and disallowed domains first.
    const isAllowedStandaloneMutationOrDeliveryClarification =
      input.standaloneResult.ok &&
      (input.standaloneResult.action.intent === 'propose_action' ||
        input.standaloneResult.action.intent === 'execute_workflow' ||
        (input.standaloneResult.action.intent === 'clarification_required' &&
          (input.standaloneResult.action.code === 'ambiguous_order_investigation' ||
            input.standaloneResult.action.missing_fields.includes('investigation_track'))));
    if (
      !normalized ||
      (!isAllowedStandaloneMutationOrDeliveryClarification && DISALLOWED_MUTATION_PATTERN.test(normalized)) ||
      DISALLOWED_DOMAIN_PATTERN.test(normalized)
    ) {
      return {
        outcome: 'unsupported_intent',
        reason:
          "I can't help with that request yet. Try asking about products, orders, payments, or fulfillment.",
      };
    }

    // 2. Complete, unambiguous standalone intent takes precedence unless prompt has explicit anaphora/ordinal references.
    const hasReferentialSignal = REFERENTIAL_SIGNAL_PATTERN.test(normalized);
    if (
      input.standaloneResult.ok &&
      input.standaloneResult.action.intent !== 'clarification_required' &&
      !(hasReferentialSignal && input.context)
    ) {
      return {
        outcome: 'standalone_intent',
        action: input.standaloneResult.action,
        clearPendingClarification: true,
      };
    }

    // 3. Resume pending clarification if present.
    if (input.context?.pendingClarification) {
      const resumed = this.resolvePendingClarification(
        normalized,
        input.context,
        input.storeCurrency
      );
      if (resumed) {
        return resumed;
      }
    }

    // 4. Context-dependent follow-up resolution.
    if (!input.context) {
      if (
        hasReferentialSignal ||
        this.looksLikeEllipticalFollowUp(normalized)
      ) {
        return {
          outcome: 'clarification_required',
          action: this.buildMissingContextClarification(),
        };
      }
      if (input.standaloneResult.ok && input.standaloneResult.action.intent === 'clarification_required') {
        return {
          outcome: 'clarification_required',
          action: input.standaloneResult.action,
        };
      }
      return {
        outcome: 'unsupported_intent',
        reason:
          'I need a little more detail to answer that. Try asking a complete question about products, orders, payments, or fulfillment.',
      };
    }

    // 4a. Ordinal or singular pronoun reference ("first one", "second order", "it", "that order").
    const ordinalIndex = this.extractOrdinalIndex(normalized);
    const isSingularPronoun = /\b(it|that\s+order|this\s+order)\b/i.test(normalized);
    if (ordinalIndex !== null || isSingularPronoun) {
      return this.resolveEntityReference(
        normalized,
        input.context,
        ordinalIndex,
        input.storeCurrency
      );
    }

    // 4b. Order amount filter refinement ("Which ones are above ₹5,000?", "Under $100").
    const amountConstraint = this.extractAmountConstraint(normalized);
    if (amountConstraint) {
      return this.resolveOrderAmountRefinement(
        input.context,
        amountConstraint,
        input.storeCurrency
      );
    }

    // 4c. Product ranking refinement ("What about by revenue?", "By units sold", "Sort by price").
    if (this.looksLikeRankingRefinement(normalized)) {
      return this.resolveProductRankingRefinement(
        normalized,
        input.context,
        input.storeCurrency
      );
    }

    if (input.standaloneResult.ok && input.standaloneResult.action.intent === 'clarification_required') {
      return {
        outcome: 'clarification_required',
        action: input.standaloneResult.action,
      };
    }

    if (hasReferentialSignal) {
      return {
        outcome: 'clarification_required',
        action: this.buildAmbiguousFollowUpClarification(),
      };
    }

    return {
      outcome: 'unsupported_intent',
      reason:
        "I couldn't connect that follow-up to the previous results. Try specifying a price filter, ranking metric, or item number.",
    };
  }

  private resolvePendingClarification(
    normalized: string,
    context: ConversationContext,
    storeCurrency?: string
  ): FollowUpResolutionResult | null {
    const pending = context.pendingClarification;
    if (!pending) return null;

    if (pending.code === 'missing_product_comparison_criterion') {
      const criterion = this.extractProductCriterion(normalized);
      if (criterion) {
        const priorProductTurn = this.findLatestTurnByIntent(context.turns, 'compare_top_products');
        const priorParams = priorProductTurn?.normalizedParams ?? {};
        const action = CompareTopProductsActionSchema.parse({
          intent: 'compare_top_products',
          limit: typeof priorParams.limit === 'number' ? priorParams.limit : 3,
          timePreset: (priorParams.timePreset as TimePreset | undefined) ?? 'month_to_date',
          currency:
            typeof priorParams.currency === 'string' ? priorParams.currency : storeCurrency,
          metrics: ['revenue', 'units_sold', 'price'],
          sortBy: criterion.sortBy,
          sortDirection: criterion.sortDirection,
        });
        return {
          outcome: 'resolved_followup',
          action,
          clearPendingClarification: true,
        };
      }

      if (/\b(best|top|overview|summary|popular|good)\b/i.test(normalized)) {
        return {
          outcome: 'clarification_required',
          action: pending.originalAction,
        };
      }

      return {
        outcome: 'clarification_required',
        action: ClarificationActionSchema.parse({
          intent: 'clarification_required',
          status: 'clarification_required',
          code: 'missing_product_comparison_criterion',
          question:
            'That criterion is not supported. Please choose revenue, units sold, or price.',
          missing_fields: ['ranking_criterion'],
          possible_interpretations: pending.possibleInterpretations,
          suggested_prompts: ['Revenue', 'Units sold', 'By price'],
        }),
      };
    }

    return null;
  }

  private resolveEntityReference(
    normalized: string,
    context: ConversationContext,
    ordinalIndex: number | null,
    storeCurrency?: string
  ): FollowUpResolutionResult {
    const targetTurn = this.findLatestEntityTurn(context.turns);
    if (!targetTurn || targetTurn.entityRefs.length === 0) {
      return {
        outcome: 'clarification_required',
        action: ClarificationActionSchema.parse({
          intent: 'clarification_required',
          status: 'clarification_required',
          code: 'ambiguous_intent',
          question: 'There are no previous items in this conversation to reference. Which order or product would you like to inspect?',
          missing_fields: ['order_identifier'],
          possible_interpretations: [],
          suggested_prompts: ['Show me unfulfilled orders', 'Investigate failed payments'],
        }),
      };
    }

    let resolvedIndex = ordinalIndex;
    if (resolvedIndex === null) {
      if (targetTurn.entityRefs.length > 1) {
        return {
          outcome: 'clarification_required',
          action: ClarificationActionSchema.parse({
            intent: 'clarification_required',
            status: 'clarification_required',
            code: 'ambiguous_intent',
            question: `Multiple items (${targetTurn.entityRefs.length}) were returned previously. Which one do you mean (for example, "the first one" or a specific order number)?`,
            missing_fields: ['target_ordinal'],
            possible_interpretations: [],
            suggested_prompts: ['Check the first one', 'Check the second one'],
          }),
        };
      }
      resolvedIndex = 0;
    }

    if (resolvedIndex < 0 || resolvedIndex >= targetTurn.entityRefs.length) {
      const truncatedNote = targetTurn.coverage?.refsTruncated
        ? ` Only the first ${targetTurn.entityRefs.length} references were retained because the previous result was truncated.`
        : '';
      return {
        outcome: 'clarification_required',
        action: ClarificationActionSchema.parse({
          intent: 'clarification_required',
          status: 'clarification_required',
          code: 'missing_required_parameter',
          question: `Item #${resolvedIndex + 1} is out of range (only ${targetTurn.entityRefs.length} item(s) available).${truncatedNote} Please choose an item within range or specify an order number.`,
          missing_fields: ['order_identifier'],
          possible_interpretations: [],
          suggested_prompts: ['Check the first one', 'Investigate order R1072'],
        }),
      };
    }

    const ref = targetTurn.entityRefs[resolvedIndex];
    if (!ref || ref.turnId !== targetTurn.turnId || ref.ordinal !== resolvedIndex) {
      return {
        outcome: 'clarification_required',
        action: this.buildAmbiguousFollowUpClarification(),
      };
    }

    if (ref.kind === 'product') {
      return {
        outcome: 'clarification_required',
        action: ClarificationActionSchema.parse({
          intent: 'clarification_required',
          status: 'clarification_required',
          code: 'ambiguous_intent',
          question: `Product "${ref.name}" was #${resolvedIndex + 1} in the previous comparison. Product detail lookup is not supported; you can re-rank products by revenue, units sold, or price.`,
          missing_fields: ['ranking_criterion'],
          possible_interpretations: [],
          suggested_prompts: ['What about by revenue?', 'What about by units sold?'],
        }),
      };
    }

    const wantsPayment =
      PAYMENT_SIGNAL_PATTERN.test(normalized) || targetTurn.resultType === 'investigate_payments';

    if (wantsPayment) {
      const action = InvestigatePaymentsActionSchema.parse({
        intent: 'investigate_payments',
        mode: 'order_lookup',
        orderIdentifier: ref.orderNumber,
        currency: ref.currency ?? storeCurrency,
      });
      return {
        outcome: 'resolved_followup',
        action,
        clearPendingClarification: true,
      };
    }

    const action = InvestigateOrdersActionSchema.parse({
      intent: 'investigate_orders',
      mode: 'order_lookup',
      orderIdentifier: ref.orderNumber,
      currency: ref.currency ?? storeCurrency,
    });
    return {
      outcome: 'resolved_followup',
      action,
      clearPendingClarification: true,
    };
  }

  private resolveOrderAmountRefinement(
    context: ConversationContext,
    amountConstraint: { minTotal?: number; maxTotal?: number; currency?: string },
    storeCurrency?: string
  ): FollowUpResolutionResult {
    const orderTurn = this.findLatestTurnByIntent(context.turns, 'investigate_orders');
    if (!orderTurn || orderTurn.normalizedParams.mode !== 'filter_orders') {
      return {
        outcome: 'clarification_required',
        action: ClarificationActionSchema.parse({
          intent: 'clarification_required',
          status: 'clarification_required',
          code: 'missing_required_parameter',
          question:
            'Which order set should this amount filter apply to (for example, unfulfilled orders or canceled orders)?',
          missing_fields: ['order_filter'],
          possible_interpretations: [],
          suggested_prompts: ['Show me unfulfilled orders', 'Show me canceled orders'],
        }),
      };
    }

    const expectedCurrency =
      (typeof orderTurn.normalizedParams.currency === 'string'
        ? orderTurn.normalizedParams.currency
        : undefined) ?? storeCurrency;

    if (
      amountConstraint.currency &&
      expectedCurrency &&
      amountConstraint.currency !== expectedCurrency
    ) {
      return {
        outcome: 'clarification_required',
        action: ClarificationActionSchema.parse({
          intent: 'clarification_required',
          status: 'clarification_required',
          code: 'missing_required_parameter',
          question: `The active store currency is ${expectedCurrency}, not ${amountConstraint.currency}. Please restate the amount in ${expectedCurrency}.`,
          missing_fields: ['currency'],
          possible_interpretations: [],
          suggested_prompts: [`Which ones are above ${expectedCurrency} 5000?`],
        }),
      };
    }

    const action = InvestigateFilterOrdersSchema.parse({
      intent: 'investigate_orders',
      mode: 'filter_orders',
      filter: orderTurn.normalizedParams.filter as OrderFilterType,
      timePreset: (orderTurn.normalizedParams.timePreset as TimePreset | undefined) ?? 'month_to_date',
      limit: typeof orderTurn.normalizedParams.limit === 'number' ? orderTurn.normalizedParams.limit : 20,
      ...(amountConstraint.minTotal !== undefined ? { minTotal: amountConstraint.minTotal } : {}),
      ...(amountConstraint.maxTotal !== undefined ? { maxTotal: amountConstraint.maxTotal } : {}),
      ...(expectedCurrency ? { currency: expectedCurrency } : {}),
    });

    return {
      outcome: 'resolved_followup',
      action,
      clearPendingClarification: true,
    };
  }

  private resolveProductRankingRefinement(
    normalized: string,
    context: ConversationContext,
    storeCurrency?: string
  ): FollowUpResolutionResult {
    const productTurn = this.findLatestTurnByIntent(context.turns, 'compare_top_products');
    if (!productTurn) {
      return {
        outcome: 'clarification_required',
        action: this.buildMissingContextClarification(),
      };
    }

    const criterion = this.extractProductCriterion(normalized);
    if (!criterion) {
      return {
        outcome: 'clarification_required',
        action: ClarificationActionSchema.parse({
          intent: 'clarification_required',
          status: 'clarification_required',
          code: 'missing_product_comparison_criterion',
          question:
            'That ranking criterion is not supported. Would you like to rank products by revenue, units sold, or price?',
          missing_fields: ['ranking_criterion'],
          possible_interpretations: [],
          suggested_prompts: ['What about by revenue?', 'What about by units sold?', 'By price'],
        }),
      };
    }

    const priorParams = productTurn.normalizedParams;
    const action = CompareTopProductsActionSchema.parse({
      intent: 'compare_top_products',
      limit: typeof priorParams.limit === 'number' ? priorParams.limit : 3,
      timePreset: (priorParams.timePreset as TimePreset | undefined) ?? 'month_to_date',
      currency:
        typeof priorParams.currency === 'string' ? priorParams.currency : storeCurrency,
      metrics: ['revenue', 'units_sold', 'price'],
      sortBy: criterion.sortBy,
      sortDirection: criterion.sortDirection,
    });

    return {
      outcome: 'resolved_followup',
      action,
      clearPendingClarification: true,
    };
  }

  private findLatestTurnByIntent(
    turns: ConversationTurn[],
    intent: ConversationTurn['intent']
  ): ConversationTurn | null {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i]?.intent === intent) {
        return turns[i]!;
      }
    }
    return null;
  }

  private findLatestEntityTurn(turns: ConversationTurn[]): ConversationTurn | null {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (turn && turn.intent !== 'clarification_required' && turn.entityRefs.length > 0) {
        return turn;
      }
    }
    return null;
  }

  private extractOrdinalIndex(prompt: string): number | null {
    const wordMatch = prompt.match(
      /\b(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th|seventh|7th|eighth|8th|ninth|9th|tenth|10th)\b/i
    );
    if (wordMatch?.[1]) {
      return ORDINAL_WORDS[wordMatch[1].toLowerCase()] ?? null;
    }

    const suffixMatch = prompt.match(/\b(\d+)(?:st|nd|rd|th)\b/i);
    if (suffixMatch?.[1]) {
      const idx = Number.parseInt(suffixMatch[1], 10) - 1;
      return Number.isInteger(idx) && idx >= 0 ? idx : null;
    }

    const numMatch = prompt.match(/\b(?:order|item|result|number)\s*#?\s*(\d+)\b/i);
    if (numMatch?.[1]) {
      const idx = Number.parseInt(numMatch[1], 10) - 1;
      return Number.isInteger(idx) && idx >= 0 ? idx : null;
    }

    return null;
  }

  private extractAmountConstraint(
    prompt: string
  ): { minTotal?: number; maxTotal?: number; currency?: string } | null {
    const minMatch = prompt.match(
      /\b(?:above|over|more\s+than|greater\s+than|at\s+least|>=)\s*([₹$€£]|INR|USD|EUR|GBP)?\s*([\d,]+(?:\.\d+)?)\b/i
    );
    const maxMatch = prompt.match(
      /\b(?:below|under|less\s+than|at\s+most|<=)\s*([₹$€£]|INR|USD|EUR|GBP)?\s*([\d,]+(?:\.\d+)?)\b/i
    );

    if (!minMatch && !maxMatch) return null;

    const match = minMatch ?? maxMatch!;
    const rawNumber = (match[2] ?? '').replace(/,/g, '');
    const amount = Number.parseFloat(rawNumber);
    if (!Number.isFinite(amount) || amount < 0) return null;

    const rawSymbol = match[1]?.toUpperCase();
    const currency =
      rawSymbol === '₹' || rawSymbol === 'INR'
        ? 'INR'
        : rawSymbol === '$' || rawSymbol === 'USD'
          ? 'USD'
          : rawSymbol === '€' || rawSymbol === 'EUR'
            ? 'EUR'
            : rawSymbol === '£' || rawSymbol === 'GBP'
              ? 'GBP'
              : undefined;

    return minMatch ? { minTotal: amount, currency } : { maxTotal: amount, currency };
  }

  private extractProductCriterion(
    prompt: string
  ): { sortBy: ProductSortBy; sortDirection: SortDirection } | null {
    if (/\b(revenue|sales|net\s+sales|gross\s+sales)\b/i.test(prompt)) {
      return { sortBy: 'revenue', sortDirection: 'desc' };
    }
    if (/\b(units(?:\s+sold)?|quantity|quantities|volume)\b/i.test(prompt)) {
      return { sortBy: 'units_sold', sortDirection: 'desc' };
    }
    if (/\b(price|priced|cheapest|priciest|expensive)\b/i.test(prompt)) {
      const asc = /\b(cheapest|lowest)\b/i.test(prompt);
      return { sortBy: 'price', sortDirection: asc ? 'asc' : 'desc' };
    }
    return null;
  }

  private looksLikeRankingRefinement(prompt: string): boolean {
    return /\b(what\s+about|how\s+about|sort\s+by|rank\s+by|order\s+by|by\s+\w+|revenue|units|price)\b/i.test(
      prompt
    );
  }

  private looksLikeEllipticalFollowUp(prompt: string): boolean {
    return (
      this.extractAmountConstraint(prompt) !== null ||
      this.extractProductCriterion(prompt) !== null ||
      /^(?:what\s+about|how\s+about|by\s+\w+|sort\s+by|only\s+\w+)/i.test(prompt)
    );
  }

  private buildMissingContextClarification(): ClarificationAction {
    return ClarificationActionSchema.parse({
      intent: 'clarification_required',
      status: 'clarification_required',
      code: 'missing_required_parameter',
      question:
        'Your previous conversation context is missing or expired. Please restate your full question (for example, which orders, payments, or products you want to inspect).',
      missing_fields: ['context'],
      possible_interpretations: [],
      suggested_prompts: [
        'Show me unfulfilled orders',
        'Investigate failed payments',
        'Compare top products by revenue this month',
      ],
    });
  }

  private buildAmbiguousFollowUpClarification(): ClarificationAction {
    return ClarificationActionSchema.parse({
      intent: 'clarification_required',
      status: 'clarification_required',
      code: 'ambiguous_intent',
      question:
        'I could not determine which previous item or filter you are referring to. Please specify an order number or restate your query.',
      missing_fields: ['target_reference'],
      possible_interpretations: [],
      suggested_prompts: ['Check the first one', 'Show me unfulfilled orders'],
    });
  }
}
