import { describe, expect, it, vi } from 'vitest';
import { SpreeClient } from '../src/clients/spree-client.js';
import { UnsupportedIntentError } from '../src/config/env.js';
import { CompareTopProductsExecutor } from '../src/executors/compare-top-products.executor.js';
import { OrderInvestigationExecutor } from '../src/executors/order-investigation.executor.js';
import { PaymentInvestigationExecutor } from '../src/executors/payment-investigation.executor.js';
import { WorkflowExecutor } from '../src/executors/workflow.executor.js';
import { DeterministicIntentInterpreter } from '../src/intents/deterministic-intent-interpreter.js';
import { ClarificationActionSchema } from '../src/intents/schemas/clarification.schema.js';
import { IntentOsService } from '../src/services/intent-os.service.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 7 Step 3: Structured Clarification', () => {
  const interpreter = new DeterministicIntentInterpreter();

  it('handles the 6 required examples accurately', () => {
    // 1. "Show order R1072" -> execute order lookup
    expect(interpreter.interpret('Show order R1072')).toEqual({
      intent: 'investigate_orders',
      mode: 'order_lookup',
      orderIdentifier: 'R1072',
    });

    // 2. "Find unfulfilled orders" -> execute order investigation
    expect(interpreter.interpret('Find unfulfilled orders')).toMatchObject({
      intent: 'investigate_orders',
      mode: 'filter_orders',
      filter: 'unfulfilled',
      timePreset: 'month_to_date',
    });

    // 3. "Compare best-selling products this month" -> execute product comparison
    expect(interpreter.interpret('Compare best-selling products this month')).toMatchObject({
      intent: 'compare_top_products',
      sortBy: 'weighted_score',
      timePreset: 'month_to_date',
    });

    // 4. "Compare products" -> clarification_required (missing criterion)
    const compareClarification = interpreter.interpret('Compare products');
    expect(ClarificationActionSchema.safeParse(compareClarification).success).toBe(true);
    expect(compareClarification).toMatchObject({
      intent: 'clarification_required',
      status: 'clarification_required',
      code: 'missing_product_comparison_criterion',
      missing_fields: ['ranking_criterion'],
    });

    // 5. "Investigate order R1072" -> clarification_required (order details vs payment investigation)
    const orderClarification = interpreter.interpret('Investigate order R1072');
    expect(ClarificationActionSchema.safeParse(orderClarification).success).toBe(true);
    expect(orderClarification).toMatchObject({
      intent: 'clarification_required',
      status: 'clarification_required',
      code: 'ambiguous_order_investigation',
      missing_fields: ['investigation_scope'],
    });
    if (orderClarification.intent !== 'clarification_required') throw new Error('Expected clarification');
    expect(orderClarification.possible_interpretations.map((p) => p.intent)).toEqual([
      'investigate_orders',
      'investigate_payments',
    ]);

    // 6. "Refund order R1072" -> propose controlled create_refund action preview (never executes directly)
    expect(interpreter.interpret('Refund order R1072')).toMatchObject({
      intent: 'propose_action',
      actionType: 'create_refund',
      orderIdentifier: 'R1072',
    });
  });

  it('preserves previously executable prompts without accidental clarification', () => {
    expect(interpreter.interpret('Show me order R1072.')).toMatchObject({
      intent: 'investigate_orders',
      mode: 'order_lookup',
      orderIdentifier: 'R1072',
    });
    expect(interpreter.interpret('Where is order R1066 in the fulfillment process?')).toMatchObject({
      intent: 'investigate_orders',
      mode: 'order_lookup',
      orderIdentifier: 'R1066',
    });
    expect(interpreter.interpret('Investigate payment attempts for order R1072.')).toMatchObject({
      intent: 'investigate_payments',
      mode: 'order_lookup',
      orderIdentifier: 'R1072',
    });
    expect(interpreter.interpret('Which products sold the most units?')).toMatchObject({
      intent: 'compare_top_products',
      sortBy: 'units_sold',
    });
    expect(
      interpreter.interpret('Find unfulfilled orders worth more than ₹5,000 and prepare a prioritized fulfillment plan.')
    ).toMatchObject({
      intent: 'execute_workflow',
      workflowType: 'prioritized_fulfillment_plan',
    });
  });

  it('rejects unsupported mutations and clarifies ambiguous generic summaries', () => {
    for (const prompt of [
      'Deliver fulfillment R1066-F1.',
      'Delete all orders.',
    ]) {
      expect(() => interpreter.interpret(prompt)).toThrow(UnsupportedIntentError);
    }
    for (const prompt of [
      'Cancel order R1072.',
      'Ship order R1072.',
      'Fulfill order R1066.',
    ]) {
      expect(interpreter.interpret(prompt).intent).toBe('propose_action');
    }

    const summaryClarification = interpreter.interpret('Summarize this month');
    expect(summaryClarification).toMatchObject({
      intent: 'clarification_required',
      status: 'clarification_required',
      code: 'ambiguous_intent',
      missing_fields: ['domain'],
    });
  });

  it('asks for product comparison criterion rather than domain on product overview/summary prompts', () => {
    for (const prompt of ['Give me a product overview', 'Product summary', 'Show a product report']) {
      const res = interpreter.interpret(prompt);
      expect(ClarificationActionSchema.safeParse(res).success).toBe(true);
      expect(res).toMatchObject({
        intent: 'clarification_required',
        status: 'clarification_required',
        code: 'missing_product_comparison_criterion',
        missing_fields: ['ranking_criterion'],
      });
      if (res.intent === 'clarification_required') {
        expect(res.missing_fields).not.toContain('domain');
      }
    }
  });

  it('authenticates user_jwt before returning clarification_required and avoids unnecessary execution API calls', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          id: 'store_1',
          name: 'Store',
          default_currency: 'INR',
          timezone: 'UTC',
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          user: { id: 'adm_clarify_1' },
          permission_keys: ['read_orders'],
        })
      );
    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_test',
      fetchFn: fetchMock,
    });
    const service = new IntentOsService(
      interpreter,
      new CompareTopProductsExecutor(client),
      new PaymentInvestigationExecutor(client),
      new OrderInvestigationExecutor(client),
      new WorkflowExecutor(client)
    );

    const res = await service.handlePrompt('Investigate order R1072', {
      mode: 'user_jwt',
      userJwt: 'aaa.bbb.ccc',
      storeId: 'store_1',
    });

    expect(res.intent).toBe('clarification_required');
    if (res.intent !== 'clarification_required') throw new Error('Expected clarification');
    expect(res.status).toBe('clarification_required');
    expect(res.authorization_context).toEqual({
      spree_auth_mode: 'user_jwt',
      per_user_rbac_propagated: true,
    });
    // Only /api/v3/admin/store and /api/v3/admin/me were called for pre-authentication; no /orders or /payments executed.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/v3/admin/store');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/api/v3/admin/me');
  });
});
