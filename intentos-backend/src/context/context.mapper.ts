import { IntentAction } from '../intents/schemas/intent-action.js';
import { IntentOSResponse, ResponseContextMetadata } from '../types/intent.js';
import {
  AppendTurnInput,
  ContextActiveSubject,
  ConversationContext,
  ExplicitInvestigationTrack,
  NewContextEntityRef,
} from './context.types.js';

function inferClarificationBaseIntent(code: string): ContextActiveSubject | null {
  switch (code) {
    case 'missing_product_comparison_criterion':
      return 'compare_top_products';
    case 'ambiguous_order_investigation':
      return 'investigate_orders';
    default:
      return null;
  }
}

export function toResponseContextMetadata(context: ConversationContext): ResponseContextMetadata {
  return {
    context_id: context.contextId,
    expires_at: new Date(context.expiresAt).toISOString(),
    turn_count: context.turnCount,
    active_subject: context.activeSubject,
    active_track: context.activeTrack ?? null,
  };
}

export function toAppendTurnInput(
  action: IntentAction,
  response: IntentOSResponse,
  activeTrack?: ExplicitInvestigationTrack | null
): AppendTurnInput {
  const baseInput = buildAppendTurnInput(action, response);
  return activeTrack !== undefined ? { ...baseInput, activeTrack } : baseInput;
}

function buildAppendTurnInput(
  action: IntentAction,
  response: IntentOSResponse
): AppendTurnInput {
  switch (response.intent) {
    case 'compare_top_products': {
      const entityRefs: NewContextEntityRef[] = response.products.map((product) => ({
        kind: 'product',
        resultType: 'compare_top_products',
        productId: product.product_id,
        name: product.name,
        rank: product.rank,
        netRevenue: product.net_revenue.amount,
        unitsSold: product.units_sold,
        retailPrice: product.retail_price.amount,
        currency: product.net_revenue.currency,
      }));
      return {
        intent: 'compare_top_products',
        normalizedParams:
          action.intent === 'compare_top_products'
            ? {
                limit: action.limit,
                timePreset: action.timePreset,
                sortBy: action.sortBy,
                sortDirection: action.sortDirection,
                currency: response.currency,
              }
            : { currency: response.currency },
        resultType: 'compare_top_products',
        entityRefs,
        resultOrdering: response.products.map((p) => p.product_id),
        pendingClarification: null,
      };
    }

    case 'investigate_orders': {
      const entityRefs: NewContextEntityRef[] = response.orders.map((order) => ({
        kind: 'order',
        resultType: 'investigate_orders',
        orderNumber: order.order_number,
        orderStatus: order.order_status,
        paymentStatus: order.payment_status,
        fulfillmentStatus: order.fulfillment_status,
        total: order.total,
        currency: order.currency,
      }));
      return {
        intent: 'investigate_orders',
        normalizedParams:
          action.intent === 'investigate_orders'
            ? {
                mode: action.mode,
                ...(action.mode === 'order_lookup' ? { orderIdentifier: action.orderIdentifier } : {}),
                ...(action.mode === 'filter_orders'
                  ? {
                      filter: action.filter,
                      timePreset: action.timePreset,
                      limit: action.limit,
                      ...(action.minTotal !== undefined ? { minTotal: action.minTotal } : {}),
                      ...(action.maxTotal !== undefined ? { maxTotal: action.maxTotal } : {}),
                    }
                  : {}),
                ...(action.mode === 'order_summary' ? { timePreset: action.timePreset } : {}),
                currency: response.currency,
              }
            : { mode: response.mode, filter: response.filter, currency: response.currency },
        resultType: 'investigate_orders',
        entityRefs,
        resultOrdering: response.orders.map((o) => o.order_number),
        coverage: {
          completeness: response.coverage.completeness,
          truncated: response.coverage.truncated,
          rawScanned: response.coverage.raw_scanned,
          ordersScanned: response.coverage.orders_scanned,
          totalMatchingOrders: response.coverage.total_matching_orders,
          totalResultCount: response.orders.length,
        },
        pendingClarification: null,
      };
    }

    case 'investigate_payments': {
      const entityRefs: NewContextEntityRef[] = response.orders.map((order) => ({
        kind: 'payment_investigation',
        resultType: 'investigate_payments',
        orderNumber: order.order_number,
        orderStatus: order.order_status,
        paymentStatus: order.payment_status,
        outcome: order.outcome,
        total: order.total,
        currency: order.currency,
        attemptsCount: order.attempts_count,
      }));
      return {
        intent: 'investigate_payments',
        normalizedParams:
          action.intent === 'investigate_payments'
            ? {
                mode: action.mode,
                ...(action.mode === 'order_lookup'
                  ? { orderIdentifier: action.orderIdentifier }
                  : { timePreset: action.timePreset }),
                currency: response.currency,
              }
            : { mode: response.mode, currency: response.currency },
        resultType: 'investigate_payments',
        entityRefs,
        resultOrdering: response.orders.map((o) => o.order_number),
        coverage: {
          completeness: response.coverage.completeness,
          truncated: response.coverage.truncated,
          rawScanned: response.coverage.raw_scanned,
          ordersScanned: response.coverage.orders_scanned,
          totalMatchingOrders: response.coverage.total_matching_orders,
          totalResultCount: response.orders.length,
        },
        pendingClarification: null,
      };
    }

    case 'execute_workflow': {
      const planItems =
        response.result &&
        typeof response.result === 'object' &&
        Array.isArray((response.result as { plan_items?: unknown[] }).plan_items)
          ? ((response.result as { plan_items: Array<{
              order_number?: string;
              total?: number;
              currency?: string;
              payment_readiness?: string;
              stock_status?: string;
            }> }).plan_items)
          : [];

      const entityRefs: NewContextEntityRef[] = planItems
        .filter((item): item is typeof item & { order_number: string } => typeof item.order_number === 'string')
        .map((item) => ({
          kind: 'workflow_result',
          resultType: 'execute_workflow',
          workflowRunId: response.workflow_run_id,
          workflowType: response.workflow_type,
          orderNumber: item.order_number,
          total: item.total,
          currency: item.currency,
          paymentReadiness: item.payment_readiness,
          stockStatus: item.stock_status,
        }));

      return {
        intent: 'execute_workflow',
        normalizedParams:
          action.intent === 'execute_workflow'
            ? {
                workflowType: action.workflowType,
                timePreset: action.timePreset,
                minOrderTotal: action.minOrderTotal,
                currency: response.currency,
              }
            : { workflow_type: response.workflow_type, currency: response.currency },
        resultType: 'execute_workflow',
        entityRefs,
        resultOrdering: entityRefs.map((ref) =>
          ref.kind === 'workflow_result' ? ref.orderNumber : ''
        ).filter(Boolean),
        pendingClarification: null,
      };
    }

    case 'action_preview': {
      return {
        intent: 'action_preview',
        normalizedParams: {
          action_id: response.action_id,
          action_type: response.action_type,
          order_number: response.target.order_number,
        },
        resultType: 'action_preview',
        entityRefs: [],
        resultOrdering: [response.target.order_number],
        pendingClarification: null,
      };
    }

    case 'action_execution': {
      return {
        intent: 'action_execution',
        normalizedParams: {
          action_id: response.action_id,
          action_type: response.action_type,
          status: response.status,
          order_number: response.target.order_number,
        },
        resultType: 'action_execution',
        entityRefs: [],
        resultOrdering: [response.target.order_number],
        pendingClarification: null,
      };
    }

    case 'clarification_required': {
      if (action.intent !== 'clarification_required') {
        throw new Error('Expected clarification_required action');
      }
      return {
        intent: 'clarification_required',
        normalizedParams: {
          code: response.code,
          missing_fields: response.missing_fields,
        },
        resultType: 'clarification_required',
        entityRefs: [],
        resultOrdering: [],
        pendingClarification: {
          code: response.code,
          originalAction: action,
          baseIntent: inferClarificationBaseIntent(response.code),
          missingFields: [...response.missing_fields],
          possibleInterpretations: [...response.possible_interpretations],
        },
      };
    }
  }
}
