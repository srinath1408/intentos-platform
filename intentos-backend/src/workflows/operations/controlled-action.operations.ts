import { z } from 'zod';
import { OperationRegistry } from '../operation-registry.js';

export const FulfillShipmentInputSchema = z.object({
  orderId: z.string().min(1),
  fulfillmentId: z.string().min(1),
  tracking: z.string().min(1).optional(),
  trackingCarrier: z.string().min(1).optional(),
  notifyCustomer: z.boolean().optional(),
});

export const FulfillShipmentOutputSchema = z.object({
  fulfillment_id: z.string().min(1),
  fulfillment_number: z.string().min(1),
  status: z.string().min(1),
  tracking: z.string().nullable().optional(),
  fulfilled_at: z.string().nullable().optional(),
});

export const CapturePaymentInputSchema = z.object({
  orderId: z.string().min(1),
  paymentId: z.string().min(1),
  amount: z.string().min(1).optional(),
});

export const CapturePaymentOutputSchema = z.object({
  payment_id: z.string().min(1),
  payment_number: z.string().min(1),
  status: z.string().min(1),
  amount: z.union([z.string(), z.number()]),
  captured_amount: z.union([z.string(), z.number()]).optional(),
});

export const CancelOrderInputSchema = z.object({
  orderId: z.string().min(1),
  cancelNote: z.string().max(500).optional(),
  notifyCustomer: z.boolean().optional(),
});

export const CancelOrderOutputSchema = z.object({
  order_id: z.string().min(1),
  order_number: z.string().min(1),
  status: z.string().min(1),
  canceled_at: z.string().nullable().optional(),
});

export const CreateRefundInputSchema = z.object({
  orderId: z.string().min(1),
  paymentId: z.string().min(1),
  amount: z.string().min(1),
  refundReasonId: z.string().min(1).optional(),
});

export const CreateRefundOutputSchema = z.object({
  refund_id: z.string().min(1),
  payment_id: z.string().nullable().optional(),
  amount: z.union([z.string(), z.number()]),
  created_at: z.string().nullable().optional(),
});

export function registerControlledActionOperations(registry: OperationRegistry): OperationRegistry {
  registry.register({
    id: 'orders.fulfill_shipment',
    kind: 'write',
    description: 'Fulfill/ship a pending order fulfillment in Spree Admin API.',
    requiredPermissions: ['write_fulfillments'],
    inputSchema: FulfillShipmentInputSchema,
    outputSchema: FulfillShipmentOutputSchema,
    execute: async (input, ctx) => {
      const updated = await ctx.spreeClient.fulfillOrderFulfillment(
        ctx.auth,
        input.orderId,
        input.fulfillmentId,
        {
          tracking: input.tracking,
          tracking_carrier: input.trackingCarrier,
          notify_customer: input.notifyCustomer,
          signal: ctx.signal,
        }
      );
      return {
        fulfillment_id: updated.id,
        fulfillment_number: updated.number,
        status: updated.status,
        tracking: updated.tracking ?? null,
        fulfilled_at: updated.fulfilled_at ?? null,
      };
    },
  });

  registry.register({
    id: 'payments.capture_payment',
    kind: 'write',
    description: 'Capture an authorized/pending payment on a Spree order.',
    requiredPermissions: ['write_payments'],
    inputSchema: CapturePaymentInputSchema,
    outputSchema: CapturePaymentOutputSchema,
    execute: async (input, ctx) => {
      const updated = await ctx.spreeClient.captureOrderPayment(ctx.auth, input.orderId, input.paymentId, {
        amount: input.amount,
        signal: ctx.signal,
      });
      return {
        payment_id: updated.id,
        payment_number: updated.number,
        status: updated.status,
        amount: updated.amount,
        captured_amount: updated.captured_amount,
      };
    },
  });

  registry.register({
    id: 'orders.cancel_order',
    kind: 'write',
    description: 'Cancel a Spree order without silently issuing refunds.',
    requiredPermissions: ['write_orders'],
    inputSchema: CancelOrderInputSchema,
    outputSchema: CancelOrderOutputSchema,
    execute: async (input, ctx) => {
      const updated = await ctx.spreeClient.cancelOrder(ctx.auth, input.orderId, {
        cancel_note: input.cancelNote,
        notify_customer: input.notifyCustomer,
        signal: ctx.signal,
      });
      return {
        order_id: updated.id,
        order_number: updated.number,
        status: updated.status,
        canceled_at: updated.canceled_at ?? null,
      };
    },
  });

  registry.register({
    id: 'refunds.create_refund',
    kind: 'write',
    description: 'Create a refund against a captured payment on a Spree order.',
    requiredPermissions: ['write_refunds'],
    inputSchema: CreateRefundInputSchema,
    outputSchema: CreateRefundOutputSchema,
    execute: async (input, ctx) => {
      const created = await ctx.spreeClient.createOrderRefund(ctx.auth, input.orderId, {
        payment_id: input.paymentId,
        amount: input.amount,
        refund_reason_id: input.refundReasonId,
        signal: ctx.signal,
      });
      return {
        refund_id: created.id,
        payment_id: created.payment_id ?? input.paymentId,
        amount: created.amount ?? input.amount,
        created_at: created.created_at ?? null,
      };
    },
  });

  return registry;
}

export function createControlledActionOperationRegistry(): OperationRegistry {
  return registerControlledActionOperations(new OperationRegistry());
}
