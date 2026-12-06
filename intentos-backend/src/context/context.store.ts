import { randomUUID } from 'node:crypto';
import { VerifiedUserPrincipal } from '../types/auth.js';
import { ConversationContextSchema } from './context.schema.js';
import {
  AppendTurnInput,
  ContextEntityRef,
  ConversationContext,
  ConversationContextLimits,
  ConversationContextStore,
  ConversationTurn,
} from './context.types.js';

export const DEFAULT_CONTEXT_LIMITS: ConversationContextLimits = {
  ttlMs: 48 * 60 * 60 * 1000,
  maxContextsPerUserStore: 10,
  maxTurnsPerContext: 10,
  maxEntityRefsPerContext: 50,
  maxGlobalContexts: 5000,
};

export interface InMemoryConversationContextStoreOptions {
  limits?: Partial<ConversationContextLimits>;
  now?: () => number;
}

export class InMemoryConversationContextStore implements ConversationContextStore {
  private readonly contexts = new Map<string, ConversationContext>();
  private readonly locks = new Map<string, Promise<void>>();
  private readonly limits: ConversationContextLimits;
  private readonly now: () => number;

  constructor(options: InMemoryConversationContextStoreOptions = {}) {
    this.limits = {
      ...DEFAULT_CONTEXT_LIMITS,
      ...options.limits,
    };
    this.now = options.now ?? (() => Date.now());
  }

  get activeLockCount(): number {
    return this.locks.size;
  }

  get size(): number {
    return this.contexts.size;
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
      this.contexts.set(contextId, validated);
      return structuredClone(validated);
    });
  }

  async get(contextId: string, principal: VerifiedUserPrincipal): Promise<ConversationContext | null> {
    return this.withContextLock(contextId, async () => {
      const existing = this.lookupOwnedActiveContext(contextId, principal);
      if (!existing) {
        return null;
      }

      const now = this.now();
      const refreshed: ConversationContext = ConversationContextSchema.parse({
        ...existing,
        lastAccessedAt: now,
        expiresAt: now + this.limits.ttlMs,
      });
      this.contexts.set(contextId, refreshed);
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
      if (!existing) {
        return null;
      }

      const now = this.now();
      const updated = this.applyTurnToContext(existing, turnInput, now, true);
      const validated = ConversationContextSchema.parse(updated);
      this.contexts.set(contextId, validated);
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
      if (!existing) {
        return null;
      }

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
      this.contexts.set(contextId, validated);
      return structuredClone(validated);
    });
  }

  async delete(contextId: string, principal: VerifiedUserPrincipal): Promise<boolean> {
    return this.withContextLock(contextId, async () => {
      const existing = this.lookupOwnedActiveContext(contextId, principal);
      if (!existing) {
        return false;
      }
      return this.contexts.delete(contextId);
    });
  }

  async sweepExpired(): Promise<number> {
    return this.sweepExpiredInternal(this.now());
  }

  private lookupOwnedActiveContext(
    contextId: string,
    principal: VerifiedUserPrincipal
  ): ConversationContext | null {
    if (principal.authMode !== 'user_jwt') {
      return null;
    }

    const existing = this.contexts.get(contextId);
    if (!existing) {
      return null;
    }

    const now = this.now();
    if (existing.expiresAt <= now) {
      this.contexts.delete(contextId);
      return null;
    }

    if (
      existing.contextId !== contextId ||
      existing.storeId !== principal.storeId ||
      existing.verifiedUserId !== principal.verifiedUserId
    ) {
      return null;
    }

    return existing;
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

    // Enforce global per-context entityRefs cap (50) by trimming oldest turns' refs first,
    // preserving the newest turn's ordering and marking older truncated turns explicitly.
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

    return {
      ...context,
      turns,
    };
  }

  private sweepExpiredInternal(now: number): number {
    let removed = 0;
    for (const [id, ctx] of this.contexts.entries()) {
      if (ctx.expiresAt <= now) {
        this.contexts.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  private evictForPrincipalIfNeeded(storeId: string, verifiedUserId: string): void {
    const owned: ConversationContext[] = [];
    for (const ctx of this.contexts.values()) {
      if (ctx.storeId === storeId && ctx.verifiedUserId === verifiedUserId) {
        owned.push(ctx);
      }
    }
    while (owned.length >= this.limits.maxContextsPerUserStore) {
      owned.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt || a.createdAt - b.createdAt);
      const victim = owned.shift();
      if (!victim) break;
      this.contexts.delete(victim.contextId);
    }
  }

  private evictGlobalIfNeeded(): void {
    while (this.contexts.size >= this.limits.maxGlobalContexts) {
      let oldest: ConversationContext | null = null;
      for (const ctx of this.contexts.values()) {
        if (
          !oldest ||
          ctx.lastAccessedAt < oldest.lastAccessedAt ||
          (ctx.lastAccessedAt === oldest.lastAccessedAt && ctx.createdAt < oldest.createdAt)
        ) {
          oldest = ctx;
        }
      }
      if (!oldest) break;
      this.contexts.delete(oldest.contextId);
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
