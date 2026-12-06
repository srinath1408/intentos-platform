import { isUncertainSpreeWriteError, SpreeClient, SpreeRequestAuth } from '../clients/spree-client.js';
import { AppError, UnauthorizedError } from '../config/env.js';
import { parseMoney, resolveStoreCurrency, roundCurrency } from '../domain/money.js';
import { normalizeStoreTimezone } from '../domain/time-range.js';
import { ProposeActionIntent } from '../intents/schemas/controlled-action.schema.js';
import { IntentOsAuthContext } from '../middleware/auth.js';
import { VerifiedUserPrincipal } from '../types/auth.js';
import {
  ActionExecutionResponse,
  ActionPreviewResponse,
  ControlledActionPreconditionCheck,
  ControlledActionTarget,
  WorkflowStepResult,
} from '../types/intent.js';
import { SpreeFulfillment, SpreeMe, SpreeOrder, SpreePayment, SpreeRefund, SpreeStore } from '../types/spree.js';
import { createControlledActionOperationRegistry } from '../workflows/operations/controlled-action.operations.js';
import {
  ControlledActionStatus,
  ControlledActionType,
  SqliteWorkflowActionStore,
  StoredWorkflowActionRecord,
} from '../workflows/workflow-action.store.js';

export interface PublicActionHistoryItem {
  action_id: string;
  context_id: string | null;
  action_type: ControlledActionType;
  status: ControlledActionStatus;
  preview: Record<string, unknown>;
  before_state: Record<string, unknown>;
  after_state: Record<string, unknown> | null;
  steps: WorkflowStepResult[] | null;
  workflow_run_id: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  expires_at: string;
  confirmed_at: string | null;
  completed_at: string | null;
}

function toPublicActionHistoryItem(record: StoredWorkflowActionRecord): PublicActionHistoryItem {
  return {
    action_id: record.actionId,
    context_id: record.contextId,
    action_type: record.actionType,
    status: record.status,
    preview: record.preview,
    before_state: record.beforeState,
    after_state: record.afterState,
    steps: record.steps,
    workflow_run_id: record.workflowRunId,
    error_code: record.errorCode,
    error_message: record.errorMessage,
    created_at: new Date(record.createdAt).toISOString(),
    expires_at: new Date(record.expiresAt).toISOString(),
    confirmed_at: record.confirmedAt !== null ? new Date(record.confirmedAt).toISOString() : null,
    completed_at: record.completedAt !== null ? new Date(record.completedAt).toISOString() : null,
  };
}
import { WorkflowEngine, WorkflowStepDefinition } from '../workflows/workflow-engine.js';
import { WorkflowHistoryStore } from '../workflows/workflow-history.js';

const ACTION_REQUIRED_PERMISSIONS: Record<ControlledActionType, string[]> = {
  fulfill_order: ['write_fulfillments'],
  capture_payment: ['write_payments'],
  cancel_order: ['write_orders'],
  create_refund: ['write_refunds'],
};

interface EvaluatedActionPlan {
  target: ControlledActionTarget;
  canonicalPayload: Record<string, unknown>;
  beforeState: Record<string, unknown>;
  proposedChanges: ActionPreviewResponse['proposed_changes'];
  businessRules: ControlledActionPreconditionCheck[];
  steps: WorkflowStepDefinition[];
}

function checkPreliminaryPermissions(
  me: SpreeMe | undefined,
  requiredPermissions: string[]
): ActionPreviewResponse['preconditions']['preliminary_permission_check'] {
  const keys = me?.permission_keys;
  if (!Array.isArray(keys)) {
    return {
      checked: false,
      allowed: true,
      required_permissions: requiredPermissions,
      missing_permissions: [],
      note: 'Spree /api/v3/admin/me did not enumerate permission_keys; Spree will enforce RBAC authoritatively at execution time.',
    };
  }

  const missing = requiredPermissions.filter((perm) => !keys.includes(perm));
  return {
    checked: true,
    allowed: missing.length === 0,
    required_permissions: requiredPermissions,
    missing_permissions: missing,
    note:
      missing.length === 0
        ? 'Preliminary permission_keys check passed; Spree remains authoritative at execution time.'
        : `Preliminary permission_keys check indicates missing permission(s): ${missing.join(', ')}. Spree will reject unauthorized writes.`,
  };
}

function isOrderCanceled(order: SpreeOrder): boolean {
  return order.status.toLowerCase() === 'canceled' || order.status.toLowerCase() === 'cancelled' || Boolean(order.canceled_at);
}

function isFulfillmentShipped(f: SpreeFulfillment): boolean {
  const status = f.status.toLowerCase();
  return status === 'fulfilled' || status === 'shipped' || status === 'delivered' || Boolean(f.fulfilled_at);
}

function isFulfillmentCancelableOrPending(f: SpreeFulfillment): boolean {
  const status = f.status.toLowerCase();
  return status === 'pending' || status === 'ready' || status === 'processing' || status === 'unfulfilled';
}

function getCapturedAmount(payment: SpreePayment): number {
  if (payment.captured_amount !== undefined) {
    return parseMoney(payment.captured_amount);
  }
  return payment.status.toLowerCase() === 'completed' ? parseMoney(payment.amount) : 0;
}

function isPaymentCapturable(payment: SpreePayment): boolean {
  if (payment.can_capture === true) return true;
  if (payment.can_capture === false) return false;
  const status = payment.status.toLowerCase();
  return status === 'pending' || status === 'checkout' || status === 'processing';
}

function buildTargetSummary(
  order: SpreeOrder,
  currency: string,
  extra?: { fulfillment?: SpreeFulfillment | null; payment?: SpreePayment | null }
): ControlledActionTarget {
  return {
    order_id: order.id,
    order_number: order.number,
    order_status: order.status,
    payment_status: order.payment_status ?? null,
    fulfillment_status: order.fulfillment_status ?? null,
    currency,
    total: roundCurrency(parseMoney(order.total), 2),
    fulfillment_id: extra?.fulfillment?.id ?? null,
    fulfillment_number: extra?.fulfillment?.number ?? null,
    payment_id: extra?.payment?.id ?? null,
    payment_number: extra?.payment?.number ?? null,
  };
}

function getExpectedRequestedAmount(
  executionPlan: Record<string, unknown>,
  beforeState: Record<string, unknown>,
  preview: Record<string, unknown>
): number | null {
  if (typeof beforeState.requested_amount === 'number' && Number.isFinite(beforeState.requested_amount)) {
    return beforeState.requested_amount;
  }
  const proposed = preview.proposed_changes as { parameters?: Record<string, unknown> } | undefined;
  const paramAmt = proposed?.parameters?.amount;
  if (typeof paramAmt === 'string' || typeof paramAmt === 'number') {
    const parsed = parseMoney(paramAmt);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const intent = executionPlan.intent as { amount?: number } | undefined;
  if (typeof intent?.amount === 'number' && Number.isFinite(intent.amount) && intent.amount > 0) {
    return intent.amount;
  }
  return null;
}

export class ControlledActionExecutor {
  private readonly engine: WorkflowEngine;

  constructor(
    private readonly spreeClient: SpreeClient,
    private readonly actionStore: SqliteWorkflowActionStore,
    readonly history: WorkflowHistoryStore = new WorkflowHistoryStore()
  ) {
    this.engine = new WorkflowEngine(createControlledActionOperationRegistry(), history);
  }

  private assertUserJwtAuth(authContext: IntentOsAuthContext): { userJwt: string; storeId: string } {
    if (authContext.mode !== 'user_jwt') {
      throw new UnauthorizedError('Authenticated user_jwt mode is required for controlled write actions');
    }
    return {
      userJwt: authContext.userJwt,
      storeId: authContext.storeId,
    };
  }

  private toSpreeAuth(authContext: IntentOsAuthContext): SpreeRequestAuth {
    const { userJwt, storeId } = this.assertUserJwtAuth(authContext);
    return {
      mode: 'user_jwt',
      userJwt,
      storeId,
    };
  }

  private async listAllOrderRefunds(
    auth: SpreeRequestAuth,
    orderId: string
  ): Promise<{ refunds: SpreeRefund[]; truncated: boolean }> {
    const refunds: SpreeRefund[] = [];
    const seenIds = new Set<string>();
    const maxPages = 5;
    const limit = 50;
    let truncated = false;

    for (let page = 1; page <= maxPages; page += 1) {
      const res = await this.spreeClient.listOrderRefunds(auth, orderId, { page, limit });
      for (const refund of res.data) {
        if (!seenIds.has(refund.id)) {
          seenIds.add(refund.id);
          refunds.push(refund);
        }
      }
      const totalPages = res.meta?.pages;
      const hasMore =
        totalPages !== undefined ? page < totalPages : res.data.length === limit;
      if (!hasMore || res.data.length === 0) {
        break;
      }
      if (page === maxPages) {
        truncated = true;
      }
    }

    return { refunds, truncated };
  }

  private async resolveVerifiedUserPrincipal(auth: SpreeRequestAuth): Promise<VerifiedUserPrincipal> {
    if (auth.mode !== 'user_jwt') {
      throw new UnauthorizedError('Authenticated user_jwt mode is required');
    }
    const me = await this.spreeClient.getMe(auth);
    return {
      authMode: 'user_jwt',
      storeId: auth.storeId,
      verifiedUserId: me.user.id,
    };
  }

  private async revalidatePrincipal(auth: SpreeRequestAuth): Promise<{
    store: SpreeStore;
    me: SpreeMe;
    principal: VerifiedUserPrincipal;
  }> {
    const [store, me] = await Promise.all([
      this.spreeClient.getStore(auth),
      this.spreeClient.getMe(auth),
    ]);
    if (auth.mode !== 'user_jwt') {
      throw new UnauthorizedError('Authenticated user_jwt mode is required');
    }
    return {
      store,
      me,
      principal: {
        authMode: 'user_jwt',
        storeId: auth.storeId,
        verifiedUserId: me.user.id,
      },
    };
  }

  private async evaluateActionPlan(
    intent: ProposeActionIntent,
    auth: SpreeRequestAuth,
    storeCurrency: string
  ): Promise<EvaluatedActionPlan> {
    const order = await this.spreeClient.getOrder(auth, intent.orderIdentifier, [
      'payments',
      'fulfillments',
      'items',
    ]);
    const currency = order.currency || storeCurrency;

    switch (intent.actionType) {
      case 'fulfill_order': {
        const fulfillments =
          order.fulfillments ?? (await this.spreeClient.listOrderFulfillments(auth, order.id)).data;
        const payments =
          order.payments ?? (await this.spreeClient.listOrderPayments(auth, order.id)).data;

        const targetFulfillment = intent.fulfillmentId
          ? fulfillments.find((f) => f.id === intent.fulfillmentId || f.number === intent.fulfillmentId)
          : fulfillments.find((f) => !isFulfillmentShipped(f) && f.status.toLowerCase() !== 'canceled');

        const hasPaidPayment =
          (order.payment_status ?? '').toLowerCase() === 'paid' ||
          payments.some((p) => p.status.toLowerCase() === 'completed');

        const rules: ControlledActionPreconditionCheck[] = [
          {
            rule: 'order_not_canceled',
            passed: !isOrderCanceled(order),
            message: isOrderCanceled(order)
              ? `Order ${order.number} is already canceled.`
              : `Order ${order.number} is active (${order.status}).`,
          },
          {
            rule: 'pending_fulfillment_available',
            passed: Boolean(targetFulfillment && isFulfillmentCancelableOrPending(targetFulfillment)),
            message: targetFulfillment
              ? `Fulfillment ${targetFulfillment.number} is in "${targetFulfillment.status}" state.`
              : 'No unshipped fulfillment was found on this order.',
          },
          {
            rule: 'payment_ready',
            passed: hasPaidPayment,
            message: hasPaidPayment
              ? `Order payment status is "${order.payment_status ?? 'completed'}".`
              : `Order ${order.number} does not have a completed payment (payment_status=${order.payment_status ?? 'unknown'}).`,
          },
        ];

        const failedRule = rules.find((r) => !r.passed);
        if (failedRule || !targetFulfillment) {
          throw new AppError(422, 'action_precondition_failed', failedRule?.message ?? 'Order cannot be fulfilled', {
            business_rules: rules,
          });
        }

        const params: Record<string, unknown> = {
          order_id: order.id,
          fulfillment_id: targetFulfillment.id,
          ...(intent.tracking ? { tracking: intent.tracking } : {}),
          ...(intent.trackingCarrier ? { tracking_carrier: intent.trackingCarrier } : {}),
          ...(intent.notifyCustomer !== undefined ? { notify_customer: intent.notifyCustomer } : {}),
        };

        return {
          target: buildTargetSummary(order, currency, { fulfillment: targetFulfillment }),
          canonicalPayload: {
            actionType: 'fulfill_order',
            orderId: order.id,
            fulfillmentId: targetFulfillment.id,
            tracking: intent.tracking ?? null,
            trackingCarrier: intent.trackingCarrier ?? null,
            notifyCustomer: intent.notifyCustomer ?? null,
          },
          beforeState: {
            order_id: order.id,
            order_number: order.number,
            order_status: order.status,
            fulfillment_status: order.fulfillment_status ?? null,
            fulfillment_id: targetFulfillment.id,
            fulfillment_number: targetFulfillment.number,
            fulfillment_item_status: targetFulfillment.status,
            tracking: targetFulfillment.tracking ?? null,
          },
          proposedChanges: {
            summary: `Fulfill/ship fulfillment ${targetFulfillment.number} on order ${order.number}${intent.tracking ? ` (tracking: ${intent.tracking})` : ''}.`,
            operation: 'orders.fulfill_shipment',
            endpoint: `PATCH /api/v3/admin/orders/${order.id}/fulfillments/${targetFulfillment.id}/fulfill`,
            parameters: params,
            financial_impact_warning: null,
          },
          businessRules: rules,
          steps: [
            {
              id: 'fulfill_order_step',
              operation: 'orders.fulfill_shipment',
              dependsOn: [],
              input: {
                orderId: order.id,
                fulfillmentId: targetFulfillment.id,
                ...(intent.tracking ? { tracking: intent.tracking } : {}),
                ...(intent.trackingCarrier ? { trackingCarrier: intent.trackingCarrier } : {}),
                ...(intent.notifyCustomer !== undefined ? { notifyCustomer: intent.notifyCustomer } : {}),
              },
              onError: 'fail',
            },
          ],
        };
      }

      case 'capture_payment': {
        const payments =
          order.payments ?? (await this.spreeClient.listOrderPayments(auth, order.id)).data;
        const targetPayment = intent.paymentId
          ? payments.find((p) => p.id === intent.paymentId || p.number === intent.paymentId)
          : payments.find((p) => isPaymentCapturable(p));

        const maxCapturable = targetPayment
          ? roundCurrency(Math.max(0, parseMoney(targetPayment.amount) - getCapturedAmount(targetPayment)), 2)
          : 0;
        const captureAmount = intent.amount !== undefined ? roundCurrency(intent.amount, 2) : maxCapturable;

        const rules: ControlledActionPreconditionCheck[] = [
          {
            rule: 'order_not_canceled',
            passed: !isOrderCanceled(order),
            message: isOrderCanceled(order)
              ? `Order ${order.number} is canceled.`
              : `Order ${order.number} is active (${order.status}).`,
          },
          {
            rule: 'capturable_payment_available',
            passed: Boolean(targetPayment && isPaymentCapturable(targetPayment) && maxCapturable > 0),
            message: targetPayment
              ? `Payment ${targetPayment.number} (${targetPayment.status}) has ${currency} ${maxCapturable} available to capture.`
              : 'No capturable payment was found on this order.',
          },
          {
            rule: 'valid_capture_amount',
            passed: captureAmount > 0 && captureAmount <= maxCapturable,
            message:
              captureAmount > 0 && captureAmount <= maxCapturable
                ? `Capture amount ${currency} ${captureAmount} is within authorized balance.`
                : `Requested capture amount (${captureAmount}) exceeds available balance (${maxCapturable}).`,
          },
        ];

        const failedRule = rules.find((r) => !r.passed);
        if (failedRule || !targetPayment) {
          throw new AppError(422, 'action_precondition_failed', failedRule?.message ?? 'Payment cannot be captured', {
            business_rules: rules,
          });
        }

        const amountStr = captureAmount.toFixed(2);
        return {
          target: buildTargetSummary(order, currency, { payment: targetPayment }),
          canonicalPayload: {
            actionType: 'capture_payment',
            orderId: order.id,
            paymentId: targetPayment.id,
            amount: amountStr,
          },
          beforeState: {
            order_id: order.id,
            order_number: order.number,
            payment_status: order.payment_status ?? null,
            payment_id: targetPayment.id,
            payment_number: targetPayment.number,
            payment_item_status: targetPayment.status,
            payment_amount: parseMoney(targetPayment.amount),
            captured_amount: getCapturedAmount(targetPayment),
          },
          proposedChanges: {
            summary: `Capture ${currency} ${amountStr} on payment ${targetPayment.number} for order ${order.number}.`,
            operation: 'payments.capture_payment',
            endpoint: `PATCH /api/v3/admin/orders/${order.id}/payments/${targetPayment.id}/capture`,
            parameters: {
              order_id: order.id,
              payment_id: targetPayment.id,
              amount: amountStr,
            },
            financial_impact_warning: `This will capture ${currency} ${amountStr} from the customer's authorized payment.`,
          },
          businessRules: rules,
          steps: [
            {
              id: 'capture_payment_step',
              operation: 'payments.capture_payment',
              dependsOn: [],
              input: {
                orderId: order.id,
                paymentId: targetPayment.id,
                amount: amountStr,
              },
              onError: 'fail',
            },
          ],
        };
      }

      case 'cancel_order': {
        const rules: ControlledActionPreconditionCheck[] = [
          {
            rule: 'order_not_already_canceled',
            passed: !isOrderCanceled(order),
            message: isOrderCanceled(order)
              ? `Order ${order.number} is already canceled.`
              : `Order ${order.number} can be canceled (current status: ${order.status}).`,
          },
        ];

        const failedRule = rules.find((r) => !r.passed);
        if (failedRule) {
          throw new AppError(422, 'action_precondition_failed', failedRule.message, {
            business_rules: rules,
          });
        }

        return {
          target: buildTargetSummary(order, currency),
          canonicalPayload: {
            actionType: 'cancel_order',
            orderId: order.id,
            cancelNote: intent.cancelNote ?? null,
            notifyCustomer: intent.notifyCustomer ?? false,
          },
          beforeState: {
            order_id: order.id,
            order_number: order.number,
            order_status: order.status,
            payment_status: order.payment_status ?? null,
            fulfillment_status: order.fulfillment_status ?? null,
            canceled_at: order.canceled_at ?? null,
          },
          proposedChanges: {
            summary: `Cancel order ${order.number} without issuing any automatic refund.`,
            operation: 'orders.cancel_order',
            endpoint: `PATCH /api/v3/admin/orders/${order.id}/cancel`,
            parameters: {
              order_id: order.id,
              ...(intent.cancelNote ? { cancel_note: intent.cancelNote } : {}),
              notify_customer: intent.notifyCustomer ?? false,
            },
            financial_impact_warning:
              'Order cancellation is kept separate from refunds. No payment will be refunded automatically.',
          },
          businessRules: rules,
          steps: [
            {
              id: 'cancel_order_step',
              operation: 'orders.cancel_order',
              dependsOn: [],
              input: {
                orderId: order.id,
                ...(intent.cancelNote ? { cancelNote: intent.cancelNote } : {}),
                notifyCustomer: intent.notifyCustomer ?? false,
              },
              onError: 'fail',
            },
          ],
        };
      }

      case 'create_refund': {
        const payments =
          order.payments ?? (await this.spreeClient.listOrderPayments(auth, order.id)).data;
        const targetPayment = intent.paymentId
          ? payments.find((p) => p.id === intent.paymentId || p.number === intent.paymentId)
          : payments.find((p) => p.status.toLowerCase() === 'completed' && getCapturedAmount(p) > 0);

        const maxRefundable = targetPayment ? roundCurrency(getCapturedAmount(targetPayment), 2) : 0;
        const refundAmount = intent.amount !== undefined ? roundCurrency(intent.amount, 2) : maxRefundable;

        const rules: ControlledActionPreconditionCheck[] = [
          {
            rule: 'captured_payment_available',
            passed: Boolean(targetPayment && maxRefundable > 0),
            message: targetPayment
              ? `Payment ${targetPayment.number} has ${currency} ${maxRefundable} captured.`
              : 'No completed/captured payment was found to refund on this order.',
          },
          {
            rule: 'valid_refund_amount',
            passed: refundAmount > 0 && refundAmount <= maxRefundable,
            message:
              refundAmount > 0 && refundAmount <= maxRefundable
                ? `Refund amount ${currency} ${refundAmount} is within captured amount.`
                : `Requested refund amount (${refundAmount}) exceeds captured amount (${maxRefundable}).`,
          },
        ];

        const failedRule = rules.find((r) => !r.passed);
        if (failedRule || !targetPayment) {
          throw new AppError(422, 'action_precondition_failed', failedRule?.message ?? 'Refund cannot be created', {
            business_rules: rules,
          });
        }

        const amountStr = refundAmount.toFixed(2);
        const beforeRefunds = await this.listAllOrderRefunds(auth, order.id);
        return {
          target: buildTargetSummary(order, currency, { payment: targetPayment }),
          canonicalPayload: {
            actionType: 'create_refund',
            orderId: order.id,
            paymentId: targetPayment.id,
            amount: amountStr,
          },
          beforeState: {
            order_id: order.id,
            order_number: order.number,
            payment_status: order.payment_status ?? null,
            payment_total: order.payment_total !== undefined ? parseMoney(order.payment_total) : null,
            payment_id: targetPayment.id,
            payment_number: targetPayment.number,
            captured_amount: maxRefundable,
            requested_amount: refundAmount,
            refund_scope: refundAmount < maxRefundable ? 'partial' : 'full',
            before_refund_ids: beforeRefunds.refunds.map((r) => r.id),
            before_refunds_truncated: beforeRefunds.truncated,
          },
          proposedChanges: {
            summary: `Create refund of ${currency} ${amountStr} against payment ${targetPayment.number} on order ${order.number}.`,
            operation: 'refunds.create_refund',
            endpoint: `POST /api/v3/admin/orders/${order.id}/refunds`,
            parameters: {
              order_id: order.id,
              payment_id: targetPayment.id,
              amount: amountStr,
            },
            financial_impact_warning: `This will issue a ${currency} ${amountStr} refund against payment ${targetPayment.number}.`,
          },
          businessRules: rules,
          steps: [
            {
              id: 'create_refund_step',
              operation: 'refunds.create_refund',
              dependsOn: [],
              input: {
                orderId: order.id,
                paymentId: targetPayment.id,
                amount: amountStr,
              },
              onError: 'fail',
            },
          ],
        };
      }
    }
  }

  async preview(
    intent: ProposeActionIntent,
    authContext: IntentOsAuthContext,
    verifiedPrincipal: VerifiedUserPrincipal,
    verifiedStore: SpreeStore,
    verifiedMe?: SpreeMe,
    contextId?: string
  ): Promise<ActionPreviewResponse> {
    const auth = this.toSpreeAuth(authContext);
    const storeCurrency = resolveStoreCurrency(verifiedStore);
    const me = verifiedMe ?? (await this.spreeClient.getMe(auth));
    const requiredPermissions = ACTION_REQUIRED_PERMISSIONS[intent.actionType];
    const prelimPerm = checkPreliminaryPermissions(me, requiredPermissions);

    const evaluated = await this.evaluateActionPlan(intent, auth, storeCurrency);

    const previewPayload: Record<string, unknown> = {
      action_type: intent.actionType,
      target: evaluated.target,
      proposed_changes: evaluated.proposedChanges,
      preconditions: {
        preliminary_permission_check: prelimPerm,
        business_rules: evaluated.businessRules,
      },
    };

    const record = this.actionStore.createPending({
      principal: verifiedPrincipal,
      contextId,
      actionType: intent.actionType,
      canonicalPayload: evaluated.canonicalPayload,
      preview: previewPayload,
      executionPlan: {
        intent,
        steps: evaluated.steps,
      },
      beforeState: evaluated.beforeState,
    });

    return {
      intent: 'action_preview',
      action_id: record.actionId,
      action_type: record.actionType,
      status: 'pending_confirmation',
      payload_hash: record.payloadHash,
      expires_at: new Date(record.expiresAt).toISOString(),
      target: evaluated.target,
      proposed_changes: evaluated.proposedChanges,
      preconditions: {
        preliminary_permission_check: prelimPerm,
        business_rules: evaluated.businessRules,
      },
      before_state: evaluated.beforeState,
      explanation: [
        `Prepared read-only preview for "${intent.actionType}" on order ${evaluated.target.order_number}.`,
        'No Spree data was modified during preview. Explicit user confirmation is required before execution.',
      ],
      limitations: [
        'Spree Admin API authorization is enforced authoritatively when the confirmed action is executed.',
      ],
      authorization_context: {
        spree_auth_mode: 'user_jwt',
        per_user_rbac_propagated: true,
      },
    };
  }

  private async verifyPostActionState(
    actionType: ControlledActionType,
    auth: SpreeRequestAuth,
    beforeState: Record<string, unknown>,
    target: ControlledActionTarget
  ): Promise<{
    verified: boolean;
    checkedAt: string;
    afterState: Record<string, unknown>;
    summary: string;
  }> {
    const order = await this.spreeClient.getOrder(auth, target.order_id, ['payments', 'fulfillments']);
    const checkedAt = new Date().toISOString();

    switch (actionType) {
      case 'fulfill_order': {
        const fulfillments =
          order.fulfillments ?? (await this.spreeClient.listOrderFulfillments(auth, order.id)).data;
        const targetFulfillment = fulfillments.find((f) => f.id === target.fulfillment_id);
        const afterState: Record<string, unknown> = {
          order_id: order.id,
          order_number: order.number,
          order_status: order.status,
          fulfillment_status: order.fulfillment_status ?? null,
          fulfillment_id: targetFulfillment?.id ?? target.fulfillment_id ?? null,
          fulfillment_item_status: targetFulfillment?.status ?? null,
          fulfilled_at: targetFulfillment?.fulfilled_at ?? null,
          tracking: targetFulfillment?.tracking ?? null,
        };
        const verified = Boolean(targetFulfillment && isFulfillmentShipped(targetFulfillment));
        return {
          verified,
          checkedAt,
          afterState,
          summary: verified
            ? `Verified fulfillment ${targetFulfillment?.number ?? target.fulfillment_id} is now "${targetFulfillment?.status}".`
            : `Post-action check shows fulfillment status is still "${targetFulfillment?.status ?? 'unknown'}".`,
        };
      }

      case 'capture_payment': {
        const payments =
          order.payments ?? (await this.spreeClient.listOrderPayments(auth, order.id)).data;
        const targetPayment = payments.find((p) => p.id === target.payment_id);
        const beforeCaptured = Number(beforeState.captured_amount ?? 0);
        const afterCaptured = targetPayment ? getCapturedAmount(targetPayment) : 0;
        const afterState: Record<string, unknown> = {
          order_id: order.id,
          order_number: order.number,
          payment_status: order.payment_status ?? null,
          payment_id: targetPayment?.id ?? target.payment_id ?? null,
          payment_item_status: targetPayment?.status ?? null,
          captured_amount: afterCaptured,
        };
        const verified = Boolean(
          targetPayment &&
            (targetPayment.status.toLowerCase() === 'completed' || afterCaptured > beforeCaptured)
        );
        return {
          verified,
          checkedAt,
          afterState,
          summary: verified
            ? `Verified payment ${targetPayment?.number ?? target.payment_id} is "${targetPayment?.status}" (captured: ${afterCaptured}).`
            : `Post-action check shows payment status is "${targetPayment?.status ?? 'unknown'}" (captured: ${afterCaptured}).`,
        };
      }

      case 'cancel_order': {
        const afterState: Record<string, unknown> = {
          order_id: order.id,
          order_number: order.number,
          order_status: order.status,
          payment_status: order.payment_status ?? null,
          fulfillment_status: order.fulfillment_status ?? null,
          canceled_at: order.canceled_at ?? null,
        };
        const verified = isOrderCanceled(order);
        return {
          verified,
          checkedAt,
          afterState,
          summary: verified
            ? `Verified order ${order.number} is now "${order.status}".`
            : `Post-action check shows order ${order.number} is still "${order.status}".`,
        };
      }

      case 'create_refund': {
        const result = await this.reconcileActionState(
          'create_refund',
          auth,
          beforeState,
          target,
          {},
          {}
        );
        return {
          verified: result.outcome === 'confirmed_success',
          checkedAt: result.checkedAt,
          afterState: result.afterState ?? {},
          summary: result.summary,
        };
      }
    }
  }

  async confirm(
    actionId: string,
    authContext: IntentOsAuthContext,
    expectedPayloadHash: string
  ): Promise<ActionExecutionResponse> {
    const auth = this.toSpreeAuth(authContext);
    const { store, principal } = await this.revalidatePrincipal(auth);
    const claimed = this.actionStore.claimForExecution(actionId, principal, expectedPayloadHash);

    const previewTarget = (claimed.preview.target ?? {}) as ControlledActionTarget;
    const plan = claimed.executionPlan as {
      intent: ProposeActionIntent;
      steps: WorkflowStepDefinition[];
    };

    const storeCurrency = resolveStoreCurrency(store);
    const storeTimezone = normalizeStoreTimezone(store.timezone);

    // Revalidate live business state immediately before executing the mutation,
    // fetching directly by the already-resolved order_id when available.
    const revalidationIntent: ProposeActionIntent = previewTarget.order_id
      ? { ...plan.intent, orderIdentifier: previewTarget.order_id }
      : plan.intent;
    let revalidated: EvaluatedActionPlan;
    try {
      revalidated = await this.evaluateActionPlan(revalidationIntent, auth, storeCurrency);
    } catch (preconditionErr) {
      const msg = preconditionErr instanceof Error ? preconditionErr.message : 'Precondition revalidation failed';
      const code = preconditionErr instanceof AppError ? preconditionErr.code : 'action_precondition_failed';
      this.actionStore.finalizeExecution(actionId, principal, {
        status: 'failed',
        errorCode: code,
        errorMessage: msg,
      });
      throw preconditionErr;
    }

    let workflowRunId: string | null = null;
    let steps: WorkflowStepResult[] = [];
    let writeUncertain = false;
    let executionError: unknown = null;

    try {
      const run = await this.engine.execute(
        `controlled_${claimed.actionType}`,
        revalidated.steps,
        {
          spreeClient: this.spreeClient,
          auth,
          storeTimezone,
          storeCurrency,
        },
        'user_jwt',
        { executionMode: 'confirmed_write' }
      );
      workflowRunId = run.workflowRunId;
      steps = run.steps;
      writeUncertain = run.status === 'uncertain';
    } catch (err) {
      executionError = err;
      writeUncertain = isUncertainSpreeWriteError(err);
      const latestRun = this.history.listRecent(1)[0];
      if (latestRun && latestRun.workflow_type === `controlled_${claimed.actionType}`) {
        workflowRunId = latestRun.workflow_run_id;
        steps = latestRun.steps;
      }
    }

    // If definite non-uncertain rejection (e.g. 401/403/422 from Spree), finalize as failed and propagate.
    if (executionError && !writeUncertain) {
      const msg = executionError instanceof Error ? executionError.message : 'Execution failed';
      const code = executionError instanceof AppError ? executionError.code : 'execution_failed';
      this.actionStore.finalizeExecution(actionId, principal, {
        status: 'failed',
        workflowRunId,
        steps,
        errorCode: code,
        errorMessage: msg,
      });
      throw executionError;
    }

    // Reconcile / verify actual Spree state via read-only GETs.
    try {
      const verification = await this.verifyPostActionState(
        claimed.actionType,
        auth,
        claimed.beforeState,
        revalidated.target
      );

      if (verification.verified) {
        const finalized = this.actionStore.finalizeExecution(actionId, principal, {
          status: 'completed',
          workflowRunId,
          afterState: verification.afterState,
          steps,
        });
        return this.toExecutionResponse(finalized, revalidated.target, {
          verified: true,
          checkedAt: verification.checkedAt,
          reconciledUncertain: writeUncertain,
          afterState: verification.afterState,
          summary: verification.summary,
        });
      }

      // Post-action state did not reflect the change.
      const finalStatus = writeUncertain ? 'failed' : 'uncertain';
      const finalized = this.actionStore.finalizeExecution(actionId, principal, {
        status: finalStatus,
        workflowRunId,
        afterState: verification.afterState,
        steps,
        errorCode: 'post_action_verification_failed',
        errorMessage: verification.summary,
      });
      return this.toExecutionResponse(finalized, revalidated.target, {
        verified: false,
        checkedAt: verification.checkedAt,
        reconciledUncertain: writeUncertain,
        afterState: verification.afterState,
        summary: verification.summary,
      });
    } catch {
      // Verification read itself failed (e.g. timeout); report uncertain honestly without retrying mutation.
      const finalized = this.actionStore.finalizeExecution(actionId, principal, {
        status: 'uncertain',
        workflowRunId,
        steps,
        errorCode: 'verification_unavailable',
        errorMessage: 'Unable to verify resulting Spree state after mutation; do not retry blindly.',
      });
      return this.toExecutionResponse(finalized, previewTarget, {
        verified: false,
        checkedAt: null,
        reconciledUncertain: writeUncertain,
        afterState: null,
        summary: 'Unable to verify resulting Spree state after mutation; inspect the order in Spree before retrying.',
      });
    }
  }

  async cancel(actionId: string, authContext: IntentOsAuthContext): Promise<ActionExecutionResponse> {
    const auth = this.toSpreeAuth(authContext);
    const principal = await this.resolveVerifiedUserPrincipal(auth);
    const canceled = this.actionStore.cancelPending(actionId, principal);
    const previewTarget = (canceled.preview.target ?? {}) as ControlledActionTarget;
    return this.toExecutionResponse(canceled, previewTarget, {
      verified: false,
      checkedAt: null,
      reconciledUncertain: false,
      afterState: null,
      summary: 'Action was canceled before execution; no Spree data was modified.',
    });
  }

  private async reconcileActionState(
    actionType: ControlledActionType,
    auth: SpreeRequestAuth,
    beforeState: Record<string, unknown>,
    target: ControlledActionTarget,
    executionPlan: Record<string, unknown> = {},
    preview: Record<string, unknown> = {},
    confirmedAtMs: number | null = null
  ): Promise<{
    outcome: 'confirmed_success' | 'confirmed_failure' | 'uncertain';
    checkedAt: string;
    afterState: Record<string, unknown> | null;
    summary: string;
  }> {
    const order = await this.spreeClient.getOrder(auth, target.order_id, ['payments', 'fulfillments']);
    const checkedAt = new Date().toISOString();

    switch (actionType) {
      case 'fulfill_order': {
        const fulfillments =
          order.fulfillments ?? (await this.spreeClient.listOrderFulfillments(auth, order.id)).data;
        const targetFulfillment = fulfillments.find((f) => f.id === target.fulfillment_id);
        const afterState: Record<string, unknown> = {
          order_id: order.id,
          order_number: order.number,
          order_status: order.status,
          fulfillment_status: order.fulfillment_status ?? null,
          fulfillment_id: targetFulfillment?.id ?? target.fulfillment_id ?? null,
          fulfillment_item_status: targetFulfillment?.status ?? null,
          fulfilled_at: targetFulfillment?.fulfilled_at ?? null,
          tracking: targetFulfillment?.tracking ?? null,
        };
        if (!targetFulfillment) {
          return {
            outcome: 'uncertain',
            checkedAt,
            afterState,
            summary: `Target fulfillment ${target.fulfillment_id ?? ''} was not present in Spree response; outcome remains uncertain.`,
          };
        }
        if (isFulfillmentShipped(targetFulfillment)) {
          return {
            outcome: 'confirmed_success',
            checkedAt,
            afterState,
            summary: `Reconciled fulfillment ${targetFulfillment.number} is "${targetFulfillment.status}" in Spree.`,
          };
        }
        if (isFulfillmentCancelableOrPending(targetFulfillment)) {
          return {
            outcome: 'confirmed_failure',
            checkedAt,
            afterState,
            summary: `Reconciled fulfillment ${targetFulfillment.number} is still "${targetFulfillment.status}" in Spree; shipment did not complete.`,
          };
        }
        return {
          outcome: 'uncertain',
          checkedAt,
          afterState,
          summary: `Fulfillment ${targetFulfillment.number} is in "${targetFulfillment.status}" state; outcome remains uncertain.`,
        };
      }

      case 'capture_payment': {
        const payments =
          order.payments ?? (await this.spreeClient.listOrderPayments(auth, order.id)).data;
        const targetPayment = payments.find((p) => p.id === target.payment_id);
        const beforeCaptured = Number(beforeState.captured_amount ?? 0);
        const hasExplicitCapturedAmount =
          targetPayment?.captured_amount !== undefined && targetPayment?.captured_amount !== null;
        const afterCaptured =
          targetPayment && hasExplicitCapturedAmount ? getCapturedAmount(targetPayment) : null;
        const requestedAmount = getExpectedRequestedAmount(executionPlan, beforeState, preview);
        const afterState: Record<string, unknown> = {
          order_id: order.id,
          order_number: order.number,
          payment_status: order.payment_status ?? null,
          payment_id: targetPayment?.id ?? target.payment_id ?? null,
          payment_item_status: targetPayment?.status ?? null,
          captured_amount: afterCaptured,
        };
        if (!targetPayment) {
          return {
            outcome: 'uncertain',
            checkedAt,
            afterState,
            summary: `Target payment ${target.payment_id ?? ''} was not present in Spree response; outcome remains uncertain.`,
          };
        }
        const statusLower = targetPayment.status.toLowerCase();
        if (statusLower === 'processing') {
          return {
            outcome: 'uncertain',
            checkedAt,
            afterState,
            summary: `Payment ${targetPayment.number} is currently processing; outcome remains uncertain.`,
          };
        }
        if (!hasExplicitCapturedAmount && statusLower !== 'completed') {
          return {
            outcome: 'uncertain',
            checkedAt,
            afterState,
            summary: `Payment ${targetPayment.number} omitted captured_amount in Spree response; outcome remains uncertain.`,
          };
        }

        const effectiveCaptured = afterCaptured ?? getCapturedAmount(targetPayment);
        const capturedDelta = roundCurrency(effectiveCaptured - beforeCaptured, 2);

        if (requestedAmount !== null) {
          if (hasExplicitCapturedAmount && Math.abs(capturedDelta - requestedAmount) <= 0.01) {
            return {
              outcome: 'confirmed_success',
              checkedAt,
              afterState,
              summary: `Reconciled payment ${targetPayment.number} captured ${capturedDelta.toFixed(2)} (status: "${targetPayment.status}").`,
            };
          }
          if (
            statusLower === 'completed' &&
            (!hasExplicitCapturedAmount || capturedDelta >= requestedAmount - 0.01)
          ) {
            return {
              outcome: 'confirmed_success',
              checkedAt,
              afterState,
              summary: `Reconciled payment ${targetPayment.number} is "${targetPayment.status}" (captured delta: ${capturedDelta.toFixed(2)}).`,
            };
          }
          if (capturedDelta > 0 && capturedDelta < requestedAmount - 0.01) {
            return {
              outcome: 'uncertain',
              checkedAt,
              afterState,
              summary: `Payment ${targetPayment.number} captured ${capturedDelta.toFixed(2)} instead of requested ${requestedAmount.toFixed(2)}; outcome remains uncertain.`,
            };
          }
        } else if (statusLower === 'completed' || (hasExplicitCapturedAmount && capturedDelta > 0)) {
          return {
            outcome: 'confirmed_success',
            checkedAt,
            afterState,
            summary: `Reconciled payment ${targetPayment.number} is "${targetPayment.status}" (captured: ${effectiveCaptured}).`,
          };
        }

        if (
          hasExplicitCapturedAmount &&
          (statusLower === 'pending' || statusLower === 'checkout') &&
          targetPayment.can_capture === true &&
          capturedDelta <= 0
        ) {
          return {
            outcome: 'confirmed_failure',
            checkedAt,
            afterState,
            summary: `Reconciled payment ${targetPayment.number} is still "${targetPayment.status}" with can_capture=true and captured=${effectiveCaptured}; capture did not complete.`,
          };
        }

        return {
          outcome: 'uncertain',
          checkedAt,
          afterState,
          summary: `Payment ${targetPayment.number} is in "${targetPayment.status}" state; outcome remains uncertain.`,
        };
      }

      case 'cancel_order': {
        const afterState: Record<string, unknown> = {
          order_id: order.id,
          order_number: order.number,
          order_status: order.status,
          payment_status: order.payment_status ?? null,
          fulfillment_status: order.fulfillment_status ?? null,
          canceled_at: order.canceled_at ?? null,
        };
        if (isOrderCanceled(order)) {
          return {
            outcome: 'confirmed_success',
            checkedAt,
            afterState,
            summary: `Reconciled order ${order.number} is "${order.status}" in Spree.`,
          };
        }
        if (order.status && (order.canceled_at === null || order.canceled_at === undefined)) {
          return {
            outcome: 'confirmed_failure',
            checkedAt,
            afterState,
            summary: `Reconciled order ${order.number} is still "${order.status}" in Spree; cancellation did not complete.`,
          };
        }
        return {
          outcome: 'uncertain',
          checkedAt,
          afterState,
          summary: `Order ${order.number} state could not be conclusively determined.`,
        };
      }

      case 'create_refund': {
        const { refunds, truncated } = await this.listAllOrderRefunds(auth, order.id);
        const beforeRefundIds = Array.isArray(beforeState.before_refund_ids)
          ? (beforeState.before_refund_ids as string[])
          : null;
        const beforeTruncated = Boolean(beforeState.before_refunds_truncated);
        const requestedAmount = getExpectedRequestedAmount(executionPlan, beforeState, preview);
        const capturedBefore =
          typeof beforeState.captured_amount === 'number' ? beforeState.captured_amount : null;
        const refundScope =
          requestedAmount !== null && capturedBefore !== null
            ? requestedAmount < capturedBefore - 0.01
              ? 'partial'
              : 'full'
            : 'unknown';

        const afterState: Record<string, unknown> = {
          order_id: order.id,
          order_number: order.number,
          payment_id: target.payment_id ?? null,
          requested_amount: requestedAmount,
          refund_scope: refundScope,
          refunds_count: refunds.length,
          refunds_truncated: truncated,
        };

        if (truncated || beforeTruncated || beforeRefundIds === null) {
          return {
            outcome: 'uncertain',
            checkedAt,
            afterState,
            summary: `Refund list for order ${order.number} is truncated or lacks baseline refund IDs; outcome remains uncertain.`,
          };
        }

        const newRefunds = refunds.filter((r) => !beforeRefundIds.includes(r.id));
        const attributable = newRefunds.filter((r) => {
          if (r.payment_id !== target.payment_id) return false;
          if (r.amount === null || r.amount === undefined) return false;
          if (requestedAmount !== null && Math.abs(parseMoney(r.amount) - requestedAmount) > 0.01) {
            return false;
          }
          if (confirmedAtMs !== null && r.created_at) {
            const createdMs = Date.parse(r.created_at);
            if (Number.isFinite(createdMs) && createdMs < confirmedAtMs - 5000) {
              return false;
            }
          }
          return true;
        });

        if (attributable.length === 0) {
          return {
            outcome: 'uncertain',
            checkedAt,
            afterState,
            summary: `No attributable new refund record was found yet for payment ${target.payment_number ?? target.payment_id ?? ''}; outcome remains uncertain.`,
          };
        }

        if (attributable.length > 1) {
          return {
            outcome: 'uncertain',
            checkedAt,
            afterState,
            summary: `Multiple matching new refund records were found for order ${order.number}; outcome remains uncertain.`,
          };
        }

        const matched = attributable[0]!;
        const refundStatus = (matched.status ?? '').toLowerCase();
        const enrichedAfterState: Record<string, unknown> = {
          ...afterState,
          refund_id: matched.id,
          refund_amount: matched.amount !== null ? parseMoney(matched.amount) : null,
          refund_status: matched.status ?? null,
        };

        if (refundStatus === 'failed') {
          return {
            outcome: 'confirmed_failure',
            checkedAt,
            afterState: enrichedAfterState,
            summary: `Refund ${matched.id} failed in Spree${matched.failure_reason ? `: ${matched.failure_reason}` : ''}.`,
          };
        }

        if (refundStatus === 'requested' || refundStatus === 'pending') {
          return {
            outcome: 'uncertain',
            checkedAt,
            afterState: enrichedAfterState,
            summary: `Refund ${matched.id} is still "${matched.status}" awaiting payment provider confirmation; outcome remains uncertain.`,
          };
        }

        return {
          outcome: 'confirmed_success',
          checkedAt,
          afterState: enrichedAfterState,
          summary: `Verified ${refundScope === 'partial' ? 'partial ' : refundScope === 'full' ? 'full ' : ''}refund ${matched.id} (${matched.amount ?? requestedAmount ?? ''}) against payment ${target.payment_number ?? target.payment_id ?? ''} on order ${order.number}.`,
        };
      }
    }
  }

  async reconcile(actionId: string, authContext: IntentOsAuthContext): Promise<ActionExecutionResponse> {
    const auth = this.toSpreeAuth(authContext);
    const principal = await this.resolveVerifiedUserPrincipal(auth);

    const record = this.actionStore.getOwned(actionId, principal);
    if (!record) {
      throw new AppError(404, 'action_not_found', 'Workflow action was not found');
    }

    const previewTarget = (record.preview.target ?? {}) as ControlledActionTarget;

    if (record.status === 'executing') {
      throw new AppError(409, 'action_already_executing', 'Action is currently executing and has not reached the stale threshold');
    }

    if (
      record.status === 'pending_confirmation' ||
      record.status === 'canceled' ||
      record.status === 'expired'
    ) {
      throw new AppError(
        409,
        'action_cannot_be_reconciled',
        `Action with status "${record.status}" cannot be reconciled`
      );
    }

    // Idempotent return if already reconciled/finalized.
    if (record.status === 'completed' || record.status === 'failed') {
      return this.toExecutionResponse(record, previewTarget, {
        verified: record.status === 'completed',
        checkedAt: record.completedAt ? new Date(record.completedAt).toISOString() : null,
        reconciledUncertain: true,
        afterState: record.afterState,
        summary:
          record.status === 'completed'
            ? `Action ${record.actionId} was already reconciled as completed.`
            : record.errorMessage ?? `Action ${record.actionId} was already reconciled as failed.`,
      });
    }

    // record.status === 'uncertain': perform strictly read-only Spree reconciliation.
    let reconciliation: Awaited<ReturnType<ControlledActionExecutor['reconcileActionState']>>;
    try {
      reconciliation = await this.reconcileActionState(
        record.actionType,
        auth,
        record.beforeState,
        previewTarget,
        record.executionPlan,
        record.preview,
        record.confirmedAt
      );
    } catch (err) {
      if (err instanceof AppError && (err.statusCode === 401 || err.statusCode === 403)) {
        throw err;
      }
      return this.toExecutionResponse(record, previewTarget, {
        verified: false,
        checkedAt: null,
        reconciledUncertain: true,
        afterState: record.afterState,
        summary: 'Unable to reach Spree to reconcile uncertain action; status remains uncertain.',
      });
    }

    if (reconciliation.outcome === 'confirmed_success') {
      const updated = this.actionStore.tryFinalizeUncertain(actionId, principal, {
        status: 'completed',
        afterState: reconciliation.afterState,
        errorCode: null,
        errorMessage: null,
      });
      return this.toExecutionResponse(updated, previewTarget, {
        verified: updated.status === 'completed',
        checkedAt: reconciliation.checkedAt,
        reconciledUncertain: true,
        afterState: updated.afterState,
        summary: reconciliation.summary,
      });
    }

    if (reconciliation.outcome === 'confirmed_failure') {
      const updated = this.actionStore.tryFinalizeUncertain(actionId, principal, {
        status: 'failed',
        afterState: reconciliation.afterState,
        errorCode: 'reconciled_not_applied',
        errorMessage: reconciliation.summary,
      });
      return this.toExecutionResponse(updated, previewTarget, {
        verified: false,
        checkedAt: reconciliation.checkedAt,
        reconciledUncertain: true,
        afterState: updated.afterState,
        summary: reconciliation.summary,
      });
    }

    const stillUncertain = this.actionStore.tryFinalizeUncertain(actionId, principal, {
      status: 'uncertain',
      afterState: reconciliation.afterState,
      errorCode: record.errorCode ?? 'stale_execution_timeout',
      errorMessage: reconciliation.summary,
    });
    return this.toExecutionResponse(stillUncertain, previewTarget, {
      verified: false,
      checkedAt: reconciliation.checkedAt,
      reconciledUncertain: true,
      afterState: stillUncertain.afterState,
      summary: reconciliation.summary,
    });
  }

  async listHistory(
    authContext: IntentOsAuthContext,
    options: { limit?: number; offset?: number } = {}
  ): Promise<{ actions: PublicActionHistoryItem[]; has_more: boolean }> {
    const auth = this.toSpreeAuth(authContext);
    const principal = await this.resolveVerifiedUserPrincipal(auth);
    const result = this.actionStore.listHistory(principal, options);
    return {
      actions: result.actions.map(toPublicActionHistoryItem),
      has_more: result.hasMore,
    };
  }

  private toExecutionResponse(
    record: StoredWorkflowActionRecord,
    target: ControlledActionTarget,
    verification: {
      verified: boolean;
      checkedAt: string | null;
      reconciledUncertain: boolean;
      afterState: Record<string, unknown> | null;
      summary: string;
    }
  ): ActionExecutionResponse {
    const status =
      record.status === 'pending_confirmation' || record.status === 'executing'
        ? 'uncertain'
        : record.status;

    return {
      intent: 'action_execution',
      action_id: record.actionId,
      workflow_run_id: record.workflowRunId,
      action_type: record.actionType,
      status,
      target,
      steps: record.steps ?? [],
      verification: {
        verified: verification.verified,
        checked_at: verification.checkedAt,
        reconciled_uncertain: verification.reconciledUncertain,
        before_state: record.beforeState,
        after_state: verification.afterState,
        summary: verification.summary,
      },
      explanation: [verification.summary],
      limitations: [
        'All controlled mutations are executed in user_jwt mode and verified via read-only Spree state checks.',
      ],
      authorization_context: {
        spree_auth_mode: 'user_jwt',
        per_user_rbac_propagated: true,
      },
    };
  }
}
