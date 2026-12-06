# Database, Persistence and Workflow Design

## 1. Data Ownership

IntentOS separates **commerce system-of-record data** from **IntentOS operational/session state**:

| Domain | Records | Owner & Storage |
| :--- | :--- | :--- |
| **Commerce Data** | Products, variants, orders, line items, payments, refunds, fulfilments, stock levels, stores, admin users | Spree Rails server (`server/`) in **PostgreSQL** |
| **IntentOS Application State** | Conversation contexts, conversation messages, pending/executed controlled actions | `intentos-backend` in **SQLite** (`data/intentos-conversations.sqlite`) |
| **Workflow Run History** | Recent workflow run summaries (`WorkflowHistoryStore`, max 50 entries) | `intentos-backend` **in-memory** ring buffer (per-process; step results are also embedded in persisted `messages.response_json` and `workflow_actions.steps_json`) |

## 2. PostgreSQL (Commerce Database)

PostgreSQL (`postgres:18-alpine` in `docker-compose.dev.yml`) is managed exclusively by the Spree Rails application (`server/`).

IntentOS never connects to PostgreSQL directly and does not duplicate commerce tables. All reads and writes go through authenticated Spree Admin API v3 endpoints via [`SpreeClient`](../../intentos-backend/src/clients/spree-client.ts), ensuring Spree validations, state machines, callbacks, and RBAC rules remain authoritative.

## 3. SQLite (IntentOS Persistence)

`intentos-backend` uses Node.js built-in `node:sqlite` (`DatabaseSync`) configured with:
- `PRAGMA busy_timeout = 5000;`
- `PRAGMA journal_mode = WAL;`
- `PRAGMA foreign_keys = ON;`

Default database path: `CONVERSATION_DB_PATH` env var, or `data/intentos-conversations.sqlite` (`:memory:` when `NODE_ENV=test`).

### `contexts` Table ([`sqlite-context.store.ts`](../../intentos-backend/src/context/sqlite-context.store.ts))

| Column | Type | Notes |
| :--- | :--- | :--- |
| `context_id` | `TEXT PRIMARY KEY` | UUID |
| `store_id` | `TEXT NOT NULL` | Store scope |
| `verified_user_id` | `TEXT NOT NULL` | Verified user owner |
| `title` | `TEXT NOT NULL` | Conversation title (max 80 chars) |
| `created_at` | `INTEGER NOT NULL` | Epoch ms |
| `last_accessed_at` | `INTEGER NOT NULL` | Epoch ms |
| `expires_at` | `INTEGER NOT NULL` | Epoch ms (48-hour TTL by default) |
| `version` | `INTEGER NOT NULL` | Optimistic version counter |
| `turn_count` | `INTEGER NOT NULL` | Number of recorded turns |
| `active_subject` | `TEXT` | Active domain subject |
| `context_json` | `TEXT NOT NULL` | Serialized `ConversationContext` state |

Indexes: `idx_contexts_owner (store_id, verified_user_id, last_accessed_at DESC)`, `idx_contexts_expires (expires_at)`.

### `messages` Table ([`sqlite-context.store.ts`](../../intentos-backend/src/context/sqlite-context.store.ts))

| Column | Type | Notes |
| :--- | :--- | :--- |
| `message_id` | `TEXT PRIMARY KEY` | UUID |
| `context_id` | `TEXT NOT NULL` | FK to `contexts(context_id)` (`ON DELETE CASCADE`) |
| `store_id` | `TEXT NOT NULL` | Store scope |
| `verified_user_id` | `TEXT NOT NULL` | Verified user owner |
| `sequence` | `INTEGER NOT NULL` | 1-based sequence within context |
| `role` | `TEXT NOT NULL` | Message role (`user` / `assistant`) |
| `prompt_text` | `TEXT` | User prompt text |
| `response_json` | `TEXT` | Serialized `IntentOSResponse` JSON |
| `created_at` | `INTEGER NOT NULL` | Epoch ms |

Index: `idx_messages_context_seq (context_id, sequence DESC)`.

### `workflow_actions` Table ([`workflow-action.store.ts`](../../intentos-backend/src/workflows/workflow-action.store.ts))

| Column | Type | Notes |
| :--- | :--- | :--- |
| `action_id` | `TEXT PRIMARY KEY` | Action identifier |
| `store_id` | `TEXT NOT NULL` | Store scope |
| `verified_user_id` | `TEXT NOT NULL` | Verified user owner |
| `context_id` | `TEXT` | Optional associated conversation UUID |
| `action_type` | `TEXT NOT NULL` | `fulfill_order`, `capture_payment`, `cancel_order`, or `create_refund` |
| `status` | `TEXT NOT NULL` | Lifecycle status |
| `payload_hash` | `TEXT NOT NULL` | SHA-256 hex digest of canonical payload |
| `preview_json` | `TEXT NOT NULL` | Serialized preview data |
| `execution_plan_json` | `TEXT NOT NULL` | Serialized execution plan |
| `before_state_json` | `TEXT NOT NULL` | Captured pre-mutation Spree state |
| `after_state_json` | `TEXT` | Captured post-mutation Spree state |
| `steps_json` | `TEXT` | Serialized `WorkflowStepResult[]` |
| `workflow_run_id` | `TEXT` | Associated workflow run ID |
| `error_code` | `TEXT` | Error code if failed/uncertain |
| `error_message` | `TEXT` | Error message if failed/uncertain |
| `created_at` | `INTEGER NOT NULL` | Epoch ms |
| `expires_at` | `INTEGER NOT NULL` | Epoch ms (10-minute default TTL) |
| `confirmed_at` | `INTEGER` | Epoch ms when confirmed |
| `completed_at` | `INTEGER` | Epoch ms when finalized |

Indexes: `idx_workflow_actions_owner (store_id, verified_user_id, created_at DESC)`, `idx_workflow_actions_expires (expires_at)`.

## 4. Conversation Lifecycle

- **Defaults (`DEFAULT_CONTEXT_LIMITS`)**: `ttlMs = 48 hours`, `maxContextsPerUserStore = 10`, `maxTurnsPerContext = 10`, `maxEntityRefsPerContext = 50`, `maxGlobalContexts = 5000`, `MAX_MESSAGES_PER_CONTEXT = 40`.
- **Owner isolation**: Contexts and messages are strictly scoped by `(store_id, verified_user_id)`.
- **Expiration & eviction**: Expired contexts are swept during operations; per-principal and global caps evict oldest contexts when exceeded.
- **Pagination**: `GET /api/intent-os/conversations/:contextId/messages` supports `limit` (`1..40`) and `before_sequence` cursor pagination.

## 5. Controlled Action State Machine

```mermaid
stateDiagram-v2
    [*] --> pending_confirmation: Preview created (10m TTL)
    pending_confirmation --> expired: expires_at reached
    pending_confirmation --> canceled: POST /actions/:id/cancel
    pending_confirmation --> executing: POST /actions/:id/confirm (valid payload_hash)
    executing --> completed: Write + post-action verification succeeded
    executing --> partial: Write succeeded, verification incomplete
    executing --> failed: Definitive write rejection
    executing --> uncertain: Timeout / network ambiguity / stale threshold
    uncertain --> completed: POST /actions/:id/reconcile confirms state
    uncertain --> failed: POST /actions/:id/reconcile confirms unapplied
```

- **Duplicate-confirmation prevention**: Confirmation atomically checks `status === 'pending_confirmation'`, ownership, expiry, and `payload_hash` before transitioning to `executing`.
- **Stale execution recovery**: If an action remains in `executing` beyond `staleExecutingThresholdMs` (`SPREE_TIMEOUT_MS * 2`, default `20,000` ms), `expireStaleInternal` transitions it to `uncertain` with `stale_execution_timeout`.

## 6. Workflow Execution

- `WorkflowEngine` validates all operations in `OperationRegistry` before running.
- Steps execute in topological order respecting `dependsOn` with `DEFAULT_MAX_CONCURRENCY = 3`.
- `$steps.<stepId>.<field>` bindings pass outputs between steps.
- When `allowFailedDependencies` is configured (as in `fulfillment.prioritize_plan`), optional enrichment failures (`payments.verify_order_readiness`, `stock.check_levels`) do not block the final prioritization step, yielding `status: 'partial'`.

## 7. Reliability and Reconciliation

- **Transactions & locking**: SQLite updates use WAL mode, `busy_timeout = 5000`, and per-context async serialization locks in `SqliteConversationContextStore`.
- **Read vs. Write retries**: Safe read operations may retry on transient errors; controlled writes **never** auto-retry after uncertain timeouts/network errors.
- **Reconciliation**: `POST /api/intent-os/actions/:actionId/reconcile` re-queries Spree Admin API state for `uncertain` actions and updates `after_state` and final status without re-issuing the mutation.
