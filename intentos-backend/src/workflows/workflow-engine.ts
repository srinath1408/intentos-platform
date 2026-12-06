import crypto from 'node:crypto';
import { AppError, SpreeApiError, UnauthorizedError, ValidationError } from '../config/env.js';
import { isUncertainSpreeWriteError } from '../clients/spree-client.js';
import { WorkflowStepResult } from '../types/intent.js';
import { OperationExecutionContext, OperationKind, OperationRegistry } from './operation-registry.js';
import { WorkflowHistoryStore } from './workflow-history.js';

export interface WorkflowStepDefinition {
  id: string;
  operation: string;
  dependsOn: string[];
  allowFailedDependencies?: string[];
  input: Record<string, unknown>;
  onError: 'fail' | 'continue';
}

export interface WorkflowRunOutput {
  workflowRunId: string;
  status: 'completed' | 'partial' | 'failed' | 'uncertain';
  steps: WorkflowStepResult[];
  stepOutputs: Record<string, unknown>;
  lastOutput: unknown;
}

function resolveBindingPath(root: unknown, pathParts: string[]): unknown {
  let current: unknown = root;
  for (const part of pathParts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function resolveStepInput(
  rawInput: Record<string, unknown>,
  outputs: Map<string, unknown>
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawInput)) {
    if (typeof value === 'string' && value.startsWith('$steps.')) {
      const parts = value.slice('$steps.'.length).split('.');
      const stepId = parts[0];
      if (!stepId || !outputs.has(stepId)) {
        resolved[key] = undefined;
      } else {
        resolved[key] = parts.length > 1 ? resolveBindingPath(outputs.get(stepId), parts.slice(1)) : outputs.get(stepId);
      }
    } else {
      resolved[key] = value;
    }
  }
  return resolved;
}

function sanitizeStepError(error: unknown): { status_code: number; code: string; message: string } {
  if (error instanceof AppError) {
    return {
      status_code: error.statusCode,
      code: error.code,
      message: error.message,
    };
  }
  if (error instanceof Error) {
    return {
      status_code: 500,
      code: 'step_execution_error',
      message: error.message,
    };
  }
  return {
    status_code: 500,
    code: 'step_execution_error',
    message: 'Unexpected step execution error',
  };
}

const DEFAULT_MAX_CONCURRENCY = 3;
const DEFAULT_WORKFLOW_TIMEOUT_MS = 25000;
const DEFAULT_MAX_RETRIES = 1;
const DEFAULT_RETRY_BACKOFF_MS = 50;
const MAX_RETRY_BACKOFF_MS = 500;
const MIN_REMAINING_MS_FOR_RETRY = 50;

export interface WorkflowRetryOptions {
  maxRetries?: number;
  backoffMs?: number;
}

export interface WorkflowEngineOptions {
  maxConcurrency?: number;
  workflowTimeoutMs?: number;
  retry?: WorkflowRetryOptions;
}

function isRetryableReadError(error: unknown, kind: OperationKind, signal: AbortSignal): boolean {
  if (kind !== 'read' || signal.aborted) {
    return false;
  }
  if (error instanceof SpreeApiError) {
    return error.statusCode === 502 || error.statusCode === 504;
  }
  if (error instanceof AppError) {
    return false;
  }
  if (error instanceof Error) {
    return error.name !== 'AbortError';
  }
  return false;
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new SpreeApiError(504, 'Workflow execution deadline exceeded'));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new SpreeApiError(504, 'Workflow execution deadline exceeded'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class WorkflowEngine {
  private readonly maxConcurrency: number;
  private readonly workflowTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBackoffMs: number;

  constructor(
    private readonly registry: OperationRegistry,
    private readonly history: WorkflowHistoryStore = new WorkflowHistoryStore(),
    optionsOrMaxConcurrency: number | WorkflowEngineOptions = {}
  ) {
    const opts: WorkflowEngineOptions =
      typeof optionsOrMaxConcurrency === 'number'
        ? { maxConcurrency: optionsOrMaxConcurrency }
        : optionsOrMaxConcurrency;

    this.maxConcurrency =
      typeof opts.maxConcurrency === 'number' && Number.isFinite(opts.maxConcurrency) && opts.maxConcurrency >= 1
        ? Math.floor(opts.maxConcurrency)
        : DEFAULT_MAX_CONCURRENCY;

    this.workflowTimeoutMs =
      typeof opts.workflowTimeoutMs === 'number' &&
      Number.isFinite(opts.workflowTimeoutMs) &&
      opts.workflowTimeoutMs >= 10
        ? Math.floor(opts.workflowTimeoutMs)
        : DEFAULT_WORKFLOW_TIMEOUT_MS;

    this.maxRetries =
      typeof opts.retry?.maxRetries === 'number' && Number.isFinite(opts.retry.maxRetries) && opts.retry.maxRetries >= 0
        ? Math.floor(opts.retry.maxRetries)
        : DEFAULT_MAX_RETRIES;

    this.retryBackoffMs =
      typeof opts.retry?.backoffMs === 'number' && Number.isFinite(opts.retry.backoffMs) && opts.retry.backoffMs >= 0
        ? Math.min(MAX_RETRY_BACKOFF_MS, Math.floor(opts.retry.backoffMs))
        : DEFAULT_RETRY_BACKOFF_MS;
  }

  validatePlan(
    steps: WorkflowStepDefinition[],
    options: { allowWriteOperations?: boolean } = {}
  ): WorkflowStepDefinition[] {
    const stepMap = new Map<string, WorkflowStepDefinition>();
    for (const step of steps) {
      if (stepMap.has(step.id)) {
        throw new ValidationError(`Duplicate workflow step ID "${step.id}"`);
      }
      const op = this.registry.get(step.operation);
      if (!op) {
        throw new ValidationError(`Unknown workflow operation "${step.operation}"`);
      }
      if (op.kind === 'write' && !options.allowWriteOperations) {
        throw new ValidationError(`Operation "${step.operation}" is not permitted in read-only workflows`);
      }
      stepMap.set(step.id, step);
    }

    // Topological sort (Kahn's algorithm) to detect cycles or missing dependencies
    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const step of steps) {
      inDegree.set(step.id, step.dependsOn.length);
      for (const dep of step.dependsOn) {
        if (!stepMap.has(dep)) {
          throw new ValidationError(`Workflow step "${step.id}" depends on unknown step "${dep}"`);
        }
        const list = dependents.get(dep) ?? [];
        list.push(step.id);
        dependents.set(dep, list);
      }
      for (const allowedDep of step.allowFailedDependencies ?? []) {
        if (!step.dependsOn.includes(allowedDep)) {
          throw new ValidationError(
            `Workflow step "${step.id}" lists "${allowedDep}" in allowFailedDependencies without depending on it`
          );
        }
      }
    }

    const queue: string[] = [];
    for (const step of steps) {
      if ((inDegree.get(step.id) ?? 0) === 0) {
        queue.push(step.id);
      }
    }

    const ordered: WorkflowStepDefinition[] = [];
    while (queue.length > 0) {
      const id = queue.shift()!;
      const step = stepMap.get(id)!;
      ordered.push(step);
      for (const depId of dependents.get(id) ?? []) {
        const nextDeg = (inDegree.get(depId) ?? 1) - 1;
        inDegree.set(depId, nextDeg);
        if (nextDeg === 0) {
          queue.push(depId);
        }
      }
    }

    if (ordered.length !== steps.length) {
      throw new ValidationError('Workflow plan contains a dependency cycle');
    }

    return ordered;
  }

  async execute(
    workflowType: string,
    steps: WorkflowStepDefinition[],
    ctx: OperationExecutionContext,
    authMode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token',
    executeOptions?: { workflowTimeoutMs?: number; executionMode?: 'read_only' | 'confirmed_write' }
  ): Promise<WorkflowRunOutput> {
    const isConfirmedWrite = executeOptions?.executionMode === 'confirmed_write';
    const orderedSteps = this.validatePlan(steps, { allowWriteOperations: isConfirmedWrite });
    const hasWriteStep = orderedSteps.some((step) => this.registry.get(step.operation)?.kind === 'write');
    if (hasWriteStep && !isConfirmedWrite) {
      throw new ValidationError('Write operations require explicit confirmed_write execution mode');
    }
    if (hasWriteStep && (authMode !== 'user_jwt' || ctx.auth.mode !== 'user_jwt')) {
      throw new UnauthorizedError('Authenticated user_jwt mode is required for write workflow execution');
    }
    const workflowRunId = `wf_${crypto.randomUUID()}`;
    const runStartedAt = new Date().toISOString();

    const effectiveTimeoutMs =
      typeof executeOptions?.workflowTimeoutMs === 'number' &&
      Number.isFinite(executeOptions.workflowTimeoutMs) &&
      executeOptions.workflowTimeoutMs >= 10
        ? Math.floor(executeOptions.workflowTimeoutMs)
        : this.workflowTimeoutMs;

    const deadlineController = new AbortController();
    const deadlineError = new SpreeApiError(
      504,
      `Workflow execution exceeded deadline of ${effectiveTimeoutMs}ms`
    );
    const deadlineAtMs = Date.now() + effectiveTimeoutMs;
    const deadlineTimer = setTimeout(() => {
      deadlineController.abort(deadlineError);
    }, effectiveTimeoutMs);

    const effectiveSignal = ctx.signal
      ? AbortSignal.any([ctx.signal, deadlineController.signal])
      : deadlineController.signal;
    const stepCtx: OperationExecutionContext = {
      ...ctx,
      signal: effectiveSignal,
    };

    const stepIndexMap = new Map<string, number>();
    const stepById = new Map<string, WorkflowStepDefinition>();
    const dependents = new Map<string, string[]>();
    const remainingDeps = new Map<string, number>();

    orderedSteps.forEach((step, idx) => {
      stepIndexMap.set(step.id, idx);
      stepById.set(step.id, step);
      dependents.set(step.id, []);
      remainingDeps.set(step.id, step.dependsOn.length);
    });

    for (const step of orderedSteps) {
      for (const depId of step.dependsOn) {
        dependents.get(depId)!.push(step.id);
      }
    }

    const stepOutputs = new Map<string, unknown>();
    const stepStatuses = new Map<string, WorkflowStepResult['status']>();
    const stepResults = new Array<WorkflowStepResult>(orderedSteps.length);
    let aborted = false;
    let firstFatalError: unknown = null;
    let hasPartialFailure = false;

    const readyQueue: WorkflowStepDefinition[] = [];
    for (const step of orderedSteps) {
      if (step.dependsOn.length === 0) {
        readyQueue.push(step);
      }
    }

    const enqueueReadyDependents = (completedStepId: string): void => {
      for (const childId of dependents.get(completedStepId) ?? []) {
        const nextRemaining = (remainingDeps.get(childId) ?? 1) - 1;
        remainingDeps.set(childId, nextRemaining);
        if (nextRemaining === 0) {
          readyQueue.push(stepById.get(childId)!);
        }
      }
    };

    const markBlocked = (step: WorkflowStepDefinition): void => {
      const idx = stepIndexMap.get(step.id)!;
      const op = this.registry.get(step.operation)!;
      stepStatuses.set(step.id, 'blocked');
      hasPartialFailure = true;
      stepResults[idx] = {
        step_id: step.id,
        operation: step.operation,
        status: 'blocked',
        depends_on: step.dependsOn,
        required_permissions: op.requiredPermissions,
        started_at: null,
        completed_at: null,
        duration_ms: null,
        summary: 'Blocked because a required dependency failed.',
      };
      enqueueReadyDependents(step.id);
    };

    const markSkipped = (step: WorkflowStepDefinition): void => {
      const idx = stepIndexMap.get(step.id)!;
      const op = this.registry.get(step.operation)!;
      stepStatuses.set(step.id, 'skipped');
      stepResults[idx] = {
        step_id: step.id,
        operation: step.operation,
        status: 'skipped',
        depends_on: step.dependsOn,
        required_permissions: op.requiredPermissions,
        started_at: null,
        completed_at: null,
        duration_ms: null,
        summary: deadlineController.signal.aborted
          ? 'Skipped because the workflow execution deadline expired.'
          : 'Skipped because the workflow was aborted.',
      };
      enqueueReadyDependents(step.id);
    };

    const inFlight = new Set<Promise<void>>();

    const launchStep = (step: WorkflowStepDefinition): void => {
      const idx = stepIndexMap.get(step.id)!;
      const op = this.registry.get(step.operation)!;
      const startedMs = Date.now();
      const startedAt = new Date(startedMs).toISOString();

      const promise = (async () => {
        try {
          const resolvedInput = resolveStepInput(step.input, stepOutputs);
          const parsedInput = op.inputSchema.safeParse(resolvedInput);
          if (!parsedInput.success) {
            throw new ValidationError(`Invalid input for workflow operation "${step.operation}"`, {
              issues: parsedInput.error.issues,
            });
          }

          let rawOutput: unknown;
          for (let attempt = 0; ; attempt += 1) {
            if (effectiveSignal.aborted) {
              throw deadlineController.signal.aborted
                ? deadlineError
                : new SpreeApiError(504, 'Workflow execution deadline exceeded');
            }
            try {
              rawOutput = await op.execute(parsedInput.data, stepCtx);
              break;
            } catch (opError) {
              if (
                attempt < this.maxRetries &&
                isRetryableReadError(opError, op.kind, effectiveSignal)
              ) {
                const delayMs = Math.min(MAX_RETRY_BACKOFF_MS, this.retryBackoffMs * (attempt + 1));
                const remainingMs = deadlineAtMs - Date.now();
                if (remainingMs > delayMs + MIN_REMAINING_MS_FOR_RETRY) {
                  await waitWithAbort(delayMs, effectiveSignal);
                  continue;
                }
              }
              throw opError;
            }
          }
          const parsedOutput = op.outputSchema.safeParse(rawOutput);
          if (!parsedOutput.success) {
            throw new SpreeApiError(502, `Invalid output from workflow operation "${step.operation}"`, {
              issues: parsedOutput.error.issues,
            });
          }

          const completedMs = Date.now();
          stepOutputs.set(step.id, parsedOutput.data);
          stepStatuses.set(step.id, 'completed');

          stepResults[idx] = {
            step_id: step.id,
            operation: step.operation,
            status: 'completed',
            depends_on: step.dependsOn,
            required_permissions: op.requiredPermissions,
            started_at: startedAt,
            completed_at: new Date(completedMs).toISOString(),
            duration_ms: completedMs - startedMs,
            summary: `Completed ${step.operation}.`,
          };
        } catch (error) {
          const completedMs = Date.now();
          const sanitizedError = sanitizeStepError(error);
          const isUncertain = op.kind === 'write' && isUncertainSpreeWriteError(error);
          const stepFailureStatus: WorkflowStepResult['status'] = isUncertain ? 'uncertain' : 'failed';
          stepStatuses.set(step.id, stepFailureStatus);

          stepResults[idx] = {
            step_id: step.id,
            operation: step.operation,
            status: stepFailureStatus,
            depends_on: step.dependsOn,
            required_permissions: op.requiredPermissions,
            started_at: startedAt,
            completed_at: new Date(completedMs).toISOString(),
            duration_ms: completedMs - startedMs,
            summary: isUncertain
              ? `Uncertain outcome for ${step.operation}: ${sanitizedError.message}`
              : `Failed ${step.operation}: ${sanitizedError.message}`,
            error: sanitizedError,
          };

          if (step.onError === 'continue') {
            hasPartialFailure = true;
            stepOutputs.set(step.id, {
              available: false,
              error: sanitizedError,
            });
          } else {
            aborted = true;
            if (firstFatalError === null) {
              firstFatalError =
                error instanceof AppError
                  ? error
                  : new SpreeApiError(sanitizedError.status_code, sanitizedError.message);
            }
          }
        } finally {
          enqueueReadyDependents(step.id);
        }
      })();

      const tracked = promise.finally(() => {
        inFlight.delete(tracked);
      });
      inFlight.add(tracked);
    };

    try {
      while (readyQueue.length > 0 || inFlight.size > 0) {
        while (readyQueue.length > 0) {
          const nextStep = readyQueue[0]!;
          const hasBlockedOrFailedDep = nextStep.dependsOn.some((depId) => {
            const depStep = stepById.get(depId);
            const depStatus = stepStatuses.get(depId);
            if (depStatus === 'blocked' || depStatus === 'skipped') {
              return true;
            }
            if (depStatus === 'failed') {
              const explicitlyAllowed =
                depStep?.onError === 'continue' && (nextStep.allowFailedDependencies ?? []).includes(depId);
              return !explicitlyAllowed;
            }
            return false;
          });

          if (hasBlockedOrFailedDep) {
            readyQueue.shift();
            markBlocked(nextStep);
            continue;
          }

          if (aborted || effectiveSignal.aborted) {
            readyQueue.shift();
            markSkipped(nextStep);
            continue;
          }

          if (inFlight.size >= this.maxConcurrency) {
            break;
          }

          readyQueue.shift();
          launchStep(nextStep);
        }

        if (inFlight.size > 0) {
          await Promise.race(inFlight);
        }
      }
    } finally {
      clearTimeout(deadlineTimer);
    }

    if (deadlineController.signal.aborted) {
      aborted = true;
      firstFatalError = deadlineError;
    }

    if (aborted) {
      this.history.record({
        workflow_run_id: workflowRunId,
        workflow_type: workflowType,
        status: 'failed',
        spree_auth_mode: authMode,
        started_at: runStartedAt,
        completed_at: new Date().toISOString(),
        steps: stepResults,
      });
      throw firstFatalError;
    }

    let lastOutput: unknown = null;
    for (let i = orderedSteps.length - 1; i >= 0; i -= 1) {
      const candidate = orderedSteps[i]!;
      if (stepStatuses.get(candidate.id) === 'completed' && stepOutputs.has(candidate.id)) {
        lastOutput = stepOutputs.get(candidate.id);
        break;
      }
    }

    const hasUncertainStep = stepResults.some((r) => r?.status === 'uncertain');
    const finalStatus: 'completed' | 'partial' | 'failed' | 'uncertain' = hasUncertainStep
      ? 'uncertain'
      : hasPartialFailure
        ? 'partial'
        : 'completed';

    this.history.record({
      workflow_run_id: workflowRunId,
      workflow_type: workflowType,
      status: finalStatus,
      spree_auth_mode: authMode,
      started_at: runStartedAt,
      completed_at: new Date().toISOString(),
      steps: stepResults,
    });

    const outputsRecord: Record<string, unknown> = {};
    for (const step of orderedSteps) {
      if (stepOutputs.has(step.id)) {
        outputsRecord[step.id] = stepOutputs.get(step.id);
      }
    }

    return {
      workflowRunId,
      status: finalStatus,
      steps: stepResults,
      stepOutputs: outputsRecord,
      lastOutput,
    };
  }
}
