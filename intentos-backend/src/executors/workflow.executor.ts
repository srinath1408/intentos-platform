import { SpreeClient, SpreeRequestAuth } from '../clients/spree-client.js';
import { resolveStoreCurrency } from '../domain/money.js';
import { normalizeStoreTimezone } from '../domain/time-range.js';
import { ExecuteWorkflowAction } from '../intents/schemas/execute-workflow.schema.js';
import { IntentOsAuthContext } from '../middleware/auth.js';
import { WorkflowExecutionResponse } from '../types/intent.js';
import { SpreeStore } from '../types/spree.js';
import { OperationRegistry } from '../workflows/operation-registry.js';
import { createDefaultOperationRegistry } from '../workflows/operations/fulfillment-plan.operations.js';
import { WorkflowEngine } from '../workflows/workflow-engine.js';
import { WorkflowHistoryStore } from '../workflows/workflow-history.js';

export class WorkflowExecutor {
  readonly operationRegistry: OperationRegistry;
  private readonly engine: WorkflowEngine;

  constructor(
    private readonly spreeClient: SpreeClient,
    readonly history: WorkflowHistoryStore = new WorkflowHistoryStore()
  ) {
    this.operationRegistry = createDefaultOperationRegistry();
    this.engine = new WorkflowEngine(this.operationRegistry, history);
  }

  async execute(
    action: ExecuteWorkflowAction,
    authContext: IntentOsAuthContext = { mode: 'service' },
    verifiedStore?: SpreeStore
  ): Promise<WorkflowExecutionResponse> {
    const spreeAuth = this.toSpreeAuth(authContext);
    const store = verifiedStore ?? (await this.spreeClient.getStore(spreeAuth));
    const timezone = normalizeStoreTimezone(store.timezone);
    const currency = resolveStoreCurrency(store);
    const authMode = authContext.mode === 'user_jwt' ? ('user_jwt' as const) : this.spreeClient.authMode;

    const run = await this.engine.execute(
      action.workflowType,
      action.steps,
      {
        spreeClient: this.spreeClient,
        auth: spreeAuth,
        storeTimezone: timezone,
        storeCurrency: currency,
      },
      authMode
    );

    const rawPlan = run.stepOutputs['build_fulfillment_plan'] ?? run.lastOutput;
    const planResult =
      rawPlan &&
      typeof rawPlan === 'object' &&
      Array.isArray((rawPlan as { plan_items?: unknown }).plan_items)
        ? (rawPlan as {
            total_orders_in_plan?: number;
            warnings?: string[];
          })
        : null;

    const warnings = planResult?.warnings ?? [];
    const orderCount = planResult?.total_orders_in_plan ?? 0;
    const statusLabel =
      run.status === 'completed'
        ? 'completed'
        : run.status === 'partial'
          ? 'partial results'
          : run.status;
    const thresholdNote =
      action.minOrderTotal > 0 ? ` with order total at least ${currency} ${action.minOrderTotal}` : '';

    return {
      intent: 'execute_workflow',
      workflow_run_id: run.workflowRunId,
      workflow_type: action.workflowType,
      status: run.status,
      period: {
        preset: action.timePreset,
        timezone,
      },
      currency,
      steps: run.steps,
      result: planResult,
      explanation: [
        `Generated the Prioritized Fulfilment Plan (${statusLabel}) across ${run.steps.length} step(s), covering ${orderCount} unfulfilled order(s)${thresholdNote}.`,
      ],
      limitations: [
        'All workflow steps are read-only; no orders, payments, or fulfilments were modified.',
        ...warnings,
      ],
      authorization_context: {
        spree_auth_mode: authMode,
        per_user_rbac_propagated: authContext.mode === 'user_jwt',
      },
    };
  }

  private toSpreeAuth(authContext: IntentOsAuthContext): SpreeRequestAuth {
    if (authContext.mode === 'user_jwt') {
      return {
        mode: 'user_jwt',
        userJwt: authContext.userJwt,
        storeId: authContext.storeId,
      };
    }
    return { mode: 'service' };
  }
}
