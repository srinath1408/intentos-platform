import { z } from 'zod';
import { ALLOWED_TIME_PRESETS, CurrencyCodeSchema, TimePreset } from './compare-top-products.schema.js';

export const REGISTERED_WORKFLOW_OPERATIONS = [
  'orders.filter_high_value_unfulfilled',
  'payments.verify_order_readiness',
  'stock.check_levels',
  'fulfillment.prioritize_plan',
] as const;

export const WorkflowStepSchema = z
  .object({
    id: z.string().min(1),
    operation: z.enum(REGISTERED_WORKFLOW_OPERATIONS),
    dependsOn: z.array(z.string()).default([]),
    allowFailedDependencies: z.array(z.string()).optional(),
    input: z.record(z.unknown()),
    onError: z.enum(['fail', 'continue']).default('fail'),
  })
  .strict();

export const ExecuteWorkflowActionSchema = z
  .object({
    intent: z.literal('execute_workflow'),
    workflowType: z.literal('prioritized_fulfillment_plan'),
    minOrderTotal: z.number().min(0).default(0),
    timePreset: z.enum(ALLOWED_TIME_PRESETS).default('month_to_date'),
    currency: CurrencyCodeSchema,
    steps: z.array(WorkflowStepSchema).min(1).max(10),
  })
  .strict();

export type ExecuteWorkflowAction = z.infer<typeof ExecuteWorkflowActionSchema>;

export function buildPrioritizedFulfillmentPlanSteps(
  minTotal: number,
  timePreset: TimePreset
): ExecuteWorkflowAction['steps'] {
  return [
    {
      id: 'find_high_value_unfulfilled',
      operation: 'orders.filter_high_value_unfulfilled',
      dependsOn: [],
      input: {
        minTotal,
        timePreset,
      },
      onError: 'fail',
    },
    {
      id: 'verify_payment_readiness',
      operation: 'payments.verify_order_readiness',
      dependsOn: ['find_high_value_unfulfilled'],
      input: {
        orders: '$steps.find_high_value_unfulfilled.orders',
      },
      onError: 'continue',
    },
    {
      id: 'check_stock_readiness',
      operation: 'stock.check_levels',
      dependsOn: ['find_high_value_unfulfilled'],
      input: {
        orders: '$steps.find_high_value_unfulfilled.orders',
      },
      onError: 'continue',
    },
    {
      id: 'build_fulfillment_plan',
      operation: 'fulfillment.prioritize_plan',
      dependsOn: ['find_high_value_unfulfilled', 'verify_payment_readiness', 'check_stock_readiness'],
      allowFailedDependencies: ['verify_payment_readiness', 'check_stock_readiness'],
      input: {
        ordersData: '$steps.find_high_value_unfulfilled',
        paymentReadiness: '$steps.verify_payment_readiness',
        stockData: '$steps.check_stock_readiness',
      },
      onError: 'fail',
    },
  ];
}
