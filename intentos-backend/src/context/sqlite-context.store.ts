import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { VerifiedUserPrincipal } from '../types/auth.js';
import { ConversationContextSchema } from './context.schema.js';
import { DEFAULT_CONTEXT_LIMITS } from './context.store.js';
import {
  AppendTurnInput,
  ContextActiveSubject,
  ContextEntityRef,
  ConversationContext,
  ConversationContextLimits,
  ConversationHistoryStore,
  ConversationMessageRecord,
  ConversationSummary,
  ConversationTurn,
  ExplicitInvestigationTrack,
} from './context.types.js';

const MAX_MESSAGES_PER_CONTEXT = 40;
const MAX_TITLE_CHARS = 80;

export interface SqliteConversationContextStoreOptions {
  dbPath?: string;
  limits?: Partial<ConversationContextLimits>;
  now?: () => number;
}

export class SqliteConversationContextStore implements ConversationHistoryStore {
  private readonly db: DatabaseSync;
  private readonly limits: ConversationContextLimits;
  private readonly now: () => number;
  private readonly locks = new Map<string, Promise<void>>();

  constructor(options: SqliteConversationContextStoreOptions = {}) {
    const dbPath = options.dbPath ?? ':memory:';
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.limits = { ...DEFAULT_CONTEXT_LIMITS, ...options.limits };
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
      CREATE TABLE IF NOT EXISTS contexts (
        context_id TEXT PRIMARY KEY,
        store_id TEXT NOT NULL,
        verified_user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_accessed_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        version INTEGER NOT NULL,
        turn_count INTEGER NOT NULL,
        active_subject TEXT,
        context_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_contexts_owner
        ON contexts (store_id, verified_user_id, last_accessed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_contexts_expires
        ON contexts (expires_at);
      CREATE TABLE IF NOT EXISTS messages (
        message_id TEXT PRIMARY KEY,
        context_id TEXT NOT NULL,
        store_id TEXT NOT NULL,
        verified_user_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        role TEXT NOT NULL,
        prompt_text TEXT,
        response_json TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (context_id) REFERENCES contexts(context_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_messages_context_seq
        ON messages (context_id, sequence DESC);
    `);
  }

  async create(
    principal: VerifiedUserPrincipal,
    initialTurn?: AppendTurnInput
  ): Promise<ConversationContext> {
    if (principal.authMode !== 'user_jwt' || !principal.storeId || !principal.verifiedUserId) {
      throw new Error('Verified user_jwt principal with storeId and verifiedUserId is required');
    }

    const contextId = randomUUID();
    return this.withContextLock(contextId, async () => {
      const now = this.now();
      this.sweepExpiredInternal(now);
      this.evictForPrincipalIfNeeded(principal.storeId, principal.verifiedUserId);
      this.evictGlobalIfNeeded();

      let context: ConversationContext = {
        contextId,
        storeId: principal.storeId,
        verifiedUserId: principal.verifiedUserId,
        createdAt: now,
        lastAccessedAt: now,
        expiresAt: now + this.limits.ttlMs,
        version: 1,
        turnCount: 0,
        activeSubject: null,
        activeTrack: null,
        turns: [],
        pendingClarification: null,
      };

      if (initialTurn) {
        context = this.applyTurnToContext(context, initialTurn, now, false);
      }

      const validated = ConversationContextSchema.parse(context);
      this.db
        .prepare(
          `INSERT INTO contexts (
            context_id, store_id, verified_user_id, title, created_at,
            last_accessed_at, expires_at, version, turn_count, active_subject, context_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          validated.contextId,
          validated.storeId,
          validated.verifiedUserId,
          'New conversation',
          validated.createdAt,
          validated.lastAccessedAt,
          validated.expiresAt,
          validated.version,
          validated.turnCount,
          validated.activeSubject,
          JSON.stringify(validated)
        );
      return structuredClone(validated);
    });
  }

  async get(contextId: string, principal: VerifiedUserPrincipal): Promise<ConversationContext | null> {
    return this.withContextLock(contextId, async () => {
      const existing = this.lookupOwnedActiveContext(contextId, principal);
      if (!existing) return null;

      const now = this.now();
      const refreshed = ConversationContextSchema.parse({
        ...existing,
        lastAccessedAt: now,
        expiresAt: now + this.limits.ttlMs,
      });
      this.saveContextRow(refreshed);
      return structuredClone(refreshed);
    });
  }

  async appendTurn(
    contextId: string,
    principal: VerifiedUserPrincipal,
    turnInput: AppendTurnInput
  ): Promise<ConversationContext | null> {
    return this.withContextLock(contextId, async () => {
      const existing = this.lookupOwnedActiveContext(contextId, principal);
      if (!existing) return null;

      const now = this.now();
      const updated = this.applyTurnToContext(existing, turnInput, now, true);
      const validated = ConversationContextSchema.parse(updated);
      this.saveContextRow(validated);
      return structuredClone(validated);
    });
  }

  async update(
    contextId: string,
    principal: VerifiedUserPrincipal,
    updater: (current: ConversationContext) => ConversationContext | Promise<ConversationContext>
  ): Promise<ConversationContext | null> {
    return this.withContextLock(contextId, async () => {
      const existing = this.lookupOwnedActiveContext(contextId, principal);
      if (!existing) return null;

      const candidate = await updater(structuredClone(existing));
      if (
        candidate.contextId !== existing.contextId ||
        candidate.storeId !== existing.storeId ||
        candidate.verifiedUserId !== existing.verifiedUserId
      ) {
        throw new Error('Context identity fields cannot be modified');
      }

      const now = this.now();
      const bounded = this.enforceLimits({
        ...candidate,
        lastAccessedAt: now,
        expiresAt: now + this.limits.ttlMs,
        version: existing.version + 1,
      });
      const validated = ConversationContextSchema.parse(bounded);
      this.saveContextRow(validated);
      return structuredClone(validated);
    });
  }

  async delete(contextId: string, principal: VerifiedUserPrincipal): Promise<boolean> {
    return this.withContextLock(contextId, async () => {
      const existing = this.lookupOwnedActiveContext(contextId, principal);
      if (!existing) return false;
      const res = this.db
        .prepare('DELETE FROM contexts WHERE context_id = ? AND store_id = ? AND verified_user_id = ?')
        .run(contextId, principal.storeId, principal.verifiedUserId);
      return Number(res.changes) > 0;
    });
  }

  async sweepExpired(): Promise<number> {
    return this.sweepExpiredInternal(this.now());
  }

  async recordExchange(
    contextId: string,
    principal: VerifiedUserPrincipal,
    prompt: string,
    response: unknown
  ): Promise<void> {
    await this.withContextLock(contextId, async () => {
      const existing = this.lookupOwnedActiveContext(contextId, principal);
      if (!existing) return;

      const now = this.now();
      const trimmedPrompt = prompt.trim().slice(0, 500);
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const row = this.db
          .prepare('SELECT COALESCE(MAX(sequence), 0) AS max_seq, title FROM contexts LEFT JOIN messages USING (context_id) WHERE contexts.context_id = ? GROUP BY contexts.context_id')
          .get(contextId) as { max_seq?: number; title?: string } | undefined;

        const nextSeq = Number(row?.max_seq ?? 0) + 1;
        const insertMsg = this.db.prepare(
          `INSERT INTO messages (
            message_id, context_id, store_id, verified_user_id, sequence, role, prompt_text, response_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        insertMsg.run(
          randomUUID(),
          contextId,
          principal.storeId,
          principal.verifiedUserId,
          nextSeq,
          'user',
          trimmedPrompt,
          null,
          now
        );
        insertMsg.run(
          randomUUID(),
          contextId,
          principal.storeId,
          principal.verifiedUserId,
          nextSeq + 1,
          'assistant',
          null,
          JSON.stringify(response),
          now
        );

        if (row?.title === 'New conversation' && trimmedPrompt.length > 0) {
          const title =
            trimmedPrompt.length > MAX_TITLE_CHARS
              ? `${trimmedPrompt.slice(0, MAX_TITLE_CHARS - 1)}…`
              : trimmedPrompt;
          this.db.prepare('UPDATE contexts SET title = ? WHERE context_id = ?').run(title, contextId);
        }

        // Enforce bounded message count per conversation
        this.db
          .prepare(
            `DELETE FROM messages WHERE context_id = ? AND message_id NOT IN (
              SELECT message_id FROM messages WHERE context_id = ? ORDER BY sequence DESC LIMIT ?
            )`
          )
          .run(contextId, contextId, MAX_MESSAGES_PER_CONTEXT);

        this.db.exec('COMMIT');
      } catch (err) {
        try {
          this.db.exec('ROLLBACK');
        } catch {
          // Ignore rollback failure if transaction was already rolled back by SQLite.
        }
        throw err;
      }
    });
  }

  async listConversations(
    principal: VerifiedUserPrincipal,
    options: { limit?: number; offset?: number } = {}
  ): Promise<{ conversations: ConversationSummary[]; has_more: boolean }> {
    if (principal.authMode !== 'user_jwt') {
      return { conversations: [], has_more: false };
    }
    const now = this.now();
    this.sweepExpiredInternal(now);

    const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const offset = Math.max(options.offset ?? 0, 0);

    const rows = this.db
      .prepare(
        `SELECT context_id, title, active_subject, turn_count, created_at, last_accessed_at, expires_at, context_json
         FROM contexts
         WHERE store_id = ? AND verified_user_id = ? AND expires_at > ?
         ORDER BY last_accessed_at DESC, created_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(principal.storeId, principal.verifiedUserId, now, limit + 1, offset) as Array<{
      context_id: string;
      title: string;
      active_subject: ContextActiveSubject | null;
      turn_count: number;
      created_at: number;
      last_accessed_at: number;
      expires_at: number;
      context_json: string;
    }>;

    const hasMore = rows.length > limit;
    const sliced = rows.slice(0, limit).map((r) => ({
      context_id: r.context_id,
      title: r.title,
      active_subject: r.active_subject,
      active_track: this.extractActiveTrack(r.context_json),
      turn_count: Number(r.turn_count),
      created_at: new Date(Number(r.created_at)).toISOString(),
      last_accessed_at: new Date(Number(r.last_accessed_at)).toISOString(),
      expires_at: new Date(Number(r.expires_at)).toISOString(),
    }));

    return { conversations: sliced, has_more: hasMore };
  }

  async getMessages(
    contextId: string,
    principal: VerifiedUserPrincipal,
    options: { limit?: number; beforeSequence?: number } = {}
  ): Promise<{
    context: ConversationSummary;
    messages: ConversationMessageRecord[];
    has_more: boolean;
    next_before_sequence: number | null;
  } | null> {
    return this.withContextLock(contextId, async () => {
      const existing = this.lookupOwnedActiveContext(contextId, principal);
      if (!existing) return null;

      const now = this.now();
      const ctxRow = this.db
        .prepare(
          `SELECT context_id, title, active_subject, turn_count, created_at, last_accessed_at, expires_at
           FROM contexts WHERE context_id = ? AND store_id = ? AND verified_user_id = ?`
        )
        .get(contextId, principal.storeId, principal.verifiedUserId) as
        | {
            context_id: string;
            title: string;
            active_subject: ContextActiveSubject | null;
            turn_count: number;
            created_at: number;
            last_accessed_at: number;
            expires_at: number;
          }
        | undefined;
      if (!ctxRow) return null;

      const limit = Math.min(Math.max(options.limit ?? 10, 1), 40);
      const beforeSeq = options.beforeSequence;

      const rows = (
        beforeSeq !== undefined
          ? this.db
              .prepare(
                `SELECT message_id, sequence, role, prompt_text, response_json, created_at
                 FROM messages
                 WHERE context_id = ? AND store_id = ? AND verified_user_id = ? AND sequence < ?
                 ORDER BY sequence DESC
                 LIMIT ?`
              )
              .all(contextId, principal.storeId, principal.verifiedUserId, beforeSeq, limit + 1)
          : this.db
              .prepare(
                `SELECT message_id, sequence, role, prompt_text, response_json, created_at
                 FROM messages
                 WHERE context_id = ? AND store_id = ? AND verified_user_id = ?
                 ORDER BY sequence DESC
                 LIMIT ?`
              )
              .all(contextId, principal.storeId, principal.verifiedUserId, limit + 1)
      ) as Array<{
        message_id: string;
        sequence: number;
        role: 'user' | 'assistant';
        prompt_text: string | null;
        response_json: string | null;
        created_at: number;
      }>;

      const hasMore = rows.length > limit;
      const pageRows = rows.slice(0, limit).reverse();
      const messages: ConversationMessageRecord[] = pageRows.map((r) => ({
        message_id: r.message_id,
        sequence: Number(r.sequence),
        role: r.role,
        ...(r.prompt_text !== null ? { prompt: r.prompt_text } : {}),
        ...(r.response_json !== null ? { response: JSON.parse(r.response_json) } : {}),
        created_at: new Date(Number(r.created_at)).toISOString(),
      }));

      // Refresh sliding TTL on valid access
      const refreshed = ConversationContextSchema.parse({
        ...existing,
        lastAccessedAt: now,
        expiresAt: now + this.limits.ttlMs,
      });
      this.saveContextRow(refreshed);

      return {
        context: {
          context_id: ctxRow.context_id,
          title: ctxRow.title,
          active_subject: ctxRow.active_subject,
          active_track: existing.activeTrack ?? null,
          turn_count: Number(ctxRow.turn_count),
          created_at: new Date(Number(ctxRow.created_at)).toISOString(),
          last_accessed_at: new Date(now).toISOString(),
          expires_at: new Date(now + this.limits.ttlMs).toISOString(),
        },
        messages,
        has_more: hasMore,
        next_before_sequence: hasMore && pageRows[0] ? Number(pageRows[0].sequence) : null,
      };
    });
  }

  private lookupOwnedActiveContext(
    contextId: string,
    principal: VerifiedUserPrincipal
  ): ConversationContext | null {
    if (principal.authMode !== 'user_jwt') return null;

    const row = this.db
      .prepare('SELECT context_json, expires_at FROM contexts WHERE context_id = ? AND store_id = ? AND verified_user_id = ?')
      .get(contextId, principal.storeId, principal.verifiedUserId) as
      | { context_json?: string; expires_at?: number }
      | undefined;

    if (!row?.context_json) return null;

    const now = this.now();
    if (Number(row.expires_at ?? 0) <= now) {
      this.db.prepare('DELETE FROM contexts WHERE context_id = ?').run(contextId);
      return null;
    }

    const parsed = ConversationContextSchema.safeParse(JSON.parse(row.context_json));
    if (!parsed.success) return null;
    return parsed.data;
  }

  private saveContextRow(context: ConversationContext): void {
    this.db
      .prepare(
        `UPDATE contexts
         SET last_accessed_at = ?, expires_at = ?, version = ?, turn_count = ?, active_subject = ?, context_json = ?
         WHERE context_id = ?`
      )
      .run(
        context.lastAccessedAt,
        context.expiresAt,
        context.version,
        context.turnCount,
        context.activeSubject,
        JSON.stringify(context),
        context.contextId
      );
  }

  private applyTurnToContext(
    context: ConversationContext,
    turnInput: AppendTurnInput,
    now: number,
    bumpVersion: boolean
  ): ConversationContext {
    const turnId = randomUUID();
    const nextSequence = context.turnCount + 1;
    const maxRefs = this.limits.maxEntityRefsPerContext;
    const totalInputRefs = turnInput.entityRefs.length;
    const refsTruncated = Boolean(turnInput.coverage?.refsTruncated) || totalInputRefs > maxRefs;
    const boundedTurnRefs: ContextEntityRef[] = turnInput.entityRefs
      .slice(0, maxRefs)
      .map((ref, idx) => ({
        ...ref,
        turnId,
        ordinal: idx,
      })) as ContextEntityRef[];

    const newTurn: ConversationTurn = {
      turnId,
      sequence: nextSequence,
      intent: turnInput.intent,
      normalizedParams: structuredClone(turnInput.normalizedParams),
      resultType: turnInput.resultType,
      entityRefs: boundedTurnRefs,
      resultOrdering: [...turnInput.resultOrdering],
      ...(turnInput.coverage || refsTruncated
        ? {
            coverage: {
              truncated: Boolean(turnInput.coverage?.truncated || refsTruncated),
              completeness: turnInput.coverage?.completeness,
              rawScanned: turnInput.coverage?.rawScanned,
              ordersScanned: turnInput.coverage?.ordersScanned,
              totalMatchingOrders: turnInput.coverage?.totalMatchingOrders,
              refsTruncated,
              totalResultCount: turnInput.coverage?.totalResultCount ?? totalInputRefs,
            },
          }
        : {}),
      createdAt: now,
    };

    const nextActiveSubject =
      turnInput.activeSubject !== undefined
        ? turnInput.activeSubject
        : turnInput.intent === 'clarification_required'
          ? context.activeSubject
          : turnInput.intent;

    const nextPendingClarification =
      turnInput.pendingClarification === undefined
        ? turnInput.intent === 'clarification_required'
          ? context.pendingClarification
          : null
        : turnInput.pendingClarification === null
          ? null
          : {
              ...turnInput.pendingClarification,
              createdAt: now,
              originatingTurnId: turnId,
            };

    const nextActiveTrack =
      turnInput.activeTrack !== undefined ? turnInput.activeTrack : (context.activeTrack ?? null);

    return this.enforceLimits({
      ...context,
      lastAccessedAt: now,
      expiresAt: now + this.limits.ttlMs,
      version: bumpVersion ? context.version + 1 : context.version,
      turnCount: nextSequence,
      activeSubject: nextActiveSubject,
      activeTrack: nextActiveTrack,
      turns: [...context.turns, newTurn],
      pendingClarification: nextPendingClarification,
    });
  }

  private enforceLimits(context: ConversationContext): ConversationContext {
    let turns = context.turns.slice(-this.limits.maxTurnsPerContext);
    let totalRefs = turns.reduce((sum, t) => sum + t.entityRefs.length, 0);
    if (totalRefs > this.limits.maxEntityRefsPerContext) {
      turns = turns.map((turn) => ({ ...turn, entityRefs: [...turn.entityRefs] }));
      for (let i = 0; i < turns.length && totalRefs > this.limits.maxEntityRefsPerContext; i += 1) {
        const turn = turns[i]!;
        if (turn.entityRefs.length === 0) continue;
        const excess = totalRefs - this.limits.maxEntityRefsPerContext;
        if (turn.entityRefs.length <= excess) {
          totalRefs -= turn.entityRefs.length;
          turn.entityRefs = [];
        } else {
          const keepCount = turn.entityRefs.length - excess;
          turn.entityRefs = turn.entityRefs.slice(0, keepCount);
          totalRefs -= excess;
        }
        turn.coverage = {
          truncated: true,
          completeness: turn.coverage?.completeness,
          rawScanned: turn.coverage?.rawScanned,
          ordersScanned: turn.coverage?.ordersScanned,
          totalMatchingOrders: turn.coverage?.totalMatchingOrders,
          refsTruncated: true,
          totalResultCount: turn.coverage?.totalResultCount,
        };
      }
    }
    return { ...context, turns };
  }

  private extractActiveTrack(contextJson: string | null): ExplicitInvestigationTrack | null {
    if (!contextJson) return null;
    try {
      const parsed = ConversationContextSchema.safeParse(JSON.parse(contextJson));
      return parsed.success ? (parsed.data.activeTrack ?? null) : null;
    } catch {
      return null;
    }
  }

  private sweepExpiredInternal(now: number): number {
    const res = this.db.prepare('DELETE FROM contexts WHERE expires_at <= ?').run(now);
    return Number(res.changes);
  }

  private evictForPrincipalIfNeeded(storeId: string, verifiedUserId: string): void {
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM contexts WHERE store_id = ? AND verified_user_id = ?')
      .get(storeId, verifiedUserId) as { cnt?: number } | undefined;
    const count = Number(countRow?.cnt ?? 0);
    if (count >= this.limits.maxContextsPerUserStore) {
      const toDelete = count - this.limits.maxContextsPerUserStore + 1;
      this.db
        .prepare(
          `DELETE FROM contexts WHERE context_id IN (
            SELECT context_id FROM contexts
            WHERE store_id = ? AND verified_user_id = ?
            ORDER BY last_accessed_at ASC, created_at ASC
            LIMIT ?
          )`
        )
        .run(storeId, verifiedUserId, toDelete);
    }
  }

  private evictGlobalIfNeeded(): void {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM contexts').get() as
      | { cnt?: number }
      | undefined;
    const count = Number(countRow?.cnt ?? 0);
    if (count >= this.limits.maxGlobalContexts) {
      const toDelete = count - this.limits.maxGlobalContexts + 1;
      this.db
        .prepare(
          `DELETE FROM contexts WHERE context_id IN (
            SELECT context_id FROM contexts
            ORDER BY last_accessed_at ASC, created_at ASC
            LIMIT ?
          )`
        )
        .run(toDelete);
    }
  }

  private async withContextLock<T>(contextId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(contextId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current, () => current);
    this.locks.set(contextId, tail);

    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(contextId) === tail) {
        this.locks.delete(contextId);
      }
    }
  }
}
