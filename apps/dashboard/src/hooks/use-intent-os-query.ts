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

export function formatIntentOsError(error: unknown): string {
  if (error instanceof SpreeError) {
    if (error.status === 401) {
      return 'Your admin session could not be authenticated. Please sign in again.'
    }
    if (error.status === 403) {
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

export async function executeIntentOsQuery(prompt: string): Promise<ProductIntelligenceResponse> {
  const validationError = validateIntentPrompt(prompt)
  if (validationError) {
    throw new Error(validationError)
  }

  return adminClient.request<ProductIntelligenceResponse>('POST', '/intent-os/query', {
    body: { prompt: prompt.trim() },
  })
}

export function useIntentOsQuery() {
  return useMutation({
    mutationFn: (prompt: string) => executeIntentOsQuery(prompt),
  })
}
