import { ClarificationAction } from '../intents/schemas/clarification.schema.js';
import { VerifiedUserPrincipal } from '../types/auth.js';

export type ContextIntentName =
  | 'compare_top_products'
  | 'investigate_orders'
  | 'investigate_payments'
  | 'execute_workflow'
  | 'action_preview'
  | 'action_execution'
  | 'clarification_required';

export type ExplicitInvestigationTrack = 'products' | 'orders' | 'payments' | 'fulfillment';

export type InvestigationTrack = 'auto' | ExplicitInvestigationTrack;

export type ContextActiveSubject = Exclude<ContextIntentName, 'clarification_required'>;

export interface ContextOrderRef {
  kind: 'order';
  turnId: string;
  resultType: 'investigate_orders';
  ordinal: number;
  orderNumber: string;
  orderStatus?: string;
  paymentStatus?: string | null;
  fulfillmentStatus?: string | null;
  total?: number;
  currency?: string;
}

export interface ContextProductRef {
  kind: 'product';
  turnId: string;
  resultType: 'compare_top_products';
  ordinal: number;
  productId: string;
  name: string;
  rank: number;
  netRevenue?: number;
  unitsSold?: number;
  retailPrice?: number | null;
  currency?: string;
}

export interface ContextPaymentInvestigationRef {
  kind: 'payment_investigation';
  turnId: string;
  resultType: 'investigate_payments';
  ordinal: number;
  orderNumber: string;
  orderStatus?: string;
  paymentStatus?: string | null;
  outcome?: string;
  total?: number;
  currency?: string;
  attemptsCount?: number;
}

export interface ContextWorkflowResultRef {
  kind: 'workflow_result';
  turnId: string;
  resultType: 'execute_workflow';
  ordinal: number;
  workflowRunId: string;
  workflowType: 'prioritized_fulfillment_plan';
  orderNumber: string;
  total?: number;
  currency?: string;
  paymentReadiness?: string;
  stockStatus?: string;
}

export type ContextEntityRef =
  | ContextOrderRef
  | ContextProductRef
  | ContextPaymentInvestigationRef
  | ContextWorkflowResultRef;

export interface ContextCoverageMetadata {
  completeness?: 'complete' | 'partial' | 'unknown';
  truncated: boolean;
  rawScanned?: number;
  ordersScanned?: number;
  totalMatchingOrders?: number | null;
  refsTruncated: boolean;
  totalResultCount?: number;
}

export interface ConversationTurn {
  turnId: string;
  sequence: number;
  intent: ContextIntentName;
  normalizedParams: Record<string, unknown>;
  resultType: ContextIntentName;
  entityRefs: ContextEntityRef[];
  resultOrdering: string[];
  coverage?: ContextCoverageMetadata;
  createdAt: number;
}

export interface PendingClarification {
  code: ClarificationAction['code'];
  originalAction: ClarificationAction;
  baseIntent: ContextActiveSubject | null;
  missingFields: string[];
  possibleInterpretations: ClarificationAction['possible_interpretations'];
  createdAt: number;
  originatingTurnId: string;
}

export interface ConversationContext {
  contextId: string;
  storeId: string;
  verifiedUserId: string;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt: number;
  version: number;
  turnCount: number;
  activeSubject: ContextActiveSubject | null;
  activeTrack?: ExplicitInvestigationTrack | null;
  turns: ConversationTurn[];
  pendingClarification: PendingClarification | null;
}

export type NewContextEntityRef =
  | Omit<ContextOrderRef, 'turnId' | 'ordinal'>
  | Omit<ContextProductRef, 'turnId' | 'ordinal'>
  | Omit<ContextPaymentInvestigationRef, 'turnId' | 'ordinal'>
  | Omit<ContextWorkflowResultRef, 'turnId' | 'ordinal'>;

export interface AppendTurnInput {
  intent: ContextIntentName;
  normalizedParams: Record<string, unknown>;
  resultType: ContextIntentName;
  entityRefs: NewContextEntityRef[];
  resultOrdering: string[];
  coverage?: Omit<ContextCoverageMetadata, 'refsTruncated'> & { refsTruncated?: boolean };
  activeSubject?: ContextActiveSubject | null;
  activeTrack?: ExplicitInvestigationTrack | null;
  pendingClarification?: Omit<PendingClarification, 'originatingTurnId' | 'createdAt'> | null;
}

export interface ConversationContextLimits {
  ttlMs: number;
  maxContextsPerUserStore: number;
  maxTurnsPerContext: number;
  maxEntityRefsPerContext: number;
  maxGlobalContexts: number;
}

export interface ConversationContextStore {
  create(principal: VerifiedUserPrincipal, initialTurn?: AppendTurnInput): Promise<ConversationContext>;
  get(contextId: string, principal: VerifiedUserPrincipal): Promise<ConversationContext | null>;
  appendTurn(
    contextId: string,
    principal: VerifiedUserPrincipal,
    turnInput: AppendTurnInput
  ): Promise<ConversationContext | null>;
  update(
    contextId: string,
    principal: VerifiedUserPrincipal,
    updater: (current: ConversationContext) => ConversationContext | Promise<ConversationContext>
  ): Promise<ConversationContext | null>;
  delete(contextId: string, principal: VerifiedUserPrincipal): Promise<boolean>;
  sweepExpired(): Promise<number>;
}

export interface ConversationSummary {
  context_id: string;
  title: string;
  active_subject: ContextActiveSubject | null;
  active_track?: ExplicitInvestigationTrack | null;
  turn_count: number;
  created_at: string;
  last_accessed_at: string;
  expires_at: string;
}

export interface ConversationMessageRecord {
  message_id: string;
  sequence: number;
  role: 'user' | 'assistant';
  prompt?: string;
  response?: unknown;
  created_at: string;
}

export interface ConversationHistoryStore extends ConversationContextStore {
  recordExchange?(
    contextId: string,
    principal: VerifiedUserPrincipal,
    prompt: string,
    response: unknown
  ): Promise<void>;
  listConversations(
    principal: VerifiedUserPrincipal,
    options?: { limit?: number; offset?: number }
  ): Promise<{ conversations: ConversationSummary[]; has_more: boolean }>;
  getMessages(
    contextId: string,
    principal: VerifiedUserPrincipal,
    options?: { limit?: number; beforeSequence?: number }
  ): Promise<{
    context: ConversationSummary;
    messages: ConversationMessageRecord[];
    has_more: boolean;
    next_before_sequence: number | null;
  } | null>;
}
