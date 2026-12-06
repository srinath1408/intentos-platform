# IntentOS Backend Architecture

## 1. Overview

`intentos-backend` is a TypeScript Node.js + Express 4 service (`intentos-backend/package.json`) that acts as the orchestration and safety layer between the React dashboard and the Spree Commerce Admin API v3 (`server/`).

## 2. Module Organization

All backend source files reside under `intentos-backend/src/`:

| Area | File Path | Responsibility |
| :--- | :--- | :--- |
| **Configuration** | `src/config/env.ts` | Zod-validated environment configuration (`loadConfig`) and typed error classes (`AppError`, `ConfigError`, `UnauthorizedError`, `UnsupportedIntentError`, `ValidationError`, `SpreeApiError`). |
| **App & Server** | `src/app.ts`, `src/server.ts` | Express app wiring (`createApp`), `GET /health`, 64 KB JSON limit, dependency initialization, and HTTP server startup. |
| **Auth Middleware** | `src/middleware/auth.ts` | Request-scoped auth parsing (`requireIntentOsAuth` / `requireServiceAuth`), timing-safe token checks, and `X-IntentOS-Auth-Mode` / `X-Spree-Store-Id` validation. |
| **Error Middleware** | `src/middleware/error-handler.ts` | Maps `ZodError`, malformed JSON `SyntaxError`, `AppError`, and unexpected errors into structured JSON and sanitized error logs. |
| **Spree Client** | `src/clients/spree-client.ts` | HTTP client for Spree Admin API v3 (`/api/v3/admin/*`), propagating `Authorization` and `X-Spree-Store-Id`, enforcing timeouts (`SPREE_TIMEOUT_MS`), and distinguishing uncertain write failures (`isUncertainSpreeWriteError`). |
| **Intent Parsing** | `src/intents/intent-parser.ts`, `src/intents/deterministic-intent-interpreter.ts`, `src/intents/llm-intent-adapter.ts` | Deterministic-first intent interpretation, track-scoped parsing, and optional Gemini fallback (`LlmIntentAdapter`). |
| **Intent Schemas** | `src/intents/schemas/*.ts` | Zod schemas for `compare_top_products`, `investigate_orders`, `investigate_payments`, `execute_workflow`, `propose_action`, `clarification`, and `intent-action`. |
| **Recovery Suggestions** | `src/intents/failed-query-suggestions.ts` | Deterministic generator producing up to 3 read-only query suggestions when a query fails. |
| **Service Layer** | `src/services/intent-os.service.ts`, `src/services/product-intelligence.service.ts` | Top-level orchestration (`IntentOsService`) for queries, conversations, and actions, plus product ranking calculations. |
| **Domain Helpers** | `src/domain/money.ts`, `src/domain/order-scanner.ts`, `src/domain/time-range.ts` | Currency parsing, paginated order scanning, and store-timezone date-range resolution. |
| **Executors** | `src/executors/*.ts` | Domain executors for products (`compare-top-products.executor.ts`), orders (`order-investigation.executor.ts`), payments (`payment-investigation.executor.ts`), workflows (`workflow.executor.ts`), and controlled actions (`controlled-action.executor.ts`). |
| **Workflow Engine** | `src/workflows/operation-registry.ts`, `src/workflows/workflow-engine.ts`, `src/workflows/workflow-history.ts`, `src/workflows/operations/*.ts` | Operation registry, DAG step runner, in-memory run ring buffer (`WorkflowHistoryStore`), and registered fulfillment/action operations. |
| **Context & Persistence** | `src/context/follow-up-resolver.ts`, `src/context/sqlite-context.store.ts`, `src/context/context.store.ts`, `src/context/context.mapper.ts`, `src/context/context.schema.ts`, `src/context/context.types.ts` | Follow-up resolution and SQLite/in-memory conversation context & message persistence. |
| **Action Store** | `src/workflows/workflow-action.store.ts` | SQLite persistence for controlled actions (`workflow_actions`), SHA-256 `payload_hash` verification, TTL expiry, and stale-executing detection. |
| **Routes & Types** | `src/routes/intent-os.routes.ts`, `src/types/auth.ts`, `src/types/intent.ts`, `src/types/spree.ts` | Express router mounted at `/api/intent-os` and TypeScript contracts. |

## 3. Authentication

Authentication is enforced by [`requireIntentOsAuth`](../../intentos-backend/src/middleware/auth.ts) on all `/api/intent-os/*` routes:

- **`X-IntentOS-Auth-Mode`**: Must be `'user_jwt'` or `'service'`. Missing or invalid values return `400 validation_error`.
- **`Authorization`**: Must be `Bearer <token>` with no whitespace or control characters.
- **`user_jwt` mode**:
  - Requires a 3-segment JWT and a valid `X-Spree-Store-Id` header.
  - Explicitly rejects `INTENTOS_API_TOKEN` if passed as the bearer token (`401 unauthorized`).
  - `IntentOsService` verifies the JWT and store membership against Spree `/api/v3/admin/me` and `/api/v3/admin/store` before executing operations.
- **`service` mode**:
  - Compares the bearer token against `INTENTOS_API_TOKEN` using `crypto.timingSafeEqual`.
  - Restricted to read-only query execution; conversation history persistence and controlled actions require a verified `user_jwt` principal.

## 4. Intent Processing

1. `FollowUpResolver` inspects prior turns and any pending clarification in the active conversation context.
2. `DeterministicIntentInterpreter` parses the prompt (respecting `investigation_track` when provided) into a typed `IntentAction`.
3. If deterministic parsing returns an ambiguous/unsupported error and `GEMINI_API_KEY` is configured, `LlmIntentAdapter` calls the Gemini API with a bounded timeout (`LLM_TIMEOUT_MS`) and validates the returned JSON against `IntentActionSchema`.
4. The LLM never executes business operations, selects arbitrary endpoints, or bypasses RBAC.

## 5. Business Executors

- **`CompareTopProductsExecutor`**: Queries Spree `/api/v3/admin/reporting/query` (and store settings), computes revenue/units shares and weighted normalized scores via `product-intelligence.service.ts`, and returns ranked products with methodology explanations and limitations.
- **`OrderInvestigationExecutor`**: Scans/fetches orders via `/api/v3/admin/orders` (and `/api/v3/admin/orders/:id`), filters by status/fulfilment/payment criteria, and returns sanitized order summaries and line items.
- **`PaymentInvestigationExecutor`**: Scans orders and `/api/v3/admin/orders/:id/payments` attempts to classify orders into `paid`, `recovered`, `unresolved_failed`, `canceled_voided`, or `pending_or_unpaid`, returning sanitized card/gateway diagnostics.
- **`WorkflowExecutor`**: Builds and runs the `prioritized_fulfillment_plan` DAG via `WorkflowEngine`, mapping step statuses and partial results into `WorkflowExecutionResponse`.

## 6. Workflow Engine

[`WorkflowEngine`](../../intentos-backend/src/workflows/workflow-engine.ts) executes DAG plans over [`OperationRegistry`](../../intentos-backend/src/workflows/operation-registry.ts):

- **Schemas**: Every registered operation validates inputs (`inputSchema`) before execution and outputs (`outputSchema`) after execution.
- **Dependencies & bindings**: Steps declare `dependsOn` and optional `allowFailedDependencies`. Inputs prefixed with `$steps.` resolve against prior step outputs.
- **Execution states**: Steps transition through `pending`, `running`, `completed`, `failed`, `blocked`, `skipped`, or `uncertain`.
- **Concurrency & timeout**: Bounded to `DEFAULT_MAX_CONCURRENCY = 3` concurrent steps and `DEFAULT_WORKFLOW_TIMEOUT_MS = 25000` ms.
- **Partial results**: If any step completes while an optional dependency fails or is blocked, the run finishes with `status: 'partial'`.

## 7. Controlled Actions

Implemented in [`controlled-action.operations.ts`](../../intentos-backend/src/workflows/operations/controlled-action.operations.ts) and [`ControlledActionExecutor`](../../intentos-backend/src/executors/controlled-action.executor.ts):

| `action_type` | Operation ID | Required Permission | Spree Admin API v3 Endpoint |
| :--- | :--- | :--- | :--- |
| `fulfill_order` | `orders.fulfill_shipment` | `write_fulfillments` | `POST /api/v3/admin/orders/:orderId/fulfillments/:fulfillmentId/fulfill` |
| `capture_payment` | `payments.capture_payment` | `write_payments` | `POST /api/v3/admin/orders/:orderId/payments/:paymentId/capture` |
| `cancel_order` | `orders.cancel_order` | `write_orders` | `POST /api/v3/admin/orders/:orderId/cancel` |
| `create_refund` | `refunds.create_refund` | `write_refunds` | `POST /api/v3/admin/orders/:orderId/refunds` |

Each action follows: preview creation in SQLite (`pending_confirmation`, 10-minute TTL, SHA-256 `payload_hash`) → explicit confirmation (`POST /api/intent-os/actions/:actionId/confirm`) → Spree execution → post-action state re-query (`before_state` / `after_state`) → optional reconciliation (`POST /api/intent-os/actions/:actionId/reconcile`) if an uncertain network failure occurs.

## 8. Error Handling

[`error-handler.ts`](../../intentos-backend/src/middleware/error-handler.ts) formats all errors as `{ error: { code, message, details? } }`:
- `400`: `validation_error`, `invalid_json`
- `401`: `unauthorized`
- `422`: `unsupported_intent`
- `503`: `configuration_error`
- `502` / `504` / upstream status: `spree_api_error`
- `500`: `internal_error` (with sanitized structured JSON logging)

## 9. Testing

Backend tests live in `intentos-backend/tests/` and use **Vitest** and **Supertest** (`npm --prefix intentos-backend test`). Coverage includes API integration (`api.test.ts`), auth middleware (`auth.middleware.test.ts`), identity verification (`verified-identity.test.ts`), intent parsing & tracks (`intent-parser.test.ts`, `investigation-track.test.ts`, `clarification.test.ts`, `failed-query-suggestions.test.ts`), follow-up resolution (`follow-up-resolver.test.ts`), executors (`compare-top-products.executor.test.ts`, `order-investigation.test.ts`, `payment-investigation.test.ts`), workflows (`workflow-orchestration.test.ts`), controlled actions & recovery (`controlled-actions.test.ts`, `stale-action-recovery.test.ts`), SQLite persistence (`context-store.test.ts`, `sqlite-reliability.test.ts`), Spree client (`spree-client.test.ts`), and error handling (`error-handler.test.ts`).
