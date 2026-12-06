import { z } from 'zod';
import { ClarificationActionSchema, ClarificationInterpretationSchema } from '../intents/schemas/clarification.schema.js';

export const ContextIntentNameSchema = z.enum([
  'compare_top_products',
  'investigate_orders',
  'investigate_payments',
  'execute_workflow',
  'action_preview',
  'action_execution',
  'clarification_required',
]);

export const ExplicitInvestigationTrackSchema = z.enum([
  'products',
  'orders',
  'payments',
  'fulfillment',
]);

export const InvestigationTrackSchema = z.enum([
  'auto',
  'products',
  'orders',
  'payments',
  'fulfillment',
]);

export const ContextActiveSubjectSchema = z.enum([
  'compare_top_products',
  'investigate_orders',
  'investigate_payments',
  'execute_workflow',
  'action_preview',
  'action_execution',
]);

export const ContextOrderRefSchema = z.object({
  kind: z.literal('order'),
  turnId: z.string().min(1),
  resultType: z.literal('investigate_orders'),
  ordinal: z.number().int().min(0),
  orderNumber: z.string().min(1),
  orderStatus: z.string().optional(),
  paymentStatus: z.string().nullable().optional(),
  fulfillmentStatus: z.string().nullable().optional(),
  total: z.number().optional(),
  currency: z.string().optional(),
});

export const ContextProductRefSchema = z.object({
  kind: z.literal('product'),
  turnId: z.string().min(1),
  resultType: z.literal('compare_top_products'),
  ordinal: z.number().int().min(0),
  productId: z.string().min(1),
  name: z.string().min(1),
  rank: z.number().int().min(1),
  netRevenue: z.number().optional(),
  unitsSold: z.number().optional(),
  retailPrice: z.number().nullable().optional(),
  currency: z.string().optional(),
});

export const ContextPaymentInvestigationRefSchema = z.object({
  kind: z.literal('payment_investigation'),
  turnId: z.string().min(1),
  resultType: z.literal('investigate_payments'),
  ordinal: z.number().int().min(0),
  orderNumber: z.string().min(1),
  orderStatus: z.string().optional(),
  paymentStatus: z.string().nullable().optional(),
  outcome: z.string().optional(),
  total: z.number().optional(),
  currency: z.string().optional(),
  attemptsCount: z.number().int().min(0).optional(),
});

export const ContextWorkflowResultRefSchema = z.object({
  kind: z.literal('workflow_result'),
  turnId: z.string().min(1),
  resultType: z.literal('execute_workflow'),
  ordinal: z.number().int().min(0),
  workflowRunId: z.string().min(1),
  workflowType: z.literal('prioritized_fulfillment_plan'),
  orderNumber: z.string().min(1),
  total: z.number().optional(),
  currency: z.string().optional(),
  paymentReadiness: z.string().optional(),
  stockStatus: z.string().optional(),
});

export const ContextEntityRefSchema = z.discriminatedUnion('kind', [
  ContextOrderRefSchema,
  ContextProductRefSchema,
  ContextPaymentInvestigationRefSchema,
  ContextWorkflowResultRefSchema,
]);

export const ContextCoverageMetadataSchema = z.object({
  completeness: z.enum(['complete', 'partial', 'unknown']).optional(),
  truncated: z.boolean(),
  rawScanned: z.number().int().min(0).optional(),
  ordersScanned: z.number().int().min(0).optional(),
  totalMatchingOrders: z.number().int().min(0).nullable().optional(),
  refsTruncated: z.boolean(),
  totalResultCount: z.number().int().min(0).optional(),
});

export const ConversationTurnSchema = z.object({
  turnId: z.string().min(1),
  sequence: z.number().int().min(1),
  intent: ContextIntentNameSchema,
  normalizedParams: z.record(z.unknown()),
  resultType: ContextIntentNameSchema,
  entityRefs: z.array(ContextEntityRefSchema),
  resultOrdering: z.array(z.string()),
  coverage: ContextCoverageMetadataSchema.optional(),
  createdAt: z.number().int().min(0),
});

export const PendingClarificationSchema = z.object({
  code: ClarificationActionSchema.shape.code,
  originalAction: ClarificationActionSchema,
  baseIntent: ContextActiveSubjectSchema.nullable(),
  missingFields: z.array(z.string()),
  possibleInterpretations: z.array(ClarificationInterpretationSchema),
  createdAt: z.number().int().min(0),
  originatingTurnId: z.string().min(1),
});

export const ConversationContextSchema = z.object({
  contextId: z.string().uuid(),
  storeId: z.string().min(1),
  verifiedUserId: z.string().min(1),
  createdAt: z.number().int().min(0),
  lastAccessedAt: z.number().int().min(0),
  expiresAt: z.number().int().min(0),
  version: z.number().int().min(1),
  turnCount: z.number().int().min(0),
  activeSubject: ContextActiveSubjectSchema.nullable(),
  activeTrack: ExplicitInvestigationTrackSchema.nullable().optional(),
  turns: z.array(ConversationTurnSchema),
  pendingClarification: PendingClarificationSchema.nullable(),
});
