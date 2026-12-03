import { SpreeApiError } from '../config/env.js';
import {
  SpreeReportingQueryRequest,
  SpreeReportingResponse,
  SpreeReportingResponseSchema,
  SpreeStore,
  SpreeStoreSchema,
} from '../types/spree.js';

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
    storeIdOverride?: string
  ): Promise<unknown> {
    const url = `${this.baseUrl}${path}`;
    let response: Response;

    try {
      response = await this.fetchFn(url, {
        method,
        headers: this.buildHeaders(auth, storeIdOverride),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const isTimeout = error instanceof Error && error.name === 'TimeoutError';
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
