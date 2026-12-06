import { SpreeClient, SpreeRequestAuth } from '../clients/spree-client.js';
import { PaymentInvestigationCoverage } from '../types/intent.js';
import { SpreeOrder } from '../types/spree.js';

export const DEFAULT_MAX_ORDER_PAGES = 5;
export const DEFAULT_ORDERS_PAGE_LIMIT = 50;
export const DEFAULT_MAX_ORDERS_SCANNED = DEFAULT_MAX_ORDER_PAGES * DEFAULT_ORDERS_PAGE_LIMIT;

export interface ScanOrdersOptions {
  expand?: string[];
  sort?: string;
  q?: Record<string, string | number | boolean | Array<string | number>>;
  signal?: AbortSignal;
  maxPages?: number;
  pageLimit?: number;
  filterItem?: (order: SpreeOrder) => boolean;
}

function normalizePositiveInt(value: number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
    return Math.floor(value);
  }
  return fallback;
}

/**
 * Bounded order-range scanner shared across Order Intelligence, Payment Investigation,
 * and Workflow Operations. Tracks raw API counts separately from locally filtered/deduplicated
 * counts and derives deterministic completeness metadata.
 */
export async function scanOrders(
  spreeClient: SpreeClient,
  auth: SpreeRequestAuth,
  options: ScanOrdersOptions = {}
): Promise<{ orders: SpreeOrder[]; coverage: PaymentInvestigationCoverage }> {
  const maxPages = normalizePositiveInt(options.maxPages, DEFAULT_MAX_ORDER_PAGES);
  const pageLimit = normalizePositiveInt(options.pageLimit, DEFAULT_ORDERS_PAGE_LIMIT);
  const maximumOrders = maxPages * pageLimit;

  const collected: SpreeOrder[] = [];
  const seenIds = new Set<string>();
  let rawScanned = 0;
  let pagesScanned = 0;
  let totalMatching: number | null = null;
  let lastPageCount = 0;
  let lastTotalPages: number | undefined;
  let hasMore = false;

  for (let page = 1; page <= maxPages; page += 1) {
    const response = await spreeClient.listOrders(auth, {
      page,
      limit: pageLimit,
      sort: options.sort ?? '-created_at',
      expand: options.expand,
      signal: options.signal,
      q: options.q,
    });

    pagesScanned += 1;
    lastPageCount = response.data.length;
    rawScanned += response.data.length;

    for (const order of response.data) {
      if (!options.filterItem || options.filterItem(order)) {
        if (!seenIds.has(order.id)) {
          seenIds.add(order.id);
          collected.push(order);
        }
      }
    }

    if (typeof response.meta?.count === 'number') {
      totalMatching = response.meta.count;
    }

    lastTotalPages = response.meta?.pages;
    if (lastTotalPages !== undefined) {
      hasMore = page < lastTotalPages;
    } else if (totalMatching !== null) {
      hasMore = rawScanned < totalMatching;
    } else {
      hasMore = response.data.length === pageLimit;
    }

    if (response.data.length === 0 || !hasMore) {
      break;
    }
  }

  let truncated = false;
  let completeness: 'complete' | 'partial' | 'unknown';
  let coverageWarning: string | null = null;

  const hasStaleCount = totalMatching !== null && totalMatching < rawScanned;
  const stoppedEmptyWithMoreClaimed =
    lastPageCount === 0 &&
    ((lastTotalPages !== undefined && pagesScanned < lastTotalPages) ||
      (totalMatching !== null && rawScanned < totalMatching));

  if (hasStaleCount || stoppedEmptyWithMoreClaimed) {
    completeness = 'unknown';
    coverageWarning =
      'Order scan completeness is unknown because pagination metadata was inconsistent with returned records.';
  } else if (pagesScanned === maxPages && hasMore) {
    if (lastTotalPages !== undefined || totalMatching !== null) {
      truncated = true;
      completeness = 'partial';
      coverageWarning = `Results truncated: scanned ${rawScanned}${totalMatching !== null ? ` of ${totalMatching}` : ''} matching orders (maximum scan cap: ${maximumOrders}).`;
    } else {
      completeness = 'unknown';
      coverageWarning = `Order scan reached the ${maximumOrders}-order cap without pagination metadata; completeness is unknown.`;
    }
  } else {
    completeness = 'complete';
  }

  return {
    orders: collected,
    coverage: {
      truncated,
      orders_scanned: collected.length,
      raw_scanned: rawScanned,
      pages_scanned: pagesScanned,
      maximum_orders: maximumOrders,
      total_matching_orders: totalMatching,
      completeness,
      coverage_warning: coverageWarning,
    },
  };
}
