import { z } from 'zod';
import { ExplicitInvestigationTrack } from '../context/context.types.js';
import { OperationRegistry } from '../workflows/operation-registry.js';
import { createDefaultOperationRegistry } from '../workflows/operations/fulfillment-plan.operations.js';
import { DeterministicIntentInterpreter } from './deterministic-intent-interpreter.js';
import { IntentInterpreter } from './intent-interpreter.js';
import { IntentActionSchema } from './schemas/intent-action.js';

export const FailedQuerySuggestionSchema = z
  .object({
    label: z.string().min(1).max(80),
    prompt: z.string().min(1).max(200),
  })
  .strict();

export const FailedQuerySuggestionsSchema = z.array(FailedQuerySuggestionSchema).max(3);

export type FailedQuerySuggestion = z.infer<typeof FailedQuerySuggestionSchema>;

export interface GenerateFailedQuerySuggestionsInput {
  prompt: string;
  errorCode: string;
  statusCode: number;
  track?: ExplicitInvestigationTrack | null;
  authMode: 'user_jwt' | 'service';
  permissionKeys?: string[];
  operationRegistry?: OperationRegistry;
  interpreter?: IntentInterpreter;
}

const SENSITIVE_OR_UNSUPPORTED_DOMAIN_PATTERN =
  /\b(customers?|emails?|invoices?|returns?|margin|profit|cost|inventory|stock|categories?|brands?|passwords?|tokens?|secrets?|keys?)\b/i;

const DESTRUCTIVE_MUTATION_PATTERN =
  /\b(delete|remove|drop|select\s+\*|insert|create\s+(?!refund)|update|edit|modify|void|charge|repay|retry\s+(?:the\s+)?payment)\b/i;

const CONTROLLED_ACTION_VERB_PATTERN =
  /\b(fulfill|ship|deliver|capture|cancel|refund)\b/i;

const ORDER_ID_PATTERN = /\b(R\d+|or_[A-Za-z0-9]+)\b/i;

const PRODUCT_DOMAIN_PATTERN =
  /\b(products?|items?|best[- ]?sellers?|revenue|units|price|selling|ranking|top|bottom|performing|underperforming|slow[- ]?moving)\b/i;

const PAYMENT_DOMAIN_PATTERN =
  /\b(payments?|payment\s+attempts?|payment\s+failures?|retried|retries|voided|gateway|declined|rejected|bounced|unpaid|avs|cvv)\b/i;

const FULFILLMENT_DOMAIN_PATTERN =
  /\b(unfulfilled|awaiting\s+(?:shipment|dispatch)|fulfillment\s+plan|prioritize\s+(?:unfulfilled\s+)?orders|not\s+(?:yet\s+)?dispatched|not\s+(?:yet\s+)?fulfilled|shipments?)\b/i;

const ORDER_DOMAIN_PATTERN =
  /\b(orders?|canceled|cancelled|fulfillments?|fulfilled|shipped|R\d+|or_[A-Za-z0-9]+)\b/i;

function hasPermission(permissionKeys: string[] | undefined, required: string[]): boolean {
  if (!permissionKeys) return true;
  return required.every((perm) => permissionKeys.includes(perm));
}

function detectSuggestionDomain(
  prompt: string,
  track?: ExplicitInvestigationTrack | null
): ExplicitInvestigationTrack | null {
  if (track) {
    return track;
  }
  if (PAYMENT_DOMAIN_PATTERN.test(prompt)) return 'payments';
  if (FULFILLMENT_DOMAIN_PATTERN.test(prompt)) return 'fulfillment';
  if (PRODUCT_DOMAIN_PATTERN.test(prompt)) return 'products';
  if (ORDER_DOMAIN_PATTERN.test(prompt)) return 'orders';
  return null;
}

export function generateFailedQuerySuggestions(
  input: GenerateFailedQuerySuggestionsInput
): FailedQuerySuggestion[] {
  const normalized = input.prompt.trim().replace(/\s+/g, ' ');
  if (!normalized) return [];

  // Never suggest on timeouts/uncertain upstream errors, 401 unauthenticated, or 404 expired context.
  if (input.statusCode >= 500 || input.statusCode === 401 || input.statusCode === 404) {
    return [];
  }

  // Never suggest for sensitive or unsupported business domains.
  if (SENSITIVE_OR_UNSUPPORTED_DOMAIN_PATTERN.test(normalized)) {
    return [];
  }

  // Never suggest on destructive or unsupported mutations.
  if (DESTRUCTIVE_MUTATION_PATTERN.test(normalized)) {
    return [];
  }

  const registry = input.operationRegistry ?? createDefaultOperationRegistry();
  const interpreter = input.interpreter ?? new DeterministicIntentInterpreter();

  // For authorization errors without known permission keys, do not guess accessible operations.
  if (input.statusCode === 403 && !input.permissionKeys) {
    return [];
  }

  const canReadProducts =
    input.authMode === 'service'
      ? true
      : hasPermission(input.permissionKeys, ['read_reports']);
  const canReadOrders =
    input.authMode === 'user_jwt' && hasPermission(input.permissionKeys, ['read_orders']);

  const candidates: FailedQuerySuggestion[] = [];

  // Controlled-action precondition/execution failures or mutation attempts:
  // only offer strictly read-only inspection for an explicit order ID if authorized.
  if (
    input.errorCode === 'action_precondition_failed' ||
    input.errorCode === 'action_execution_failed' ||
    CONTROLLED_ACTION_VERB_PATTERN.test(normalized)
  ) {
    const orderMatch = normalized.match(ORDER_ID_PATTERN);
    if (orderMatch?.[1] && canReadOrders) {
      const orderId = orderMatch[1].toUpperCase().startsWith('R')
        ? orderMatch[1].toUpperCase()
        : orderMatch[1];
      if (/\b(capture|refund|payment)\b/i.test(normalized)) {
        candidates.push(
          {
            label: `Check payment status for ${orderId}`,
            prompt: `Investigate payments for order ${orderId}`,
          },
          {
            label: `View order ${orderId} details`,
            prompt: `Show me order ${orderId}`,
          }
        );
      } else {
        candidates.push(
          {
            label: `View order ${orderId} details`,
            prompt: `Show me order ${orderId}`,
          },
          {
            label: `Check payment status for ${orderId}`,
            prompt: `Investigate payments for order ${orderId}`,
          }
        );
      }
    } else {
      return [];
    }
  } else {
    const domain = detectSuggestionDomain(normalized, input.track);
    if (!domain) {
      return [];
    }

    if (input.authMode === 'service' && domain !== 'products') {
      if (!canReadProducts) return [];
      candidates.push({
        label: 'Compare top products this month',
        prompt: 'Compare the three best-selling products this month by revenue, units sold and price',
      });
    } else {
      switch (domain) {
        case 'products':
          if (canReadProducts) {
            candidates.push(
              {
                label: 'Compare top 3 products this month',
                prompt:
                  'Compare the three best-selling products this month by revenue, units sold and price',
              },
              {
                label: 'Top products by units sold',
                prompt: 'Which products sold the most units this month?',
              },
              {
                label: 'Slow-moving products this month',
                prompt: 'Which products are underperforming this month?',
              }
            );
          }
          break;

        case 'orders':
          if (canReadOrders) {
            candidates.push(
              {
                label: 'Summarize order activity this month',
                prompt: "Summarize this month's order activity",
              },
              {
                label: 'View unfulfilled orders',
                prompt: 'Show unfulfilled orders this month',
              },
              {
                label: 'View canceled orders',
                prompt: 'Show canceled orders this month',
              }
            );
          }
          break;

        case 'payments':
          if (canReadOrders) {
            candidates.push(
              {
                label: 'Failed or retried payments',
                prompt: 'Show orders with failed or retried payments this month',
              },
              {
                label: 'Payment outcomes summary',
                prompt: 'Summarize payment outcomes this month',
              }
            );
          }
          break;

        case 'fulfillment':
          if (canReadOrders) {
            candidates.push(
              {
                label: 'Orders awaiting shipment',
                prompt: 'Show orders awaiting shipment this month',
              },
              {
                label: 'Unfulfilled orders this month',
                prompt: 'Show unfulfilled orders this month',
              }
            );
            const planOp = registry.get('fulfillment.prioritize_plan');
            if (
              planOp &&
              planOp.kind !== 'write' &&
              hasPermission(input.permissionKeys, planOp.requiredPermissions)
            ) {
              candidates.push({
                label: 'Prioritized fulfillment plan',
                prompt: 'Create a prioritized fulfillment plan for unfulfilled orders this month',
              });
            }
          }
          break;
      }
    }
  }

  const normalizedOriginal = normalized.toLowerCase();
  const validated: FailedQuerySuggestion[] = [];

  for (const candidate of candidates) {
    if (validated.length >= 3) break;
    if (candidate.prompt.trim().toLowerCase() === normalizedOriginal) continue;

    try {
      const action = interpreter.interpret(
        candidate.prompt,
        input.track ? { track: input.track } : undefined
      );
      const parsed = IntentActionSchema.safeParse(action);
      if (
        !parsed.success ||
        parsed.data.intent === 'propose_action' ||
        parsed.data.intent === 'clarification_required'
      ) {
        continue;
      }
      validated.push(candidate);
    } catch {
      continue;
    }
  }

  return FailedQuerySuggestionsSchema.parse(validated);
}
