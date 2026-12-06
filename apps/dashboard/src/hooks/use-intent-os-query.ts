import { SpreeError } from '@spree/admin-sdk'
import { adminClient } from '@spree/dashboard-core'
import { useMutation } from '@tanstack/react-query'

export const DEFAULT_INTENT_PROMPT =
  'Compare the three best-selling products this month by revenue, units sold and price.'

export type ExplicitInvestigationTrack = 'products' | 'orders' | 'payments' | 'fulfillment'

export type InvestigationTrack = 'auto' | ExplicitInvestigationTrack

export interface ResponseContextMetadata {
  context_id: string
  expires_at: string
  turn_count: number
  active_subject: string | null
  active_track?: ExplicitInvestigationTrack | null
}

export interface ClarificationInterpretation {
  intent: string
  label: string
  description: string
  example_prompt: string
}

export interface ClarificationRequiredResponse {
  intent: 'clarification_required'
  status: 'clarification_required'
  code: string
  question: string
  missing_fields: string[]
  possible_interpretations: ClarificationInterpretation[]
  suggested_prompts: string[]
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token'
    per_user_rbac_propagated: boolean
  }
  context?: ResponseContextMetadata
}

export interface ConversationSummary {
  context_id: string
  title: string
  active_subject: string | null
  active_track?: ExplicitInvestigationTrack | null
  turn_count: number;
  created_at: string
  last_accessed_at: string
  expires_at: string
}

export interface ConversationMessageRecord {
  message_id: string
  sequence: number
  role: 'user' | 'assistant'
  prompt?: string
  response?: IntentOSResponse
  created_at: string
}

export interface ConversationListResponse {
  conversations: ConversationSummary[]
  has_more: boolean
}

export interface ConversationMessagesResponse {
  context: ConversationSummary
  messages: ConversationMessageRecord[]
  has_more: boolean
  next_before_sequence: number | null
}

export interface RankedProductComparison {
  rank: number
  product_id: string
  name: string
  slug: string | null
  thumbnail_url: string | null
  retail_price: {
    display: string | null
    amount: number | null
    currency: string
  }
  units_sold: number
  net_revenue: {
    amount: number
    display: string | null
    currency: string
  }
  gross_revenue: {
    amount: number
    display: string | null
    currency: string
  }
  shares: {
    revenue_share_pct: number
    units_share_pct: number
  }
  score: number
}

export interface ProductIntelligenceResponse {
  intent: 'compare_top_products'
  period: {
    preset: string
    start: string
    end: string
    timezone: string
  }
  currency: string
  ranking: {
    method: 'weighted_normalized_score' | 'net_revenue' | 'units_sold' | 'retail_price'
    sort_by?: 'weighted_score' | 'revenue' | 'units_sold' | 'price'
    sort_direction?: 'asc' | 'desc'
    revenue_weight: number
    units_weight: number
    tie_breakers: string[]
  }
  totals: {
    net_revenue: number
    gross_revenue: number
    units_sold: number
    products_with_sales: number
  }
  products: RankedProductComparison[]
  explanation: string[]
  limitations: string[]
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token'
    per_user_rbac_propagated: boolean
  }
}

export type OrderPaymentOutcome =
  | 'paid'
  | 'recovered'
  | 'unresolved_failed'
  | 'canceled_voided'
  | 'pending_or_unpaid'

export interface SanitizedPaymentAttempt {
  payment_number: string
  status: string
  amount: number
  captured_amount: number
  currency: string
  payment_method_name: string | null
  card: {
    brand: string
    last4: string
  } | null
  diagnostics: {
    response_code: string | null
    avs_response: string | null
    cvv_response_code: string | null
    cvv_response_message: string | null
    diagnostics_available: boolean
    note: string | null
  }
  created_at: string
  updated_at: string | null
}

export interface InvestigatedOrderPayment {
  order_number: string
  order_status: string
  payment_status: string | null
  outcome: OrderPaymentOutcome
  currency: string
  total: number
  payment_total: number
  attempts_count: number
  failed_attempts_count: number
  voided_attempts_count: number
  completed_attempts_count: number
  created_at: string
  canceled_at: string | null
  attempts: SanitizedPaymentAttempt[]
}

export interface PaymentInvestigationCoverage {
  truncated: boolean
  orders_scanned: number
  maximum_orders: number
  total_matching_orders: number | null
  coverage_warning: string | null
}

export interface PaymentInvestigationResponse {
  intent: 'investigate_payments'
  mode: 'order_lookup' | 'failed_or_retried_orders' | 'summary'
  period: {
    preset: string
    start: string
    end: string
    timezone: string
  } | null
  currency: string
  currencies_present: string[]
  coverage: PaymentInvestigationCoverage
  summary: {
    orders_evaluated: number
    unique_affected_orders: number
    recovered_orders_count: number
    unresolved_failed_orders_count: number
    canceled_voided_orders_count: number
    total_payment_attempts: number
    completed_attempts_count: number
    failed_attempts_count: number
    voided_attempts_count: number
  }
  orders: InvestigatedOrderPayment[]
  explanation: string[]
  limitations: string[]
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token'
    per_user_rbac_propagated: boolean
  }
}

export interface SanitizedOrderLineItem {
  name: string
  quantity: number
  unit_price: number
  total: number
  currency: string
}

export interface SanitizedOrderFulfillment {
  number: string
  status: string
  fulfillment_type: string | null
  fulfilled_at: string | null
  delivered_at: string | null
  tracking: string | null
  tracking_url: string | null
}

export interface SanitizedOrderDetail {
  order_number: string
  order_status: string
  payment_status: string | null
  fulfillment_status: string | null
  currency: string
  total: number
  total_quantity: number
  created_at: string
  completed_at: string | null
  canceled_at: string | null
  cancel_reason_name: string | null
  items: SanitizedOrderLineItem[]
  fulfillments: SanitizedOrderFulfillment[]
}

export interface OrderCurrencyTotal {
  currency: string
  order_count: number
  total_amount: number
}

export interface OrderIntelligenceResponse {
  intent: 'investigate_orders'
  mode: 'order_lookup' | 'filter_orders' | 'order_summary'
  filter?: 'unfulfilled' | 'awaiting_shipment' | 'canceled' | 'multi_shipment'
  period: {
    preset: string
    start: string
    end: string
    timezone: string
  } | null
  currency: string
  currencies_present: string[]
  coverage: PaymentInvestigationCoverage
  summary: {
    orders_evaluated: number
    counts_by_status: Record<string, number>
    counts_by_fulfillment_status: Record<string, number>
    canceled_count: number
    unfulfilled_count: number
    delivered_count: number
    multi_shipment_count: number
    totals_by_currency: OrderCurrencyTotal[]
  }
  orders: SanitizedOrderDetail[]
  explanation: string[]
  limitations: string[]
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token'
    per_user_rbac_propagated: boolean
  }
}

export interface WorkflowStepResult {
  step_id: string
  operation: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'blocked' | 'skipped'
  depends_on: string[]
  required_permissions: string[]
  started_at: string | null
  completed_at: string | null
  duration_ms: number | null
  summary: string
  error?: {
    status_code: number
    code: string
    message: string
  }
}

export interface PrioritizedOrderPlanItem {
  priority_rank: number
  order_number: string
  total: number
  currency: string
  created_at: string
  fulfillment_status: string | null
  payment_status: string | null
  payment_ready: boolean | null
  payment_readiness: 'paid' | 'unpaid_or_failed' | 'unknown_unverified'
  stock_status: 'in_stock' | 'insufficient_stock' | 'out_of_stock' | 'unavailable' | 'unknown'
  items: Array<{
    name: string
    quantity: number
    variant_id: string | null
    available_units: number | null
  }>
}

export interface PrioritizedFulfillmentPlanResult {
  plan_items: PrioritizedOrderPlanItem[]
  total_orders_in_plan: number
  currencies_present: string[]
  coverage: PaymentInvestigationCoverage
  warnings: string[]
}

export interface WorkflowExecutionResponse {
  intent: 'execute_workflow'
  workflow_run_id: string
  workflow_type: 'prioritized_fulfillment_plan'
  status: 'completed' | 'partial' | 'failed'
  period: {
    preset: string
    timezone: string
  }
  currency: string
  steps: WorkflowStepResult[]
  result: PrioritizedFulfillmentPlanResult | null
  explanation: string[]
  limitations: string[]
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token'
    per_user_rbac_propagated: boolean
  }
  context?: ResponseContextMetadata
}

export interface ControlledActionTarget {
  order_id: string
  order_number: string
  order_status: string
  payment_status: string | null
  fulfillment_status: string | null
  currency: string
  total: number
  fulfillment_id?: string | null
  fulfillment_number?: string | null
  payment_id?: string | null
  payment_number?: string | null
}

export interface ActionPreviewResponse {
  intent: 'action_preview'
  action_id: string
  action_type: 'fulfill_order' | 'capture_payment' | 'cancel_order' | 'create_refund'
  status: 'pending_confirmation'
  payload_hash: string
  expires_at: string
  target: ControlledActionTarget
  proposed_changes: {
    summary: string
    operation: string
    endpoint: string
    parameters: Record<string, unknown>
    financial_impact_warning: string | null
  }
  preconditions: {
    preliminary_permission_check: {
      checked: boolean
      allowed: boolean
      required_permissions: string[]
      missing_permissions: string[]
      note: string
    }
    business_rules: Array<{
      rule: string
      passed: boolean
      message: string
    }>
  }
  before_state: Record<string, unknown>
  explanation: string[]
  limitations: string[]
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token'
    per_user_rbac_propagated: boolean
  }
  context?: ResponseContextMetadata
}

export interface ActionExecutionResponse {
  intent: 'action_execution'
  action_id: string
  workflow_run_id: string | null
  action_type: 'fulfill_order' | 'capture_payment' | 'cancel_order' | 'create_refund'
  status: 'completed' | 'partial' | 'failed' | 'uncertain' | 'canceled' | 'expired'
  target: ControlledActionTarget
  steps: WorkflowStepResult[]
  verification: {
    verified: boolean
    checked_at: string | null
    reconciled_uncertain: boolean
    before_state: Record<string, unknown>
    after_state: Record<string, unknown> | null
    summary: string
  }
  explanation: string[]
  limitations: string[]
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token'
    per_user_rbac_propagated: boolean
  }
  context?: ResponseContextMetadata
}

export type FailedQueryCategory =
  | 'business_rule'
  | 'authorization'
  | 'network'
  | 'timeout_uncertain'

export interface FailedQuerySuggestion {
  label: string
  prompt: string
}

export interface FailedQueryResponse {
  intent: 'failed_query'
  category: FailedQueryCategory
  title: string
  message: string
  original_prompt: string
  change_status: 'no_changes_confirmed' | 'unverified'
  allow_edit_and_retry: boolean
  http_status?: number
  suggestions?: FailedQuerySuggestion[]
}

export type IntentOSResponse =
  | ProductIntelligenceResponse
  | PaymentInvestigationResponse
  | OrderIntelligenceResponse
  | WorkflowExecutionResponse
  | ActionPreviewResponse
  | ActionExecutionResponse
  | FailedQueryResponse
  | ClarificationRequiredResponse

export function validateIntentPrompt(prompt: string): string | null {
  const trimmed = prompt.trim()
  if (trimmed.length === 0) {
    return 'Please enter a business question before submitting.'
  }
  if (trimmed.length > 500) {
    return 'Prompt must be 500 characters or fewer.'
  }
  return null
}

export function formatIntentOsError(
  error: unknown,
  context: 'products' | 'payments' | 'general' = 'products'
): string {
  if (error instanceof SpreeError) {
    if (error.status === 401) {
      return 'Your admin session could not be authenticated. Please sign in again.'
    }
    if (error.status === 403) {
      if (context === 'payments') {
        return 'You do not have permission to investigate orders or payments for this store.'
      }
      if (context === 'general') {
        return "You don't have permission to view this information."
      }
      return 'You do not have permission to view product intelligence for this store.'
    }
    if (error.status === 404) {
      return 'This conversation has expired or was not found. Start a new conversation to continue.'
    }
    if (error.status === 422) {
      return error.message || "I can't help with that request yet. Try asking about products, orders, payments, or fulfillment."
    }
    if (error.status === 400) {
      return error.message || 'Please check your request and try again.'
    }
    if (error.status === 502 || error.status === 504) {
      return "I couldn't retrieve the information just now. Please try again."
    }
    return error.message || 'Unable to complete the IntentOS request.'
  }

  if (error instanceof Error && error.message) {
    return error.message
  }

  return 'An unexpected error occurred while querying IntentOS.'
}

export type ClassifiedQueryError =
  | {
      kind: 'preserve_draft'
      category: 'network'
      message: string
    }
  | {
      kind: 'append_failed_turn'
      response: FailedQueryResponse
    }

function toBusinessFriendlyFailureMessage(rawMessage: string, errorCode?: string): string {
  if (rawMessage.includes('No capturable payment was found on this order')) {
    return 'This order has already been paid or has no authorized payment available to capture.'
  }
  if (rawMessage.includes('No unshipped fulfillment was found on this order')) {
    return 'This order has no pending items left to ship.'
  }
  if (rawMessage.includes('No completed/captured payment was found to refund on this order')) {
    return 'There is no captured payment on this order available to refund.'
  }
  if (rawMessage.includes('does not have a completed payment')) {
    return 'Payment has not been received for this order yet, so it cannot be shipped.'
  }
  if (rawMessage.includes('Unsupported or ambiguous time range')) {
    return "I can't filter by that date range yet. Try today, yesterday, last 7 days, this week, this month, last month, last 30 days, this quarter, or this year."
  }
  if (
    errorCode === 'unsupported_intent' ||
    rawMessage.includes('Unsupported request') ||
    rawMessage.includes('currently supports read-only')
  ) {
    return "I can't help with that request yet. Try asking about products, orders, payments, or fulfillment."
  }
  if (errorCode === 'action_precondition_failed') {
    return "This action isn't available for this order."
  }
  return rawMessage
}

function extractFailedQuerySuggestions(error: SpreeError): FailedQuerySuggestion[] | undefined {
  const details = error.details as { suggestions?: unknown } | undefined
  const raw = details?.suggestions
  if (!Array.isArray(raw)) return undefined

  const valid = raw
    .filter(
      (item): item is FailedQuerySuggestion =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as FailedQuerySuggestion).label === 'string' &&
        (item as FailedQuerySuggestion).label.trim().length > 0 &&
        typeof (item as FailedQuerySuggestion).prompt === 'string' &&
        (item as FailedQuerySuggestion).prompt.trim().length > 0
    )
    .slice(0, 3)
    .map((item) => ({
      label: item.label.trim(),
      prompt: item.prompt.trim(),
    }))

  return valid.length > 0 ? valid : undefined
}

export function classifyIntentOsQueryError(
  error: unknown,
  originalPrompt: string
): ClassifiedQueryError {
  if (error instanceof SpreeError) {
    if (!error.status || error.status === 0) {
      return {
        kind: 'preserve_draft',
        category: 'network',
        message: "I couldn't retrieve the information just now. Your draft has been preserved so you can try again.",
      }
    }

    const suggestions = extractFailedQuerySuggestions(error)

    if (error.status === 401 || error.status === 403) {
      return {
        kind: 'append_failed_turn',
        response: {
          intent: 'failed_query',
          category: 'authorization',
          title: error.status === 401 ? 'Session authentication required' : 'Access not permitted',
          message: formatIntentOsError(error, 'general'),
          original_prompt: originalPrompt,
          change_status: 'no_changes_confirmed',
          allow_edit_and_retry: true,
          http_status: error.status,
          ...(error.status === 403 && suggestions ? { suggestions } : {}),
        },
      }
    }

    if (error.status === 502 || error.status === 504 || error.status >= 500) {
      return {
        kind: 'append_failed_turn',
        response: {
          intent: 'failed_query',
          category: 'timeout_uncertain',
          title: 'Result could not be verified',
          message:
            "I couldn't verify whether this action completed. Please check the order before trying again.",
          original_prompt: originalPrompt,
          change_status: 'unverified',
          allow_edit_and_retry: false,
          http_status: error.status,
        },
      }
    }

    return {
      kind: 'append_failed_turn',
      response: {
        intent: 'failed_query',
        category: 'business_rule',
        title: 'Request could not be completed',
        message: toBusinessFriendlyFailureMessage(formatIntentOsError(error, 'general'), error.code),
        original_prompt: originalPrompt,
        change_status: 'no_changes_confirmed',
        allow_edit_and_retry: true,
        http_status: error.status,
        ...(suggestions ? { suggestions } : {}),
      },
    }
  }

  return {
    kind: 'preserve_draft',
    category: 'network',
    message: "I couldn't retrieve the information just now. Your draft has been preserved so you can try again.",
  }
}

export async function executeIntentOsQuery(
  prompt: string,
  contextId?: string | null,
  investigationTrack?: InvestigationTrack
): Promise<IntentOSResponse> {
  const validationError = validateIntentPrompt(prompt)
  if (validationError) {
    throw new Error(validationError)
  }

  return adminClient.request<IntentOSResponse>('POST', '/intent-os/query', {
    body: {
      prompt: prompt.trim(),
      ...(contextId ? { context_id: contextId } : {}),
      ...(investigationTrack ? { investigation_track: investigationTrack } : {}),
    },
  })
}

export function useIntentOsQuery() {
  return useMutation({
    mutationFn: (
      input:
        | string
        | { prompt: string; contextId?: string | null; investigationTrack?: InvestigationTrack }
    ) =>
      typeof input === 'string'
        ? executeIntentOsQuery(input)
        : executeIntentOsQuery(input.prompt, input.contextId, input.investigationTrack),
  })
}

export async function confirmIntentOsAction(
  actionId: string,
  payloadHash?: string
): Promise<ActionExecutionResponse> {
  return adminClient.request<ActionExecutionResponse>(
    'POST',
    `/intent-os/actions/${encodeURIComponent(actionId)}/confirm`,
    {
      body: payloadHash ? { payload_hash: payloadHash } : {},
    }
  )
}

export async function cancelIntentOsAction(actionId: string): Promise<ActionExecutionResponse> {
  return adminClient.request<ActionExecutionResponse>(
    'POST',
    `/intent-os/actions/${encodeURIComponent(actionId)}/cancel`,
    { body: {} }
  )
}

export function useConfirmIntentOsAction() {
  return useMutation({
    mutationFn: ({ actionId, payloadHash }: { actionId: string; payloadHash?: string }) =>
      confirmIntentOsAction(actionId, payloadHash),
  })
}

export function useCancelIntentOsAction() {
  return useMutation({
    mutationFn: (actionId: string) => cancelIntentOsAction(actionId),
  })
}

export async function fetchIntentOsConversations(
  limit = 20,
  offset = 0
): Promise<ConversationListResponse> {
  return adminClient.request<ConversationListResponse>(
    'GET',
    `/intent-os/conversations?limit=${limit}&offset=${offset}`
  )
}

export async function fetchIntentOsConversationMessages(
  contextId: string,
  beforeSequence?: number | null
): Promise<ConversationMessagesResponse> {
  const query = beforeSequence ? `?limit=10&before_sequence=${beforeSequence}` : '?limit=10'
  return adminClient.request<ConversationMessagesResponse>(
    'GET',
    `/intent-os/conversations/${encodeURIComponent(contextId)}/messages${query}`
  )
}

export async function executePaymentInvestigationQuery(
  prompt: string
): Promise<PaymentInvestigationResponse> {
  const validationError = validateIntentPrompt(prompt)
  if (validationError) {
    throw new Error(validationError)
  }

  const response = await adminClient.request<IntentOSResponse>('POST', '/intent-os/query', {
    body: { prompt: prompt.trim() },
  })

  if (response.intent !== 'investigate_payments') {
    throw new Error(
      'This query was interpreted as Product Intelligence. Please use the IntentOS Product Intelligence page (/intent-os) or ask a payment investigation question.'
    )
  }

  return response
}

export function usePaymentInvestigationQuery() {
  return useMutation({
    mutationFn: (prompt: string) => executePaymentInvestigationQuery(prompt),
  })
}
