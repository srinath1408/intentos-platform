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
  maximum_orders: number;
  total_matching_orders: number | null;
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
}

export type IntentOSResponse = ProductIntelligenceResponse | PaymentInvestigationResponse;
