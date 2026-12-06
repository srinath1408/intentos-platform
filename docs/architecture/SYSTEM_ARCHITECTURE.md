# IntentOS System Architecture

## 1. System Overview

IntentOS is an intent-native operations layer integrated into a Spree Commerce dashboard and backed by a dedicated Node.js/Express orchestration service (`intentos-backend`).

The system comprises five cooperating layers:

1. **React Dashboard (`apps/dashboard`)**: Renders the IntentOS workspace (`/intent-os`) and payment investigation view (`/intent-os/payments`) alongside standard commerce admin screens.
2. **IntentOS Express API (`intentos-backend`)**: Authenticates requests, interprets natural-language prompts, enforces operation schemas and permissions, orchestrates multi-step workflows, and manages controlled-action confirmation lifecycles.
3. **Commerce Admin API (`server/` — Spree Rails 8.1)**: Remains the single source of truth for store identity, user identity (`/api/v3/admin/me`), store configuration (`/api/v3/admin/store`), RBAC enforcement, and all commerce records.
4. **Persistence Layer**:
   - **PostgreSQL**: Owned by the Spree Rails server (`server/`), storing products, variants, orders, payments, fulfilments, and stock levels.
   - **SQLite**: Owned by `intentos-backend` (`data/intentos-conversations.sqlite`), storing IntentOS conversation contexts (`contexts`), message turns (`messages`), and controlled-action records (`workflow_actions`).
5. **Optional LLM Adapter (`LlmIntentAdapter`)**: Uses the Google Gemini API (`GEMINI_API_KEY`) strictly as a constrained natural-language fallback when deterministic parsing cannot resolve a prompt.

```mermaid
flowchart LR
    U["Operator"] --> D["React Dashboard (apps/dashboard)"]
    D -->|"Vite /api/v3/admin/intent-os proxy"| B["IntentOS Express API (intentos-backend)"]
    B -->|"1. Verify auth & store"| S["Spree Admin API v3 (server/)"]
    B -->|"2. Read/write context & actions"| Q["SQLite (contexts, messages, workflow_actions)"]
    B -->|"3. Fallback NLU only (optional)"| G["Google Gemini API"]
    B -->|"4. Execute validated read/write ops"| S
    S --> P["PostgreSQL (Commerce Truth)"]
```

## 2. Request Lifecycle

Every query submitted through `POST /api/intent-os/query` follows a deterministic, auditable pipeline in [`IntentOsService`](../../intentos-backend/src/services/intent-os.service.ts):

1. **Prompt submission**: The dashboard sends `{ prompt, context_id?, investigation_track? }` with the user's Bearer JWT and `X-Spree-Store-Id`.
2. **Authentication & principal verification**: [`requireIntentOsAuth`](../../intentos-backend/src/middleware/auth.ts) validates `X-IntentOS-Auth-Mode` (`user_jwt` or `service`), bearer token format, and `X-Spree-Store-Id`. In `user_jwt` mode, `IntentOsService` calls Spree's `/api/v3/admin/me` and `/api/v3/admin/store` via [`SpreeClient`](../../intentos-backend/src/clients/spree-client.ts) to resolve a `VerifiedUserPrincipal` (user ID, store ID, store timezone, store currency).
3. **Context loading & follow-up resolution**: For `user_jwt` principals, [`SqliteConversationContextStore`](../../intentos-backend/src/context/sqlite-context.store.ts) loads an existing conversation (verifying `store_id` and `verified_user_id` ownership). [`FollowUpResolver`](../../intentos-backend/src/context/follow-up-resolver.ts) resolves elliptical follow-ups or clarification replies against prior turns and active entities.
4. **Deterministic interpretation**: [`IntentParser`](../../intentos-backend/src/intents/intent-parser.ts) delegates to [`DeterministicIntentInterpreter`](../../intentos-backend/src/intents/deterministic-intent-interpreter.ts) (optionally scoped by `investigation_track`).
5. **Constrained LLM fallback**: If deterministic interpretation fails with an ambiguous or unsupported intent and `GEMINI_API_KEY` is configured, [`LlmIntentAdapter`](../../intentos-backend/src/intents/llm-intent-adapter.ts) attempts to map the prompt into a registered typed intent schema.
6. **Typed validation**: Parsed actions are validated against Zod schemas in [`intentos-backend/src/intents/schemas/`](../../intentos-backend/src/intents/schemas/intent-action.ts).
7. **Execution or preview**:
   - Read investigations (`compare_top_products`, `investigate_orders`, `investigate_payments`) execute through their respective executors.
   - Multi-step workflows (`execute_workflow`) run through [`WorkflowExecutor`](../../intentos-backend/src/executors/workflow.executor.ts) and [`WorkflowEngine`](../../intentos-backend/src/workflows/workflow-engine.ts).
   - Controlled writes (`propose_action`) create a persisted `pending_confirmation` preview via [`ControlledActionExecutor`](../../intentos-backend/src/executors/controlled-action.executor.ts) without mutating commerce state.
8. **Persistence & response**: Completed turns and clarification prompts are persisted in SQLite (`contexts` and `messages`), and structured JSON is returned to the dashboard.

## 3. Intent Interpretation

- **Deterministic parser**: Matches known business patterns for product rankings, order lookups/filters, payment failure/recovery investigations, prioritized fulfilment planning, and controlled action requests (`fulfill`, `capture`, `cancel`, `refund`).
- **Investigation track selection**: Operators can select `auto`, `products`, `orders`, `payments`, or `fulfillment`. When an explicit track is selected, interpretation and clarification suggestions are scoped to that domain.
- **Follow-up resolver**: Carries forward active subjects (e.g., an order number, date preset, or clarification state) across turns within the same `context_id`.
- **LLM fallback**: Bounded by `LLM_TIMEOUT_MS` (default `4000` ms) and `LLM_MODEL` (default `gemini-3.5-flash-lite`). Output is strictly schema-validated; the LLM cannot invent operation names, bypass permission checks, or trigger direct writes.
- **Clarification & unsupported intents**: Ambiguous requests return `clarification_required` with structured `possible_interpretations` and `suggested_prompts`. Unsupported requests return `422 unsupported_intent` alongside deterministic, read-only recovery suggestions generated by [`failed-query-suggestions.ts`](../../intentos-backend/src/intents/failed-query-suggestions.ts).

## 4. Workflow Architecture

Multi-step operations are built on [`OperationRegistry`](../../intentos-backend/src/workflows/operation-registry.ts) and [`WorkflowEngine`](../../intentos-backend/src/workflows/workflow-engine.ts):

- **Registered operations**: Every step references a named operation (`read`, `transform`, or `write`) with Zod `inputSchema`, `outputSchema`, and `requiredPermissions`.
- **DAG dependencies & bindings**: Steps declare `dependsOn` and optional `allowFailedDependencies`. Inputs support `$steps.<stepId>.<path>` bindings resolved dynamically from completed dependency outputs.
- **Bounded concurrency**: Ready steps execute with bounded concurrency (`DEFAULT_MAX_CONCURRENCY = 3`) and a workflow timeout (`DEFAULT_WORKFLOW_TIMEOUT_MS = 25000` ms).
- **Partial results**: If an optional enrichment step fails or returns `403` (e.g., `stock.check_levels` or `payments.verify_order_readiness`), downstream steps that allow failed dependencies still execute and mark missing enrichment explicitly rather than hiding completed data.

```mermaid
flowchart TD
    A["filter_orders (orders.filter_high_value_unfulfilled)"] --> B["verify_payments (payments.verify_order_readiness)"]
    A --> C["check_stock (stock.check_levels)"]
    A --> D["prioritize_plan (fulfillment.prioritize_plan)"]
    B -->|"optional (allowFailedDependencies)"| D
    C -->|"optional (allowFailedDependencies)"| D
```

## 5. Controlled Actions

State-changing commerce operations use a two-phase confirmation model:

```text
Preview (propose_action)
  → Explicit confirmation (POST /actions/:actionId/confirm with payload_hash)
  → Revalidation (owner, expiry, status, payload_hash, and fresh Spree state)
  → Execution (registered write operation)
  → Post-action verification (re-fetch Spree order/payment/fulfilment)
  → Audit history (SQLite workflow_actions)
```

Writes are **never** automatically retried after uncertain network timeouts or `5xx` ambiguity because the upstream Spree mutation may have already committed. Instead, the action transitions to `uncertain`, and operators can invoke `POST /api/intent-os/actions/:actionId/reconcile` to inspect current Spree state and reconcile the record safely.

## 6. Security Boundaries

- **`user_jwt` mode**: Browser requests must carry a valid JWT and `X-Spree-Store-Id`. `requireIntentOsAuth` explicitly rejects the shared `INTENTOS_API_TOKEN` in `user_jwt` mode. Spree Admin API `/api/v3/admin/me` and `/api/v3/admin/store` verify the JWT, store membership, and RBAC permissions.
- **`service` mode**: Authenticated with `INTENTOS_API_TOKEN` via constant-time comparison (`crypto.timingSafeEqual`). Permitted only for read-only queries; conversation persistence and controlled actions require a verified `user_jwt` principal.
- **Context & action ownership**: Every SQLite query for `contexts`, `messages`, and `workflow_actions` filters by `(store_id, verified_user_id)`.
- **No direct LLM authority**: Gemini output is treated as untrusted text parsed through strict Zod schemas.

## 7. Failure Handling

| Failure Scenario | System Behavior |
| :--- | :--- |
| Missing/malformed auth headers | `400 validation_error` or `401 unauthorized` from `requireIntentOsAuth` |
| Spree permission denied (`403`) | Propagated to user or recorded as `blocked` / `failed` on the workflow step |
| Ambiguous prompt | `200` with `intent: "clarification_required"` and clickable interpretations |
| Unsupported prompt | `422 unsupported_intent` with up to 3 read-only recovery suggestions |
| Optional workflow step failure | Workflow returns `status: "partial"` with completed steps visible |
| Network timeout on read | Safe bounded retry in `SpreeClient` / dashboard hook |
| Network timeout / ambiguity on write | Action marked `uncertain`; no automatic retry; reconciled via `/reconcile` |
