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
