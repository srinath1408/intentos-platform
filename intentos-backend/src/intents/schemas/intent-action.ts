import { z } from 'zod';
import { CompareTopProductsActionSchema } from './compare-top-products.schema.js';
import { InvestigateOrdersActionSchema } from './investigate-orders.schema.js';
import { InvestigatePaymentsActionSchema } from './investigate-payments.schema.js';

export const IntentActionSchema = z.union([
  CompareTopProductsActionSchema,
  InvestigatePaymentsActionSchema,
  InvestigateOrdersActionSchema,
]);

export type IntentAction = z.infer<typeof IntentActionSchema>;
