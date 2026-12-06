import crypto from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError } from '../config/env.js';
import { VerifiedUserPrincipal } from '../types/auth.js';
import { WorkflowStepResult } from '../types/intent.js';

export type ControlledActionType =
  | 'fulfill_order'
  | 'capture_payment'
  | 'cancel_order'
  | 'create_refund';

export type ControlledActionStatus =
  | 'pending_confirmation'
  | 'executing'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'uncertain'
  | 'canceled'
  | 'expired';

export interface StoredWorkflowActionRecord {
  actionId: string;
  storeId: string;
  verifiedUserId: string;
  contextId: string | null;
  actionType: ControlledActionType;
  status: ControlledActionStatus;
  payloadHash: string;
  preview: Record<string, unknown>;
  executionPlan: Record<string, unknown>;
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown> | null;
  steps: WorkflowStepResult[] | null;
  workflowRunId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: number;
  expiresAt: number;
  confirmedAt: number | null;
  completedAt: number | null;
}

export interface CreatePendingActionInput {
  principal: VerifiedUserPrincipal;
  contextId?: string | null;
  actionType: ControlledActionType;
  canonicalPayload: Record<string, unknown>;
  preview: Record<string, unknown>;
  executionPlan: Record<string, unknown>;
  beforeState: Record<string, unknown>;
  ttlMs?: number;
}

export interface FinalizeActionExecutionInput {
  status: 'completed' | 'partial' | 'failed' | 'uncertain';
  workflowRunId?: string | null;
  afterState?: Record<string, unknown> | null;
  steps?: WorkflowStepResult[] | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface SqliteWorkflowActionStoreOptions {
  dbPath?: string;
  defaultTtlMs?: number;
  staleExecutingThresholdMs?: number;
  now?: () => number;
}

const DEFAULT_ACTION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_STALE_EXECUTING_THRESHOLD_MS = 20 * 1000;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export function computeActionPayloadHash(payload: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(stableStringify(payload)).digest('hex');
}

function mapRow(row: Record<string, unknown>): StoredWorkflowActionRecord {
  return {
    actionId: String(row.action_id),
    storeId: String(row.store_id),
    verifiedUserId: String(row.verified_user_id),
    contextId: row.context_id ? String(row.context_id) : null,
    actionType: String(row.action_type) as ControlledActionType,
    status: String(row.status) as ControlledActionStatus,
    payloadHash: String(row.payload_hash),
    preview: JSON.parse(String(row.preview_json)) as Record<string, unknown>,
    executionPlan: JSON.parse(String(row.execution_plan_json)) as Record<string, unknown>,
    beforeState: JSON.parse(String(row.before_state_json)) as Record<string, unknown>,
    afterState: row.after_state_json
      ? (JSON.parse(String(row.after_state_json)) as Record<string, unknown>)
      : null,
    steps: row.steps_json ? (JSON.parse(String(row.steps_json)) as WorkflowStepResult[]) : null,
    workflowRunId: row.workflow_run_id ? String(row.workflow_run_id) : null,
    errorCode: row.error_code ? String(row.error_code) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    confirmedAt: row.confirmed_at !== null && row.confirmed_at !== undefined ? Number(row.confirmed_at) : null,
    completedAt: row.completed_at !== null && row.completed_at !== undefined ? Number(row.completed_at) : null,
  };
}

export class SqliteWorkflowActionStore {
  private readonly db: DatabaseSync;
  private readonly defaultTtlMs: number;
  private readonly staleExecutingThresholdMs: number;
  private readonly now: () => number;

  constructor(options: SqliteWorkflowActionStoreOptions = {}) {
    const dbPath = options.dbPath ?? ':memory:';
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_ACTION_TTL_MS;
    this.staleExecutingThresholdMs =
      options.staleExecutingThresholdMs ?? DEFAULT_STALE_EXECUTING_THRESHOLD_MS;
    this.now = options.now ?? (() => Date.now());
    this.initSchema();
  }

  close(): void {
    this.db.close();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS workflow_actions (
        action_id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        verified_user_id TEXT NOT NULL,
        context_id TEXT,
        action_type TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        preview_json TEXT NOT NULL,
        execution_plan_json TEXT NOT NULL,
        before_state_json TEXT NOT NULL,
        after_state_json TEXT,
        steps_json TEXT,
        workflow_run_id TEXT,
        error_code TEXT,
        error_message TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        confirmed_at INTEGER,
        completed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_workflow_actions_owner
        ON workflow_actions (store_id, verified_user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_workflow_actions_expires
        ON workflow_actions (expires_at);
    `);
  }

  private assertPrincipal(principal: VerifiedUserPrincipal): void {
    if (principal.authMode !== 'user_jwt' || !principal.storeId || !principal.verifiedUserId) {
      throw new AppError(401, 'unauthorized', 'Verified user_jwt principal is required for workflow actions');
    }
  }

  private expireStaleInternal(nowMs: number): void {
    this.db
      .prepare(
        `UPDATE workflow_actions
         SET status = 'expired'
         WHERE status = 'pending_confirmation' AND expires_at <= ?`
      )
      .run(nowMs);

    const staleBeforeMs = nowMs - this.staleExecutingThresholdMs;
    this.db
      .prepare(
        `UPDATE workflow_actions
         SET status = 'uncertain',
             error_code = COALESCE(error_code, 'stale_execution_timeout'),
             error_message = COALESCE(
               error_message,
               'Action remained in executing state beyond the stale threshold; outcome is uncertain.'
             ),
             completed_at = COALESCE(completed_at, ?)
         WHERE status = 'executing'
           AND confirmed_at IS NOT NULL
           AND confirmed_at <= ?`
      )
      .run(nowMs, staleBeforeMs);
  }

  createPending(input: CreatePendingActionInput): StoredWorkflowActionRecord {
    this.assertPrincipal(input.principal);
    const nowMs = this.now();
    this.expireStaleInternal(nowMs);

    const actionId = `act_${crypto.randomUUID()}`;
    const ttlMs = input.ttlMs ?? this.defaultTtlMs;
    const expiresAt = nowMs + ttlMs;
    const payloadHash = computeActionPayloadHash(input.canonicalPayload);

    this.db
      .prepare(
        `INSERT INTO workflow_actions (
          action_id, store_id, verified_user_id, context_id, action_type, status,
          payload_hash, preview_json, execution_plan_json, before_state_json,
          after_state_json, steps_json, workflow_run_id, error_code, error_message,
          created_at, expires_at, confirmed_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, 'pending_confirmation', ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, NULL, NULL)`
      )
      .run(
        actionId,
        input.principal.storeId,
        input.principal.verifiedUserId,
        input.contextId ?? null,
        input.actionType,
        payloadHash,
        JSON.stringify(input.preview),
        JSON.stringify(input.executionPlan),
        JSON.stringify(input.beforeState),
        nowMs,
        expiresAt
      );

    return this.getOwned(actionId, input.principal)!;
  }

  getOwned(actionId: string, principal: VerifiedUserPrincipal): StoredWorkflowActionRecord | null {
    this.assertPrincipal(principal);
    const nowMs = this.now();
    this.expireStaleInternal(nowMs);

    const row = this.db
      .prepare(
        `SELECT * FROM workflow_actions
         WHERE action_id = ? AND store_id = ? AND verified_user_id = ?`
      )
      .get(actionId, principal.storeId, principal.verifiedUserId) as Record<string, unknown> | undefined;

    return row ? mapRow(row) : null;
  }

  claimForExecution(
    actionId: string,
    principal: VerifiedUserPrincipal,
    expectedPayloadHash: string
  ): StoredWorkflowActionRecord {
    this.assertPrincipal(principal);
    if (typeof expectedPayloadHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedPayloadHash)) {
      throw new AppError(
        400,
        'validation_error',
        'payload_hash must be a 64-character lowercase hex SHA-256 hash'
      );
    }

    const nowMs = this.now();
    this.expireStaleInternal(nowMs);

    const existing = this.getOwned(actionId, principal);
    if (!existing) {
      throw new AppError(404, 'action_not_found', 'Workflow action was not found');
    }

    if (existing.payloadHash !== expectedPayloadHash) {
      throw new AppError(409, 'action_payload_mismatch', 'Confirmation payload does not match previewed action');
    }

    if (existing.status === 'expired') {
      throw new AppError(410, 'action_expired', 'Action preview has expired; generate a new preview before confirming');
    }
    if (existing.status === 'canceled') {
      throw new AppError(409, 'action_canceled', 'Action was canceled and cannot be executed');
    }
    if (existing.status === 'executing') {
      throw new AppError(409, 'action_already_executing', 'Action is already executing');
    }
    if (existing.status !== 'pending_confirmation') {
      throw new AppError(
        409,
        'action_already_processed',
        `Action has already finished with status "${existing.status}" and cannot be executed again`
      );
    }

    const result = this.db
      .prepare(
        `UPDATE workflow_actions
         SET status = 'executing', confirmed_at = ?
         WHERE action_id = ?
           AND store_id = ?
           AND verified_user_id = ?
           AND status = 'pending_confirmation'
           AND expires_at > ?`
      )
      .run(nowMs, actionId, principal.storeId, principal.verifiedUserId, nowMs);

    if (result.changes !== 1) {
      throw new AppError(409, 'action_already_executing', 'Action confirmation was already claimed');
    }

    return this.getOwned(actionId, principal)!;
  }

  cancelPending(actionId: string, principal: VerifiedUserPrincipal): StoredWorkflowActionRecord {
    this.assertPrincipal(principal);
    const nowMs = this.now();
    this.expireStaleInternal(nowMs);

    const existing = this.getOwned(actionId, principal);
    if (!existing) {
      throw new AppError(404, 'action_not_found', 'Workflow action was not found');
    }
    if (existing.status === 'expired') {
      throw new AppError(410, 'action_expired', 'Action preview has already expired');
    }
    if (existing.status !== 'pending_confirmation') {
      throw new AppError(
        409,
        'action_cannot_be_canceled',
        `Action with status "${existing.status}" cannot be canceled`
      );
    }

    const result = this.db
      .prepare(
        `UPDATE workflow_actions
         SET status = 'canceled', completed_at = ?
         WHERE action_id = ?
           AND store_id = ?
           AND verified_user_id = ?
           AND status = 'pending_confirmation'`
      )
      .run(nowMs, actionId, principal.storeId, principal.verifiedUserId);

    if (result.changes !== 1) {
      throw new AppError(409, 'action_cannot_be_canceled', 'Action state changed concurrently');
    }

    return this.getOwned(actionId, principal)!;
  }

  finalizeExecution(
    actionId: string,
    principal: VerifiedUserPrincipal,
    input: FinalizeActionExecutionInput
  ): StoredWorkflowActionRecord {
    this.assertPrincipal(principal);
    const nowMs = this.now();

    const result = this.db
      .prepare(
        `UPDATE workflow_actions
         SET status = ?,
             workflow_run_id = ?,
             after_state_json = ?,
             steps_json = ?,
             error_code = ?,
             error_message = ?,
             completed_at = ?
         WHERE action_id = ?
           AND store_id = ?
           AND verified_user_id = ?
           AND status = 'executing'`
      )
      .run(
        input.status,
        input.workflowRunId ?? null,
        input.afterState ? JSON.stringify(input.afterState) : null,
        input.steps ? JSON.stringify(input.steps) : null,
        input.errorCode ?? null,
        input.errorMessage ?? null,
        nowMs,
        actionId,
        principal.storeId,
        principal.verifiedUserId
      );

    if (result.changes !== 1) {
      throw new AppError(409, 'action_state_conflict', 'Action is not in executing state');
    }

    return this.getOwned(actionId, principal)!;
  }

  tryFinalizeUncertain(
    actionId: string,
    principal: VerifiedUserPrincipal,
    input: {
      status: 'completed' | 'failed' | 'uncertain';
      afterState?: Record<string, unknown> | null;
      errorCode?: string | null;
      errorMessage?: string | null;
    }
  ): StoredWorkflowActionRecord {
    this.assertPrincipal(principal);
    const nowMs = this.now();

    const result = this.db
      .prepare(
        `UPDATE workflow_actions
         SET status = ?,
             after_state_json = COALESCE(?, after_state_json),
             error_code = ?,
             error_message = ?,
             completed_at = COALESCE(completed_at, ?)
         WHERE action_id = ?
           AND store_id = ?
           AND verified_user_id = ?
           AND status = 'uncertain'`
      )
      .run(
        input.status,
        input.afterState ? JSON.stringify(input.afterState) : null,
        input.errorCode ?? null,
        input.errorMessage ?? null,
        nowMs,
        actionId,
        principal.storeId,
        principal.verifiedUserId
      );

    // If another concurrent recovery already transitioned this row out of 'uncertain',
    // return the authoritative persisted row without overwriting it.
    if (result.changes === 0) {
      const current = this.getOwned(actionId, principal);
      if (!current) {
        throw new AppError(404, 'action_not_found', 'Workflow action was not found');
      }
      return current;
    }

    return this.getOwned(actionId, principal)!;
  }

  listHistory(
    principal: VerifiedUserPrincipal,
    options: { limit?: number; offset?: number } = {}
  ): { actions: StoredWorkflowActionRecord[]; hasMore: boolean } {
    this.assertPrincipal(principal);
    const nowMs = this.now();
    this.expireStaleInternal(nowMs);

    const limit = Math.min(50, Math.max(1, options.limit ?? 20));
    const offset = Math.max(0, options.offset ?? 0);

    const rows = this.db
      .prepare(
        `SELECT * FROM workflow_actions
         WHERE store_id = ? AND verified_user_id = ?
         ORDER BY created_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(principal.storeId, principal.verifiedUserId, limit + 1, offset) as Array<Record<string, unknown>>;

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    return {
      actions: sliced.map(mapRow),
      hasMore,
    };
  }
}
