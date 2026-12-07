import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SpreeClient } from '../src/clients/spree-client.js';
import { SpreeApiError, UnsupportedIntentError, ValidationError } from '../src/config/env.js';
import { CompareTopProductsExecutor } from '../src/executors/compare-top-products.executor.js';
import { OrderInvestigationExecutor } from '../src/executors/order-investigation.executor.js';
import { PaymentInvestigationExecutor } from '../src/executors/payment-investigation.executor.js';
import { WorkflowExecutor } from '../src/executors/workflow.executor.js';
import { DeterministicIntentInterpreter } from '../src/intents/deterministic-intent-interpreter.js';
import { IntentOsService } from '../src/services/intent-os.service.js';
import { OperationRegistry } from '../src/workflows/operation-registry.js';
import { createDefaultOperationRegistry } from '../src/workflows/operations/fulfillment-plan.operations.js';
import { WorkflowEngine } from '../src/workflows/workflow-engine.js';
import { WorkflowHistoryStore } from '../src/workflows/workflow-history.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const STORE_FIXTURE = {
  id: 'store_1',
  name: 'IntentOS Store',
  default_currency: 'INR',
  timezone: 'UTC',
};

describe('Phase 6B Workflow Orchestration', () => {
  const interpreter = new DeterministicIntentInterpreter();

  it('decomposes prioritized fulfillment plan prompts deterministically and rejects mutations', () => {
    const action = interpreter.interpret(
      'Find unfulfilled orders worth more than ₹5,000 and prepare a prioritized fulfillment plan.'
    );
    expect(action).toMatchObject({
      intent: 'execute_workflow',
      workflowType: 'prioritized_fulfillment_plan',
      minOrderTotal: 5000,
      timePreset: 'month_to_date',
    });
    if (action.intent !== 'execute_workflow') throw new Error('Expected execute_workflow');
    expect(action.steps.map((s) => s.operation)).toEqual([
      'orders.filter_high_value_unfulfilled',
      'payments.verify_order_readiness',
      'stock.check_levels',
      'fulfillment.prioritize_plan',
    ]);

    expect(() =>
      interpreter.interpret('Prepare a prioritized fulfillment plan and ship the orders.')
    ).toThrow(UnsupportedIntentError);
  });

  it('validates workflow DAGs (unknown ops, missing deps, cycles, and non-read kinds)', () => {
    const registry = new OperationRegistry();
    registry.register({
      id: 'op.a',
      kind: 'read',
      description: 'a',
      requiredPermissions: [],
      inputSchema: z.object({}),
      outputSchema: z.object({}),
      execute: async () => ({}),
    });
    const engine = new WorkflowEngine(registry);

    expect(() =>
      engine.validatePlan([
        { id: 's1', operation: 'op.missing', dependsOn: [], input: {}, onError: 'fail' },
      ])
    ).toThrow(ValidationError);

    expect(() =>
      engine.validatePlan([
        { id: 's1', operation: 'op.a', dependsOn: ['missing_dep'], input: {}, onError: 'fail' },
      ])
    ).toThrow(ValidationError);

    expect(() =>
      engine.validatePlan([
        { id: 's1', operation: 'op.a', dependsOn: ['s2'], input: {}, onError: 'fail' },
        { id: 's2', operation: 'op.a', dependsOn: ['s1'], input: {}, onError: 'fail' },
      ])
    ).toThrow(ValidationError);

    registry.register({
      id: 'op.write',
      kind: 'write',
      description: 'write op',
      requiredPermissions: [],
      inputSchema: z.object({}),
      outputSchema: z.object({}),
      execute: async () => ({}),
    });

    expect(() =>
      engine.validatePlan([
        { id: 'w1', operation: 'op.write', dependsOn: [], input: {}, onError: 'fail' },
      ])
    ).toThrow(ValidationError);
  });

  it('executes full prioritized_fulfillment_plan with verified filters, prioritization, and history recording', async () => {
    const ordersPayload = {
      data: [
        {
          id: 'or_1072',
          number: 'R1072',
          status: 'placed',
          payment_status: 'paid',
          fulfillment_status: 'unfulfilled',
          currency: 'INR',
          total: '5534.0',
          created_at: '2026-12-01T19:17:18Z',
          items: [{ id: 'li_1', variant_id: 'var_1', quantity: 2, currency: 'INR', name: 'Espresso', price: '2767.0', total: '5534.0' }],
        },
        {
          id: 'or_1076',
          number: 'R1076',
          status: 'placed',
          payment_status: 'paid',
          fulfillment_status: 'unfulfilled',
          currency: 'INR',
          total: '12764.0',
          created_at: '2026-12-01T19:17:40Z',
          items: [{ id: 'li_2', variant_id: 'var_2', quantity: 5, currency: 'INR', name: 'Grinder', price: '2552.8', total: '12764.0' }],
        },
        {
          id: 'or_1066',
          number: 'R1066',
          status: 'placed',
          payment_status: 'paid',
          fulfillment_status: 'unfulfilled',
          currency: 'INR',
          total: '3404.0',
          created_at: '2026-12-01T19:16:30Z',
          items: [{ id: 'li_3', variant_id: 'var_1', quantity: 1, currency: 'INR', name: 'Espresso', price: '3404.0', total: '3404.0' }],
        },
      ],
      meta: { page: 1, limit: 50, count: 2, pages: 1 },
    };

    let paymentCallCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v3/admin/store')) {
        return jsonResponse(200, STORE_FIXTURE);
      }
      if (url.includes('/api/v3/admin/me')) {
        return jsonResponse(200, { user: { id: 'adm_test_1' }, permission_keys: ['read_orders'] });
      }
      if (url.includes('/api/v3/admin/orders/or_1072/payments')) {
        paymentCallCount += 1;
        return jsonResponse(200, {
          data: [{ id: 'py_1', number: 'P1', status: 'completed', amount: '5534.0', created_at: '2026-12-01T19:17:19Z' }],
        });
      }
      if (url.includes('/api/v3/admin/orders/or_1076/payments')) {
        paymentCallCount += 1;
        return jsonResponse(200, {
          data: [{ id: 'py_2', number: 'P2', status: 'completed', amount: '12764.0', created_at: '2026-12-01T19:17:41Z' }],
        });
      }
      if (url.includes('/api/v3/admin/orders')) {
        return jsonResponse(200, ordersPayload);
      }
      if (url.includes('/api/v3/admin/stock_levels')) {
        return jsonResponse(200, {
          data: [
            { id: 'sl_1', variant_id: 'var_1', count_on_hand: 10, available_count: 10, backorderable: false },
            { id: 'sl_2', variant_id: 'var_2', count_on_hand: 2, available_count: 2, backorderable: false },
          ],
          meta: { count: 2 },
        });
      }
      throw new Error(`Unexpected URL in mock: ${url}`);
    });

    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const history = new WorkflowHistoryStore(2);
    const workflowExecutor = new WorkflowExecutor(client, history);
    const service = new IntentOsService(
      interpreter,
      new CompareTopProductsExecutor(client),
      new PaymentInvestigationExecutor(client),
      new OrderInvestigationExecutor(client),
      workflowExecutor
    );

    const res = await service.handlePrompt(
      'Find unfulfilled orders worth more than ₹5,000 and prepare a prioritized fulfillment plan.',
      { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
    );

    if (res.intent !== 'execute_workflow') throw new Error('Expected execute_workflow');
    expect(res.status).toBe('completed');
    expect(res.steps.every((s) => s.status === 'completed')).toBe(true);

    const result = res.result as {
      plan_items: Array<{ priority_rank: number; order_number: string; payment_ready: boolean; stock_status: string }>;
    };
    expect(result.plan_items.map((i) => i.order_number)).toEqual(['R1076', 'R1072']);
    expect(result.plan_items[0]).toMatchObject({ priority_rank: 1, payment_ready: true, stock_status: 'insufficient_stock' });
    expect(result.plan_items[1]).toMatchObject({ priority_rank: 2, payment_ready: true, stock_status: 'in_stock' });

    expect(paymentCallCount).toBe(2);
    const ordersUrl = fetchMock.mock.calls.map((c) => String(c[0])).find((u) => u.includes('/api/v3/admin/orders?'));
    expect(ordersUrl).toContain('q%5Btotal_gteq%5D=5000');
    const stockUrl = fetchMock.mock.calls.map((c) => String(c[0])).find((u) => u.includes('/api/v3/admin/stock_levels?'));
    expect(stockUrl).toContain('/api/v3/admin/stock_levels?');
    expect(stockUrl).toContain('q%5Bvariant_id_in%5D%5B%5D=var_1');

    expect(history.size()).toBe(1);
    expect(history.getById(res.workflow_run_id)?.status).toBe('completed');
  });

  it('completes with partial status and unknown stock_status when optional read_stock returns 403', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          data: [
            {
              id: 'or_1072',
              number: 'R1072',
              status: 'placed',
              payment_status: 'paid',
              fulfillment_status: 'unfulfilled',
              currency: 'INR',
              total: '5534.0',
              created_at: '2026-12-01T19:17:18Z',
              items: [{ id: 'li_1', variant_id: 'var_1', quantity: 1, currency: 'INR', name: 'Espresso', price: '5534.0', total: '5534.0' }],
            },
          ],
          meta: { page: 1, limit: 50, count: 1, pages: 1 },
        })
      )
      .mockResolvedValueOnce(jsonResponse(200, { data: [{ id: 'py_1', number: 'P1', status: 'completed', amount: '5534.0', created_at: '2026-12-01T19:17:19Z' }] }))
      .mockResolvedValueOnce(jsonResponse(403, { error: 'Forbidden' }));

    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const workflowExecutor = new WorkflowExecutor(client);
    const res = await workflowExecutor.execute(
      interpreter.interpret('Find unfulfilled orders worth more than ₹5,000 and prepare a prioritized fulfillment plan.') as any,
      { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
    );

    expect(res.status).toBe('partial');
    expect(res.steps.find((s) => s.step_id === 'check_stock_readiness')?.status).toBe('failed');
    const result = res.result as { plan_items: Array<{ stock_status: string; items: Array<{ available_units: number | null }> }> };
    expect(result.plan_items[0]?.stock_status).toBe('unknown');
    expect(result.plan_items[0]?.items[0]?.available_units).toBeNull();
    expect(res.limitations.some((l) => l.includes('Stock availability enrichment was unavailable'))).toBe(true);
  });

  it('fails the workflow cleanly when required read_orders returns 403 without service fallback', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, STORE_FIXTURE))
      .mockResolvedValueOnce(jsonResponse(403, { error: 'Forbidden' }));

    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      apiKey: 'sk_never_used',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const history = new WorkflowHistoryStore();
    const workflowExecutor = new WorkflowExecutor(client, history);

    await expect(
      workflowExecutor.execute(
        interpreter.interpret('Find unfulfilled orders worth more than ₹5,000 and prepare a prioritized fulfillment plan.') as any,
        { mode: 'user_jwt', userJwt: 'user-jwt', storeId: 'store_1' }
      )
    ).rejects.toBeInstanceOf(SpreeApiError);

    expect(history.size()).toBe(1);
    expect(history.listRecent(1)[0]?.status).toBe('failed');
  });

  it('executes independent siblings concurrently, bounds maxConcurrency to 3, and gates dependents', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const deferreds = new Map<string, ReturnType<typeof createDeferred<{ id: string }>>>();
    const started: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const registry = new OperationRegistry();
    registry.register({
      id: 'op.controlled',
      kind: 'read',
      description: 'Controlled async read operation',
      requiredPermissions: [],
      inputSchema: z.object({ id: z.string() }),
      outputSchema: z.object({ id: z.string() }),
      execute: async (input) => {
        started.push(input.id);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const def = deferreds.get(input.id)!;
        const result = await def.promise;
        inFlight -= 1;
        return result;
      },
    });

    for (const id of ['s1', 's2', 's3', 's4', 's5', 'child']) {
      deferreds.set(id, createDeferred<{ id: string }>());
    }

    const engine = new WorkflowEngine(registry);
    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: vi.fn() as unknown as typeof fetch });

    const runPromise = engine.execute(
      'concurrency_test',
      [
        { id: 's1', operation: 'op.controlled', dependsOn: [], input: { id: 's1' }, onError: 'fail' },
        { id: 's2', operation: 'op.controlled', dependsOn: [], input: { id: 's2' }, onError: 'fail' },
        { id: 's3', operation: 'op.controlled', dependsOn: [], input: { id: 's3' }, onError: 'fail' },
        { id: 's4', operation: 'op.controlled', dependsOn: [], input: { id: 's4' }, onError: 'fail' },
        { id: 's5', operation: 'op.controlled', dependsOn: [], input: { id: 's5' }, onError: 'fail' },
        { id: 'child', operation: 'op.controlled', dependsOn: ['s1', 's2'], input: { id: 'child' }, onError: 'fail' },
      ],
      { spreeClient: client, auth: { mode: 'service' }, storeTimezone: 'UTC', storeCurrency: 'INR' },
      'user_jwt'
    );

    const flushMicrotasks = async () => {
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
    };

    await flushMicrotasks();
    // Only 3 of the 5 independent siblings may run concurrently; child must not start yet.
    expect(started).toEqual(['s1', 's2', 's3']);
    expect(maxInFlight).toBe(3);

    // Resolve s2 and s3 while s1 is still running -> s4 and s5 start, but child stays gated on s1.
    deferreds.get('s2')!.resolve({ id: 's2' });
    deferreds.get('s3')!.resolve({ id: 's3' });
    await flushMicrotasks();
    expect(started).toEqual(['s1', 's2', 's3', 's4', 's5']);
    expect(maxInFlight).toBe(3);

    // Now resolve s1 -> child becomes eligible and starts.
    deferreds.get('s1')!.resolve({ id: 's1' });
    await flushMicrotasks();
    expect(started).toEqual(['s1', 's2', 's3', 's4', 's5', 'child']);

    deferreds.get('s4')!.resolve({ id: 's4' });
    deferreds.get('s5')!.resolve({ id: 's5' });
    deferreds.get('child')!.resolve({ id: 'child' });

    const out = await runPromise;
    expect(out.status).toBe('completed');
    expect(out.steps.map((s) => s.step_id)).toEqual(['s1', 's2', 's3', 's4', 's5', 'child']);
  });

  it('keeps step ordering and lastOutput deterministic when an earlier sibling finishes after a later sibling', async () => {
    let resolveSlow!: (v: { label: string }) => void;
    let resolveFast!: (v: { label: string }) => void;
    const slowPromise = new Promise<{ label: string }>((res) => {
      resolveSlow = res;
    });
    const fastPromise = new Promise<{ label: string }>((res) => {
      resolveFast = res;
    });

    const registry = new OperationRegistry();
    registry.register({
      id: 'op.emit',
      kind: 'read',
      description: 'Emit label',
      requiredPermissions: [],
      inputSchema: z.object({ mode: z.enum(['slow', 'fast']) }),
      outputSchema: z.object({ label: z.string() }),
      execute: async (input) => (input.mode === 'slow' ? slowPromise : fastPromise),
    });

    const engine = new WorkflowEngine(registry);
    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: vi.fn() as unknown as typeof fetch });

    const runPromise = engine.execute(
      'determinism_test',
      [
        { id: 'first_slow', operation: 'op.emit', dependsOn: [], input: { mode: 'slow' }, onError: 'fail' },
        { id: 'second_fast', operation: 'op.emit', dependsOn: [], input: { mode: 'fast' }, onError: 'fail' },
      ],
      { spreeClient: client, auth: { mode: 'service' }, storeTimezone: 'UTC', storeCurrency: 'INR' },
      'user_jwt'
    );

    await Promise.resolve();
    // Finish the second-declared sibling first, and the first-declared sibling last.
    resolveFast({ label: 'from_second_fast' });
    await Promise.resolve();
    resolveSlow({ label: 'from_first_slow' });

    const out = await runPromise;
    expect(out.steps.map((s) => s.step_id)).toEqual(['first_slow', 'second_fast']);
    expect(out.lastOutput).toEqual({ label: 'from_second_fast' });
  });

  it('marks direct and transitive dependents blocked on failure while unstarted unrelated steps on abort are skipped', async () => {
    const executed: string[] = [];
    const registry = new OperationRegistry();
    registry.register({
      id: 'op.step',
      kind: 'read',
      description: 'Test step',
      requiredPermissions: [],
      inputSchema: z.object({ id: z.string(), shouldFail: z.boolean().optional() }),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async (input) => {
        executed.push(input.id);
        if (input.shouldFail) {
          throw new SpreeApiError(502, `boom:${input.id}`);
        }
        return { ok: true };
      },
    });

    const history = new WorkflowHistoryStore();
    // Concurrency 1 with retries disabled ensures root_fail runs once and aborts before unstarted_independent starts.
    const engine = new WorkflowEngine(registry, history, { maxConcurrency: 1, retry: { maxRetries: 0 } });
    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: vi.fn() as unknown as typeof fetch });

    await expect(
      engine.execute(
        'blocked_and_skipped_test',
        [
          { id: 'root_fail', operation: 'op.step', dependsOn: [], input: { id: 'root_fail', shouldFail: true }, onError: 'fail' },
          { id: 'direct_dep', operation: 'op.step', dependsOn: ['root_fail'], input: { id: 'direct_dep' }, onError: 'fail' },
          { id: 'transitive_dep', operation: 'op.step', dependsOn: ['direct_dep'], input: { id: 'transitive_dep' }, onError: 'fail' },
          { id: 'unstarted_independent', operation: 'op.step', dependsOn: [], input: { id: 'unstarted_independent' }, onError: 'fail' },
        ],
        { spreeClient: client, auth: { mode: 'service' }, storeTimezone: 'UTC', storeCurrency: 'INR' },
        'user_jwt'
      )
    ).rejects.toBeInstanceOf(SpreeApiError);

    expect(executed).toEqual(['root_fail']);
    const recorded = history.listRecent(1)[0]!;
    expect(recorded.status).toBe('failed');
    expect(recorded.steps.map((s) => [s.step_id, s.status])).toEqual([
      ['root_fail', 'failed'],
      ['unstarted_independent', 'skipped'],
      ['direct_dep', 'blocked'],
      ['transitive_dep', 'blocked'],
    ]);
  });

  it('isolates branch failure: blocks incompatible dependents, allows explicitly compatible dependents, and completes independent branches', async () => {
    const executed: string[] = [];
    const registry = new OperationRegistry();
    registry.register({
      id: 'op.branch',
      kind: 'read',
      description: 'Branch op',
      requiredPermissions: [],
      inputSchema: z.object({
        id: z.string(),
        shouldFail: z.boolean().optional(),
        upstream: z.unknown().optional(),
      }),
      outputSchema: z.object({ ok: z.boolean(), unavailableConsumed: z.boolean().optional() }),
      execute: async (input) => {
        executed.push(input.id);
        if (input.shouldFail) {
          throw new SpreeApiError(403, 'Forbidden');
        }
        const upstreamUnavailable =
          typeof input.upstream === 'object' &&
          input.upstream !== null &&
          (input.upstream as { available?: boolean }).available === false;
        return { ok: true, unavailableConsumed: upstreamUnavailable };
      },
    });

    const engine = new WorkflowEngine(registry);
    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: vi.fn() as unknown as typeof fetch });

    const out = await engine.execute(
      'branch_isolation_test',
      [
        { id: 'opt_fail', operation: 'op.branch', dependsOn: [], input: { id: 'opt_fail', shouldFail: true }, onError: 'continue' },
        {
          id: 'incompatible_dep',
          operation: 'op.branch',
          dependsOn: ['opt_fail'],
          input: { id: 'incompatible_dep', upstream: '$steps.opt_fail' },
          onError: 'fail',
        },
        {
          id: 'incompatible_grandchild',
          operation: 'op.branch',
          dependsOn: ['incompatible_dep'],
          input: { id: 'incompatible_grandchild' },
          onError: 'fail',
        },
        {
          id: 'compatible_dep',
          operation: 'op.branch',
          dependsOn: ['opt_fail'],
          allowFailedDependencies: ['opt_fail'],
          input: { id: 'compatible_dep', upstream: '$steps.opt_fail' },
          onError: 'fail',
        },
        { id: 'independent_branch', operation: 'op.branch', dependsOn: [], input: { id: 'independent_branch' }, onError: 'fail' },
      ],
      { spreeClient: client, auth: { mode: 'service' }, storeTimezone: 'UTC', storeCurrency: 'INR' },
      'user_jwt'
    );

    expect(out.status).toBe('partial');
    expect(executed).not.toContain('incompatible_dep');
    expect(executed).not.toContain('incompatible_grandchild');
    expect(executed).toContain('compatible_dep');
    expect(executed).toContain('independent_branch');

    expect(out.steps.map((s) => [s.step_id, s.status])).toEqual([
      ['opt_fail', 'failed'],
      ['independent_branch', 'completed'],
      ['incompatible_dep', 'blocked'],
      ['compatible_dep', 'completed'],
      ['incompatible_grandchild', 'blocked'],
    ]);
    expect(out.stepOutputs['compatible_dep']).toEqual({ ok: true, unavailableConsumed: true });
    expect(out.stepOutputs['independent_branch']).toEqual({ ok: true, unavailableConsumed: false });
  });

  it('bounds payment-check concurrency to 4, preserves deterministic key order, and isolates individual payment errors', async () => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    const deferreds = new Map<string, ReturnType<typeof createDeferred<Response>>>();
    let inFlight = 0;
    let maxInFlight = 0;

    const candidateOrders = Array.from({ length: 8 }, (_, idx) => ({
      order_id: `or_${idx + 1}`,
      order_number: `R${2001 + idx}`,
      order_status: 'placed',
      payment_status: 'paid',
      fulfillment_status: 'unfulfilled',
      total: 6000 - idx * 100,
      currency: 'INR',
      created_at: '2026-12-01T10:00:00Z',
      items: [],
    }));

    for (const order of candidateOrders) {
      deferreds.set(order.order_id, createDeferred<Response>());
    }

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const match = url.match(/\/orders\/(or_\d+)\/payments/);
      if (!match) throw new Error(`Unexpected URL: ${url}`);
      const orderId = match[1]!;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return await deferreds.get(orderId)!.promise;
      } finally {
        inFlight -= 1;
      }
    });

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMock as unknown as typeof fetch });
    const op = createDefaultOperationRegistry().get('payments.verify_order_readiness')!;

    const execPromise = op.execute(
      { orders: candidateOrders },
      { spreeClient: client, auth: { mode: 'user_jwt', userJwt: 'jwt', storeId: 'store_1' }, storeTimezone: 'UTC', storeCurrency: 'INR' }
    );

    const flush = async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    };

    await flush();
    expect(inFlight).toBe(4);
    expect(maxInFlight).toBe(4);

    // Resolve out of order (or_4, or_3, or_2, or_1) and fail or_6 while others succeed.
    for (const id of ['or_4', 'or_3', 'or_2', 'or_1']) {
      deferreds.get(id)!.resolve(
        jsonResponse(200, { data: [{ id: `py_${id}`, number: `P_${id}`, status: 'completed', amount: '1000', created_at: '2026-12-01T10:00:00Z' }] })
      );
    }
    await flush();
    expect(maxInFlight).toBe(4);

    deferreds.get('or_6')!.resolve(jsonResponse(502, { error: 'Bad gateway' }));
    for (const id of ['or_8', 'or_7', 'or_5']) {
      deferreds.get(id)!.resolve(
        jsonResponse(200, { data: [{ id: `py_${id}`, number: `P_${id}`, status: 'completed', amount: '1000', created_at: '2026-12-01T10:00:00Z' }] })
      );
    }

    const res = (await execPromise) as {
      available: boolean;
      by_order_number: Record<string, { payment_ready: boolean; payment_readiness: string }>;
    };
    expect(res.available).toBe(true);
    expect(Object.keys(res.by_order_number)).toEqual(candidateOrders.map((o) => o.order_number));
    expect(res.by_order_number['R2001']?.payment_readiness).toBe('paid');
    expect(res.by_order_number['R2006']?.payment_readiness).toBe('unknown_unverified');
    expect(res.by_order_number['R2008']?.payment_readiness).toBe('paid');
  });

  it('retries transient 502 on read operations once, exhausts after maxRetries, and never retries 401/403 or transform operations', async () => {
    const registry = new OperationRegistry();
    let transientCalls = 0;
    let alwaysFailCalls = 0;
    let forbiddenCalls = 0;
    let unauthorizedCalls = 0;
    let transformCalls = 0;

    registry
      .register({
        id: 'read.transient_once',
        kind: 'read',
        description: 'Fails once with 502 then succeeds',
        requiredPermissions: [],
        inputSchema: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => {
          transientCalls += 1;
          if (transientCalls === 1) throw new SpreeApiError(502, 'Transient 502');
          return { ok: true };
        },
      })
      .register({
        id: 'read.always_502',
        kind: 'read',
        description: 'Always fails with 502',
        requiredPermissions: [],
        inputSchema: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => {
          alwaysFailCalls += 1;
          throw new SpreeApiError(502, 'Persistent 502');
        },
      })
      .register({
        id: 'read.forbidden',
        kind: 'read',
        description: 'Fails with 403',
        requiredPermissions: [],
        inputSchema: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => {
          forbiddenCalls += 1;
          throw new SpreeApiError(403, 'Forbidden');
        },
      })
      .register({
        id: 'read.unauthorized',
        kind: 'read',
        description: 'Fails with 401',
        requiredPermissions: [],
        inputSchema: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => {
          unauthorizedCalls += 1;
          throw new SpreeApiError(401, 'Unauthorized');
        },
      })
      .register({
        id: 'transform.fail',
        kind: 'transform',
        description: 'Transform fails with 502',
        requiredPermissions: [],
        inputSchema: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        execute: async () => {
          transformCalls += 1;
          throw new SpreeApiError(502, 'Transform 502');
        },
      });

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: vi.fn() as unknown as typeof fetch });
    const ctx = { spreeClient: client, auth: { mode: 'service' as const }, storeTimezone: 'UTC', storeCurrency: 'INR' };
    const engine = new WorkflowEngine(registry, new WorkflowHistoryStore(), {
      maxConcurrency: 3,
      workflowTimeoutMs: 5000,
      retry: { maxRetries: 1, backoffMs: 5 },
    });

    const okOut = await engine.execute(
      'retry_success',
      [{ id: 'r1', operation: 'read.transient_once', dependsOn: [], input: {}, onError: 'fail' }],
      ctx,
      'user_jwt'
    );
    expect(okOut.status).toBe('completed');
    expect(transientCalls).toBe(2);

    await expect(
      engine.execute('retry_exhausted', [{ id: 'r2', operation: 'read.always_502', dependsOn: [], input: {}, onError: 'fail' }], ctx, 'user_jwt')
    ).rejects.toMatchObject({ statusCode: 502 });
    expect(alwaysFailCalls).toBe(2);

    await expect(
      engine.execute('no_retry_403', [{ id: 'r3', operation: 'read.forbidden', dependsOn: [], input: {}, onError: 'fail' }], ctx, 'user_jwt')
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(forbiddenCalls).toBe(1);

    await expect(
      engine.execute('no_retry_401', [{ id: 'r4', operation: 'read.unauthorized', dependsOn: [], input: {}, onError: 'fail' }], ctx, 'user_jwt')
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(unauthorizedCalls).toBe(1);

    await expect(
      engine.execute('no_retry_transform', [{ id: 't1', operation: 'transform.fail', dependsOn: [], input: {}, onError: 'fail' }], ctx, 'user_jwt')
    ).rejects.toMatchObject({ statusCode: 502 });
    expect(transformCalls).toBe(1);

    // Insufficient remaining time before workflow deadline -> skip retry
    transientCalls = 0;
    const tightEngine = new WorkflowEngine(registry, new WorkflowHistoryStore(), {
      maxConcurrency: 3,
      workflowTimeoutMs: 40,
      retry: { maxRetries: 1, backoffMs: 100 },
    });
    await expect(
      tightEngine.execute('no_retry_insufficient_time', [{ id: 'r1', operation: 'read.transient_once', dependsOn: [], input: {}, onError: 'fail' }], ctx, 'user_jwt')
    ).rejects.toMatchObject({ statusCode: 502 });
    expect(transientCalls).toBe(1);
  });

  it('enforces workflow-level deadline, aborts in-flight Spree requests, skips unstarted steps, and records timeout in history', async () => {
    let observedAbortSignal: AbortSignal | undefined;
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      observedAbortSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true }
        );
      });
    });

    const client = new SpreeClient({
      baseUrl: 'http://localhost:3000',
      timeoutMs: 10000,
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const history = new WorkflowHistoryStore();
    const engine = new WorkflowEngine(createDefaultOperationRegistry(), history, {
      maxConcurrency: 3,
      workflowTimeoutMs: 40,
      retry: { maxRetries: 1, backoffMs: 10 },
    });

    await expect(
      engine.execute(
        'prioritized_fulfillment_plan',
        [
          {
            id: 'find_high_value_unfulfilled',
            operation: 'orders.filter_high_value_unfulfilled',
            dependsOn: [],
            input: { minTotal: 5000, timePreset: 'month_to_date' },
            onError: 'fail',
          },
          {
            id: 'verify_payment_readiness',
            operation: 'payments.verify_order_readiness',
            dependsOn: ['find_high_value_unfulfilled'],
            input: { orders: '$steps.find_high_value_unfulfilled.orders' },
            onError: 'continue',
          },
        ],
        { spreeClient: client, auth: { mode: 'user_jwt', userJwt: 'jwt', storeId: 'store_1' }, storeTimezone: 'UTC', storeCurrency: 'INR' },
        'user_jwt'
      )
    ).rejects.toMatchObject({ statusCode: 504 });

    expect(observedAbortSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const recorded = history.listRecent(1)[0]!;
    expect(recorded.status).toBe('failed');
    expect(recorded.steps[0]?.status).toBe('failed');
    expect(recorded.steps[0]?.error?.status_code).toBe(504);
    expect(recorded.steps[1]?.status).toBe('blocked');
  });

  it('enforces dependency policy boundaries (cannot bypass onError=fail or reference non-dependencies)', async () => {
    const registry = new OperationRegistry();
    registry.register({
      id: 'op.policy',
      kind: 'read',
      description: 'Policy test op',
      requiredPermissions: ['read_orders'],
      inputSchema: z.object({ fail: z.boolean().optional() }),
      outputSchema: z.object({ ok: z.boolean() }),
      execute: async (input) => {
        if (input.fail) throw new SpreeApiError(403, 'Insufficient Spree permissions');
        return { ok: true };
      },
    });

    const client = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: vi.fn() as unknown as typeof fetch });
    const ctx = { spreeClient: client, auth: { mode: 'user_jwt' as const, userJwt: 'jwt', storeId: 'store_1' }, storeTimezone: 'UTC', storeCurrency: 'INR' };
    const history = new WorkflowHistoryStore();
    const engine = new WorkflowEngine(registry, history);

    // 1. allowFailedDependencies cannot reference a step outside dependsOn
    expect(() =>
      engine.validatePlan([
        { id: 's1', operation: 'op.policy', dependsOn: [], input: {}, onError: 'continue' },
        { id: 's2', operation: 'op.policy', dependsOn: [], allowFailedDependencies: ['s1'], input: {}, onError: 'fail' },
      ])
    ).toThrow(ValidationError);

    // 2. allowFailedDependencies cannot bypass an upstream step with onError: 'fail'
    await expect(
      engine.execute(
        'policy_boundary',
        [
          { id: 'req_fail', operation: 'op.policy', dependsOn: [], input: { fail: true }, onError: 'fail' },
          {
            id: 'downstream',
            operation: 'op.policy',
            dependsOn: ['req_fail'],
            allowFailedDependencies: ['req_fail'],
            input: {},
            onError: 'fail',
          },
        ],
        ctx,
        'user_jwt'
      )
    ).rejects.toMatchObject({ statusCode: 403 });

    const recorded = history.listRecent(1)[0]!;
    expect(recorded.steps.map((s) => [s.step_id, s.status])).toEqual([
      ['req_fail', 'failed'],
      ['downstream', 'blocked'],
    ]);
  });

  it('prioritizes 401/403 authorization failures over 502 and 200 in payments.verify_order_readiness without retries', async () => {
    const makeOrders = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        order_id: `or_${idx + 1}`,
        order_number: `R${3001 + idx}`,
        order_status: 'placed',
        payment_status: 'paid',
        fulfillment_status: 'unfulfilled',
        total: 6000,
        currency: 'INR',
        created_at: '2026-12-01T10:00:00Z',
        items: [],
      }));

    // 1. Mixed 403 and 502, with 502 completing first -> must report 403
    let resolve403!: (r: Response) => void;
    const p403 = new Promise<Response>((res) => {
      resolve403 = res;
    });
    const fetchMixed502First = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('or_1')) return jsonResponse(502, { error: 'Bad gateway' });
      return p403;
    });
    const op = createDefaultOperationRegistry().get('payments.verify_order_readiness')!;
    const client1 = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMixed502First as unknown as typeof fetch });
    const ctx1 = { spreeClient: client1, auth: { mode: 'user_jwt' as const, userJwt: 'jwt', storeId: 'store_1' }, storeTimezone: 'UTC', storeCurrency: 'INR' };

    const mixedPromise = op.execute({ orders: makeOrders(2) }, ctx1);
    await Promise.resolve();
    await Promise.resolve();
    resolve403(jsonResponse(403, { error: 'Forbidden' }));
    await expect(mixedPromise).rejects.toMatchObject({ statusCode: 403 });

    // 2. Mixed 200 and 403 (with 6 orders, concurrency 4) -> must report 403, not partial success, and abort remaining checks
    const fetchMixed200And403 = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('or_2')) return jsonResponse(403, { error: 'Forbidden' });
      return jsonResponse(200, { data: [{ id: 'py_1', number: 'P1', status: 'completed', amount: '6000', created_at: '2026-12-01T10:00:00Z' }] });
    });
    const client2 = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchMixed200And403 as unknown as typeof fetch });
    const ctx2 = { spreeClient: client2, auth: { mode: 'user_jwt' as const, userJwt: 'jwt', storeId: 'store_1' }, storeTimezone: 'UTC', storeCurrency: 'INR' };
    await expect(op.execute({ orders: makeOrders(6) }, ctx2)).rejects.toMatchObject({ statusCode: 403 });
    // Workers stop claiming new orders after 403 aborts paymentSignal
    expect(fetchMixed200And403.mock.calls.length).toBeLessThanOrEqual(5);

    // 3. All 403 through WorkflowEngine -> step fails with 403 and is never retried (only 1 op attempt)
    let paymentFetchCalls = 0;
    const fetchAll403 = vi.fn(async () => {
      paymentFetchCalls += 1;
      return jsonResponse(403, { error: 'Forbidden' });
    });
    const client3 = new SpreeClient({ baseUrl: 'http://localhost:3000', fetchFn: fetchAll403 as unknown as typeof fetch });
    const engine = new WorkflowEngine(createDefaultOperationRegistry(), new WorkflowHistoryStore(), {
      maxConcurrency: 3,
      retry: { maxRetries: 1, backoffMs: 5 },
    });

    await expect(
      engine.execute(
        'auth_403_no_retry',
        [
          {
            id: 'verify_payment_readiness',
            operation: 'payments.verify_order_readiness',
            dependsOn: [],
            input: { orders: makeOrders(1) },
            onError: 'fail',
          },
        ],
        { spreeClient: client3, auth: { mode: 'user_jwt', userJwt: 'jwt', storeId: 'store_1' }, storeTimezone: 'UTC', storeCurrency: 'INR' },
        'user_jwt'
      )
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(paymentFetchCalls).toBe(1);
  });

  it('interprets "Build a prioritized fulfilment plan" in auto and fulfillment tracks and handles complete, partial, and failed enrichments', async () => {
    for (const promptText of [
      'Build a prioritized fulfilment plan',
      'Build a prioritized fulfillment plan',
      'Create a prioritized fulfilment plan',
    ]) {
      const autoAction = interpreter.interpret(promptText);
      expect(autoAction).toMatchObject({
        intent: 'execute_workflow',
        workflowType: 'prioritized_fulfillment_plan',
      });
      const fulfillmentAction = interpreter.interpret(promptText, { track: 'fulfillment' });
      expect(fulfillmentAction).toMatchObject({
        intent: 'execute_workflow',
        workflowType: 'prioritized_fulfillment_plan',
      });
    }

    const ordersPayload = {
      data: [
        {
          id: 'or_1',
          number: 'R7001',
          status: 'complete',
          payment_status: 'paid',
          fulfillment_status: 'unfulfilled',
          total: '6500',
          currency: 'INR',
          created_at: '2026-12-01T08:00:00Z',
          items: [{ id: 'li_1', name: 'Jacket', quantity: 2, variant_id: 'var_1', currency: 'INR', price: '3250', total: '6500' }],
        },
      ],
      meta: { count: 1, page: 1, limit: 50, pages: 1 },
    };

    const runWithResponses = async (opts: {
      ordersStatus?: number;
      paymentsStatus?: number;
      stockStatus?: number;
    }) => {
      const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v3/admin/orders/or_1/payments')) {
          if ((opts.paymentsStatus ?? 200) !== 200) {
            return jsonResponse(opts.paymentsStatus!, { error: 'Forbidden' });
          }
          return jsonResponse(200, {
            data: [{ id: 'py_1', number: 'P1', status: 'completed', amount: '6500', created_at: '2026-12-01T08:01:00Z' }],
          });
        }
        if (url.includes('/api/v3/admin/orders')) {
          if ((opts.ordersStatus ?? 200) !== 200) {
            return jsonResponse(opts.ordersStatus!, { error: 'Forbidden' });
          }
          return jsonResponse(200, ordersPayload);
        }
        if (url.includes('/api/v3/admin/stock_levels')) {
          if ((opts.stockStatus ?? 200) !== 200) {
            return jsonResponse(opts.stockStatus!, { error: 'Forbidden' });
          }
          return jsonResponse(200, {
            data: [{ id: 'sl_1', variant_id: 'var_1', available_count: 5, count_on_hand: 5, backorderable: false }],
          });
        }
        return jsonResponse(404, { error: 'Not found' });
      });

      const client = new SpreeClient({
        baseUrl: 'http://localhost:3000',
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      const executor = new WorkflowExecutor(client, new WorkflowHistoryStore());
      const action = interpreter.interpret('Build a prioritized fulfilment plan');
      if (action.intent !== 'execute_workflow') throw new Error('Expected execute_workflow');
      return executor.execute(
        action,
        { mode: 'user_jwt', userJwt: 'jwt', storeId: 'store_1', jwtVerified: false },
        STORE_FIXTURE
      );
    };

    // 1. Complete plan
    const complete = await runWithResponses({});
    expect(complete.status).toBe('completed');
    expect((complete.result as any).plan_items[0]).toMatchObject({
      order_number: 'R7001',
      payment_ready: true,
      payment_readiness: 'paid',
      stock_status: 'in_stock',
    });

    // 2. Payment enrichment unavailable (403)
    const noPayment = await runWithResponses({ paymentsStatus: 403 });
    expect(noPayment.status).toBe('partial');
    expect((noPayment.result as any).plan_items[0]).toMatchObject({
      order_number: 'R7001',
      payment_ready: null,
      payment_readiness: 'unknown_unverified',
      stock_status: 'in_stock',
    });

    // 3. Stock enrichment unavailable (403)
    const noStock = await runWithResponses({ stockStatus: 403 });
    expect(noStock.status).toBe('partial');
    expect((noStock.result as any).plan_items[0]).toMatchObject({
      order_number: 'R7001',
      payment_ready: true,
      payment_readiness: 'paid',
      stock_status: 'unknown',
    });

    // 4. Both payment and stock unavailable (403)
    const neither = await runWithResponses({ paymentsStatus: 403, stockStatus: 403 });
    expect(neither.status).toBe('partial');
    expect((neither.result as any).plan_items[0]).toMatchObject({
      order_number: 'R7001',
      payment_ready: null,
      payment_readiness: 'unknown_unverified',
      stock_status: 'unknown',
    });

    // 5. Required order-discovery failure (403)
    await expect(runWithResponses({ ordersStatus: 403 })).rejects.toMatchObject({
      statusCode: 403,
    });

    // 6. Business-friendly explanation without "Phase 6B" or misleading "total >= INR 0"
    expect(complete.explanation[0]).toContain('Prioritized Fulfilment Plan');
    expect(complete.explanation[0]).not.toContain('total >= INR 0');
    expect(complete.limitations[0]).not.toContain('Phase 6B');
  });
});
