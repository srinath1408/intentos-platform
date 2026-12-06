import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteConversationContextStore } from '../src/context/sqlite-context.store.js';
import { VerifiedUserPrincipal } from '../src/types/auth.js';
import { SqliteWorkflowActionStore } from '../src/workflows/workflow-action.store.js';

const PRINCIPAL: VerifiedUserPrincipal = {
  authMode: 'user_jwt',
  storeId: 'store_test',
  verifiedUserId: 'usr_1',
};

describe('Phase 10 Step 2B: SQLite Reliability', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'intentos-sqlite-rel-'));
    tempDirs.push(dir);
    return join(dir, 'test.sqlite');
  }

  it('handles concurrent createPending and recordExchange on the same file-backed SQLite DB without SQLITE_BUSY', async () => {
    const dbPath = makeTempDbPath();
    const contextStore = new SqliteConversationContextStore({ dbPath });
    const actionStore = new SqliteWorkflowActionStore({ dbPath });

    try {
      const ctx = await contextStore.create(PRINCIPAL);

      const exchangePromises = Array.from({ length: 15 }, (_, i) =>
        contextStore.recordExchange(ctx.contextId, PRINCIPAL, `Prompt ${i + 1}`, {
          intent: 'investigate_orders',
          idx: i + 1,
        })
      );

      const actionPromises = Array.from({ length: 15 }, (_, i) =>
        Promise.resolve().then(() =>
          actionStore.createPending({
            principal: PRINCIPAL,
            contextId: ctx.contextId,
            actionType: 'cancel_order',
            canonicalPayload: { orderId: `or_${i}` },
            preview: { order_number: `R${1000 + i}` },
            executionPlan: { steps: [] },
            beforeState: { order_status: 'placed' },
          })
        )
      );

      await Promise.all([...exchangePromises, ...actionPromises]);

      const page = await contextStore.getMessages(ctx.contextId, PRINCIPAL, { limit: 40 });
      expect(page).not.toBeNull();
      expect(page!.messages).toHaveLength(30);

      const history = actionStore.listHistory(PRINCIPAL, { limit: 20 });
      expect(history.actions).toHaveLength(15);
    } finally {
      actionStore.close();
      contextStore.close();
    }
  });

  it('rolls back user insert and title update atomically when recordExchange fails mid-transaction', async () => {
    const dbPath = makeTempDbPath();
    const contextStore = new SqliteConversationContextStore({ dbPath });

    try {
      const ctx = await contextStore.create(PRINCIPAL);

      // Inject a trigger on the isolated temp DB so the second INSERT (assistant) aborts mid-transaction.
      const helperDb = new DatabaseSync(dbPath);
      helperDb.exec(`
        PRAGMA busy_timeout = 5000;
        CREATE TRIGGER fail_assistant_insert
        BEFORE INSERT ON messages
        WHEN NEW.role = 'assistant'
        BEGIN
          SELECT RAISE(ABORT, 'simulated assistant insert failure');
        END;
      `);
      helperDb.close();

      await expect(
        contextStore.recordExchange(ctx.contextId, PRINCIPAL, 'First prompt should roll back', {
          intent: 'investigate_orders',
        })
      ).rejects.toThrow(/simulated assistant insert failure/);

      // Verify neither the user message nor the title update persisted.
      const pageAfterFailure = await contextStore.getMessages(ctx.contextId, PRINCIPAL, { limit: 10 });
      expect(pageAfterFailure).not.toBeNull();
      expect(pageAfterFailure!.messages).toHaveLength(0);
      expect(pageAfterFailure!.context.title).toBe('New conversation');

      // Remove trigger and verify subsequent recordExchange succeeds cleanly starting at sequence 1.
      const cleanupDb = new DatabaseSync(dbPath);
      cleanupDb.exec('DROP TRIGGER fail_assistant_insert;');
      cleanupDb.close();

      await contextStore.recordExchange(ctx.contextId, PRINCIPAL, 'Recovered prompt', {
        intent: 'investigate_orders',
      });

      const pageAfterRecovery = await contextStore.getMessages(ctx.contextId, PRINCIPAL, { limit: 10 });
      expect(pageAfterRecovery!.messages).toHaveLength(2);
      expect(pageAfterRecovery!.messages[0]!.sequence).toBe(1);
      expect(pageAfterRecovery!.messages[1]!.sequence).toBe(2);
      expect(pageAfterRecovery!.context.title).toBe('Recovered prompt');
    } finally {
      contextStore.close();
    }
  });
});
