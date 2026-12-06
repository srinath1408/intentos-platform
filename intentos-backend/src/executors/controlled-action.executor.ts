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
import { SpreeFulfillment, SpreeMe, SpreeOrder, SpreePayment, SpreeStore } from '../types/spree.js';
import { createControlledActionOperationRegistry } from '../workflows/operations/controlled-action.operations.js';
import {
  ControlledActionType,
  SqliteWorkflowActionStore,
  StoredWorkflowActionRecord,
} from '../workflows/workflow-action.store.js';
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
        const payments =
          order.payments ?? (await this.spreeClient.listOrderPayments(auth, order.id)).data;
        const targetPayment = payments.find((p) => p.id === target.payment_id);
        const beforePaymentTotal = beforeState.payment_total !== null && beforeState.payment_total !== undefined
          ? Number(beforeState.payment_total)
          : null;
        const afterPaymentTotal = order.payment_total !== undefined ? parseMoney(order.payment_total) : null;
        const afterState: Record<string, unknown> = {
          order_id: order.id,
          order_number: order.number,
          payment_status: order.payment_status ?? null,
          payment_total: afterPaymentTotal,
          payment_id: targetPayment?.id ?? target.payment_id ?? null,
          payment_item_status: targetPayment?.status ?? null,
        };
        const verified =
          (order.payment_status ?? '').toLowerCase().includes('refund') ||
          (beforePaymentTotal !== null && afterPaymentTotal !== null && afterPaymentTotal < beforePaymentTotal) ||
          (targetPayment?.status ?? '').toLowerCase() === 'void';
        return {
          verified,
          checkedAt,
          afterState,
          summary: verified
            ? `Verified refund reflected on order ${order.number} (payment_status=${order.payment_status ?? 'updated'}).`
            : `Post-action check did not detect a refund state change on order ${order.number} (payment_status=${order.payment_status ?? 'unknown'}).`,
        };
      }
    }
  }

  async confirm(
    actionId: string,
    authContext: IntentOsAuthContext,
    expectedPayloadHash?: string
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

    // Revalidate live business state immediately before executing the mutation.
    let revalidated: EvaluatedActionPlan;
    try {
      revalidated = await this.evaluateActionPlan(plan.intent, auth, storeCurrency);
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
    const { principal } = await this.revalidatePrincipal(auth);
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

  async listHistory(
    authContext: IntentOsAuthContext,
    options: { limit?: number; offset?: number } = {}
  ): Promise<{ actions: StoredWorkflowActionRecord[]; has_more: boolean }> {
    const auth = this.toSpreeAuth(authContext);
    const { principal } = await this.revalidatePrincipal(auth);
    const result = this.actionStore.listHistory(principal, options);
    return {
      actions: result.actions,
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
