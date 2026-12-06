import { z } from 'zod';
import { ClarificationActionSchema } from './clarification.schema.js';
import { CompareTopProductsActionSchema } from './compare-top-products.schema.js';
import { ProposeActionIntentSchema } from './controlled-action.schema.js';
import { ExecuteWorkflowActionSchema } from './execute-workflow.schema.js';
import { InvestigateOrdersActionSchema } from './investigate-orders.schema.js';
import { InvestigatePaymentsActionSchema } from './investigate-payments.schema.js';

export const IntentActionSchema = z.union([
  CompareTopProductsActionSchema,
  InvestigatePaymentsActionSchema,
  InvestigateOrdersActionSchema,
  ExecuteWorkflowActionSchema,
  ProposeActionIntentSchema,
  ClarificationActionSchema,
]);

export type IntentAction = z.infer<typeof IntentActionSchema>;
