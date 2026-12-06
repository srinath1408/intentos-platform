import { z } from 'zod';

export const ControlledActionTypeSchema = z.enum([
  'fulfill_order',
  'capture_payment',
  'cancel_order',
  'create_refund',
]);

export type ControlledActionType = z.infer<typeof ControlledActionTypeSchema>;

export const ProposeActionIntentSchema = z
  .object({
    intent: z.literal('propose_action'),
    actionType: ControlledActionTypeSchema,
    orderIdentifier: z.string().trim().min(1),
    fulfillmentId: z.string().trim().min(1).optional(),
    tracking: z.string().trim().min(1).max(200).optional(),
    trackingCarrier: z.string().trim().min(1).max(100).optional(),
    notifyCustomer: z.boolean().optional(),
    paymentId: z.string().trim().min(1).optional(),
    amount: z.number().positive().optional(),
    cancelNote: z.string().trim().max(500).optional(),
  })
  .strict();

export type ProposeActionIntent = z.infer<typeof ProposeActionIntentSchema>;
