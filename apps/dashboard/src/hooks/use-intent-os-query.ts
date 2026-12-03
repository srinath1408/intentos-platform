import { SpreeError } from '@spree/admin-sdk'
import { adminClient } from '@spree/dashboard-core'
import { useMutation } from '@tanstack/react-query'

export const DEFAULT_INTENT_PROMPT =
  'Compare the three best-selling products this month by revenue, units sold and price.'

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
    method: 'weighted_normalized_score'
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

export type IntentOSResponse =
  | ProductIntelligenceResponse
  | PaymentInvestigationResponse
  | OrderIntelligenceResponse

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
        return 'You do not have permission to access this IntentOS data for this store.'
      }
      return 'You do not have permission to view product intelligence for this store.'
    }
    if (error.status === 422) {
      return error.message || 'This question is not supported yet.'
    }
    if (error.status === 400) {
      return error.message || 'Please check your prompt and try again.'
    }
    if (error.status === 502 || error.status === 504) {
      return 'IntentOS or Spree reporting service is temporarily unavailable.'
    }
    return error.message || 'Unable to complete the IntentOS request.'
  }

  if (error instanceof Error && error.message) {
    return error.message
  }

  return 'An unexpected error occurred while querying IntentOS.'
}

export async function executeIntentOsQuery(prompt: string): Promise<IntentOSResponse> {
  const validationError = validateIntentPrompt(prompt)
  if (validationError) {
    throw new Error(validationError)
  }

  return adminClient.request<IntentOSResponse>('POST', '/intent-os/query', {
    body: { prompt: prompt.trim() },
  })
}

export function useIntentOsQuery() {
  return useMutation({
    mutationFn: (prompt: string) => executeIntentOsQuery(prompt),
  })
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
