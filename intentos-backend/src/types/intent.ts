export interface RankedProductComparison {
  rank: number;
  product_id: string;
  name: string;
  slug: string | null;
  thumbnail_url: string | null;
  retail_price: {
    display: string | null;
    amount: number | null;
    currency: string;
  };
  units_sold: number;
  net_revenue: {
    amount: number;
    display: string | null;
    currency: string;
  };
  gross_revenue: {
    amount: number;
    display: string | null;
    currency: string;
  };
  shares: {
    revenue_share_pct: number;
    units_share_pct: number;
  };
  score: number;
}

export interface ResponseContextMetadata {
  context_id: string;
  expires_at: string;
  turn_count: number;
  active_subject: string | null;
}

export interface ProductIntelligenceResponse {
  intent: 'compare_top_products';
  period: {
    preset: string;
    start: string;
    end: string;
    timezone: string;
  };
  currency: string;
  ranking: {
    method: 'weighted_normalized_score' | 'net_revenue' | 'units_sold' | 'retail_price';
    sort_by: 'weighted_score' | 'revenue' | 'units_sold' | 'price';
    sort_direction: 'asc' | 'desc';
    revenue_weight: number;
    units_weight: number;
    tie_breakers: string[];
  };
  totals: {
    net_revenue: number;
    gross_revenue: number;
    units_sold: number;
    products_with_sales: number;
  };
  products: RankedProductComparison[];
  explanation: string[];
  limitations: string[];
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token';
    per_user_rbac_propagated: boolean;
  };
  context?: ResponseContextMetadata;
}

export type OrderPaymentOutcome =
  | 'paid'
  | 'recovered'
  | 'unresolved_failed'
  | 'canceled_voided'
  | 'pending_or_unpaid';

export interface SanitizedPaymentAttempt {
  payment_number: string;
  status: string;
  amount: number;
  captured_amount: number;
  currency: string;
  payment_method_name: string | null;
  card: {
    brand: string;
    last4: string;
  } | null;
  diagnostics: {
    response_code: string | null;
    avs_response: string | null;
    cvv_response_code: string | null;
    cvv_response_message: string | null;
    diagnostics_available: boolean;
    note: string | null;
  };
  created_at: string;
  updated_at: string | null;
}

export interface InvestigatedOrderPayment {
  order_number: string;
  order_status: string;
  payment_status: string | null;
  outcome: OrderPaymentOutcome;
  currency: string;
  total: number;
  payment_total: number;
  attempts_count: number;
  failed_attempts_count: number;
  voided_attempts_count: number;
  completed_attempts_count: number;
  created_at: string;
  canceled_at: string | null;
  attempts: SanitizedPaymentAttempt[];
}

export interface PaymentInvestigationCoverage {
  truncated: boolean;
  orders_scanned: number;
  raw_scanned?: number;
  pages_scanned?: number;
  maximum_orders: number;
  total_matching_orders: number | null;
  completeness?: 'complete' | 'partial' | 'unknown';
  coverage_warning: string | null;
}

export interface PaymentInvestigationResponse {
  intent: 'investigate_payments';
  mode: 'order_lookup' | 'failed_or_retried_orders' | 'summary';
  period: {
    preset: string;
    start: string;
    end: string;
    timezone: string;
  } | null;
  currency: string;
  currencies_present: string[];
  coverage: PaymentInvestigationCoverage;
  summary: {
    orders_evaluated: number;
    unique_affected_orders: number;
    recovered_orders_count: number;
    unresolved_failed_orders_count: number;
    canceled_voided_orders_count: number;
    total_payment_attempts: number;
    completed_attempts_count: number;
    failed_attempts_count: number;
    voided_attempts_count: number;
  };
  orders: InvestigatedOrderPayment[];
  explanation: string[];
  limitations: string[];
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token';
    per_user_rbac_propagated: boolean;
  };
  context?: ResponseContextMetadata;
}

export interface SanitizedOrderLineItem {
  name: string;
  quantity: number;
  unit_price: number;
  total: number;
  currency: string;
}

export interface SanitizedOrderFulfillment {
  number: string;
  status: string;
  fulfillment_type: string | null;
  fulfilled_at: string | null;
  delivered_at: string | null;
  tracking: string | null;
  tracking_url: string | null;
}

export interface SanitizedOrderDetail {
  order_number: string;
  order_status: string;
  payment_status: string | null;
  fulfillment_status: string | null;
  currency: string;
  total: number;
  total_quantity: number;
  created_at: string;
  completed_at: string | null;
  canceled_at: string | null;
  cancel_reason_name: string | null;
  items: SanitizedOrderLineItem[];
  fulfillments: SanitizedOrderFulfillment[];
}

export interface OrderCurrencyTotal {
  currency: string;
  order_count: number;
  total_amount: number;
}

export interface OrderIntelligenceResponse {
  intent: 'investigate_orders';
  mode: 'order_lookup' | 'filter_orders' | 'order_summary';
  filter?: 'unfulfilled' | 'awaiting_shipment' | 'canceled' | 'multi_shipment';
  period: {
    preset: string;
    start: string;
    end: string;
    timezone: string;
  } | null;
  currency: string;
  currencies_present: string[];
  coverage: PaymentInvestigationCoverage;
  summary: {
    orders_evaluated: number;
    counts_by_status: Record<string, number>;
    counts_by_fulfillment_status: Record<string, number>;
    canceled_count: number;
    unfulfilled_count: number;
    delivered_count: number;
    multi_shipment_count: number;
    totals_by_currency: OrderCurrencyTotal[];
  };
  orders: SanitizedOrderDetail[];
  explanation: string[];
  limitations: string[];
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token';
    per_user_rbac_propagated: boolean;
  };
  context?: ResponseContextMetadata;
}

export interface WorkflowStepResult {
  step_id: string;
  operation: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'blocked' | 'skipped';
  depends_on: string[];
  required_permissions: string[];
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  summary: string;
  error?: {
    status_code: number;
    code: string;
    message: string;
  };
}

export interface WorkflowExecutionResponse {
  intent: 'execute_workflow';
  workflow_run_id: string;
  workflow_type: 'prioritized_fulfillment_plan';
  status: 'completed' | 'partial' | 'failed';
  period: {
    preset: string;
    timezone: string;
  };
  currency: string;
  steps: WorkflowStepResult[];
  result: unknown;
  explanation: string[];
  limitations: string[];
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token';
    per_user_rbac_propagated: boolean;
  };
  context?: ResponseContextMetadata;
}

export interface ClarificationInterpretation {
  intent: string;
  label: string;
  description: string;
  example_prompt: string;
}

export interface ClarificationRequiredResponse {
  intent: 'clarification_required';
  status: 'clarification_required';
  code:
    | 'ambiguous_order_investigation'
    | 'missing_product_comparison_criterion'
    | 'ambiguous_intent'
    | 'missing_required_parameter';
  question: string;
  missing_fields: string[];
  possible_interpretations: ClarificationInterpretation[];
  suggested_prompts: string[];
  authorization_context: {
    spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token';
    per_user_rbac_propagated: boolean;
  };
  context?: ResponseContextMetadata;
}

export type IntentOSResponse =
  | ProductIntelligenceResponse
  | PaymentInvestigationResponse
  | OrderIntelligenceResponse
  | WorkflowExecutionResponse
  | ClarificationRequiredResponse;
