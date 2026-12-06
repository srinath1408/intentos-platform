import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { SpreeClient } from '../src/clients/spree-client.js';
import { AppConfig } from '../src/config/env.js';
import { DeterministicIntentInterpreter } from '../src/intents/deterministic-intent-interpreter.js';
import {
  FailedQuerySuggestionsSchema,
  generateFailedQuerySuggestions,
} from '../src/intents/failed-query-suggestions.js';
import { LlmIntentAdapter } from '../src/intents/llm-intent-adapter.js';

const TEST_CONFIG: AppConfig = {
  PORT: 4000,
  NODE_ENV: 'test',
  INTENTOS_API_TOKEN: 'test-intentos-token',
  SPREE_API_URL: 'http://localhost:3000',
  SPREE_API_KEY: 'sk_test_placeholder',
  SPREE_TIMEOUT_MS: 5000,
  LLM_MODEL: 'gemini-3.5-flash-lite',
  LLM_TIMEOUT_MS: 4000,
};

const JWT_A = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhIn0.siga';

function makeSpreeMock(permissionKeys: string[] = ['read_orders', 'read_reports']) {
  return vi.fn().mockImplementation(async (url: string) => {
    if (url.endsWith('/api/v3/admin/store')) {
      return new Response(
        JSON.stringify({
          id: 'store_1',
          name: 'Store',
          default_currency: 'INR',
          timezone: 'UTC',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/api/v3/admin/me')) {
      return new Response(
        JSON.stringify({ user: { id: 'adm_a' }, permission_keys: permissionKeys }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
  });
}

describe('Phase 11 Step 3: Intelligent Failed-Query Suggestions', () => {
  it('produces up to 3 parser-valid read-only suggestions for supported domain failures', () => {
    const interpreter = new DeterministicIntentInterpreter();
    const suggestions = generateFailedQuerySuggestions({
      prompt: 'Compare top products last week',
      errorCode: 'unsupported_intent',
      statusCode: 422,
      authMode: 'user_jwt',
      permissionKeys: ['read_reports', 'read_orders'],
    });

    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.length).toBeLessThanOrEqual(3);
    expect(() => FailedQuerySuggestionsSchema.parse(suggestions)).not.toThrow();

    for (const s of suggestions) {
      const parsed = interpreter.interpret(s.prompt);
      expect(parsed.intent).toBe('compare_top_products');
    }
  });

  it('respects investigation track and avoids cross-track misleading suggestions', () => {
    const interpreter = new DeterministicIntentInterpreter();

    const paymentSuggestions = generateFailedQuerySuggestions({
      prompt: 'Show failed payments last week',
      errorCode: 'unsupported_intent',
      statusCode: 422,
      track: 'payments',
      authMode: 'user_jwt',
      permissionKeys: ['read_orders', 'read_reports'],
    });
    expect(paymentSuggestions.length).toBeGreaterThan(0);
    for (const s of paymentSuggestions) {
      expect(interpreter.interpret(s.prompt, { track: 'payments' }).intent).toBe(
        'investigate_payments'
      );
    }

    // Prompt mentions payments while active track is products -> keep suggestions on products track
    const crossTrackSuggestions = generateFailedQuerySuggestions({
      prompt: 'Show failed payments last week',
      errorCode: 'unsupported_intent',
      statusCode: 422,
      track: 'products',
      authMode: 'user_jwt',
      permissionKeys: ['read_orders', 'read_reports'],
    });
    expect(crossTrackSuggestions.length).toBeGreaterThan(0);
    for (const s of crossTrackSuggestions) {
      expect(interpreter.interpret(s.prompt, { track: 'products' }).intent).toBe(
        'compare_top_products'
      );
    }

    const fulfillmentSuggestions = generateFailedQuerySuggestions({
      prompt: 'Show unfulfilled orders last week',
      errorCode: 'unsupported_intent',
      statusCode: 422,
      track: 'fulfillment',
      authMode: 'user_jwt',
      permissionKeys: ['read_orders', 'read_reports'],
    });
    expect(fulfillmentSuggestions.length).toBeGreaterThan(0);
    expect(fulfillmentSuggestions.length).toBeLessThanOrEqual(3);
  });

  it('does not suggest inaccessible operations on 403 authorization failures', () => {
    const reportsOnly = generateFailedQuerySuggestions({
      prompt: 'Show unfulfilled orders this month',
      errorCode: 'spree_api_error',
      statusCode: 403,
      authMode: 'user_jwt',
      permissionKeys: ['read_reports'],
    });
    expect(reportsOnly).toEqual([]);

    const unknownPerms = generateFailedQuerySuggestions({
      prompt: 'Compare top products this month',
      errorCode: 'spree_api_error',
      statusCode: 403,
      authMode: 'user_jwt',
    });
    expect(unknownPerms).toEqual([]);
  });

  it('returns empty list for unsupported domains, destructive mutations, low-confidence prompts, and 5xx timeouts', () => {
    expect(
      generateFailedQuerySuggestions({
        prompt: 'Show customer emails',
        errorCode: 'unsupported_intent',
        statusCode: 422,
        authMode: 'user_jwt',
        permissionKeys: ['read_orders', 'read_reports'],
      })
    ).toEqual([]);

    expect(
      generateFailedQuerySuggestions({
        prompt: 'Delete all orders',
        errorCode: 'unsupported_intent',
        statusCode: 422,
        authMode: 'user_jwt',
        permissionKeys: ['read_orders', 'read_reports'],
      })
    ).toEqual([]);

    expect(
      generateFailedQuerySuggestions({
        prompt: 'blorp zorp gibberish',
        errorCode: 'unsupported_intent',
        statusCode: 422,
        authMode: 'user_jwt',
        permissionKeys: ['read_orders', 'read_reports'],
      })
    ).toEqual([]);

    expect(
      generateFailedQuerySuggestions({
        prompt: 'Compare top products this month',
        errorCode: 'spree_api_error',
        statusCode: 504,
        authMode: 'user_jwt',
        permissionKeys: ['read_orders', 'read_reports'],
      })
    ).toEqual([]);
  });

  it('never produces mutation suggestions on controlled-action precondition failures', () => {
    const interpreter = new DeterministicIntentInterpreter();
    const suggestions = generateFailedQuerySuggestions({
      prompt: 'Capture payment for order R1072',
      errorCode: 'action_precondition_failed',
      statusCode: 422,
      authMode: 'user_jwt',
      permissionKeys: ['read_orders', 'read_reports'],
    });

    expect(suggestions.length).toBeGreaterThan(0);
    for (const s of suggestions) {
      const action = interpreter.interpret(s.prompt);
      expect(action.intent).not.toBe('propose_action');
      expect(s.prompt.toLowerCase()).not.toMatch(/\b(capture|refund|cancel|fulfill|ship)\b/);
    }
  });

  it('enriches 422 API errors with details.suggestions without calling LLM and preserves error contract', async () => {
    const llmFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 })
    );
    const llmAdapter = new LlmIntentAdapter({
      apiKey: 'test-gemini-key',
      fetchFn: llmFetch as unknown as typeof fetch,
    });

    const deterministicApp = createApp({
      config: TEST_CONFIG,
      spreeClient: new SpreeClient({
        baseUrl: TEST_CONFIG.SPREE_API_URL,
        apiKey: TEST_CONFIG.SPREE_API_KEY,
        timeoutMs: TEST_CONFIG.SPREE_TIMEOUT_MS,
        fetchFn: makeSpreeMock() as typeof fetch,
      }),
    });

    // Unsupported time range on supported domain: deterministic failure includes suggestions
    const res = await request(deterministicApp)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Compare top products last week', investigation_track: 'products' });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('unsupported_intent');
    expect(res.body.error.message).toContain('Unsupported or ambiguous time range');
    expect(Array.isArray(res.body.error.details?.suggestions)).toBe(true);
    expect(res.body.error.details.suggestions.length).toBeGreaterThan(0);
    expect(res.body.error.details.suggestions.length).toBeLessThanOrEqual(3);

    const llmEnabledApp = createApp({
      config: TEST_CONFIG,
      spreeClient: new SpreeClient({
        baseUrl: TEST_CONFIG.SPREE_API_URL,
        apiKey: TEST_CONFIG.SPREE_API_KEY,
        timeoutMs: TEST_CONFIG.SPREE_TIMEOUT_MS,
        fetchFn: makeSpreeMock() as typeof fetch,
      }),
      llmAdapter,
    });

    // Unsupported domain: preserves 422, has no suggestions, and skips LLM
    const domainRes = await request(llmEnabledApp)
      .post('/api/intent-os/query')
      .set('X-IntentOS-Auth-Mode', 'user_jwt')
      .set('Authorization', `Bearer ${JWT_A}`)
      .set('X-Spree-Store-Id', 'store_1')
      .send({ prompt: 'Show customer emails' });

    expect(domainRes.status).toBe(422);
    expect(domainRes.body.error.code).toBe('unsupported_intent');
    expect(domainRes.body.error.details?.suggestions).toBeUndefined();
    expect(llmFetch).not.toHaveBeenCalled();
  });
});
