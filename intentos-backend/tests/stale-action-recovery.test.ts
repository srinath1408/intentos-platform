import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { SpreeClient } from '../src/clients/spree-client.js';
import { AppConfig } from '../src/config/env.js';
import { SqliteConversationContextStore } from '../src/context/sqlite-context.store.js';
import { ControlledActionExecutor } from '../src/executors/controlled-action.executor.js';
import { VerifiedUserPrincipal } from '../src/types/auth.js';
import { ControlledActionType, SqliteWorkflowActionStore } from '../src/workflows/workflow-action.store.js';

const BASE_CONFIG: AppConfig = {
  PORT: 4000,
  NODE_ENV: 'test',
  INTENTOS_API_TOKEN: 'test-service-token',
  SPREE_API_URL: 'http://127.0.0.1:3000',
  SPREE_API_KEY: 'spree-test-key',
  SPREE_STORE_ID: 'store_test',
  SPREE_TIMEOUT_MS: 5000,
  LLM_MODEL: 'gemini-3.5-flash-lite',
  LLM_TIMEOUT_MS: 4000,
};

const PRINCIPAL_1: VerifiedUserPrincipal = {
  authMode: 'user_jwt',
  storeId: 'store_test',
  verifiedUserId: 'usr_admin_1',
};

const USER_1_HEADERS = {
  Authorization: 'Bearer header.payload.sig',
  'X-IntentOS-Auth-Mode': 'user_jwt',
  'X-Spree-Store-Id': 'store_test',
};

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 10 Step 2C: Stale Controlled-Action Recovery', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function makeTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'intentos-stale-rec-'));
    tempDirs.push(dir);
    return join(dir, 'test.sqlite');
  }

  function createStaleExecutingAction(
    store: SqliteWorkflowActionStore,
    actionType: ControlledActionType,
    beforeState: Record<string, unknown>,
    target: Record<string, unknown>
  ) {
    const created = store.createPending({
      principal: PRINCIPAL_1,
      actionType,
      canonicalPayload: { actionType, orderId: 'or_100' },
      preview: { action_type: actionType, target },
      executionPlan: { intent: { intent: 'propose_action', actionType, orderIdentifier: 'R100' }, steps: [{ id: 's1' }] },
      beforeState,
    });
    return store.claimForExecution(created.actionId, PRINCIPAL_1, created.payloadHash);
  }

  it('does not mark recently executing actions stale and transitions stale executing actions to uncertain', () => {
    let nowMs = 1_700_000_000_000;
    const dbPath = makeTempDbPath();
    const store = new SqliteWorkflowActionStore({
      dbPath,
      staleExecutingThresholdMs: 10_000,
      now: () => nowMs,
    });

    try {
      const claimed = createStaleExecutingAction(
        store,
        'cancel_order',
        { order_id: 'or_100', order_status: 'placed' },
        { order_id: 'or_100', order_number: 'R100', order_status: 'placed', currency: 'INR', total: 500 }
      );

      // 5s elapsed (< 10s threshold): still executing
      nowMs += 5_000;
      const recent = store.getOwned(claimed.actionId, PRINCIPAL_1)!;
      expect(recent.status).toBe('executing');

      // 11s elapsed (>= 10s threshold): transitions to uncertain, preserving plan, hash, and confirmedAt
      nowMs += 6_000;
      const stale = store.getOwned(claimed.actionId, PRINCIPAL_1)!;
      expect(stale.status).toBe('uncertain');
      expect(stale.errorCode).toBe('stale_execution_timeout');
      expect(stale.payloadHash).toBe(claimed.payloadHash);
      expect(stale.executionPlan).toEqual(claimed.executionPlan);
      expect(stale.confirmedAt).toBe(claimed.confirmedAt);
    } finally {
      store.close();
    }
  });

  it('reconciles all four operation types via read-only Spree GETs with zero writes and idempotent repeat calls', async () => {
    const cases: Array<{
      actionType: ControlledActionType;
      beforeState: Record<string, unknown>;
      target: Record<string, unknown>;
      orderPayload: Record<string, unknown>;
      expectedStatus: 'completed' | 'failed';
    }> = [
      {
        actionType: 'fulfill_order',
        beforeState: { order_id: 'or_100', fulfillment_id: 'ful_1' },
        target: { order_id: 'or_100', order_number: 'R100', order_status: 'placed', currency: 'INR', total: 500, fulfillment_id: 'ful_1', fulfillment_number: 'F1' },
        orderPayload: {
          id: 'or_100',
          number: 'R100',
          status: 'placed',
          fulfillment_status: 'fulfilled',
          currency: 'INR',
          total: '500.00',
          created_at: '2026-12-01T10:00:00Z',
          fulfillments: [{ id: 'ful_1', number: 'F1', status: 'shipped', fulfilled_at: '2026-12-06T12:00:00Z' }],
        },
        expectedStatus: 'completed',
      },
      {
        actionType: 'capture_payment',
        beforeState: { order_id: 'or_100', payment_id: 'pay_1', captured_amount: 0 },
        target: { order_id: 'or_100', order_number: 'R100', order_status: 'placed', currency: 'INR', total: 500, payment_id: 'pay_1', payment_number: 'P1' },
        orderPayload: {
          id: 'or_100',
          number: 'R100',
          status: 'placed',
          payment_status: 'balance_due',
          currency: 'INR',
          total: '500.00',
          created_at: '2026-12-01T10:00:00Z',
          payments: [{ id: 'pay_1', number: 'P1', status: 'pending', amount: '500.00', captured_amount: '0.00', can_capture: true, created_at: '2026-12-01T10:00:00Z' }],
        },
        expectedStatus: 'failed',
      },
      {
        actionType: 'cancel_order',
        beforeState: { order_id: 'or_100', order_status: 'placed' },
        target: { order_id: 'or_100', order_number: 'R100', order_status: 'placed', currency: 'INR', total: 500 },
        orderPayload: {
          id: 'or_100',
          number: 'R100',
          status: 'canceled',
          canceled_at: '2026-12-06T12:00:00Z',
          currency: 'INR',
          total: '500.00',
          created_at: '2026-12-01T10:00:00Z',
        },
        expectedStatus: 'completed',
      },
      {
        actionType: 'create_refund',
        beforeState: {
          order_id: 'or_100',
          payment_id: 'pay_1',
          payment_total: 500,
          captured_amount: 500,
          requested_amount: 500,
          before_refund_ids: [],
          before_refunds_truncated: false,
        },
        target: { order_id: 'or_100', order_number: 'R100', order_status: 'placed', currency: 'INR', total: 500, payment_id: 'pay_1', payment_number: 'P1' },
        orderPayload: {
          id: 'or_100',
          number: 'R100',
          status: 'placed',
          payment_status: 'refunded',
          payment_total: '0.00',
          currency: 'INR',
          total: '500.00',
          created_at: '2026-12-01T10:00:00Z',
          payments: [{ id: 'pay_1', number: 'P1', status: 'completed', amount: '500.00', captured_amount: '500.00', created_at: '2026-12-01T10:00:00Z' }],
        },
        expectedStatus: 'completed',
      },
    ];

    for (const tc of cases) {
      let nowMs = 1_700_000_000_000;
      const dbPath = makeTempDbPath();
      const store = new SqliteWorkflowActionStore({
        dbPath,
        staleExecutingThresholdMs: 10_000,
        now: () => nowMs,
      });

      let writeCalls = 0;
      const fetchFn: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (method !== 'GET') writeCalls += 1;
        if (url.pathname === '/api/v3/admin/me') return jsonRes({ user: { id: 'usr_admin_1' } });
        if (url.pathname === '/api/v3/admin/orders/or_100') return jsonRes(tc.orderPayload);
        if (url.pathname === '/api/v3/admin/orders/or_100/refunds') {
          return jsonRes({
            data: [
              {
                id: 'ref_new_1',
                payment_id: 'pay_1',
                amount: '500.00',
                status: 'succeeded',
                created_at: new Date(nowMs).toISOString(),
              },
            ],
          });
        }
        return jsonRes({}, 404);
      };

      try {
        const claimed = createStaleExecutingAction(store, tc.actionType, tc.beforeState, tc.target);
        nowMs += 15_000;

        const executor = new ControlledActionExecutor(
          new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
          store
        );

        const [res1, res2] = await Promise.all([
          executor.reconcile(claimed.actionId, { mode: 'user_jwt', userJwt: 'h.p.s', storeId: 'store_test', jwtVerified: false }),
          executor.reconcile(claimed.actionId, { mode: 'user_jwt', userJwt: 'h.p.s', storeId: 'store_test', jwtVerified: false }),
        ]);

        expect(res1.status).toBe(tc.expectedStatus);
        expect(res2.status).toBe(tc.expectedStatus);
        expect(writeCalls).toBe(0);

        // Repeated recovery is idempotent and preserves plan + payloadHash
        const res3 = await executor.reconcile(claimed.actionId, { mode: 'user_jwt', userJwt: 'h.p.s', storeId: 'store_test', jwtVerified: false });
        expect(res3.status).toBe(tc.expectedStatus);
        expect(writeCalls).toBe(0);

        const stored = store.getOwned(claimed.actionId, PRINCIPAL_1)!;
        expect(stored.payloadHash).toBe(claimed.payloadHash);
        expect(stored.executionPlan).toEqual(claimed.executionPlan);
      } finally {
        store.close();
      }
    }
  });

  it('preserves uncertain when Spree state is incomplete or unavailable and enforces ownership isolation via API', async () => {
    let nowMs = 1_700_000_000_000;
    const dbPath = makeTempDbPath();
    const store = new SqliteWorkflowActionStore({
      dbPath,
      staleExecutingThresholdMs: 10_000,
      now: () => nowMs,
    });

    let currentUserId = 'usr_admin_1';
    let spreeMode: 'incomplete' | 'timeout' = 'incomplete';
    let writeCalls = 0;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if ((init?.method ?? 'GET') !== 'GET') writeCalls += 1;
      if (url.pathname === '/api/v3/admin/me') return jsonRes({ user: { id: currentUserId } });
      if (url.pathname === '/api/v3/admin/orders/or_100') {
        if (spreeMode === 'timeout') return jsonRes({ error: 'timeout' }, 504);
        // Incomplete: target fulfillment ful_1 is absent from fulfillments array
        return jsonRes({
          id: 'or_100',
          number: 'R100',
          status: 'placed',
          currency: 'INR',
          total: '500.00',
          created_at: '2026-12-01T10:00:00Z',
          fulfillments: [],
        });
      }
      return jsonRes({}, 404);
    };

    try {
      const claimed = createStaleExecutingAction(
        store,
        'fulfill_order',
        { order_id: 'or_100', fulfillment_id: 'ful_1' },
        { order_id: 'or_100', order_number: 'R100', order_status: 'placed', currency: 'INR', total: 500, fulfillment_id: 'ful_1' }
      );

      const executor = new ControlledActionExecutor(
        new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
        store
      );

      // Before stale threshold -> 409 action_already_executing
      await expect(
        executor.reconcile(claimed.actionId, { mode: 'user_jwt', userJwt: 'h.p.s', storeId: 'store_test', jwtVerified: false })
      ).rejects.toMatchObject({ statusCode: 409, code: 'action_already_executing' });

      // Advance past threshold
      nowMs += 15_000;

      // Cross-user isolation -> 404 action_not_found
      currentUserId = 'usr_other';
      await expect(
        executor.reconcile(claimed.actionId, { mode: 'user_jwt', userJwt: 'h.p.s', storeId: 'store_test', jwtVerified: false })
      ).rejects.toMatchObject({ statusCode: 404, code: 'action_not_found' });

      // Owner reconciles with incomplete Spree response -> stays uncertain
      currentUserId = 'usr_admin_1';
      const incompleteRes = await executor.reconcile(claimed.actionId, { mode: 'user_jwt', userJwt: 'h.p.s', storeId: 'store_test', jwtVerified: false });
      expect(incompleteRes.status).toBe('uncertain');
      expect(incompleteRes.verification.verified).toBe(false);

      // Owner reconciles when Spree times out -> stays uncertain
      spreeMode = 'timeout';
      const timeoutRes = await executor.reconcile(claimed.actionId, { mode: 'user_jwt', userJwt: 'h.p.s', storeId: 'store_test', jwtVerified: false });
      expect(timeoutRes.status).toBe('uncertain');
      expect(writeCalls).toBe(0);
    } finally {
      store.close();
    }

    // Verify POST /actions/:actionId/reconcile route wiring in createApp
    const app = createApp({
      config: BASE_CONFIG,
      spreeClient: new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
      contextStore: new SqliteConversationContextStore({ dbPath: ':memory:' }),
    });
    const routeRes = await request(app)
      .post('/api/intent-os/actions/act_missing/reconcile')
      .set(USER_1_HEADERS)
      .send({});
    expect(routeRes.status).toBe(404);
  });

  it('enforces capture_payment safety rules (missing captured_amount, processing, exact vs partial delta, unrelated payment)', async () => {
    const runCaptureCase = async (opts: {
      requestedAmount: number;
      payments: Array<Record<string, unknown>>;
    }) => {
      let nowMs = 1_700_000_000_000;
      const dbPath = makeTempDbPath();
      const store = new SqliteWorkflowActionStore({
        dbPath,
        staleExecutingThresholdMs: 10_000,
        now: () => nowMs,
      });
      let writeCalls = 0;

      const fetchFn: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if ((init?.method ?? 'GET') !== 'GET') writeCalls += 1;
        if (url.pathname === '/api/v3/admin/me') return jsonRes({ user: { id: 'usr_admin_1' } });
        if (url.pathname === '/api/v3/admin/orders/or_100') {
          return jsonRes({
            id: 'or_100',
            number: 'R100',
            status: 'placed',
            currency: 'INR',
            total: '500.00',
            created_at: '2026-12-01T10:00:00Z',
            payments: opts.payments,
          });
        }
        return jsonRes({}, 404);
      };

      try {
        const created = store.createPending({
          principal: PRINCIPAL_1,
          actionType: 'capture_payment',
          canonicalPayload: { actionType: 'capture_payment', orderId: 'or_100', paymentId: 'pay_target', amount: opts.requestedAmount.toFixed(2) },
          preview: {
            action_type: 'capture_payment',
            target: { order_id: 'or_100', order_number: 'R100', order_status: 'placed', currency: 'INR', total: 500, payment_id: 'pay_target', payment_number: 'P1' },
            proposed_changes: { parameters: { amount: opts.requestedAmount.toFixed(2) } },
          },
          executionPlan: { intent: { intent: 'propose_action', actionType: 'capture_payment', orderIdentifier: 'R100', amount: opts.requestedAmount }, steps: [] },
          beforeState: { order_id: 'or_100', payment_id: 'pay_target', captured_amount: 0, requested_amount: opts.requestedAmount },
        });
        const claimed = store.claimForExecution(created.actionId, PRINCIPAL_1, created.payloadHash);
        nowMs += 15_000;

        const executor = new ControlledActionExecutor(
          new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
          store
        );
        const res = await executor.reconcile(claimed.actionId, {
          mode: 'user_jwt',
          userJwt: 'h.p.s',
          storeId: 'store_test',
          jwtVerified: false,
        });
        expect(writeCalls).toBe(0);
        return res;
      } finally {
        store.close();
      }
    };

    // 1. Missing captured_amount -> uncertain (never failed)
    const missingCaptured = await runCaptureCase({
      requestedAmount: 500,
      payments: [{ id: 'pay_target', number: 'P1', status: 'pending', amount: '500.00', can_capture: true, created_at: '2026-12-01T10:00:00Z' }],
    });
    expect(missingCaptured.status).toBe('uncertain');

    // 2. Processing status -> uncertain
    const processingRes = await runCaptureCase({
      requestedAmount: 500,
      payments: [{ id: 'pay_target', number: 'P1', status: 'processing', amount: '500.00', captured_amount: '0.00', created_at: '2026-12-01T10:00:00Z' }],
    });
    expect(processingRes.status).toBe('uncertain');

    // 3. Unrelated completed payment does not affect target payment reconciliation
    const unrelatedPaymentRes = await runCaptureCase({
      requestedAmount: 500,
      payments: [
        { id: 'pay_other', number: 'P0', status: 'completed', amount: '500.00', captured_amount: '500.00', created_at: '2026-12-01T09:00:00Z' },
        { id: 'pay_target', number: 'P1', status: 'processing', amount: '500.00', captured_amount: '0.00', created_at: '2026-12-01T10:00:00Z' },
      ],
    });
    expect(unrelatedPaymentRes.status).toBe('uncertain');

    // 4. Partial captured delta (200 instead of 500) -> uncertain
    const partialDeltaRes = await runCaptureCase({
      requestedAmount: 500,
      payments: [{ id: 'pay_target', number: 'P1', status: 'pending', amount: '500.00', captured_amount: '200.00', created_at: '2026-12-01T10:00:00Z' }],
    });
    expect(partialDeltaRes.status).toBe('uncertain');

    // 5. Exact requested capture amount -> completed
    const exactMatchRes = await runCaptureCase({
      requestedAmount: 300,
      payments: [{ id: 'pay_target', number: 'P1', status: 'completed', amount: '500.00', captured_amount: '300.00', created_at: '2026-12-01T10:00:00Z' }],
    });
    expect(exactMatchRes.status).toBe('completed');
    expect(exactMatchRes.verification.verified).toBe(true);
  });

  it('enforces create_refund attribution via GET /refunds (prior refund, void, wrong payment/amount, partial vs full, delayed)', async () => {
    const runRefundCase = async (opts: {
      requestedAmount: number;
      beforeRefundIds: string[];
      orderPaymentStatus: string;
      paymentStatus: string;
      refundsResponse: Array<Record<string, unknown>>;
      truncated?: boolean;
    }) => {
      let nowMs = 1_700_000_000_000;
      const dbPath = makeTempDbPath();
      const store = new SqliteWorkflowActionStore({
        dbPath,
        staleExecutingThresholdMs: 10_000,
        now: () => nowMs,
      });
      let writeCalls = 0;

      const fetchFn: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if ((init?.method ?? 'GET') !== 'GET') writeCalls += 1;
        if (url.pathname === '/api/v3/admin/me') return jsonRes({ user: { id: 'usr_admin_1' } });
        if (url.pathname === '/api/v3/admin/orders/or_100') {
          return jsonRes({
            id: 'or_100',
            number: 'R100',
            status: 'placed',
            payment_status: opts.orderPaymentStatus,
            payment_total: '500.00',
            currency: 'INR',
            total: '500.00',
            created_at: '2026-12-01T10:00:00Z',
            payments: [{ id: 'pay_target', number: 'P1', status: opts.paymentStatus, amount: '500.00', captured_amount: '500.00', created_at: '2026-12-01T10:00:00Z' }],
          });
        }
        if (url.pathname === '/api/v3/admin/orders/or_100/refunds') {
          return jsonRes({
            data: opts.refundsResponse,
            meta: opts.truncated ? { page: 1, pages: 10 } : { page: 1, pages: 1 },
          });
        }
        return jsonRes({}, 404);
      };

      try {
        const created = store.createPending({
          principal: PRINCIPAL_1,
          actionType: 'create_refund',
          canonicalPayload: { actionType: 'create_refund', orderId: 'or_100', paymentId: 'pay_target', amount: opts.requestedAmount.toFixed(2) },
          preview: {
            action_type: 'create_refund',
            target: { order_id: 'or_100', order_number: 'R100', order_status: 'placed', currency: 'INR', total: 500, payment_id: 'pay_target', payment_number: 'P1' },
            proposed_changes: { parameters: { amount: opts.requestedAmount.toFixed(2) } },
          },
          executionPlan: { intent: { intent: 'propose_action', actionType: 'create_refund', orderIdentifier: 'R100', amount: opts.requestedAmount }, steps: [] },
          beforeState: {
            order_id: 'or_100',
            payment_id: 'pay_target',
            captured_amount: 500,
            requested_amount: opts.requestedAmount,
            before_refund_ids: opts.beforeRefundIds,
            before_refunds_truncated: false,
          },
        });
        const claimed = store.claimForExecution(created.actionId, PRINCIPAL_1, created.payloadHash);
        nowMs += 15_000;

        const executor = new ControlledActionExecutor(
          new SpreeClient({ baseUrl: 'http://127.0.0.1:3000', apiKey: 'k', fetchFn }),
          store
        );
        const res = await executor.reconcile(claimed.actionId, {
          mode: 'user_jwt',
          userJwt: 'h.p.s',
          storeId: 'store_test',
          jwtVerified: false,
        });
        expect(writeCalls).toBe(0);
        return res;
      } finally {
        store.close();
      }
    };

    const confirmedIso = new Date(1_700_000_005_000).toISOString();

    // 1. Previously partially refunded order + no new refund -> uncertain (not false success!)
    const priorRefundRes = await runRefundCase({
      requestedAmount: 200,
      beforeRefundIds: ['ref_old'],
      orderPaymentStatus: 'partially_refunded',
      paymentStatus: 'completed',
      refundsResponse: [{ id: 'ref_old', payment_id: 'pay_target', amount: '100.00', status: 'succeeded', created_at: '2026-12-01T10:00:00Z' }],
    });
    expect(priorRefundRes.status).toBe('uncertain');

    // 2. Voided payment without attributable refund record -> uncertain (void != refund)
    const voidedRes = await runRefundCase({
      requestedAmount: 500,
      beforeRefundIds: [],
      orderPaymentStatus: 'void',
      paymentStatus: 'void',
      refundsResponse: [],
    });
    expect(voidedRes.status).toBe('uncertain');

    // 3. New refund with wrong payment_id -> uncertain
    const wrongPaymentRes = await runRefundCase({
      requestedAmount: 200,
      beforeRefundIds: [],
      orderPaymentStatus: 'partially_refunded',
      paymentStatus: 'completed',
      refundsResponse: [{ id: 'ref_new', payment_id: 'pay_other', amount: '200.00', status: 'succeeded', created_at: confirmedIso }],
    });
    expect(wrongPaymentRes.status).toBe('uncertain');

    // 4. New refund with wrong amount -> uncertain
    const wrongAmountRes = await runRefundCase({
      requestedAmount: 200,
      beforeRefundIds: [],
      orderPaymentStatus: 'partially_refunded',
      paymentStatus: 'completed',
      refundsResponse: [{ id: 'ref_new', payment_id: 'pay_target', amount: '150.00', status: 'succeeded', created_at: confirmedIso }],
    });
    expect(wrongAmountRes.status).toBe('uncertain');

    // 5. Delayed refund visibility (empty list) -> uncertain (never premature failure)
    const delayedRes = await runRefundCase({
      requestedAmount: 200,
      beforeRefundIds: [],
      orderPaymentStatus: 'paid',
      paymentStatus: 'completed',
      refundsResponse: [],
    });
    expect(delayedRes.status).toBe('uncertain');

    // 6. Truncated refund list -> uncertain
    const truncatedRes = await runRefundCase({
      requestedAmount: 200,
      beforeRefundIds: [],
      orderPaymentStatus: 'partially_refunded',
      paymentStatus: 'completed',
      refundsResponse: [{ id: 'ref_new', payment_id: 'pay_target', amount: '200.00', status: 'succeeded', created_at: confirmedIso }],
      truncated: true,
    });
    expect(truncatedRes.status).toBe('uncertain');

    // 7. New matching partial refund -> completed with refund_scope='partial'
    const partialRes = await runRefundCase({
      requestedAmount: 200,
      beforeRefundIds: ['ref_old'],
      orderPaymentStatus: 'partially_refunded',
      paymentStatus: 'completed',
      refundsResponse: [
        { id: 'ref_old', payment_id: 'pay_target', amount: '100.00', status: 'succeeded', created_at: '2026-12-01T10:00:00Z' },
        { id: 'ref_new', payment_id: 'pay_target', amount: '200.00', status: 'succeeded', created_at: confirmedIso },
      ],
    });
    expect(partialRes.status).toBe('completed');
    expect(partialRes.verification.after_state?.refund_scope).toBe('partial');

    // 8. New matching full refund -> completed with refund_scope='full'
    const fullRes = await runRefundCase({
      requestedAmount: 500,
      beforeRefundIds: [],
      orderPaymentStatus: 'refunded',
      paymentStatus: 'completed',
      refundsResponse: [
        { id: 'ref_full', payment_id: 'pay_target', amount: '500.00', status: 'succeeded', created_at: confirmedIso },
      ],
    });
    expect(fullRes.status).toBe('completed');
    expect(fullRes.verification.after_state?.refund_scope).toBe('full');
  });
});
