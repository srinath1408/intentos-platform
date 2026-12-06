import { SpreeClient, SpreeRequestAuth } from '../clients/spree-client.js';
import {
  parseFormattedPriceAmount,
  parseMoney,
  resolveStoreCurrency,
  roundCurrency,
} from '../domain/money.js';
import { normalizeStoreTimezone } from '../domain/time-range.js';
import {
  CompareTopProductsAction,
  ProductSortBy,
  SortDirection,
} from '../intents/schemas/compare-top-products.schema.js';
import { IntentOsAuthContext } from '../middleware/auth.js';
import { VerifiedUserPrincipal } from '../types/auth.js';
import { ProductIntelligenceResponse, RankedProductComparison } from '../types/intent.js';
import { SpreeMe, SpreeReportingRow, SpreeStore } from '../types/spree.js';

const REPORTING_MAX_LIMIT = 1000;

interface ScoredRow {
  productId: string;
  name: string;
  slug: string | null;
  thumbnailUrl: string | null;
  retailPriceDisplay: string | null;
  retailPriceAmount: number | null;
  unitsSold: number;
  netRevenue: number;
  netRevenueDisplay: string | null;
  grossRevenue: number;
  grossRevenueDisplay: string | null;
  revenueShare: number;
  unitsShare: number;
  rawScorePct: number;
}

function compareDirectional(a: number, b: number, direction: SortDirection): number {
  return direction === 'asc' ? a - b : b - a;
}

function compareNullablePrice(a: number | null, b: number | null, direction: SortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return compareDirectional(a, b, direction);
}

export function rankReportingRows(
  rows: SpreeReportingRow[],
  totalNetRevenue: number,
  totalUnitsSold: number,
  currency: string,
  limit: number,
  revenueWeight: number,
  unitsWeight: number,
  sortBy: ProductSortBy = 'weighted_score',
  sortDirection: SortDirection = 'desc'
): RankedProductComparison[] {
  const scored: ScoredRow[] = rows.map((row) => {
    const product = row.dimensions.product;
    const netRevenue = parseMoney(row.metrics.net_sales.value);
    const grossRevenue = parseMoney(row.metrics.gross_sales?.value ?? row.metrics.net_sales.value);
    const unitsSold = row.metrics.units_sold.value;

    const revenueShare = totalNetRevenue > 0 ? netRevenue / totalNetRevenue : 0;
    const unitsShare = totalUnitsSold > 0 ? unitsSold / totalUnitsSold : 0;
    const rawScorePct = (revenueWeight * revenueShare + unitsWeight * unitsShare) * 100;

    const retailPriceDisplay = product.meta?.price ?? null;

    return {
      productId: product.id,
      name: product.label,
      slug: product.meta?.slug ?? null,
      thumbnailUrl: product.meta?.thumbnail_url ?? null,
      retailPriceDisplay,
      retailPriceAmount: parseFormattedPriceAmount(retailPriceDisplay),
      unitsSold,
      netRevenue,
      netRevenueDisplay: row.metrics.net_sales.display ?? null,
      grossRevenue,
      grossRevenueDisplay: row.metrics.gross_sales?.display ?? null,
      revenueShare,
      unitsShare,
      rawScorePct,
    };
  });

  scored.sort((a, b) => {
    let primary = 0;
    switch (sortBy) {
      case 'revenue':
        primary = compareDirectional(a.netRevenue, b.netRevenue, sortDirection);
        break;
      case 'units_sold':
        primary = compareDirectional(a.unitsSold, b.unitsSold, sortDirection);
        break;
      case 'price':
        primary = compareNullablePrice(a.retailPriceAmount, b.retailPriceAmount, sortDirection);
        break;
      case 'weighted_score':
      default:
        primary = compareDirectional(a.rawScorePct, b.rawScorePct, sortDirection);
        break;
    }
    if (primary !== 0) return primary;

    const revTie = compareDirectional(a.netRevenue, b.netRevenue, sortDirection);
    if (revTie !== 0) return revTie;

    const unitsTie = compareDirectional(a.unitsSold, b.unitsSold, sortDirection);
    if (unitsTie !== 0) return unitsTie;

    return a.productId.localeCompare(b.productId);
  });

  return scored.slice(0, limit).map((item, idx) => ({
    rank: idx + 1,
    product_id: item.productId,
    name: item.name,
    slug: item.slug,
    thumbnail_url: item.thumbnailUrl,
    retail_price: {
      display: item.retailPriceDisplay,
      amount: item.retailPriceAmount,
      currency,
    },
    units_sold: item.unitsSold,
    net_revenue: {
      amount: roundCurrency(item.netRevenue, 2),
      display: item.netRevenueDisplay,
      currency,
    },
    gross_revenue: {
      amount: roundCurrency(item.grossRevenue, 2),
      display: item.grossRevenueDisplay,
      currency,
    },
    shares: {
      revenue_share_pct: roundCurrency(item.revenueShare * 100, 2),
      units_share_pct: roundCurrency(item.unitsShare * 100, 2),
    },
    score: roundCurrency(item.rawScorePct, 2),
  }));
}

export class CompareTopProductsExecutor {
  constructor(private readonly spreeClient: SpreeClient) {}

  get authMode(): 'service_api_key' | 'admin_bearer_token' {
    return this.spreeClient.authMode;
  }

  async authenticateUser(authContext: Extract<IntentOsAuthContext, { mode: 'user_jwt' }>): Promise<SpreeStore> {
    return this.spreeClient.getStore({
      mode: 'user_jwt',
      userJwt: authContext.userJwt,
      storeId: authContext.storeId,
    });
  }

  async resolveVerifiedHistoryPrincipal(
    authContext: Extract<IntentOsAuthContext, { mode: 'user_jwt' }>
  ): Promise<VerifiedUserPrincipal> {
    const me = await this.spreeClient.getMe({
      mode: 'user_jwt',
      userJwt: authContext.userJwt,
      storeId: authContext.storeId,
    });

    return {
      storeId: authContext.storeId,
      verifiedUserId: me.user.id,
      authMode: 'user_jwt',
    };
  }

  async resolveVerifiedPrincipal(
    authContext: Extract<IntentOsAuthContext, { mode: 'user_jwt' }>
  ): Promise<{ store: SpreeStore; me: SpreeMe; principal: VerifiedUserPrincipal }> {
    const requestAuth: SpreeRequestAuth = {
      mode: 'user_jwt',
      userJwt: authContext.userJwt,
      storeId: authContext.storeId,
    };
    const [store, me] = await Promise.all([
      this.spreeClient.getStore(requestAuth),
      this.spreeClient.getMe(requestAuth),
    ]);

    return {
      store,
      me,
      principal: {
        storeId: store.id,
        verifiedUserId: me.user.id,
        authMode: 'user_jwt',
      },
    };
  }

  async execute(
    action: CompareTopProductsAction,
    authContext: IntentOsAuthContext = { mode: 'service' },
    preauthenticatedStore?: SpreeStore
  ): Promise<ProductIntelligenceResponse> {
    const requestAuth: SpreeRequestAuth =
      authContext.mode === 'user_jwt'
        ? { mode: 'user_jwt', userJwt: authContext.userJwt, storeId: authContext.storeId }
        : { mode: 'service' };

    const store = preauthenticatedStore ?? (await this.spreeClient.getStore(requestAuth));
    const effectiveCurrency = resolveStoreCurrency(store);
    const storeTimezone = normalizeStoreTimezone(store.timezone);

    const report = await this.spreeClient.queryReporting(
      {
        metrics: ['net_sales', 'gross_sales', 'units_sold'],
        dimensions: ['product'],
        time_range: { preset: action.timePreset },
        sort: '-net_sales',
        limit: REPORTING_MAX_LIMIT,
        currency: effectiveCurrency,
      },
      store.id,
      requestAuth
    );

    const totalNetRevenue = parseMoney(report.totals.net_sales.value);
    const totalGrossRevenue = parseMoney(report.totals.gross_sales?.value ?? report.totals.net_sales.value);
    const totalUnitsSold = report.totals.units_sold.value;

    const products = rankReportingRows(
      report.rows,
      totalNetRevenue,
      totalUnitsSold,
      effectiveCurrency,
      action.limit,
      action.revenueWeight,
      action.unitsWeight,
      action.sortBy,
      action.sortDirection
    );

    const rankingMethodMap: Record<ProductSortBy, ProductIntelligenceResponse['ranking']['method']> = {
      weighted_score: 'weighted_normalized_score',
      revenue: 'net_revenue',
      units_sold: 'units_sold',
      price: 'retail_price',
    };

    const rankingMethodDescription: Record<ProductSortBy, string> = {
      weighted_score:
        'Calculated normalized weighted score = ((0.5 * (product_net_revenue / total_net_revenue)) + (0.5 * (product_units_sold / total_units_sold))) * 100.',
      revenue: 'Ranked directly by product net revenue (refund-aware net_sales).',
      units_sold: 'Ranked directly by total units sold across all variants of each product.',
      price: `Ranked directly by current ${effectiveCurrency} retail price.`,
    };

    const dirLabel = action.sortDirection === 'asc' ? 'ascending' : 'descending';
    const tieBreakers = [
      `net_revenue ${action.sortDirection}`,
      `units_sold ${action.sortDirection}`,
      'product_id asc',
    ];

    const isUserJwt = authContext.mode === 'user_jwt';
    const limitations = [
      'Spree net_sales deducts completed Spree::Refund amounts apportioned by line-item pre_tax_amount; unrefunded Spree::Return records do not reduce units_sold or net_sales.',
    ];
    if (!isUserJwt) {
      limitations.push(
        'Service-to-service Spree API key authentication does not automatically propagate individual dashboard user RBAC permissions.'
      );
    }

    return {
      intent: action.intent,
      period: {
        preset: action.timePreset,
        start: report.meta.time_range.since,
        end: report.meta.time_range.until,
        timezone: storeTimezone,
      },
      currency: report.meta.currency,
      ranking: {
        method: rankingMethodMap[action.sortBy],
        sort_by: action.sortBy,
        sort_direction: action.sortDirection,
        revenue_weight: action.revenueWeight,
        units_weight: action.unitsWeight,
        tie_breakers: tieBreakers,
      },
      totals: {
        net_revenue: roundCurrency(totalNetRevenue, 2),
        gross_revenue: roundCurrency(totalGrossRevenue, 2),
        units_sold: totalUnitsSold,
        products_with_sales: report.rows.length,
      },
      products,
      explanation: [
        `Queried Spree Admin Reporting API (line_items base, grouped by parent product) for completed, non-canceled orders in ${effectiveCurrency} (${action.timePreset}).`,
        'Excluded incomplete carts, canceled orders, and failed payment attempts without double-counting payment retries.',
        rankingMethodDescription[action.sortBy],
        `Sorted ${dirLabel} with tie-breakers: ${tieBreakers.join(', ')}.`,
      ],
      limitations,
      authorization_context: isUserJwt
        ? {
            spree_auth_mode: 'user_jwt',
            per_user_rbac_propagated: true,
          }
        : {
            spree_auth_mode: this.spreeClient.authMode,
            per_user_rbac_propagated: false,
          },
    };
  }
}
