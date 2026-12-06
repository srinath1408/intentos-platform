import { SpreeApiError } from '../config/env.js';
import {
  SpreeFulfillmentListResponse,
  SpreeFulfillmentListResponseSchema,
  SpreeMe,
  SpreeMeSchema,
  SpreeOrder,
  SpreeOrderListResponse,
  SpreeOrderListResponseSchema,
  SpreeOrderSchema,
  SpreePaymentListResponse,
  SpreePaymentListResponseSchema,
  SpreeReportingQueryRequest,
  SpreeReportingResponse,
  SpreeReportingResponseSchema,
  SpreeStockLevelListResponse,
  SpreeStockLevelListResponseSchema,
  SpreeStore,
  SpreeStoreSchema,
} from '../types/spree.js';

export interface ListOrdersParams {
  page?: number;
  limit?: number;
  sort?: string;
  expand?: string[];
  q?: Record<string, string | number | boolean | Array<string | number>>;
  signal?: AbortSignal;
}

export interface ListOrderPaymentsParams {
  page?: number;
  limit?: number;
  expand?: string[];
  signal?: AbortSignal;
}

export type SpreeRequestAuth =
  | {
      mode: 'user_jwt';
      userJwt: string;
      storeId: string;
    }
  | {
      mode: 'service';
    };

export interface SpreeClientOptions {
  baseUrl: string;
  apiKey?: string;
  adminToken?: string;
  storeId?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export class SpreeClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly adminToken?: string;
  private readonly storeId?: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: SpreeClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.adminToken = options.adminToken;
    this.storeId = options.storeId;
    this.timeoutMs = options.timeoutMs ?? 10000;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  get authMode(): 'service_api_key' | 'admin_bearer_token' {
    return this.apiKey ? 'service_api_key' : 'admin_bearer_token';
  }

  async getStore(auth: SpreeRequestAuth = { mode: 'service' }): Promise<SpreeStore> {
    const data = await this.requestJson('GET', '/api/v3/admin/store', undefined, auth);
    const parsed = SpreeStoreSchema.safeParse(data);
    if (!parsed.success) {
      throw new SpreeApiError(502, 'Invalid store payload returned by Spree Admin API', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  async getMe(auth: SpreeRequestAuth = { mode: 'service' }): Promise<SpreeMe> {
    const data = await this.requestJson('GET', '/api/v3/admin/me', undefined, auth);
    const parsed = SpreeMeSchema.safeParse(data);
    if (!parsed.success) {
      throw new SpreeApiError(502, 'Invalid admin profile payload returned by Spree Admin API', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  async queryReporting(
    body: SpreeReportingQueryRequest,
    storeIdOverride?: string,
    auth: SpreeRequestAuth = { mode: 'service' }
  ): Promise<SpreeReportingResponse> {
    const data = await this.requestJson('POST', '/api/v3/admin/reporting/query', body, auth, storeIdOverride);
    const parsed = SpreeReportingResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new SpreeApiError(502, 'Invalid reporting payload returned by Spree Admin API', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  async listOrders(auth: SpreeRequestAuth, params: ListOrdersParams = {}): Promise<SpreeOrderListResponse> {
    const query = this.buildQueryString({
      page: params.page,
      limit: params.limit,
      sort: params.sort,
      expand: params.expand,
      q: params.q,
    });
    const path = query ? `/api/v3/admin/orders?${query}` : '/api/v3/admin/orders';
    const data = await this.requestJson('GET', path, undefined, auth, undefined, params.signal);
    const parsed = SpreeOrderListResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new SpreeApiError(502, 'Invalid orders payload returned by Spree Admin API', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  async getOrder(
    auth: SpreeRequestAuth,
    orderIdOrNumber: string,
    expand?: string[]
  ): Promise<SpreeOrder> {
    const trimmed = orderIdOrNumber.trim();
    const isDirectResourceId = /^or_[A-Za-z0-9]+$/.test(trimmed) || /^external:[^:]+:.+$/.test(trimmed);

    if (isDirectResourceId) {
      const query = this.buildQueryString({ expand });
      const path = `/api/v3/admin/orders/${encodeURIComponent(trimmed)}${query ? `?${query}` : ''}`;
      const data = await this.requestJson('GET', path, undefined, auth);
      const parsed = SpreeOrderSchema.safeParse(data);
      if (!parsed.success) {
        throw new SpreeApiError(502, 'Invalid order payload returned by Spree Admin API', {
          issues: parsed.error.issues,
        });
      }
      return parsed.data;
    }

    const result = await this.listOrders(auth, {
      q: { number_eq: trimmed },
      limit: 1,
      expand,
    });
    const order = result.data[0];
    if (!order) {
      throw new SpreeApiError(404, `Order ${trimmed} was not found`);
    }
    return order;
  }

  async listOrderPayments(
    auth: SpreeRequestAuth,
    orderId: string,
    params: ListOrderPaymentsParams = {}
  ): Promise<SpreePaymentListResponse> {
    const query = this.buildQueryString({
      page: params.page,
      limit: params.limit,
      expand: params.expand,
    });
    const basePath = `/api/v3/admin/orders/${encodeURIComponent(orderId.trim())}/payments`;
    const path = query ? `${basePath}?${query}` : basePath;
    const data = await this.requestJson('GET', path, undefined, auth, undefined, params.signal);
    const parsed = SpreePaymentListResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new SpreeApiError(502, 'Invalid payments payload returned by Spree Admin API', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  async listOrderFulfillments(
    auth: SpreeRequestAuth,
    orderId: string,
    params: ListOrderPaymentsParams = {}
  ): Promise<SpreeFulfillmentListResponse> {
    const query = this.buildQueryString({
      page: params.page,
      limit: params.limit,
      expand: params.expand,
    });
    const basePath = `/api/v3/admin/orders/${encodeURIComponent(orderId.trim())}/fulfillments`;
    const path = query ? `${basePath}?${query}` : basePath;
    const data = await this.requestJson('GET', path, undefined, auth, undefined, params.signal);
    const parsed = SpreeFulfillmentListResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new SpreeApiError(502, 'Invalid fulfillments payload returned by Spree Admin API', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  async listStockLevels(auth: SpreeRequestAuth, params: ListOrdersParams = {}): Promise<SpreeStockLevelListResponse> {
    const query = this.buildQueryString({
      page: params.page,
      limit: params.limit,
      sort: params.sort,
      expand: params.expand,
      q: params.q,
    });
    const path = query ? `/api/v3/admin/stock_levels?${query}` : '/api/v3/admin/stock_levels';
    const data = await this.requestJson('GET', path, undefined, auth, undefined, params.signal);
    const parsed = SpreeStockLevelListResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new SpreeApiError(502, 'Invalid stock_levels payload returned by Spree Admin API', {
        issues: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  private buildQueryString(params: {
    page?: number;
    limit?: number;
    sort?: string;
    expand?: string[];
    q?: Record<string, string | number | boolean | Array<string | number>>;
  }): string {
    const search = new URLSearchParams();
    if (params.page !== undefined) search.set('page', String(params.page));
    if (params.limit !== undefined) search.set('limit', String(params.limit));
    if (params.sort) search.set('sort', params.sort);
    if (params.expand && params.expand.length > 0) {
      search.set('expand', params.expand.join(','));
    }
    if (params.q) {
      for (const [key, value] of Object.entries(params.q)) {
        if (Array.isArray(value)) {
          for (const item of value) {
            search.append(`q[${key}][]`, String(item));
          }
        } else {
          search.set(`q[${key}]`, String(value));
        }
      }
    }
    return search.toString();
  }

  private buildHeaders(auth: SpreeRequestAuth, storeIdOverride?: string): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    if (auth.mode === 'user_jwt') {
      // Strictly forward the user's JWT and store ID; never attach service credentials.
      headers['Authorization'] = `Bearer ${auth.userJwt}`;
      headers['X-Spree-Store-Id'] = auth.storeId;
      return headers;
    }

    if (this.apiKey) {
      headers['X-Spree-Api-Key'] = this.apiKey;
    } else if (this.adminToken) {
      headers['Authorization'] = `Bearer ${this.adminToken}`;
    }

    const effectiveStoreId = storeIdOverride ?? this.storeId;
    if (effectiveStoreId) {
      headers['X-Spree-Store-Id'] = effectiveStoreId;
    }

    return headers;
  }

  private async requestJson(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    auth: SpreeRequestAuth,
    storeIdOverride?: string,
    externalSignal?: AbortSignal
  ): Promise<unknown> {
    if (externalSignal?.aborted) {
      throw new SpreeApiError(504, 'Workflow execution deadline exceeded');
    }

    const url = `${this.baseUrl}${path}`;
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const combinedSignal = externalSignal ? AbortSignal.any([timeoutSignal, externalSignal]) : timeoutSignal;
    let response: Response;

    try {
      response = await this.fetchFn(url, {
        method,
        headers: this.buildHeaders(auth, storeIdOverride),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: combinedSignal,
      });
    } catch (error) {
      if (externalSignal?.aborted) {
        throw new SpreeApiError(504, 'Workflow execution deadline exceeded');
      }
      const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || timeoutSignal.aborted);
      throw new SpreeApiError(
        isTimeout ? 504 : 502,
        isTimeout
          ? `Spree Admin API request timed out after ${this.timeoutMs}ms`
          : 'Unable to reach Spree Admin API'
      );
    }

    if (!response.ok) {
      if (response.status === 401) {
        throw new SpreeApiError(401, 'Spree authentication failed');
      }
      if (response.status === 403) {
        throw new SpreeApiError(403, 'Insufficient Spree permissions');
      }

      const mappedStatus = response.status >= 500 ? 502 : response.status;
      throw new SpreeApiError(mappedStatus, `Spree Admin API request failed (HTTP ${response.status})`);
    }

    const text = await response.text();
    if (text.length === 0) {
      return null;
    }

    try {
      return JSON.parse(text);
    } catch {
      throw new SpreeApiError(502, `Spree Admin API returned non-JSON response (HTTP ${response.status})`);
    }
  }
}
